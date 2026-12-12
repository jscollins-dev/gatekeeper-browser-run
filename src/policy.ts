import type { BrowserViewport } from "./types.js";

/** Calls (reads included) per UTC day across the whole Gatekeeper, when DAILY_CAP is unset or invalid. */
export const DEFAULT_DAILY_CAP = 50;

export const VIEWPORTS: Record<BrowserViewport, { width: number; height: number }> = {
  desktop: { width: 1920, height: 1080 },
  tablet: { width: 820, height: 1180 },
  mobile: { width: 390, height: 844 },
};

/** Operator configuration, read from the Worker's vars. */
export interface PolicyConfig {
  /** Bare hosts, lowercase, without "www.". Empty refuses every URL unless allowAll is set. */
  hosts: readonly string[];
  /** Opt-in: accept any public https host. Risky; see the README. */
  allowAll: boolean;
}

/**
 * Parses ALLOWED_HOSTS (comma-separated). Entries are bare hostnames: a leading "www." is dropped,
 * and anything with a scheme, path, port, wildcard or credentials is ignored rather than guessed at.
 */
export function parseHosts(raw: string | undefined): string[] {
  const hosts = new Set<string>();
  for (const entry of (raw ?? "").split(",")) {
    const host = entry.trim().toLowerCase().replace(/\.$/, "");
    if (!host || /[/:@*\s]/.test(host)) continue;
    hosts.add(host.startsWith("www.") ? host.slice(4) : host);
  }
  return [...hosts];
}

/** Only the exact string "true" turns allow-all on. */
export function parsePolicy(env: { ALLOWED_HOSTS?: string; ALLOW_ALL_HOSTS?: string }): PolicyConfig {
  return { hosts: parseHosts(env.ALLOWED_HOSTS), allowAll: env.ALLOW_ALL_HOSTS === "true" };
}

/** A positive whole number, or the default. "0" is refused as invalid rather than meaning "no calls". */
export function parseCap(raw: string | undefined): number {
  const n = Number(raw);
  return Number.isInteger(n) && n > 0 ? n : DEFAULT_DAILY_CAP;
}

/** In allow-all mode, still refuse hosts that are not public names: IP literals and single-label names. */
function isPublicName(host: string): boolean {
  if (!host.includes(".")) return false;
  if (host.includes(":") || host.startsWith("[")) return false;
  if (/^[\d.]+$/.test(host)) return false;
  return true;
}

/** Returns the URL, or throws a message naming the policy that refused it. */
export function checkUrl(raw: string, policy: PolicyConfig): URL {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error(`Refused: "${raw}" is not a valid URL.`);
  }
  if (url.protocol !== "https:") {
    throw new Error("Refused: only https URLs are allowed.");
  }
  if (url.username || url.password) {
    throw new Error("Refused: URLs with credentials are not allowed.");
  }
  const host = url.hostname.toLowerCase().replace(/\.$/, "");
  const bare = host.startsWith("www.") ? host.slice(4) : host;
  if (policy.allowAll) {
    if (!isPublicName(host)) {
      throw new Error(`Refused: ${host} is not a public host name.`);
    }
    return url;
  }
  if (!policy.hosts.includes(bare)) {
    const list = policy.hosts.length ? policy.hosts.join(", ") : "empty: no hosts are configured";
    throw new Error(`Refused: ${host} is not on the allowlist (${list}).`);
  }
  return url;
}

export function checkViewport(v: string): BrowserViewport {
  if (Object.hasOwn(VIEWPORTS, v)) return v as BrowserViewport;
  throw new Error(`Refused: viewport must be desktop, tablet or mobile (got "${v}").`);
}

/** Calls are counted per UTC day. */
export function dayKey(now: Date): string {
  return `calls:${now.toISOString().slice(0, 10)}`;
}
