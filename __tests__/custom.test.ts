import { describe, expect, it } from "vitest";
import { describeCustomAccount, describeCustomVendor } from "../src/custom.js";
import { checkUrl, checkViewport, dayKey, parseCap, parseHosts, parsePolicy } from "../src/policy.js";

const policy = parsePolicy({ ALLOWED_HOSTS: "example.com, Example.org ,www.shop.example.com" });

describe("browser gatekeeper", () => {
  it("describes an auto-provisioned singleton", () => {
    expect(describeCustomVendor()).toMatchObject({ autoProvisionsAccount: true, providesAuth: false });
    expect(describeCustomAccount().singleton).toEqual({ tsType: "BrowserSession" });
  });

  it("allows only exact allowlisted https hosts, with a www variant", () => {
    for (const ok of [
      "https://example.com/",
      "https://www.example.com/a?b=1",
      "https://EXAMPLE.org",
      "https://shop.example.com/x",
      "https://example.com./",
    ]) {
      expect(checkUrl(ok, policy).href).toBeTruthy();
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

  it("refuses everything when the allowlist is empty", () => {
    for (const raw of [undefined, "", " , ,"]) {
      const empty = parsePolicy({ ALLOWED_HOSTS: raw });
      expect(() => checkUrl("https://example.com", empty)).toThrow(/no hosts are configured/);
    }
  });

  it("ignores allowlist entries that are not bare hostnames", () => {
    expect(parseHosts("https://example.com,example.com/path,example.com:8443,*.example.com,a@b.test")).toEqual([]);
  });

  it("accepts any public host only on the exact opt-in", () => {
    expect(parsePolicy({ ALLOW_ALL_HOSTS: "yes" }).allowAll).toBe(false);
    expect(parsePolicy({ ALLOW_ALL_HOSTS: "TRUE" }).allowAll).toBe(false);
    const open = parsePolicy({ ALLOW_ALL_HOSTS: "true" });
    expect(checkUrl("https://example.net/page", open).hostname).toBe("example.net");
    for (const bad of ["http://example.net", "https://u:p@example.net", "https://localhost", "https://10.0.0.1", "https://[::1]/", "https://intranet"]) {
      expect(() => checkUrl(bad, open), bad).toThrow(/Refused/);
    }
  });

  it("parses the cap, falling back to 50 on anything but a positive integer", () => {
    expect(parseCap("5")).toBe(5);
    for (const bad of [undefined, "", "0", "-3", "1.5", "lots"]) expect(parseCap(bad), String(bad)).toBe(50);
  });

  it("validates viewports and keys the cap per UTC day", () => {
    expect(checkViewport("mobile")).toBe("mobile");
    expect(() => checkViewport("watch")).toThrow(/Refused/);
    expect(() => checkViewport("toString")).toThrow(/Refused/);
    expect(dayKey(new Date("2026-12-12T23:59:59Z"))).toBe("calls:2026-12-12");
  });
});
