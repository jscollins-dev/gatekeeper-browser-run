import { launch, type Browser, type HTTPRequest, type Page } from "@cloudflare/puppeteer";
import {
  decideRequest,
  newRefusalLog,
  recordDecision,
  redactUrl,
  SafeError,
  settleLoad,
  VIEWPORTS,
  type PolicyConfig,
  type RefusalLog,
} from "./policy.js";
import type { BrowserViewport, ImageResult, RenderedText } from "./types.js";

const MAX_TEXT = 100_000;

/** Applies the request policy to one page: its own navigations and every request it makes. */
/** One setup promise per page, so a second caller waits for the first instead of skipping ahead. */
const guards = new WeakMap<Page, Promise<void>>();

/**
 * Applies the request policy to one page: its own navigations and every request it makes. Resolves
 * only once interception is on and the listener is installed; concurrent callers share the promise.
 */
function guardPage(page: Page, policy: PolicyConfig, log: RefusalLog): Promise<void> {
  const existing = guards.get(page);
  if (existing) return existing;
  const setup = (async () => {
    // Listener first: with interception on, a request with no listener would hang.
    page.on("request", (request: HTTPRequest) => {
      const info = {
        method: request.method(),
        url: request.url(),
        isTopLevelNavigation: request.isNavigationRequest() && request.frame() === page.mainFrame(),
      };
      const decision = decideRequest(info, policy);
      recordDecision(log, info, decision);
      if (decision.allow) void request.continue();
      else void request.abort("blockedbyclient");
    });
    await page.setRequestInterception(true);
  })();
  guards.set(page, setup);
  return setup;
}

/** The error's class name only. Its message can hold a navigation URL, query string included. */
function errorName(error: unknown): string {
  return error instanceof Error ? error.name : "Error";
}

/**
 * Runs one page load on the Browser Run binding with the request policy applied to the page and to
 * every other page the browser opens (popups, `window.open`). Top-level navigations (redirect hops
 * included) off the allowlist are aborted, and non-GET/HEAD requests are aborted. Once the load has
 * settled, any refused top-level navigation voids the capture. `capture` runs next and returns the
 * result without a final URL; the URL is sampled after it, checked once more, and added here, so
 * `finalUrl` is where the page was when the capture finished.
 *
 * Every error that leaves this function is a {@link SafeError}: anything the browser or Puppeteer
 * threw is reduced to host, path and the error's class name.
 */
async function withPage<R extends object>(
  binding: Fetcher,
  policy: PolicyConfig,
  url: URL,
  viewport: { width: number; height: number },
  capture: (page: Page) => Promise<R>,
): Promise<R & { url: string; finalUrl: string }> {
  const where = redactUrl(url);
  let browser: Browser | undefined;
  try {
    browser = await launch(binding as never);
    const open = browser;
    const log = newRefusalLog();
    const pending: Promise<unknown>[] = [];
    open.on("targetcreated", (target) => {
      pending.push(
        (async () => {
          const popup = await target.page();
          if (popup) await guardPage(popup, policy, log);
        })().catch(() => {
          // A popup that cannot be guarded cannot be trusted: void the capture.
          log.navigations.push("a new window could not be checked against the allowlist.");
        }),
      );
    });

    const page = await open.newPage();
    await page.setViewport(viewport);
    await guardPage(page, policy, log);

    // The captured page's URL first, then every other open page's (popups).
    const urlsOf = async () => [
      page.url(),
      ...(await open.pages()).filter((p) => p !== page).map((p) => p.url()),
    ];

    let loadError: unknown;
    try {
      await page.goto(url.toString(), { waitUntil: "networkidle0", timeout: 30_000 });
    } catch (error) {
      loadError = error;
    }
    await Promise.all(pending);
    // Refusals first: a refused navigation is the answer whether or not goto threw, and a failed
    // load with nothing refused is reported as a plain load failure, never blamed on a subresource.
    try {
      settleLoad(log, await urlsOf(), policy);
    } catch (error) {
      if (loadError === undefined || log.navigations.length) throw error;
    }
    if (loadError !== undefined) throw new SafeError(`Page load failed for ${where} (${errorName(loadError)}).`);

    const captured = await capture(page);
    await Promise.all(pending);
    // Scripts can still navigate while the capture runs. Sample once, after it, and use that sample
    // both for the off-list check and as the reported final URL.
    const finalUrl = settleLoad(log, await urlsOf(), policy);
    return { ...captured, url: url.toString(), finalUrl: finalUrl.toString() };
  } catch (error) {
    if (error instanceof SafeError) throw error;
    throw new SafeError(`Capture failed for ${where} (${errorName(error)}).`);
  } finally {
    // Cleanup failures are swallowed: they carry nothing the agent needs, and their text may hold a URL.
    await browser?.close().catch(() => {});
  }
}

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

/**
 * Copies the screenshot into a plain Uint8Array (Puppeteer may return a Buffer subclass) so it
 * crosses RPC as plain bytes, and refuses anything that is empty or not a PNG. The message carries
 * no URL.
 */
export function toPngBytes(data: Uint8Array): Uint8Array {
  const bytes = new Uint8Array(data);
  if (bytes.length === 0) throw new SafeError("The browser returned an empty screenshot.");
  if (!PNG_SIGNATURE.every((byte, i) => bytes[i] === byte)) {
    throw new SafeError("The browser returned a screenshot that is not a PNG.");
  }
  return bytes;
}

export async function captureScreenshot(
  binding: Fetcher,
  policy: PolicyConfig,
  url: URL,
  viewport: BrowserViewport,
): Promise<ImageResult> {
  const size = VIEWPORTS[viewport];
  return withPage(binding, policy, url, size, async (page) => {
    const data = toPngBytes((await page.screenshot({ type: "png" })) as Uint8Array);
    return { viewport, ...size, mediaType: "image/png" as const, data };
  });
}

export async function captureText(binding: Fetcher, policy: PolicyConfig, url: URL): Promise<RenderedText> {
  return withPage(binding, policy, url, VIEWPORTS.desktop, async (page) => {
    const title = await page.title();
    const text = (await page.evaluate("document.body ? document.body.innerText : \"\"")) as string;
    return { title, text: text.slice(0, MAX_TEXT) };
  });
}
