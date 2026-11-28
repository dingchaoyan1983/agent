import { basename, extname } from "node:path";
import { z } from "zod";

export const IMAGE_EXTENSIONS = [".png", ".jpg", ".jpeg", ".webp", ".gif"];
export const TEXT_EXTENSIONS = [".txt", ".md", ".json", ".csv", ".log", ".yaml", ".ts", ".tsx", ".js", ".jsx", ".py", ".go", ".java"];
export const PREVIEW_TEXT_BYTES = 100 * 1024;

export const AttachmentBody = z.object({
  name: z.string().min(1).max(255),
  data: z.string(),
});
export type AttachmentInput = z.infer<typeof AttachmentBody>;

export type AttachmentLimits = { maxBytes: number; maxCount: number };
export type PromptFile = { uri: string; name: string };

export const attachmentLimits = (config: { ATTACHMENT_MAX_MB: number; ATTACHMENT_MAX_COUNT: number }): AttachmentLimits => ({
  maxBytes: Math.floor(config.ATTACHMENT_MAX_MB * 1024 * 1024),
  maxCount: config.ATTACHMENT_MAX_COUNT,
});

export const bodyLimit = ({ maxBytes, maxCount }: AttachmentLimits) => Math.ceil((maxCount * maxBytes * 4) / 3) + 64 * 1024;

const PNG = Buffer.from("89504e470d0a1a0a", "hex");
const JPEG = Buffer.from("ffd8ff", "hex");

export function sniffImage(bytes: Uint8Array): string | undefined {
  const head = Buffer.from(bytes.subarray(0, 12));
  if (head.subarray(0, 8).equals(PNG)) return "image/png";
  if (head.subarray(0, 3).equals(JPEG)) return "image/jpeg";
  const magic = head.toString("latin1", 0, 6);
  if (magic === "GIF87a" || magic === "GIF89a") return "image/gif";
  if (head.toString("latin1", 0, 4) === "RIFF" && head.toString("latin1", 8, 12) === "WEBP") return "image/webp";
  return undefined;
}

const isUtf8 = (bytes: Uint8Array) => {
  try {
    new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    return true;
  } catch {
    return false;
  }
};

// Content type for serving an attachment inline; undefined means preview is not offered.
export function previewType(bytes: Uint8Array): string | undefined {
  return sniffImage(bytes) ?? (isUtf8(bytes) ? "text/plain; charset=utf-8" : undefined);
}

export function toPromptFiles(
  items: AttachmentInput[],
  limits: AttachmentLimits,
): { ok: true; files: PromptFile[] } | { ok: false; error: string } {
  if (items.length > limits.maxCount) return { ok: false, error: `每条消息最多 ${limits.maxCount} 个附件` };
  const files: PromptFile[] = [];
  for (const item of items) {
    const name = basename(item.name);
    const bytes = Buffer.from(item.data, "base64");
    if (bytes.toString("base64") !== item.data) return { ok: false, error: `附件 ${name} 不是合法的 base64` };
    if (bytes.byteLength > limits.maxBytes) {
      return { ok: false, error: `附件 ${name} 超过 ${limits.maxBytes / 1024 / 1024} MB` };
    }
    const ext = extname(name).toLowerCase();
    let mime: string;
    if (TEXT_EXTENSIONS.includes(ext)) {
      if (!isUtf8(bytes)) return { ok: false, error: `附件 ${name} 不是 UTF-8 文本` };
      mime = "text/plain";
    } else if (IMAGE_EXTENSIONS.includes(ext)) {
      const image = sniffImage(bytes);
      if (!image) return { ok: false, error: `附件 ${name} 不是有效的图片` };
      mime = image;
    } else {
      return { ok: false, error: `不支持的附件类型：${name}` };
    }
    files.push({ uri: `data:${mime};base64,${item.data}`, name });
  }
  return { ok: true, files };
}
