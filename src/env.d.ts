declare namespace Cloudflare {
  interface GlobalProps {
    mainModule: typeof import("./index.js");
    durableNamespaces: "CustomGatekeeper";
  }
  interface Env {
    /** Browser Run binding (wrangler.jsonc "browser"). */
    BROWSER: Fetcher;
    /** Comma-separated bare hosts the agent may capture. Empty or unset refuses everything. */
    ALLOWED_HOSTS?: string;
    /** Calls per UTC day across the Gatekeeper. Positive integer; default 50. */
    DAILY_CAP?: string;
    /** Only the exact string "true" accepts any public https host. Risky; see the README. */
    ALLOW_ALL_HOSTS?: string;
  }
}
