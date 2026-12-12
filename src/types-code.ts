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
  /**
   * The raw PNG bytes. The chat does not show bytes by itself, and executeCode output is text only,
   * so do not log them or put base64 or a data: URI in the reply. See BrowserSession.screenshot.
   */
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
  /**
   * PNG screenshot of the viewport area of an allowlisted page. To show it in the chat, write the
   * bytes into a worktree, then reference that file in the reply:
   *   const bytes = (await env.BROWSER.screenshot(url, "desktop")).data;
   *   await env.OUTPUTS.writeBytes("shot.png", bytes);
   * and reply with ![alt](worktree://OUTPUTS/shot.png) (use the real worktree binding name).
   * To look at it yourself, readFile that path.
   */
  screenshot(url: string, viewport: BrowserViewport): Promise<ImageResult>;
  /** Visible text of an allowlisted page after its scripts have run. */
  renderText(url: string): Promise<RenderedText>;
}
`;

export default TYPES_CODE;
