# gatekeeper-browser-run

[Cloudflare OS](https://github.com/cloudflare/cloudflare-os) is a browser workspace where an AI agent works with tools you give it. A Gatekeeper is a small Cloudflare Worker that holds access to one outside service and exposes only a few narrow actions to the agent. This Gatekeeper wraps Cloudflare Browser Run and lets the agent screenshot or read pages on sites you have listed, and nothing else.

## Example

You ask the agent: "screenshot my site at phone width". It calls this Gatekeeper, which returns the screenshot as PNG bytes; the agent then puts them into a Gadget viewer that you open to see the image. Showing the image inline in the chat needs a newer cloudflare-os (see "Seeing screenshots").

- If you ask for a site that is not on your list, the call is refused.
- If a listed page redirects to a site that is not on your list, the redirect is refused and no screenshot is returned.
- The agent cannot click, type, submit a form or log in. Those operations do not exist in what it can call.

## Who it is for

People running Cloudflare OS who want their agent to check their own sites visually, without handing the agent a full browser.

## Status

Early. It was built for a one-person web business, and the policy code is unit tested. The API may change.

Verified live, on one cloudflare-os-starter deployment, on 2026-12-12:

- A desktop screenshot of an allowlisted page worked, and `finalUrl` was correct.
- A request for `example.com`, which was not on the list, was refused.
- `renderText` on an allowlisted site worked.
- An allowlisted path that answers with a 302 redirect to `example.com` was refused at the redirect hop, and no screenshot was produced.
- `ALLOWED_HOSTS` and `DAILY_CAP`, set as Worker secrets, survived a `cf-os deploy` and were used (see "Setting the configuration in the starter").

Screenshot display, on the pinned starter after redeploying with the earlier instructions: the agent tried the save step they described, could not make it work, and fell back to building a "Screenshot viewer" Gadget that holds the PNG. The inline-in-chat flow on a newer cloudflare-os has not been tested. Also not verified: popups and `window.open`, the daily cap actually refusing a call, `ALLOW_ALL_HOSTS`, macOS, and any starter other than that one.

Known limits, described in detail below: a popup's first request can be made before its interception is attached; WebSockets, service workers and CORS preflight requests are outside interception; DNS resolution is not checked; the daily cap is per Gatekeeper instance.

## Credit

The Gatekeeper scaffolding (the RPC classes, validators, vendor and account wiring, and the icon) is adapted from the example `packages/custom-gatekeeper` in [cloudflare-os-starter](https://github.com/cloudflare/cloudflare-os-starter), which is Apache-2.0 like this repository. The browser, policy and tests are new.

## What it gives an agent

```ts
screenshot(url: string, viewport: "desktop" | "tablet" | "mobile"): Promise<ImageResult>
renderText(url: string): Promise<RenderedText>
```

- `screenshot` returns the raw PNG bytes of the viewport area in `data`. They are not displayed on their own (see "Seeing screenshots"). Viewports are desktop 1920x1080, tablet 820x1180 and mobile 390x844.
- `renderText` returns the page title and the visible text after the page's scripts have run (capped at 100,000 characters).
- Both results carry `url` (what was asked for) and `finalUrl` (where the page was when the capture finished, sampled after the capture). `finalUrl` has been checked against the allowlist.
- Only `https` URLs on the default port are accepted. URLs with a username or password are refused.
- Each call is recorded as an observation in the Cloudflare OS approval queue before the browser runs.

The agent has no click, type, form submit or login operation.

## Seeing screenshots

The chat does not display image bytes by itself, and `executeCode` output is text only. How the user sees the image depends on the cloudflare-os version.

**Versions like the starter's pinned bda4de8 (2026-11-18).** The chat cannot render `worktree://` or `data:` images there, and `createWorktree` needs an existing commit. The way to see a screenshot is a Gadget (or other view): the agent puts the PNG into it, and you open it there. Gadget and inline-view frames allow `img-src data:`. In a live test the agent built a "Screenshot viewer" Gadget this way and replied with text pointing to it.

**Newer cloudflare-os, with `worktree://` image rendering in chat and `createWorktree` able to make an empty worktree (present in 4ba0950, 2026-12-12).** The agent writes the bytes to a worktree with `writeBytes` and replies with `![alt](worktree://<ITS_BINDING>/file.png)`. `<ITS_BINDING>` is a placeholder: the agent uses the real binding name of a worktree it has. This flow has not been tested here.

Do not log the bytes or put base64 in the reply. These notes are also in the type comments the agent sees.

## What "read-only" means here, and what it does not

The agent can only ask for a capture. It cannot drive the browser. But the page it asks for is a real page in a real browser, so:

- The page's own JavaScript runs during capture.
- That JavaScript, and the page's HTML, can load GET subresources (scripts, images, stylesheets, frames, fetches) from any origin, not only allowlisted hosts. This is needed for pages to render. Subresources are not held to the allowlist, the https rule or the port rule: they may be plain http or on any port. Those requests can reach their servers and show up in their logs, and a GET can have side effects on a badly built site.
- The Worker applies a request policy with Puppeteer request interception. It is attached to the page it opens and to every other page the browser creates during the call (popups, `window.open`). For each request the browser reports on those pages, it blocks any method other than GET or HEAD, whichever origin it goes to. This covers form posts and script `fetch` or `sendBeacon` writes.
- That is the whole scope of the method restriction. It is per page and per request the browser reports to interception. It does not cover traffic interception does not see, such as WebSocket connections, requests made by service workers, or CORS preflight (`OPTIONS`) requests the browser sends by itself. A popup's interception is attached just after the popup is created, so a request it makes in that moment may not be covered.
- Top-level navigation on every guarded page, including every redirect hop and any navigation the page's script starts, must stay on the allowlist. A refused navigation aborts that request, and the capture is refused even if the original page finished loading. After the load, and again after the capture, the Worker also checks the URL of the page and of any popup. A popup that is anywhere other than blank or an allowed URL voids the capture.
- Cookies and state the page sets live only for that one browser session, which is closed after the call.

So read-only means the agent cannot drive the browser and the Worker blocks the writes it can see. It does not mean the page is inert, that every write path is covered, or that no request leaves the browser except to allowlisted hosts.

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

What does work: Worker secrets. The starter's deploy code states that `wrangler deploy` keeps the secrets of the Worker it uploads and that nothing in `cf-os deploy` sets or deletes a secret on this Worker. The Worker reads a secret as `env.NAME`, the same as a variable. Set each value once, with the name of your custom Gatekeeper Worker (`customGatekeeper` under `workers` in `deployment.jsonc`). `ALLOW_ALL_HOSTS` is only needed if you accept its risk (see below); leave it unset otherwise:

```sh
pnpm exec wrangler secret put ALLOWED_HOSTS --name <your-custom-gatekeeper-worker>
pnpm exec wrangler secret put DAILY_CAP --name <your-custom-gatekeeper-worker>
pnpm exec wrangler secret put ALLOW_ALL_HOSTS --name <your-custom-gatekeeper-worker>   # optional, risky
```

This workflow worked on one deployment: the two secrets were set in the dashboard, survived a `cf-os deploy`, and the Gatekeeper used them. It was not tried with `ALLOW_ALL_HOSTS`, and not through `wrangler secret put` (the token used there lacked permission to write secrets, so the dashboard was used instead). To check it on yours:

1. After `cf-os deploy`, run `pnpm exec wrangler secret list --name <worker>` and confirm the names you set are listed.
2. Run `cf-os deploy` again and list the secrets again. They should still be there.
3. Ask an agent for a screenshot of a host on your list: it should work. Ask for a host that is not on your list: it should be refused with a message naming the allowlist.
4. To check `DAILY_CAP`, set it to `1`, take one capture, and confirm the second is refused as over the cap. Set it back afterward.

Until the values are set, the allowlist is empty and every call is refused, which is the safe failure. The fallback that needs no secrets is to put your hosts and cap in code as defaults in `src/policy.ts` and redeploy.

## Configuration

Read from the Worker's environment (variables, or secrets in the starter, see above). None of them is sensitive.

| Name | Default | Meaning |
| --- | --- | --- |
| `ALLOWED_HOSTS` | empty | Comma-separated bare hostnames, for example `example.com,example.org`. Entries are normalized like request hosts: lowercased, internationalized names converted to punycode, one trailing dot and a leading `www.` dropped (the `www.` only when a dotted name is left, so `www.com` stays `www.com`). Entries with a scheme, path, query, fragment, port, credentials, wildcard or whitespace, IP addresses, and malformed DNS names (empty or over-long labels, characters other than letters, digits and hyphens, a leading or trailing hyphen, fewer than two labels) are ignored. Each is reported in the Worker log by position and length only, never its text. A value that is not a string gives an empty list. Empty refuses every URL. |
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

With it on, an agent can have your Worker load any public page it names, including pages an attacker controls, and the text of those pages goes back into the agent's context. That is a prompt injection path. Even in this mode the Gatekeeper still requires https on the default port for the page itself, refuses credentials in the URL, refuses IP literals, single-label and malformed host names, checks every top-level navigation, and applies the same request policy. Leave it off unless you have thought that through.

## Security model

- The allowlist is enforced in the Worker, on every call, before the browser starts, and again on every top-level navigation inside the browser. The agent cannot change it.
- An empty or missing allowlist refuses everything. There is no implicit allow-all.
- Matching is on the exact host name after the normalization above. `evil.example.com` and `example.com.evil.test` do not match `example.com`.
- `www.` aliasing: a listed `example.com` also allows `www.example.com`, and a listed `www.example.com` also allows `example.com`. The two names are treated as one host even though a site may serve different content on each. List only hosts where that is acceptable.
- Only the default https port is allowed for the page you ask for and for top-level navigations. A URL with another port is refused, listed host or not. Subresources are not held to this: a page's scripts, images and frames can load over http or from any port.
- DNS is not checked. The Worker allows by name and does not resolve it. A listed name that someone points at a different server is still allowed, and so is a listed name that resolves to a private address, as far as this code can tell: it relies on Browser Run running on Cloudflare's network rather than yours, which it does not test.
- The daily cap is counted in the Durable Object storage of one Gatekeeper instance. In Cloudflare OS each workspace gets its own instance, so the cap is per workspace per UTC day, not across the deployment. With several workspaces, the deployment-wide ceiling is the cap times the number of workspaces. Moving the count to shared storage was not done.
- A call is counted after it is authorized and before the browser starts. A call the allowlist refuses, or that is not approved, is not counted. A call that fails inside the browser (a timeout, a blocked redirect) is counted, because it used a browser session. Calls that arrive together are re-checked when counted, so they cannot pass the cap together, though a call can be refused at the cap after it was authorized.
- Every call records an observation in the Cloudflare OS approval queue before the browser runs. The record, the Gatekeeper's error messages and its logs contain scheme, host and path only: no query string, fragment, credentials or port, never the raw text of an invalid input, and never the text of a rejected allowlist entry. Every error that leaves the Gatekeeper is either one of its own messages or a generic "Capture failed for <host and path> (<error class>)": what Puppeteer or the browser threw, including cleanup errors, is reduced to its class name, because its message can hold the full URL. The `url` and `finalUrl` fields in a result are the exception: they go to the agent that asked, as it wrote or as the page ended up, query string included. They are not logged. The observation is written before the page loads, so it carries the requested URL, not the final one. The final URL is returned to the agent in `finalUrl`.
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
