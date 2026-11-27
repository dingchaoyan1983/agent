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

type FormApi = {
  reply(input: { sessionID: string; formID: string; answer: Record<string, unknown> }): Promise<void>;
  cancel(input: { sessionID: string; formID: string; message?: string }): Promise<void>;
};

export type FormResult =
  | { kind: "ok" }
  | { kind: "not-found" }
  | { kind: "invalid-answer" }
  | { kind: "conflict" };

type Owner = { userId: string; sessionId: string };

export function createForms(deps: { host: Host }) {
  const pending = new Map<string, Owner & { fields: FormField[] }>();
  const sdk = () => (deps.host as unknown as { session: { form: FormApi } }).session.form;

  const owned = (userId: string, sessionId: string, formId: string) => {
    const entry = pending.get(formId);
    return entry && entry.sessionId === sessionId && entry.userId === userId ? entry : undefined;
  };

  return {
    observe(event: any, owner: Owner): void {
      if (event.type === "form.created") {
        pending.set(event.data.form.id, { ...owner, fields: event.data.form.fields });
      } else if (event.type === "form.replied" || event.type === "form.cancelled") {
        pending.delete(event.data.id);
      }
    },

    clear(sessionId: string): void {
      for (const [id, entry] of pending) if (entry.sessionId === sessionId) pending.delete(id);
    },

    async reply(userId: string, sessionId: string, formId: string, answer: unknown): Promise<FormResult> {
      const entry = owned(userId, sessionId, formId);
      if (!entry) return { kind: "not-found" };
      const parsed = validateAnswer(entry.fields, answer);
      if (!parsed.success) return { kind: "invalid-answer" };
      try {
        await sdk().reply({ sessionID: sessionId, formID: formId, answer: parsed.data });
        return { kind: "ok" };
      } catch (err) {
        console.error("form reply failed:", err);
        return { kind: "conflict" };
      }
    },

    async cancel(userId: string, sessionId: string, formId: string, message?: string): Promise<FormResult> {
      if (!owned(userId, sessionId, formId)) return { kind: "not-found" };
      try {
        await sdk().cancel({ sessionID: sessionId, formID: formId, message });
        return { kind: "ok" };
      } catch (err) {
        console.error("form cancel failed:", err);
        return { kind: "conflict" };
      }
    },
  };
}

export type Forms = ReturnType<typeof createForms>;
