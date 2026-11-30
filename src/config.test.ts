import { describe, it, expect } from "vitest";
import { loadConfig } from "./config.ts";

const valid = {
  BACKEND_ME_URL: "http://backend.local/api/me",
  PUBLIC_BASE_URL: "http://localhost:4400",
  MODEL_PROVIDER: "dmxapi",
  MODEL_ID: "deepseek-v4.1-flash-1017",
};

describe("loadConfig", () => {
  it("parses required values and applies defaults", () => {
    const config = loadConfig(valid);
    expect(config.PORT).toBe(4400);
    expect(config.DATA_DIR).toBe("./data");
  });

  it("defaults HOST to 127.0.0.1 and accepts an override", () => {
    expect(loadConfig(valid).HOST).toBe("127.0.0.1");
    expect(loadConfig({ ...valid, HOST: "0.0.0.0" }).HOST).toBe("0.0.0.0");
  });

  it("rejects a model that is not in the provider whitelist", () => {
    expect(() => loadConfig({ ...valid, MODEL_ID: "not-allowed" })).toThrow();
  });

  it("defaults attachment limits to 5 MB and 4 files", () => {
    const config = loadConfig(valid);
    expect(config.ATTACHMENT_MAX_MB).toBe(5);
    expect(config.ATTACHMENT_MAX_COUNT).toBe(4);
  });

  it("rejects ATTACHMENT_MAX_COUNT above 20", () => {
    expect(() => loadConfig({ ...valid, ATTACHMENT_MAX_COUNT: "21" })).toThrow();
  });

  it("rejects ATTACHMENT_MAX_MB above the SDK's 20 MB per-file cap", () => {
    expect(() => loadConfig({ ...valid, ATTACHMENT_MAX_MB: "21" })).toThrow();
  });

  it("treats OAUTH_PAGE_BRAND as optional, trims it and ignores an empty value", () => {
    expect(loadConfig(valid).OAUTH_PAGE_BRAND).toBeUndefined();
    expect(loadConfig({ ...valid, OAUTH_PAGE_BRAND: "  OneSource Connect " }).OAUTH_PAGE_BRAND).toBe("OneSource Connect");
    expect(loadConfig({ ...valid, OAUTH_PAGE_BRAND: "" }).OAUTH_PAGE_BRAND).toBeUndefined();
    expect(loadConfig({ ...valid, OAUTH_PAGE_BRAND: "   " }).OAUTH_PAGE_BRAND).toBeUndefined();
  });
});
