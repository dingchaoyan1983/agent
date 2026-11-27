export type FormOption = { value: string; label?: string; description?: string };
export type FormField = {
  key: string;
  title?: string;
  description?: string;
  type: string;
  options: FormOption[];
  custom: boolean;
};
export type Draft = Record<string, unknown>;
export type BuildResult = { ok: true; answer: Record<string, unknown> } | { ok: false; problems: string[] };

export const SUPPORTED_TYPES = new Set(["string", "number", "integer", "boolean", "multiselect"]);

export function buildAnswer(fields: FormField[], draft: Draft): BuildResult {
  const answer: Record<string, unknown> = {};
  const problems: string[] = [];
  for (const field of fields) {
    const name = field.title ?? field.key;
    if (!SUPPORTED_TYPES.has(field.type)) {
      problems.push(`${name}：暂不支持的字段类型 ${field.type}`);
      continue;
    }
    const value = draft[field.key];
    const valid =
      field.type === "string"
        ? typeof value === "string" && value.trim() !== ""
        : field.type === "integer"
          ? Number.isInteger(value)
          : field.type === "number"
            ? typeof value === "number" && Number.isFinite(value)
            : field.type === "boolean"
              ? typeof value === "boolean"
              : Array.isArray(value) && value.length > 0;
    if (!valid) problems.push(`${name}：请填写`);
    answer[field.key] = value;
  }
  return problems.length ? { ok: false, problems } : { ok: true, answer };
}
