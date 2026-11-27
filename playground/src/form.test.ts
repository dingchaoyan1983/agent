import { describe, it, expect } from "vitest";
import { buildAnswer, type FormField } from "./form.ts";

const fields: FormField[] = [
  { key: "q0", title: "文件", type: "string", options: [{ value: "README.md" }], custom: false },
  { key: "q1", type: "string", options: [], custom: true },
  { key: "q2", title: "数量", type: "integer", options: [], custom: false },
  { key: "q3", type: "boolean", options: [], custom: false },
  { key: "q4", type: "multiselect", options: [{ value: "a" }, { value: "b" }], custom: false },
];
const complete = { q0: "README.md", q1: "任意", q2: 3, q3: true, q4: ["a"] };

describe("buildAnswer", () => {
  it("builds an answer that covers every field", () => {
    expect(buildAnswer(fields, complete)).toEqual({ ok: true, answer: complete });
  });

  it("reports every unanswered or invalid field by title", () => {
    expect(buildAnswer(fields, { ...complete, q0: "", q2: 1.5 })).toEqual({
      ok: false,
      problems: ["文件：请填写", "数量：请填写"],
    });
  });

  it("rejects a non-integer for an integer field", () => {
    expect(buildAnswer(fields, { ...complete, q2: 1.5 })).toEqual({ ok: false, problems: ["数量：请填写"] });
  });

  it("rejects an empty multiselect answer", () => {
    expect(buildAnswer(fields, { ...complete, q4: [] })).toEqual({ ok: false, problems: ["q4：请填写"] });
  });

  it("reports fields of unsupported types", () => {
    const external: FormField[] = [{ key: "q0", title: "外部", type: "external", options: [], custom: false }];
    expect(buildAnswer(external, { q0: "x" })).toEqual({ ok: false, problems: ["外部：暂不支持的字段类型 external"] });
  });
});
