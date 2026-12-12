# gatekeeper-browser-run

Read-only screenshots and page text, allowlisted by host.

A [Cloudflare OS](https://github.com/cloudflare/cloudflare-os) Gatekeeper that wraps Cloudflare Browser Run. An agent can ask it for a screenshot of a page or for the visible text of a page, on hosts the operator has listed, and nothing else.

Status: early. It was built for a one-person web business and tested against a real cloudflare-os-starter deployment. The API may change.

Credit: the Gatekeeper scaffolding (the RPC classes, validators, vendor and account wiring, and the icon) is adapted from the example `packages/custom-gatekeeper` in [cloudflare-os-starter](https://github.com/cloudflare/cloudflare-os-starter), which is Apache-2.0 like this repository. The browser, policy and tests are new.

## What it gives an agent

```ts
screenshot(url: string, viewport: "desktop" | "tablet" | "mobile"): Promise<ImageResult>
renderText(url: string): Promise<RenderedText>
```

- `screenshot` returns a PNG of the viewport area. Viewports are desktop 1920x1080, tablet 820x1180 and mobile 390x844.
- `renderText` returns the page title and the visible text after the page's scripts have run (capped at 100,000 characters).
- Both results carry `url` (what was asked for) and `finalUrl` (where the page ended up). `finalUrl` has been checked against the allowlist.
- Only `https` URLs on the default port are accepted. URLs with a username or password are refused.
- Each call is recorded as an observation in the Cloudflare OS approval queue before the browser runs.

The agent has no click, type, form submit or login operation.

## What "read-only" means here, and what it does not

The agent can only ask for a capture. It cannot drive the browser. But the page it asks for is a real page in a real browser, so:

- The page's own JavaScript runs during capture.
- That JavaScript, and the page's HTML, can load GET subresources (scripts, images, stylesheets, frames, fetches) from any origin, not only allowlisted hosts. This is needed for pages to render. Those requests can reach their servers and show up in their logs, and a GET can have side effects on a badly built site.
- Requests that are not GET or HEAD (POST, PUT, PATCH, DELETE) are blocked in the browser, for every origin. This covers form posts and script `fetch` writes.
- Top-level navigation, including every redirect hop and any navigation the page's script starts, must stay on the allowlist. A redirect to another host is aborted and the call fails with a refusal. The final URL is checked again after the load.
- Cookies and state the page sets live only for that one browser session, which is closed after the call.

So read-only means the agent cannot make the browser write, and the Worker never sends a non-GET request on the agent's behalf. It does not mean the page is inert, or that no request leaves the browser except to allowlisted hosts.

## Why it is narrow

Browser Run supports full browser control: sessions, Playwright, Puppeteer and the Chrome DevTools Protocol. This Gatekeeper deliberately exposes only capture actions. An agent that uses it cannot click a button, submit a form or sign in to anything, because those operations are not in the API the agent sees. The Worker is the only thing that talks to the browser.

## Install into a cloudflare-os-starter deployment

The [starter](https://github.com/cloudflare/cloudflare-os-starter) wires one deployment-owned Gatekeeper, `packages/custom-gatekeeper`, as the `GATEKEEPER_CUSTOM` service binding. To use this one:

1. Replace the contents of `packages/custom-gatekeeper/src` and its `__tests__` with this repository's `src` and `__tests__`.
2. Add `@cloudflare/puppeteer` to that package's dependencies.
3. Add the Browser Run binding to its `wrangler.jsonc` (`"browser": { "binding": "BROWSER" }`).
4. Run the starter's checks (`pnpm lint`, `pnpm test`, `pnpm cf-os check`), then deploy with `cf-os deploy`.
5. Set the configuration as Worker secrets (next section).
6. Enable the custom integration in the Workshop admin.

This repository's own `tsconfig.json`, `package.json`, `scripts` and `vendor/cloudflare-os` submodule exist so the code type-checks and tests on its own. They are not part of what you copy.

### Setting the configuration in the starter

Variables you put in `wrangler.jsonc` do not reach the deployed Worker. This was checked against the starter's generator (`packages/cf-os/src/core/deployment.ts`): `cf-os deploy` writes a fresh `wrangler.prod.jsonc` for each Worker and, for the custom Gatekeeper, sets `vars` to exactly `CUSTOM_NAME` and `CUSTOM_MESSAGE` from `deployment.jsonc`. There is no setting in `deployment.jsonc` for extra variables. Plain variables set in the dashboard are replaced by the next deploy, because it does not pass `--keep-vars`.

What does work: Worker secrets. The starter's deploy code states that `wrangler deploy` keeps the secrets of the Worker it uploads and that nothing in `cf-os deploy` sets or deletes a secret on this Worker. The Worker reads a secret as `env.NAME`, the same as a variable. Set each value once, with the name of your custom Gatekeeper Worker (`customGatekeeper` under `workers` in `deployment.jsonc`):

```sh
pnpm exec wrangler secret put ALLOWED_HOSTS --name <your-custom-gatekeeper-worker>
pnpm exec wrangler secret put DAILY_CAP --name <your-custom-gatekeeper-worker>
```

Not verified end to end: the secret route is from reading the starter's code and Cloudflare's documented behavior, not from a fresh deployment test. Until the values are set, the allowlist is empty and every call is refused, which is the safe failure. The fallback that needs no secrets is to put your hosts and cap in code as defaults in `src/policy.ts` and redeploy.

## Configuration

Read from the Worker's environment (variables, or secrets in the starter, see above). None of them is sensitive.

| Name | Default | Meaning |
| --- | --- | --- |
| `ALLOWED_HOSTS` | empty | Comma-separated bare hostnames, for example `example.com,example.org`. Entries are normalized like request hosts: lowercased, internationalized names converted to punycode, a leading `www.` and a trailing dot dropped. Entries with a scheme, path, query, fragment, port, credentials, wildcard or whitespace, and IP addresses, are ignored, and each one is named in the Worker log. A value that is not a string gives an empty list. Empty refuses every URL. |
| `DAILY_CAP` | `50` | Calls per UTC day, counted per Gatekeeper instance (see the security model). A plain decimal whole number from 0 to 1,000,000. `0` refuses every call. Anything else (hex, exponent, sign, fraction, spaces, too large) makes the session fail to start with an error naming `DAILY_CAP`, rather than falling back to a guess. |
| `ALLOW_ALL_HOSTS` | unset | The exact string `true` accepts any public https host and ignores `ALLOWED_HOSTS`. Risky, see below. |

Example `wrangler.jsonc` fragment for a standalone deployment of this Worker, with placeholder values:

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

With it on, an agent can have your Worker load any public page it names, including pages an attacker controls, and the text of those pages goes back into the agent's context. That is a prompt injection path. Even in this mode the Gatekeeper still requires https on the default port, refuses credentials in the URL, refuses IP literals and single-label host names, and blocks non-GET requests. Leave it off unless you have thought that through.

## Security model

- The allowlist is enforced in the Worker, on every call, before the browser starts, and again on every top-level navigation inside the browser. The agent cannot change it.
- An empty or missing allowlist refuses everything. There is no implicit allow-all.
- Matching is on the exact host name after the normalization above. `evil.example.com` and `example.com.evil.test` do not match `example.com`.
- `www.` aliasing: a listed `example.com` also allows `www.example.com`, and a listed `www.example.com` also allows `example.com`. The two names are treated as one host even though a site may serve different content on each. List only hosts where that is acceptable.
- Only the default https port is allowed. A URL with another port is refused, listed host or not.
- DNS is not checked. The Worker allows by name and does not resolve it. A listed name that someone points at a different server is still allowed. Browser Run fetches from Cloudflare's network, not from yours.
- The daily cap is counted in the Durable Object storage of one Gatekeeper instance. In Cloudflare OS each workspace gets its own instance, so the cap is per workspace per UTC day, not across the deployment. With several workspaces, the deployment-wide ceiling is the cap times the number of workspaces. Moving the count to shared storage was not done.
- A call is counted after it is authorized and before the browser starts. A call the allowlist refuses, or that is not approved, is not counted. A call that fails inside the browser (a timeout, a blocked redirect) is counted, because it used a browser session. Calls that arrive together are re-checked when counted, so they cannot pass the cap together, though a call can be refused at the cap after it was authorized.
- Every call records an observation in the Cloudflare OS approval queue before the browser runs. The record and the Gatekeeper's error messages contain scheme, host and path only: no query string, fragment, credentials or port, and never the raw text of an invalid input. The observation is written before the page loads, so it carries the requested URL, not the final one. The final URL is returned to the agent in `finalUrl`.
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

`vendor/cloudflare-os` is a submodule used only for the Gatekeeper type declarations. The scripts use Node only, so they run the same on macOS, Linux and Windows.

## Roadmap

Planned, in rough order:

- PDF capture.
- Accessibility-tree capture.
- Full-page screenshots.

Later, and only as a separate deliberate decision: opt-in interactive browser use (click, type, navigate) behind per-action approval and the same allowlist. It would never be on by default.

## License

Apache-2.0. See `LICENSE`.
