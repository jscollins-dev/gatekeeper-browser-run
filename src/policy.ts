import type { BrowserViewport } from "./types.js";

/**
 * An error whose message was written here and is safe to show an agent or a log: it holds no query
 * string, fragment, credentials or raw input. Anything else that reaches the edge of the Gatekeeper
 * (Puppeteer and browser errors in particular) is replaced, not forwarded.
 */
export class SafeError extends Error {
  override name = "SafeError";
}

/** Calls per UTC day for one Gatekeeper instance, when DAILY_CAP is unset. */
export const DEFAULT_DAILY_CAP = 50;

/** Largest DAILY_CAP accepted. A bound, not a recommendation. */
export const MAX_DAILY_CAP = 1_000_000;

export const VIEWPORTS: Record<BrowserViewport, { width: number; height: number }> = {
  desktop: { width: 1920, height: 1080 },
  tablet: { width: 820, height: 1180 },
  mobile: { width: 390, height: 844 },
};

/** Operator configuration, read from the Worker's vars. */
export interface PolicyConfig {
  /** Normalized bare hosts (lowercase, punycode, no "www."). Empty refuses every URL unless allowAll is set. */
  hosts: readonly string[];
  /** Opt-in: accept any public https host. Risky; see the README. */
  allowAll: boolean;
}

/**
 * Lowercases, drops one trailing dot, and drops a leading "www." when what is left is still a
 * dotted name (so "www.com" stays as it is). The one rule for config entries and request hosts.
 */
export function normalizeHost(hostname: string): string {
  const host = hostname.toLowerCase().replace(/\.$/, "");
  return host.startsWith("www.") && host.slice(4).includes(".") ? host.slice(4) : host;
}

/**
 * A well-formed public DNS name: at most 253 characters, at least two labels, each label 1 to 63
 * letters, digits or hyphens that neither starts nor ends with a hyphen, and a TLD that is not all
 * digits (which also rules out IPv4 literals). Expects the output of the URL parser, so
 * internationalized names are already punycode.
 */
export function isWellFormedHost(host: string): boolean {
  if (host.length > 253) return false;
  const labels = host.split(".");
  if (labels.length < 2) return false;
  if (!labels.every((label) => /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/.test(label))) return false;
  return !/^\d+$/.test(labels[labels.length - 1]!);
}

/** An allowlist entry that was dropped, described by shape only: its text may hold credentials or a query. */
export interface RejectedEntry {
  /** 1-based position in the comma-separated list. */
  position: number;
  length: number;
}

/**
 * Parses ALLOWED_HOSTS (comma-separated bare hostnames) with the rules requests are held to:
 * the URL parser's punycode and case handling, {@link normalizeHost}, then {@link isWellFormedHost}.
 * An entry with a scheme, path, query, fragment, port, credentials, wildcard or whitespace, one the
 * URL parser rejects, or one that is not a well-formed name, is dropped and reported by position and
 * length. A value that is not a string yields no hosts.
 */
export function parseHosts(raw: unknown): { hosts: string[]; rejected: RejectedEntry[] } {
  const hosts = new Set<string>();
  const rejected: RejectedEntry[] = [];
  if (typeof raw !== "string") return { hosts: [], rejected };
  raw.split(",").forEach((piece, index) => {
    const entry = piece.trim();
    if (!entry) return;
    let host: string | undefined;
    if (!/[/?#:@*\s\\%]/.test(entry)) {
      try {
        host = normalizeHost(new URL(`https://${entry}`).hostname);
      } catch {
        host = undefined;
      }
    }
    if (host && isWellFormedHost(host)) hosts.add(host);
    else rejected.push({ position: index + 1, length: entry.length });
  });
  return { hosts: [...hosts], rejected };
}

export interface PolicyEnv {
  ALLOWED_HOSTS?: unknown;
  ALLOW_ALL_HOSTS?: unknown;
}

/** Builds the policy. Rejected allowlist entries are reported through `warn`, never silently. */
export function parsePolicy(env: PolicyEnv, warn: (message: string) => void = console.warn): PolicyConfig {
  const { hosts, rejected } = parseHosts(env.ALLOWED_HOSTS);
  for (const { position, length } of rejected) {
    // Position and length only: an entry that was pasted wrong may hold a credential or a query string.
    warn(`ALLOWED_HOSTS: ignoring entry ${position} (${length} characters): entries must be bare public host names (no scheme, path, port, wildcard or IP address).`);
  }
  if (env.ALLOWED_HOSTS !== undefined && typeof env.ALLOWED_HOSTS !== "string") {
    warn("ALLOWED_HOSTS: not a string, so the allowlist is empty.");
  }
  return { hosts, allowAll: env.ALLOW_ALL_HOSTS === "true" };
}

/**
 * DAILY_CAP: unset or empty means the default; otherwise a plain decimal integer from 0 to
 * {@link MAX_DAILY_CAP} (a JSON number of that kind is accepted too). 0 refuses every call. Anything
 * else (hex, exponent, sign, fraction, spaces, out of range) throws rather than guessing.
 */
export function parseCap(raw: unknown): number {
  if (raw === undefined || raw === null || raw === "") return DEFAULT_DAILY_CAP;
  const text = typeof raw === "number" && Number.isSafeInteger(raw) ? String(raw) : raw;
  if (typeof text !== "string" || !/^(0|[1-9]\d{0,6})$/.test(text) || Number(text) > MAX_DAILY_CAP) {
    throw new SafeError(`DAILY_CAP must be a whole number from 0 to ${MAX_DAILY_CAP} (0 refuses every call).`);
  }
  return Number(text);
}

/** Scheme, host and path only: no credentials, port, query or fragment. For logs and error text. */
export function redactUrl(url: URL): string {
  return `${url.protocol}//${url.hostname}${url.pathname}`;
}

/**
 * Returns the URL, or throws a message naming the policy that refused it. Messages never echo the
 * raw input or any query string.
 */
export function checkUrl(raw: string, policy: PolicyConfig): URL {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new SafeError("Refused: not a valid URL.");
  }
  if (url.protocol !== "https:") {
    throw new SafeError("Refused: only https URLs are allowed.");
  }
  if (url.username || url.password) {
    throw new SafeError("Refused: URLs with credentials are not allowed.");
  }
  // The URL parser drops a port that is the scheme's default, so any port left is not 443.
  if (url.port) {
    throw new SafeError("Refused: only the default https port (443) is allowed.");
  }
  // The same normalization the allowlist entries get, so "example.com." and "www.example.com" match
  // an entry written either way.
  const host = normalizeHost(url.hostname);
  if (!isWellFormedHost(host)) {
    throw new SafeError("Refused: the host is not a well-formed public host name.");
  }
  if (policy.allowAll) return url;
  if (!policy.hosts.includes(host)) {
    const list = policy.hosts.length ? policy.hosts.join(", ") : "empty: no hosts are configured";
    throw new SafeError(`Refused: ${host} is not on the allowlist (${list}).`);
  }
  return url;
}

