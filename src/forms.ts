import { z } from "zod";
import type { Host } from "./host.ts";

export type FormField = {
  key: string;
  type: string;
  options: { value: string }[];
  custom: boolean;
};

const choice = (field: FormField) => {
  const values = field.options.map((o) => o.value);
  if (field.custom || values.length === 0) return z.string();
  return z.enum(values as [string, ...string[]]);
};

const fieldSchema = (field: FormField): z.ZodType => {
  switch (field.type) {
    case "string":
      return choice(field);
    case "number":
      return z.number();
    case "integer":
      return z.number().int();
    case "boolean":
      return z.boolean();
    case "multiselect":
      return z.array(choice(field));
    default:
      return z.never();
  }
};

export function validateAnswer(fields: FormField[], answer: unknown) {
  const shape = Object.fromEntries(fields.map((f) => [f.key, fieldSchema(f)]));
  return z.object(shape).strict().safeParse(answer);
}

export type FormResult =
  | { kind: "ok" }
  | { kind: "not-found" }
  | { kind: "invalid-answer" }
  | { kind: "conflict" };

type RegistryForm = { id: string; fields: FormField[] };

export function createForms(deps: {
  host: Pick<Host, "forms">;
  ownsSession: (userId: string, sessionId: string) => Promise<boolean>;
}) {
  // The host registry, not this process, is the source of truth: a Form can come from a Run no send call started
  // (a background Subagent waking the Session), which no per-Run bookkeeping here would ever see.
  const findOwnedForm = async (userId: string, sessionId: string, formId: string) => {
    if (!(await deps.ownsSession(userId, sessionId))) return undefined;
    const forms = (await deps.host.forms.list(sessionId)) as RegistryForm[];
    return forms.find((form) => form.id === formId);
  };

  return {
    pending(sessionId: string): Promise<unknown[]> {
      return deps.host.forms.list(sessionId);
    },

    async reply(userId: string, sessionId: string, formId: string, answer: unknown): Promise<FormResult> {
      const form = await findOwnedForm(userId, sessionId, formId);
      if (!form) return { kind: "not-found" };
      const parsed = validateAnswer(form.fields, answer);
      if (!parsed.success) return { kind: "invalid-answer" };
      try {
        await deps.host.forms.reply({ sessionId, formId, answer: parsed.data });
        return { kind: "ok" };
      } catch (err) {
        console.error("form reply failed:", err);
        return { kind: "conflict" };
      }
    },

    async cancel(userId: string, sessionId: string, formId: string, message?: string): Promise<FormResult> {
      if (!(await findOwnedForm(userId, sessionId, formId))) return { kind: "not-found" };
      try {
        // The SDK dies on a cancel without a message, leaving the Session stuck as running; a message turns it into a normal tool failure.
        await deps.host.forms.cancel({ sessionId, formId, message: message ?? "User cancelled this question" });
        return { kind: "ok" };
      } catch (err) {
        console.error("form cancel failed:", err);
        return { kind: "conflict" };
      }
    },
  };
}

export type Forms = ReturnType<typeof createForms>;
