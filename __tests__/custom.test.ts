import { describe, expect, it } from "vitest";
import { toPngBytes } from "../src/browser.js";
import TYPES_CODE from "../src/types-code.js";
import typesDts from "../src/types.d.ts?raw";
import { describeCustomAccount, describeCustomVendor } from "../src/custom.js";
import {
  checkUrl,
  checkViewport,
  dayKey,
  decideRequest,
  isWellFormedHost,
  newRefusalLog,
  parseCap,
  parseHosts,
  parsePolicy,
  recordDecision,
  redactUrl,
  SafeError,
  settleLoad,
} from "../src/policy.js";

const quiet = () => {};
const policy = parsePolicy({ ALLOWED_HOSTS: "example.com, Example.org ,www.shop.example.com" }, quiet);

describe("browser gatekeeper", () => {
  it("describes an auto-provisioned singleton", () => {
    expect(describeCustomVendor()).toMatchObject({ autoProvisionsAccount: true, providesAuth: false });
    expect(describeCustomAccount().singleton).toEqual({ tsType: "BrowserSession" });
  });

  it("validates viewports and keys the cap per UTC day", () => {
    expect(checkViewport("mobile")).toBe("mobile");
    expect(() => checkViewport("watch")).toThrow(/Refused/);
    expect(() => checkViewport("toString")).toThrow(/Refused/);
    expect(dayKey(new Date("2026-12-12T23:59:59Z"))).toBe("calls:2026-12-12");
  });
});

describe("url policy", () => {
  it("allows only exact allowlisted https hosts, with a www variant", () => {
    for (const ok of [
      "https://example.com/",
      "https://www.example.com/a?b=1",
      "https://EXAMPLE.org",
      "https://shop.example.com/x",
      "https://example.com./",
      "https://example.com:443/",
    ]) {
      expect(checkUrl(ok, policy).href, ok).toBeTruthy();
    }
    for (const bad of [
      "https://example.net",
      "http://example.com",
      "https://evil.example.com",
      "https://example.com.evil.test",
      "https://example.com@evil.test",
      "https://user:pw@example.org",
      "ftp://example.com",
      "not a url",
    ]) {
      expect(() => checkUrl(bad, policy), bad).toThrow(/Refused/);
    }
  });

  it("refuses non-default ports", () => {
    for (const bad of ["https://example.com:8443/", "https://example.com:80/", "https://example.com:444"]) {
      expect(() => checkUrl(bad, policy), bad).toThrow(/default https port/);
    }
  });

  it("refuses everything when the allowlist is empty", () => {
    for (const raw of [undefined, "", " , ,", 5, ["example.com"], null]) {
      const empty = parsePolicy({ ALLOWED_HOSTS: raw }, quiet);
      expect(() => checkUrl("https://example.com", empty), String(raw)).toThrow(/no hosts are configured/);
    }
  });

  it("accepts any public host only on the exact opt-in", () => {
    expect(parsePolicy({ ALLOW_ALL_HOSTS: "yes" }, quiet).allowAll).toBe(false);
    expect(parsePolicy({ ALLOW_ALL_HOSTS: "TRUE" }, quiet).allowAll).toBe(false);
    expect(parsePolicy({ ALLOW_ALL_HOSTS: true }, quiet).allowAll).toBe(false);
    const open = parsePolicy({ ALLOW_ALL_HOSTS: "true" }, quiet);
    expect(checkUrl("https://example.net/page", open).hostname).toBe("example.net");
    for (const bad of [
      "http://example.net",
      "https://u:p@example.net",
      "https://example.net:8443",
      "https://localhost",
      "https://10.0.0.1",
      "https://[::1]/",
      "https://intranet",
    ]) {
      expect(() => checkUrl(bad, open), bad).toThrow(/Refused/);
    }
  });
});

