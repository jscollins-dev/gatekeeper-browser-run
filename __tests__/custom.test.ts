import { describe, expect, it } from "vitest";
import { describeCustomAccount, describeCustomVendor } from "../src/custom.js";
import {
  checkUrl,
  checkViewport,
  dayKey,
  decideRequest,
  parseCap,
  parseHosts,
  parsePolicy,
  redactUrl,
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
