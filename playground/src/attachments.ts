// shortcut: copies the gateway's default limits for pre-check only; the gateway is authoritative, so update both when ATTACHMENT_MAX_* change
import type { OutgoingAttachment } from "./core/api.ts";
export type { OutgoingAttachment };

export const LIMITS = { maxBytes: 5 * 1024 * 1024, maxCount: 4 };
export const IMAGE_EXTENSIONS = [".png", ".jpg", ".jpeg", ".webp", ".gif"];
export const TEXT_EXTENSIONS = [".txt", ".md", ".json", ".csv", ".log", ".yaml", ".ts", ".tsx", ".js", ".jsx", ".py", ".go", ".java"];
export const ACCEPT = [...IMAGE_EXTENSIONS, ...TEXT_EXTENSIONS].join(",");

export function checkAttachment(file: File): string | undefined {
  if (file.size > LIMITS.maxBytes) return `${file.name} 超过 ${LIMITS.maxBytes / 1024 / 1024} MB`;
  const dot = file.name.lastIndexOf(".");
  const ext = dot < 0 ? "" : file.name.slice(dot).toLowerCase();
  if (!IMAGE_EXTENSIONS.includes(ext) && !TEXT_EXTENSIONS.includes(ext)) return `不支持的附件类型：${file.name}`;
  return undefined;
}

export function readAttachment(file: File): Promise<OutgoingAttachment> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve({ name: file.name, data: String(reader.result).split(",")[1] });
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
}
