import { describe, it, expect } from "vitest";
import { createVerifier } from "./auth.ts";

const fakeFetch = (status: number, body: unknown) => {
  const calls: { url: string; cookie: string | null }[] = [];
  const impl = (async (url: string, init?: RequestInit) => {
    calls.push({ url, cookie: new Headers(init?.headers).get("cookie") });
    return new Response(JSON.stringify(body), { status });
  }) as typeof fetch;
  return { impl, calls };
};

describe("createVerifier", () => {
  it("sends the admin-token cookie and returns the user id", async () => {
    const { impl, calls } = fakeFetch(200, { id: "alice" });
    const verify = createVerifier("http://backend/api/me", impl);
    expect(await verify("tok")).toEqual({ userId: "alice" });
    expect(calls[0]).toEqual({ url: "http://backend/api/me", cookie: "admin-token=tok" });
  });

  it("returns null for a rejected token", async () => {
    const verify = createVerifier("http://backend/api/me", fakeFetch(401, {}).impl);
    expect(await verify("bad")).toBeNull();
  });

  it("returns null when the backend response has no string id", async () => {
    const verify = createVerifier("http://backend/api/me", fakeFetch(200, { id: 1 }).impl);
    expect(await verify("tok")).toBeNull();
  });
});
