import { z } from "zod";
import { providers } from "./providers.ts";

const table: Record<string, { models: Record<string, unknown> }> = providers;

const schema = z
  .object({
    PORT: z.coerce.number().int().positive().default(4400),
    HOST: z.string().min(1).default("127.0.0.1"),
    DATA_DIR: z.string().default("./data"),
    BACKEND_ME_URL: z.url(),
    PUBLIC_BASE_URL: z.url(),
    TOKEN_KEY: z.string().regex(/^[0-9a-f]{64}$/i, "TOKEN_KEY 需要 64 位十六进制字符"),
    MODEL_PROVIDER: z.string().min(1),
    MODEL_ID: z.string().min(1),
  })
  .refine((c) => Object.hasOwn(table, c.MODEL_PROVIDER) && Object.hasOwn(table[c.MODEL_PROVIDER].models, c.MODEL_ID), {
    message: "MODEL_PROVIDER / MODEL_ID 不在 providers.ts 的白名单中",
  });

export type Config = z.infer<typeof schema>;

export const loadConfig = (env: NodeJS.ProcessEnv = process.env): Config => schema.parse(env);
