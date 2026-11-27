import { describe, it, expect } from "vitest";
import { validateAnswer } from "./forms.ts";

const fields = [
  { key: "q0", type: "string", options: [{ value: "README.md" }, { value: "notes.txt" }], custom: false },
  { key: "q1", type: "string", options: [], custom: true },
  { key: "q2", type: "integer", options: [], custom: false },
  { key: "q3", type: "boolean", options: [], custom: false },
  { key: "q4", type: "multiselect", options: [{ value: "a" }, { value: "b" }], custom: false },
];

const valid = { q0: "README.md", q1: "任意文本", q2: 3, q3: true, q4: ["a", "b"] };

describe("validateAnswer", () => {
  it("accepts an answer that matches every field", () => {
    expect(validateAnswer(fields, valid).success).toBe(true);
  });

  it("rejects a non-option value for a closed string field", () => {
    expect(validateAnswer(fields, { ...valid, q0: "other.md" }).success).toBe(false);
  });

  it("accepts free text when the custom flag is true", () => {
    expect(validateAnswer(fields, { ...valid, q1: "任意" }).success).toBe(true);
    const custom = [{ key: "q0", type: "string", options: [{ value: "README.md" }], custom: true }];
    expect(validateAnswer(custom, { q0: "other.md" }).success).toBe(true);
  });

  it("rejects a missing field", () => {
    const { q3, ...rest } = valid;
    expect(validateAnswer(fields, rest).success).toBe(false);
  });

  it("rejects an unknown key", () => {
    expect(validateAnswer(fields, { ...valid, extra: "x" }).success).toBe(false);
  });

  it("rejects a non-integer for an integer field", () => {
    expect(validateAnswer(fields, { ...valid, q2: 1.5 }).success).toBe(false);
  });

  it("rejects multiselect values outside the options", () => {
    expect(validateAnswer(fields, { ...valid, q4: ["c"] }).success).toBe(false);
  });

  it("rejects field types the gateway does not support", () => {
    const external = [{ key: "q0", type: "external", options: [], custom: false }];
    expect(validateAnswer(external, { q0: "x" }).success).toBe(false);
  });
});