describe("allowlist config", () => {
  it("normalizes entries with the rules requests get", () => {
    expect(parseHosts("WWW.Example.COM., example.org").hosts).toEqual(["example.com", "example.org"]);
    expect(parseHosts("bücher.example").hosts).toEqual(["xn--bcher-kva.example"]);
    expect(checkUrl("https://bücher.example/", parsePolicy({ ALLOWED_HOSTS: "bücher.example" }, quiet)).hostname).toBe(
      "xn--bcher-kva.example",
    );
  });

  it("rejects non-hostname entries and reports each one", () => {
    const raw = "https://a.example,b.example/path,c.example:8443,*.d.example,e.example?x=1,f.example#h,u@g.example,10.0.0.1,localhost,good.example";
    const { hosts, rejected } = parseHosts(raw);
    expect(hosts).toEqual(["good.example"]);
    expect(rejected).toHaveLength(9);
    const warnings: string[] = [];
    parsePolicy({ ALLOWED_HOSTS: raw }, (m) => warnings.push(m));
    expect(warnings).toHaveLength(9);
    expect(warnings[0]).toMatch(/entry 1 \(\d+ characters\)/);
  });

  it("never logs a rejected entry's text", () => {
    const warnings: string[] = [];
    parsePolicy({ ALLOWED_HOSTS: "https://user:SECRET@example.com/?token=SECRET,ok.example" }, (m) => warnings.push(m));
    expect(warnings).toHaveLength(1);
    expect(warnings.join("\n")).not.toMatch(/SECRET|example|token|user/);
  });

  it("rejects malformed DNS labels", () => {
    for (const bad of ["a..example", "-a.example", "a-.example", "a_b.example", "x".repeat(64) + ".example", "example..", ".example.com", "example.123", "a b.example"]) {
      expect(parseHosts(bad).hosts, bad).toEqual([]);
    }
    expect(isWellFormedHost("a-b.example")).toBe(true);
    expect(isWellFormedHost("xn--bcher-kva.example")).toBe(true);
    expect(isWellFormedHost("x".repeat(63) + ".example")).toBe(true);
  });

  it("treats trailing dots and www the same in config and requests", () => {
    const p = parsePolicy({ ALLOWED_HOSTS: "example.com., www.other.example" }, quiet);
    expect(p.hosts).toEqual(["example.com", "other.example"]);
    for (const ok of ["https://example.com/", "https://example.com./", "https://www.example.com./", "https://other.example./", "https://www.other.example/"]) {
      expect(checkUrl(ok, p).href, ok).toBeTruthy();
    }
    // "www." is only an alias prefix when a dotted name is left: www.com is a host of its own.
    const www = parsePolicy({ ALLOWED_HOSTS: "www.com" }, quiet);
    expect(www.hosts).toEqual(["www.com"]);
    expect(checkUrl("https://www.com/", www).hostname).toBe("www.com");
    expect(() => checkUrl("https://com/", www)).toThrow(/Refused/);
    expect(() => checkUrl("https://example.com../", p)).toThrow(/Refused/);
  });

  it("fails safe on a non-string value", () => {
    const warnings: string[] = [];
    expect(parsePolicy({ ALLOWED_HOSTS: 42 }, (m) => warnings.push(m)).hosts).toEqual([]);
    expect(warnings).toHaveLength(1);
  });
});

describe("daily cap parsing", () => {
  it("accepts plain decimal integers, 0 included, and defaults when unset", () => {
    expect(parseCap("5")).toBe(5);
    expect(parseCap("0")).toBe(0);
    expect(parseCap("1000000")).toBe(1_000_000);
    expect(parseCap(25)).toBe(25);
    expect(parseCap(undefined)).toBe(50);
    expect(parseCap("")).toBe(50);
  });

  it("rejects everything else loudly", () => {
    for (const bad of ["-3", "1.5", "lots", "0x10", "1e3", "007", " 5", "5 ", "+5", "1000001", "9007199254740993", "NaN", 1.5, 1e21, true, {}]) {
      expect(() => parseCap(bad), String(bad)).toThrow(/DAILY_CAP/);
    }
  });
});

describe("request policy", () => {
  const nav = (url: string, method = "GET") => ({ method, url, isTopLevelNavigation: true });
  const sub = (url: string, method = "GET") => ({ method, url, isTopLevelNavigation: false });

  it("refuses a top-level navigation or redirect hop that leaves the allowlist", () => {
    expect(decideRequest(nav("https://example.com/"), policy)).toEqual({ allow: true });
    expect(decideRequest(nav("https://www.example.com/next"), policy)).toEqual({ allow: true });
    for (const off of ["https://evil.test/", "http://example.com/", "https://example.com:8443/", "https://u:p@example.com/"]) {
      expect(decideRequest(nav(off), policy), off).toMatchObject({ allow: false });
    }
  });

  it("lets GET subresources load from other origins", () => {
    expect(decideRequest(sub("https://cdn.other.test/app.js"), policy)).toEqual({ allow: true });
    expect(decideRequest(sub("https://cdn.other.test/x.png", "HEAD"), policy)).toEqual({ allow: true });
  });

  it("blocks every method but GET and HEAD, on any origin", () => {
    for (const method of ["POST", "PUT", "PATCH", "DELETE", "post"]) {
      expect(decideRequest(sub("https://cdn.other.test/", method), policy), method).toMatchObject({ allow: false });
      expect(decideRequest(nav("https://example.com/", method), policy), method).toMatchObject({ allow: false });
    }
  });
});

describe("redaction", () => {
  it("keeps scheme, host and path only", () => {
    const url = checkUrl("https://www.example.com/a/b?token=secret#frag", policy);
    expect(redactUrl(url)).toBe("https://www.example.com/a/b");
  });

  it("never echoes raw input or query strings in refusals", () => {
    const secrets = ["https://evil.test/?token=SECRET", "https://example.com:8443/?token=SECRET", "SECRET not a url", "http://example.com/?token=SECRET"];
    for (const raw of secrets) {
      let message = "";
      try {
        checkUrl(raw, policy);
      } catch (error) {
        message = (error as Error).message;
      }
      expect(message, raw).toMatch(/Refused/);
      expect(message, raw).not.toContain("SECRET");
    }
    expect(() => checkViewport("SECRET")).toThrow(/^(?!.*SECRET)/);
    const blocked = decideRequest({ method: "GET", url: "https://evil.test/?token=SECRET", isTopLevelNavigation: true }, policy);
    expect(JSON.stringify(blocked)).not.toContain("SECRET");
  });
});

