import type { Middleware } from "koa";
import { z } from "zod";

export type Verify = (adminToken: string) => Promise<{ userId: string } | null>;

const MeResponse = z.object({
  code: z.literal(200),
  data: z.object({ user: z.object({ userId: z.string().min(1) }) }),
});

export function createVerifier(meUrl: string, fetchImpl: typeof fetch = fetch): Verify {
  return async (adminToken) => {
    const res = await fetchImpl(meUrl, { headers: { cookie: `Admin-Token=${adminToken}` } });
    if (!res.ok) return null;
    const parsed = MeResponse.safeParse(await res.json());
    return parsed.success ? { userId: parsed.data.data.user.userId } : null;
  };
}

export const requireUser =
  (verify: Verify): Middleware =>
  async (ctx, next) => {
    const token = ctx.cookies.get("admin-token");
    const user = token ? await verify(token) : null;
    if (!user) {
      ctx.status = 401;
      ctx.body = { error: "unauthorized" };
      return;
    }
    ctx.state.userId = user.userId;
    await next();
  };
