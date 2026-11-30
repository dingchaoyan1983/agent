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
    MODEL_PROVIDER: z.string().min(1),
    MODEL_ID: z.string().min(1),
    ATTACHMENT_MAX_MB: z.coerce.number().positive().max(20, "SDK 单个附件上限为 20 MB").default(5),
    ATTACHMENT_MAX_COUNT: z.coerce.number().int().positive().max(20, "每条消息最多 20 个附件").default(4),
    OAUTH_PAGE_BRAND: z
      .string()
      .trim()
      .optional()
      .transform((value) => value || undefined),
  })
  .refine((c) => Object.hasOwn(table, c.MODEL_PROVIDER) && Object.hasOwn(table[c.MODEL_PROVIDER].models, c.MODEL_ID), {
    message: "MODEL_PROVIDER / MODEL_ID 不在 providers.ts 的白名单中",
  });

export type Config = z.infer<typeof schema>;

export const loadConfig = (env: NodeJS.ProcessEnv = process.env): Config => schema.parse(env);
