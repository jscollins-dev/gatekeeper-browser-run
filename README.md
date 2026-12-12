# gatekeeper-browser-run

Read-only screenshots and page text, allowlisted by host.

A [Cloudflare OS](https://github.com/cloudflare/cloudflare-os) Gatekeeper that wraps Cloudflare Browser Run. An agent can ask it for a screenshot of a page or for the visible text of a page, on hosts the operator has listed, and nothing else.

Status: early. It was built for a one-person web business and tested against a real cloudflare-os-starter deployment. The API may change.

## What it gives an agent

```ts
screenshot(url: string, viewport: "desktop" | "tablet" | "mobile"): Promise<ImageResult>
renderText(url: string): Promise<RenderedText>
```

- `screenshot` returns a PNG of the viewport area. Viewports are desktop 1920x1080, tablet 820x1180 and mobile 390x844.
- `renderText` returns the page title and the visible text after JavaScript has run (capped at 100,000 characters).
- Only `https` URLs are accepted. URLs with a username or password are refused.
- Each call is logged as an observation in the Cloudflare OS approval queue before the browser runs.

There is no click, type, form submit, login or script execution in v1.

## Why it is narrow

Browser Run supports full browser control: sessions, Playwright, Puppeteer and the Chrome DevTools Protocol. This Gatekeeper deliberately exposes only capture actions. An agent that uses it cannot click a button, submit a form or sign in to anything, because those operations are not in the API the agent sees. The Worker is the only thing that talks to the browser.

## Install into a cloudflare-os-starter deployment

The [starter](https://github.com/cloudflare/cloudflare-os-starter) wires one deployment-owned Gatekeeper, `packages/custom-gatekeeper`, as the `GATEKEEPER_CUSTOM` service binding. To use this one:

1. Replace the contents of `packages/custom-gatekeeper/src` and its `__tests__` with this repository's `src` and `__tests__`.
2. Add `@cloudflare/puppeteer` to that package's dependencies.
3. Add the Browser Run binding to its `wrangler.jsonc` (`"browser": { "binding": "BROWSER" }`) and set the variables in the table below.
4. Run the starter's checks (`pnpm lint`, `pnpm test`, `pnpm cf-os check`), then deploy with `cf-os deploy`.
5. Enable the custom integration in the Workshop admin.

This repository's own `tsconfig.json`, `package.json` and `vendor/cloudflare-os` submodule exist so the code type-checks and tests on its own. They are not part of what you copy.

Check one thing after your first deploy: whether your `ALLOWED_HOSTS` and `DAILY_CAP` values are still set on the deployed Worker. The starter generates its own Worker config at deploy time and may not carry variables you added to `wrangler.jsonc`. If they are missing, the allowlist is empty and every call is refused, which is the safe failure, but nothing will work until you set them where your deploy reads them. This has not been verified here.

## Configuration

Set these as Worker variables. None of them is a secret.

| Variable | Default | Meaning |
| --- | --- | --- |
| `ALLOWED_HOSTS` | empty | Comma-separated bare hostnames, for example `example.com,example.org`. A leading `www.` on a request is accepted for any listed host. No other subdomains, no wildcards, no ports or paths. Entries that are not bare hostnames are ignored. Empty refuses every URL. |
| `DAILY_CAP` | `50` | Calls per UTC day across the whole Gatekeeper, reads included. Must be a positive whole number; anything else falls back to 50. The count resets at 00:00 UTC. |
| `ALLOW_ALL_HOSTS` | unset | The exact string `true` accepts any public https host and ignores `ALLOWED_HOSTS`. Risky, see below. |

Example `wrangler.jsonc` fragment, with placeholder values:

```jsonc
{
  "name": "gatekeeper-browser-run",
  "browser": { "binding": "BROWSER" },
  "vars": {
    "ALLOWED_HOSTS": "example.com,example.org",
    "DAILY_CAP": "50"
  }
}
```

### About `ALLOW_ALL_HOSTS`

With it on, an agent can have your Worker load any public page it names, including pages an attacker controls, and the text of those pages goes back into the agent's context. That is a prompt injection path. Even in this mode the Gatekeeper still requires https, refuses credentials in the URL, and refuses IP literals and single-label host names. It does not resolve DNS, so a public name that points at a private address is not caught here; Browser Run runs on Cloudflare's network, not yours. Leave it off unless you have thought that through.

## Security model

- The allowlist is enforced in the Worker, on every call, before the browser is started. The agent cannot change it.
- An empty or missing allowlist refuses everything. There is no implicit allow-all.
- Matching is on the exact host name after lowercasing and dropping one trailing dot and a leading `www.`. `evil.example.com` and `example.com.evil.test` do not match `example.com`.
- The daily cap is counted in Durable Object storage and checked before each call. A refused call is not counted.
- Every call asks the Cloudflare OS approval queue to record an observation naming the host and the action.
- There is no credential. Browser Run is a Worker binding, so there is no API token for the agent to see or leak.
- The observer check allows every observer, because the pages are public and the same for everyone. Do not point this at pages whose content differs per viewer.
- Page text is untrusted input. A page can contain instructions aimed at the agent. The allowlist limits which pages those can come from; it does not clean them.

## Develop

```sh
git clone --recurse-submodules https://github.com/jscollins-dev/gatekeeper-browser-run
cd gatekeeper-browser-run
pnpm install
pnpm run types:check
pnpm test
pnpm run deploy:dry-run
```

`vendor/cloudflare-os` is a submodule used only for the Gatekeeper type declarations.

## Roadmap

Planned, in rough order:

- PDF capture.
- Accessibility-tree capture.
- Full-page screenshots.

Later, and only as a separate deliberate decision: opt-in interactive browser use (click, type, navigate) behind per-action approval and the same allowlist. It would never be on by default.

## License

Apache-2.0. See `LICENSE`.
