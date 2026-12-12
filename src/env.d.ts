declare namespace Cloudflare {
  interface GlobalProps {
    mainModule: typeof import("./index.js");
    durableNamespaces: "CustomGatekeeper";
  }
  interface Env {
    /** Browser Run binding (wrangler.jsonc "browser"). */
    BROWSER: Fetcher;
    /** Comma-separated bare hosts the agent may capture. Empty or unset refuses everything. */
    ALLOWED_HOSTS?: unknown;
    /** Calls per UTC day across the Gatekeeper. Whole number 0 to 1000000, per Gatekeeper instance; default 50; 0 refuses all. */
    DAILY_CAP?: unknown;
    /** Only the exact string "true" accepts any public https host. Risky; see the README. */
    ALLOW_ALL_HOSTS?: unknown;
  }
}

// Vite raw-text imports, used by the tests.
declare module "*?raw" {
  const text: string;
  export default text;
}
