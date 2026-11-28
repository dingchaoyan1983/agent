import { describe, it, expect } from "vitest";
import { attachmentLimits, bodyLimit, previewType, sniffImage, toPromptFiles } from "./attachments.ts";

const limits = { maxBytes: 16, maxCount: 2 };
const b64 = (text: string) => Buffer.from(text).toString("base64");
const PNG_HEAD = Buffer.from("89504e470d0a1a0a0000000d", "hex").toString("base64");

describe("toPromptFiles", () => {
  it("turns a markdown file into a text data URI", () => {
    expect(toPromptFiles([{ name: "a.md", data: b64("hi") }], limits)).toEqual({
      ok: true,
      files: [{ uri: `data:text/plain;base64,${b64("hi")}`, name: "a.md" }],
    });
  });

  it("accepts an image whose bytes are that image", () => {
    expect(toPromptFiles([{ name: "a.png", data: PNG_HEAD }], limits).ok).toBe(true);
  });

  it("rejects an image name whose bytes are not an image", () => {
    expect(toPromptFiles([{ name: "a.png", data: b64("hello") }], limits)).toEqual({
      ok: false,
      error: "附件 a.png 不是有效的图片",
    });
  });

  it("rejects more attachments than maxCount", () => {
    const item = { name: "a.txt", data: b64("x") };
    expect(toPromptFiles([item, item, item], limits).ok).toBe(false);
  });

  it("rejects an attachment larger than maxBytes", () => {
    expect(toPromptFiles([{ name: "a.txt", data: b64("x".repeat(17)) }], limits).ok).toBe(false);
  });

  it("rejects an extension outside the whitelist", () => {
    expect(toPromptFiles([{ name: "a.exe", data: b64("x") }], limits)).toEqual({
      ok: false,
      error: "不支持的附件类型：a.exe",
    });
  });

  it("rejects text that is not valid UTF-8", () => {
    const data = Buffer.from([0xff, 0xfe, 0xfd]).toString("base64");
    expect(toPromptFiles([{ name: "a.txt", data }], limits).ok).toBe(false);
  });

  it("rejects data that is not strict base64", () => {
    expect(toPromptFiles([{ name: "a.txt", data: "%%%" }], limits).ok).toBe(false);
  });

  it("keeps only the basename of the file name", () => {
    const result = toPromptFiles([{ name: "../../etc/a.txt", data: b64("x") }], limits);
    expect(result.ok && result.files[0].name).toBe("a.txt");
  });
});

describe("sniffImage", () => {
  it("recognises the four supported image formats by signature", () => {
    expect(sniffImage(Buffer.from("89504e470d0a1a0a", "hex"))).toBe("image/png");
    expect(sniffImage(Buffer.from("ffd8ffe000", "hex"))).toBe("image/jpeg");
    expect(sniffImage(Buffer.from("GIF89a"))).toBe("image/gif");
    expect(sniffImage(Buffer.from("RIFF0000WEBP"))).toBe("image/webp");
    expect(sniffImage(Buffer.from("plain"))).toBeUndefined();
  });
});

describe("previewType", () => {
  it("previews images by signature and UTF-8 text as plain text", () => {
    expect(previewType(Buffer.from("89504e470d0a1a0a", "hex"))).toBe("image/png");
    expect(previewType(Buffer.from("hello"))).toBe("text/plain; charset=utf-8");
  });

  it("offers no preview for binary data", () => {
    expect(previewType(Buffer.from([0xff, 0xfe, 0xfd]))).toBeUndefined();
  });
});

describe("attachmentLimits / bodyLimit", () => {
  it("converts MB to bytes and derives the body limit from both caps", () => {
    const resolved = attachmentLimits({ ATTACHMENT_MAX_MB: 5, ATTACHMENT_MAX_COUNT: 4 });
    expect(resolved).toEqual({ maxBytes: 5 * 1024 * 1024, maxCount: 4 });
    expect(bodyLimit(resolved)).toBe(Math.ceil((4 * 5 * 1024 * 1024 * 4) / 3) + 64 * 1024);
  });
});
