import { z } from "zod";
import type { Host } from "./host.ts";

export type FormField = {
  key: string;
  type: string;
  options: { value: string }[];
  custom: boolean;
};

export class FormError extends Error {
  constructor(
    readonly status: 400 | 404 | 409,
    message: string,
  ) {
    super(message);
  }
}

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

export type FormApi = {
  reply(input: { sessionID: string; formID: string; answer: Record<string, unknown> }): Promise<void>;
  cancel(input: { sessionID: string; formID: string; message?: string }): Promise<void>;
};

export const formApi = (host: Host): FormApi =>
  (host as unknown as { session: { form: FormApi } }).session.form;
