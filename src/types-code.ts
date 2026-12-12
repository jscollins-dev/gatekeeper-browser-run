const TYPES_CODE = `/** Viewport presets: desktop 1920x1080, tablet 820x1180, mobile 390x844. */
export type BrowserViewport = "desktop" | "mobile" | "tablet";

/** A PNG screenshot of a page at the requested viewport. */
export interface ImageResult {
  /** The URL that was requested. */
  url: string;
  /** Where the page was when the capture finished. Always an allowed URL; a navigation off the list is refused instead. */
  finalUrl: string;
  viewport: BrowserViewport;
  width: number;
  height: number;
  mediaType: "image/png";
  data: Uint8Array;
}

/** Rendered page content. */
export interface RenderedText {
  /** The URL that was requested. */
  url: string;
  /** Where the page was when the capture finished. Always an allowed URL; a navigation off the list is refused instead. */
  finalUrl: string;
  title: string;
  text: string;
}

/**
 * Read-only view of public web pages through a headless browser. Only https URLs on hosts the
 * operator has allowlisted (exact hosts, plus a leading www.) on the default port are accepted;
 * anything else is refused, and so is a redirect that leaves the list. The page's own scripts run
 * and may load GET subresources from other origins, but non-GET requests are blocked. There is a
 * daily call cap. Errors name the host and path and an error class, never a query string. The session cannot click, type, submit forms or log in.
 */
export interface BrowserSession {
  /** PNG screenshot of the viewport area of an allowlisted page. */
  screenshot(url: string, viewport: BrowserViewport): Promise<ImageResult>;
  /** Visible text of an allowlisted page after its scripts have run. */
  renderText(url: string): Promise<RenderedText>;
}
`;

export default TYPES_CODE;
