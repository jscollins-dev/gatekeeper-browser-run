import { launch } from "@cloudflare/puppeteer";
import { VIEWPORTS } from "./policy.js";
import type { BrowserViewport, ImageResult, RenderedText } from "./types.js";

const MAX_TEXT = 100_000;

/** Runs one page load on the Browser Run binding. Read-only: navigate, then capture. */
async function withPage<T>(
  binding: Fetcher,
  viewport: { width: number; height: number },
  fn: (page: import("@cloudflare/puppeteer").Page) => Promise<T>,
): Promise<T> {
  const browser = await launch(binding as never);
  try {
    const page = await browser.newPage();
    await page.setViewport(viewport);
    return await fn(page);
  } finally {
    await browser.close();
  }
}

export async function captureScreenshot(
  binding: Fetcher,
  url: URL,
  viewport: BrowserViewport,
): Promise<ImageResult> {
  const size = VIEWPORTS[viewport];
  const data = await withPage(binding, size, async (page) => {
    await page.goto(url.toString(), { waitUntil: "networkidle0", timeout: 30_000 });
    return (await page.screenshot({ type: "png" })) as Uint8Array;
  });
  return { url: url.toString(), viewport, ...size, mediaType: "image/png", data };
}

export async function captureText(binding: Fetcher, url: URL): Promise<RenderedText> {
  return withPage(binding, VIEWPORTS.desktop, async (page) => {
    await page.goto(url.toString(), { waitUntil: "networkidle0", timeout: 30_000 });
    const title = await page.title();
    const text = await page.evaluate("document.body ? document.body.innerText : \"\"") as string;
    return { url: page.url(), title, text: text.slice(0, MAX_TEXT) };
  });
}
