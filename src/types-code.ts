const TYPES_CODE = `/** Viewport presets: desktop 1920x1080, tablet 820x1180, mobile 390x844. */
export type BrowserViewport = "desktop" | "mobile" | "tablet";

/** A PNG screenshot of a page at the requested viewport. */
export interface ImageResult {
  url: string;
  viewport: BrowserViewport;
  width: number;
  height: number;
  mediaType: "image/png";
  data: Uint8Array;
}

/** Rendered page content. */
export interface RenderedText {
  url: string;
  title: string;
  text: string;
}

/**
 * Read-only view of public web pages through a headless browser. Only https URLs on hosts the
 * operator has allowlisted (exact hosts, plus a leading www.) are accepted; anything else is
 * refused. There is a daily call cap. The session cannot click, type, submit forms or log in.
 */
export interface BrowserSession {
  /** PNG screenshot of the viewport area of an allowlisted page. */
  screenshot(url: string, viewport: BrowserViewport): Promise<ImageResult>;
  /** Text of an allowlisted page after JavaScript has run. */
  renderText(url: string): Promise<RenderedText>;
}
`;

export default TYPES_CODE;
