import { afterEach, describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import { findPackageJSON } from "node:module";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { installOauthPageBrand, OAUTH_PAGE_HOOK } from "./oauth-page.ts";

afterEach(() => installOauthPageBrand(undefined));

const hook = () => (globalThis as Record<symbol, unknown>)[OAUTH_PAGE_HOOK];

describe("installOauthPageBrand", () => {
  it("sets and clears the global hook the patched SDK reads", () => {
    installOauthPageBrand("OneSource Connect");
    expect(hook()).toBe("OneSource Connect");
    installOauthPageBrand(undefined);
    expect(hook()).toBeUndefined();
  });
});

const sha = (html: string) => createHash("sha256").update(html).digest("hex");

// @opencode/core is not resolvable from the repo root under pnpm, so find it through the SDK that depends on it.
const corePackage = findPackageJSON("@opencode/core", import.meta.resolve("@opencode/sdk"))!;
const page = (await import(pathToFileURL(join(dirname(corePackage), "dist", "oauth", "page.js")).href)) as {
  success: (options?: { provider?: string; autoClose?: boolean }) => string;
  error: (detail: string, options?: { provider?: string }) => string;
};

// SHA-256 of the unpatched default output of @opencode/core@2.4.3; recompute them when the SDK is upgraded.
const STOCK = {
  success: "7b8391089b5b1e1b33e48388e6ec90183e4040c850644755a3da7787208307d4",
  successNoProvider: "572ff525f9eb4a2e132e3f5d69c313c5baaf6a1ed8dab92a4506c6dfe09f50c9",
  successNoAutoClose: "c734bc84024011dc228b5c116fc2c67f1daff19695d438afe83005ad94423fc9",
  error: "3b502aad38498f41080ea04ff0c4616cc8730343cdba9d26a735321dc1f1e8be",
  errorNoProvider: "259d7d0d8e36bd2cd2d8b44b8ccf1bf1c8a20fa5c62034329a89d677315a41e8",
};

describe("the SDK authorization result page", () => {
  it("renders the stock page byte for byte when no brand is configured", () => {
    expect(sha(page.success({ provider: "osc" }))).toBe(STOCK.success);
    expect(sha(page.success())).toBe(STOCK.successNoProvider);
    expect(sha(page.success({ provider: "osc", autoClose: false }))).toBe(STOCK.successNoAutoClose);
    expect(sha(page.error("boom", { provider: "osc" }))).toBe(STOCK.error);
    expect(sha(page.error("boom"))).toBe(STOCK.errorNoProvider);
  });

  it("replaces OpenCode in the success page title, text and logo", () => {
    installOauthPageBrand("OneSource Connect");

    const html = page.success({ provider: "osc" });

    expect(html).toContain("<title>Authorization successful · OneSource Connect</title>");
    expect(html).toContain("OneSource Connect is now connected to osc.");
    expect(html).toContain('<div class="brand"><span class="brand-name"');
    expect(html).toContain(">OneSource Connect</span></div>");
    expect(html).not.toContain("<svg class=\"wordmark\"");
    expect(html).not.toContain("OpenCode");
  });

  it("replaces OpenCode when the success page has no provider", () => {
    installOauthPageBrand("OneSource Connect");
    expect(page.success()).toContain("OneSource Connect is now authorized.");
  });

  it("replaces OpenCode in the failure page and keeps the error detail escaped", () => {
    installOauthPageBrand("OneSource Connect");

    const html = page.error("<script>x</script>", { provider: "osc" });

    expect(html).toContain("OneSource Connect couldn't finish connecting to osc.");
    expect(html).toContain("Close this window and try again from OneSource Connect.");
    expect(html).toContain("<title>Authorization failed · OneSource Connect</title>");
    expect(html).toContain("&lt;script&gt;x&lt;/script&gt;");
    expect(html).not.toContain("OpenCode");
    expect(page.error("boom")).toContain("OneSource Connect couldn't complete authorization.");
  });

  it("escapes the brand name everywhere it is used", () => {
    installOauthPageBrand('<b>&"x');

    const html = page.success({ provider: "osc" });

    expect(html).toContain("&lt;b&gt;&amp;&quot;x is now connected to osc.");
    expect(html).toContain("<title>Authorization successful · &lt;b&gt;&amp;&quot;x</title>");
    expect(html).not.toContain("<b>");
    expect(page.error("x", { provider: "osc" })).toContain("try again from &lt;b&gt;&amp;&quot;x.");
  });

  it("only replaces the fixed text, not a provider that happens to be called OpenCode", () => {
    installOauthPageBrand("OneSource Connect");
    expect(page.success({ provider: "OpenCode-docs" })).toContain("OneSource Connect is now connected to OpenCode-docs.");
  });
});
