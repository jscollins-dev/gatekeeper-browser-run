import { launch, type Browser, type HTTPRequest, type Page } from "@cloudflare/puppeteer";
import {
  decideRequest,
  newRefusalLog,
  recordDecision,
  redactUrl,
  settleLoad,
  VIEWPORTS,
  type PolicyConfig,
  type RefusalLog,
} from "./policy.js";
import type { BrowserViewport, ImageResult, RenderedText } from "./types.js";

const MAX_TEXT = 100_000;

/** Applies the request policy to one page: its own navigations and every request it makes. */
const guarded = new WeakSet<Page>();

async function guardPage(page: Page, policy: PolicyConfig, log: RefusalLog): Promise<void> {
  // The browser announces our own page as a new target too; one hook per page.
  if (guarded.has(page)) return;
  guarded.add(page);
  await page.setRequestInterception(true);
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
}

/**
 * Runs one page load on the Browser Run binding with the request policy applied to the page and to
 * every other page the browser opens (popups, `window.open`). Top-level navigations (redirect hops
 * included) off the allowlist are aborted, and non-GET/HEAD requests are aborted. Once the load has
 * settled, and again after `fn` has captured, any refused top-level navigation voids the capture.
 */
async function withPage<T>(
  binding: Fetcher,
  policy: PolicyConfig,
  url: URL,
  viewport: { width: number; height: number },
  fn: (page: Page, finalUrl: URL) => Promise<T>,
): Promise<T> {
  const browser: Browser = await launch(binding as never);
  try {
    const log = newRefusalLog();
    const pending: Promise<unknown>[] = [];
    browser.on("targetcreated", (target) => {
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

    const page = await browser.newPage();
    await page.setViewport(viewport);
    await guardPage(page, policy, log);

    let loadError: unknown;
    try {
      await page.goto(url.toString(), { waitUntil: "networkidle0", timeout: 30_000 });
    } catch (error) {
      loadError = error;
    }
    await Promise.all(pending);
    // The captured page's URL first, then every other open page's (popups).
    const urlsOf = async () => [
      page.url(),
      ...(await browser.pages()).filter((p) => p !== page).map((p) => p.url()),
    ];
    // Refusals first: a refused navigation is the answer whether or not goto threw, and a failed
    // load with nothing refused is reported as a plain load failure, never blamed on a subresource.
    let finalUrl: URL;
    try {
      finalUrl = settleLoad(log, await urlsOf(), policy);
    } catch (error) {
      if (loadError === undefined || log.navigations.length) throw error;
      throw new Error(`Page load failed for ${redactUrl(url)} (${errorName(loadError)}).`);
    }
    if (loadError !== undefined) {
      throw new Error(`Page load failed for ${redactUrl(url)} (${errorName(loadError)}).`);
    }

    const result = await fn(page, finalUrl);
    await Promise.all(pending);
    // Scripts can still navigate while the capture runs; check again before handing anything back.
    settleLoad(log, await urlsOf(), policy);
    return result;
  } finally {
    await browser.close();
  }
}

/** The error's class name only. Its message can hold the navigation URL, query string included. */
function errorName(error: unknown): string {
  return error instanceof Error ? error.name : "Error";
}

export async function captureScreenshot(
  binding: Fetcher,
  policy: PolicyConfig,
  url: URL,
  viewport: BrowserViewport,
): Promise<ImageResult> {
  const size = VIEWPORTS[viewport];
  return withPage(binding, policy, url, size, async (page, finalUrl) => {
    const data = (await page.screenshot({ type: "png" })) as Uint8Array;
    return { url: url.toString(), finalUrl: finalUrl.toString(), viewport, ...size, mediaType: "image/png", data };
  });
}

export async function captureText(binding: Fetcher, policy: PolicyConfig, url: URL): Promise<RenderedText> {
  return withPage(binding, policy, url, VIEWPORTS.desktop, async (page, finalUrl) => {
    const title = await page.title();
    const text = (await page.evaluate("document.body ? document.body.innerText : \"\"")) as string;
    return { url: url.toString(), finalUrl: finalUrl.toString(), title, text: text.slice(0, MAX_TEXT) };
  });
}