describe("capture refusal (R1)", () => {
  const nav = (url: string, method = "GET") => ({ method, url, isTopLevelNavigation: true });
  const sub = (url: string, method = "GET") => ({ method, url, isTopLevelNavigation: false });
  const record = (log: ReturnType<typeof newRefusalLog>, req: ReturnType<typeof nav>) =>
    recordDecision(log, req, decideRequest(req, policy));

  it("refuses the capture when a top-level navigation was blocked, even if the load finished on an allowed page", () => {
    const log = newRefusalLog();
    record(log, nav("https://example.com/"));
    record(log, nav("https://evil.test/?token=SECRET"));
    expect(() => settleLoad(log, ["https://example.com/"], policy)).toThrow(/Refused/);
    try {
      settleLoad(log, ["https://example.com/"], policy);
    } catch (error) {
      expect((error as Error).message).not.toContain("SECRET");
    }
  });

  it("refuses a blocked top-level POST, but not a blocked subresource POST", () => {
    const withNav = newRefusalLog();
    record(withNav, nav("https://example.com/", "POST"));
    expect(() => settleLoad(withNav, ["https://example.com/"], policy)).toThrow(/POST/);

    const withSub = newRefusalLog();
    record(withSub, sub("https://cdn.other.test/", "POST"));
    record(withSub, sub("https://example.com/api", "DELETE"));
    expect(settleLoad(withSub, ["https://example.com/page"], policy).pathname).toBe("/page");
  });

  it("does not blame a refused subresource for a refused navigation", () => {
    const log = newRefusalLog();
    record(log, sub("https://cdn.other.test/", "POST"));
    record(log, nav("https://evil.test/"));
    expect(() => settleLoad(log, ["about:blank"], policy)).toThrow(/evil\.test|not on the allowlist/);
    expect(() => settleLoad(log, ["about:blank"], policy)).not.toThrow(/POST/);
  });

  it("checks where the page and any popup ended up", () => {
    const log = newRefusalLog();
    expect(settleLoad(log, ["https://www.example.com/a", "about:blank"], policy).hostname).toBe("www.example.com");
    expect(() => settleLoad(log, ["https://evil.test/"], policy)).toThrow(/Refused/);
    expect(() => settleLoad(log, ["about:blank"], policy)).toThrow(/Refused/);
    expect(() => settleLoad(log, ["https://example.com/", "https://evil.test/?token=SECRET"], policy)).toThrow(/window/);
    expect(settleLoad(log, ["https://example.com/", "https://example.org/"], policy).hostname).toBe("example.com");
  });
});

describe("safe errors", () => {
  it("raises policy refusals and bad config as SafeError", () => {
    const thrown: unknown[] = [];
    for (const f of [
      () => checkUrl("https://evil.test/?token=SECRET", policy),
      () => checkUrl("SECRET", policy),
      () => checkViewport("SECRET"),
      () => parseCap("SECRET"),
      () => settleLoad({ navigations: ["blocked"] }, [], policy),
    ]) {
      try {
        f();
      } catch (error) {
        thrown.push(error);
      }
    }
    expect(thrown).toHaveLength(5);
    for (const error of thrown) expect(error).toBeInstanceOf(SafeError);
  });
});

describe("screenshot bytes", () => {
  const png = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3];
  class Sub extends Uint8Array {}

  it("returns a plain Uint8Array copy, even for a subclass", () => {
    const input = new Sub(png);
    const out = toPngBytes(input);
    expect(out.constructor).toBe(Uint8Array);
    expect(Array.from(out)).toEqual(png);
    expect(out).not.toBe(input);
    expect(out.buffer).not.toBe(input.buffer);
  });

  it("refuses empty data and data without the PNG signature, without a URL", () => {
    for (const bad of [new Uint8Array(0), new Uint8Array([1, 2, 3]), new Uint8Array(png.slice(0, 7))]) {
      expect(() => toPngBytes(bad)).toThrow(SafeError);
    }
    expect(() => toPngBytes(new Uint8Array(0))).toThrow(/empty/);
    expect(() => toPngBytes(new Uint8Array([1]))).toThrow(/not a PNG/);
  });
});

describe("types text", () => {
  it("tells the agent how to show a screenshot", () => {
    expect(TYPES_CODE).toContain("Gadget viewer");
    expect(TYPES_CODE).toContain("<ITS_BINDING>");
    expect(TYPES_CODE).not.toContain("OUT" + "PUTS");
  });

  it("matches src/types.d.ts", () => {
    expect(TYPES_CODE).toBe(typesDts);
  });
});
