import type { BrowserViewport } from "./types.js";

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

/** Lowercases, drops one trailing dot and a leading "www.". The one rule for config entries and request hosts. */
function normalizeHost(hostname: string): string {
  const host = hostname.toLowerCase().replace(/\.$/, "");
  return host.startsWith("www.") ? host.slice(4) : host;
}

/**
 * Parses ALLOWED_HOSTS (comma-separated bare hostnames) with the rules requests are held to:
 * the URL parser's punycode and case handling, then {@link normalizeHost}. An entry with a scheme,
 * path, query, fragment, port, credentials, wildcard or whitespace, or one the URL parser rejects,
 * is dropped and named in `rejected`. A value that is not a string yields no hosts.
 */
export function parseHosts(raw: unknown): { hosts: string[]; rejected: string[] } {
  const hosts = new Set<string>();
  const rejected: string[] = [];
  if (typeof raw !== "string") return { hosts: [], rejected };
  for (const piece of raw.split(",")) {
    const entry = piece.trim();
    if (!entry) continue;
    let host: string | undefined;
    if (!/[/?#:@*\s\\%]/.test(entry)) {
      try {
        host = normalizeHost(new URL(`https://${entry}`).hostname);
      } catch {
        host = undefined;
      }
    }
    if (host && host.includes(".") && !/^[\d.]+$/.test(host)) hosts.add(host);
    else rejected.push(entry);
  }
  return { hosts: [...hosts], rejected };
}

export interface PolicyEnv {
  ALLOWED_HOSTS?: unknown;
  ALLOW_ALL_HOSTS?: unknown;
}

/** Builds the policy. Rejected allowlist entries are reported through `warn`, never silently. */
export function parsePolicy(env: PolicyEnv, warn: (message: string) => void = console.warn): PolicyConfig {
  const { hosts, rejected } = parseHosts(env.ALLOWED_HOSTS);
  for (const entry of rejected) {
    warn(`ALLOWED_HOSTS: ignoring "${entry}": entries must be bare public host names (no scheme, path, port, wildcard or IP address).`);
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
    throw new Error(`DAILY_CAP must be a whole number from 0 to ${MAX_DAILY_CAP} (0 refuses every call).`);
  }
  return Number(text);
}

/** In allow-all mode, still refuse hosts that are not public names: IP literals and single-label names. */
function isPublicName(host: string): boolean {
  if (!host.includes(".")) return false;
  if (host.includes(":") || host.startsWith("[")) return false;
  if (/^[\d.]+$/.test(host)) return false;
  return true;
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
    throw new Error("Refused: not a valid URL.");
  }
  if (url.protocol !== "https:") {
    throw new Error("Refused: only https URLs are allowed.");
  }
  if (url.username || url.password) {
    throw new Error("Refused: URLs with credentials are not allowed.");
  }
  // The URL parser drops a port that is the scheme's default, so any port left is not 443.
  if (url.port) {
    throw new Error("Refused: only the default https port (443) is allowed.");
  }
  const host = url.hostname.toLowerCase().replace(/\.$/, "");
  if (policy.allowAll) {
    if (!isPublicName(host)) {
      throw new Error(`Refused: ${host} is not a public host name.`);
    }
    return url;
  }
  if (!policy.hosts.includes(normalizeHost(host))) {
    const list = policy.hosts.length ? policy.hosts.join(", ") : "empty: no hosts are configured";
    throw new Error(`Refused: ${host} is not on the allowlist (${list}).`);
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

export function checkViewport(v: string): BrowserViewport {
  if (Object.hasOwn(VIEWPORTS, v)) return v as BrowserViewport;
  throw new Error("Refused: viewport must be desktop, tablet or mobile.");
}

/** Calls are counted per UTC day. */
export function dayKey(now: Date): string {
  return `calls:${now.toISOString().slice(0, 10)}`;
}
