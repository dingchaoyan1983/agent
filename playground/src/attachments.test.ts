import { describe, it, expect } from "vitest";
import { LIMITS, checkAttachment } from "./attachments.ts";

describe("checkAttachment", () => {
  it("accepts a whitelisted text extension", () => {
    expect(checkAttachment(new File(["hi"], "a.md"))).toBeUndefined();
  });

  it("accepts a whitelisted image extension", () => {
    expect(checkAttachment(new File(["x"], "a.png"))).toBeUndefined();
  });

  it("judges by extension, not by the browser's declared type", () => {
    expect(checkAttachment(new File(["hi"], "a.md", { type: "image/png" }))).toBeUndefined();
  });

  it("rejects an unsupported extension with its file name", () => {
    expect(checkAttachment(new File(["x"], "a.exe", { type: "application/octet-stream" }))).toBe("不支持的附件类型：a.exe");
  });

  it("rejects a file over the default size limit", () => {
    const big = new File([new Uint8Array(LIMITS.maxBytes + 1)], "a.md");
    expect(checkAttachment(big)).toBe("a.md 超过 5 MB");
  });
});