export type RequestDecision = { allow: true } | { allow: false; reason: string };

/** What the browser is about to send, reduced to what the policy looks at. */
export interface BrowserRequest {
  method: string;
  url: string;
  /** A navigation of the top-level page (the first load, a redirect hop, or a script-driven navigation). */
  isTopLevelNavigation: boolean;
}

/**
 * Decides one browser request during capture.
 * - Top-level navigations, redirect hops included, must pass {@link checkUrl}.
 * - Methods other than GET and HEAD are blocked everywhere.
 * - Other GET subresources (scripts, images, frames, fetches) load from any origin, so pages render.
 */
export function decideRequest(request: BrowserRequest, policy: PolicyConfig): RequestDecision {
  const method = request.method.toUpperCase();
  if (method !== "GET" && method !== "HEAD") {
    return { allow: false, reason: `${method} requests are blocked during capture.` };
  }
  if (request.isTopLevelNavigation) {
    try {
      checkUrl(request.url, policy);
    } catch (error) {
      return { allow: false, reason: (error as Error).message };
    }
  }
  return { allow: true };
}

/**
 * What the request hook saw refused. Only a refused top-level navigation (any page, any redirect
 * hop) makes a capture invalid; a blocked subresource is just a blocked subresource.
 */
export interface RefusalLog {
  /** Reasons for refused top-level navigations, in order. */
  navigations: string[];
}

export function newRefusalLog(): RefusalLog {
  return { navigations: [] };
}

/** Records a decision. Allowed requests and refused subresources leave the log alone. */
export function recordDecision(log: RefusalLog, request: BrowserRequest, decision: RequestDecision): void {
  if (!decision.allow && request.isTopLevelNavigation) log.navigations.push(decision.reason);
}

/**
 * Decides whether a finished load may be captured. Throws if any top-level navigation was refused,
 * even when the load itself then finished on an allowed page, and otherwise checks that the page
 * ended on an allowed URL and returns it. `urls` is every open page's URL (the first is the page
 * being captured); a popup that is anywhere but blank or an allowed URL also refuses the capture.
 */
export function settleLoad(log: RefusalLog, urls: readonly string[], policy: PolicyConfig): URL {
  if (log.navigations.length) throw new SafeError(`Refused: ${log.navigations[0]}`);
  const [pageUrl, ...popupUrls] = urls;
  const final = checkUrl(pageUrl ?? "", policy);
  for (const popup of popupUrls) {
    if (popup === "about:blank" || popup === "") continue;
    try {
      checkUrl(popup, policy);
    } catch {
      throw new SafeError("Refused: the page opened a window that left the allowlist.");
    }
  }
  return final;
}

export function checkViewport(v: string): BrowserViewport {
  if (Object.hasOwn(VIEWPORTS, v)) return v as BrowserViewport;
  throw new SafeError("Refused: viewport must be desktop, tablet or mobile.");
}

/** Calls are counted per UTC day. */
export function dayKey(now: Date): string {
  return `calls:${now.toISOString().slice(0, 10)}`;
}
