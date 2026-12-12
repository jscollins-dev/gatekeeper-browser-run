import { launch, type HTTPRequest, type Page } from "@cloudflare/puppeteer";
import { checkUrl, decideRequest, redactUrl, VIEWPORTS, type PolicyConfig } from "./policy.js";
import type { BrowserViewport, ImageResult, RenderedText } from "./types.js";

const MAX_TEXT = 100_000;

/**
 * Runs one page load on the Browser Run binding with the request policy applied: top-level
 * navigations (redirect hops included) to hosts off the allowlist are aborted, and non-GET/HEAD
 * requests are aborted. `fn` runs after a load that ended on an allowed URL, and gets that URL.
 */
async function withPage<T>(
  binding: Fetcher,
  policy: PolicyConfig,
  url: URL,
  viewport: { width: number; height: number },
  fn: (page: Page, finalUrl: URL) => Promise<T>,
): Promise<T> {
  const browser = await launch(binding as never);
  try {
    const page = await browser.newPage();
    await page.setViewport(viewport);
    const blocked: string[] = [];
    await page.setRequestInterception(true);
    page.on("request", (request: HTTPRequest) => {
      const decision = decideRequest(
        {
          method: request.method(),
          url: request.url(),
          isTopLevelNavigation: request.isNavigationRequest() && request.frame() === page.mainFrame(),
        },
        policy,
      );
      if (decision.allow) {
        void request.continue();
      } else {
        blocked.push(decision.reason);
        void request.abort("blockedbyclient");
      }
    });
    try {
      await page.goto(url.toString(), { waitUntil: "networkidle0", timeout: 30_000 });
    } catch (error) {
      if (blocked.length) throw new Error(`Refused: ${blocked[0]}`);
      throw new Error(`Page load failed for ${redactUrl(url)}.`, { cause: error });
    }
    // A navigation can also finish without a request this hook saw refused; check where it ended.
    const finalUrl = checkUrl(page.url(), policy);
    return await fn(page, finalUrl);
  } finally {
    await browser.close();
  }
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
