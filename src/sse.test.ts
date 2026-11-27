import { describe, it, expect } from "vitest";
import { openSse } from "./sse.ts";

const collect = async (body: NodeJS.ReadableStream) => {
  let out = "";
  for await (const chunk of body) out += chunk;
  return out;
};

describe("openSse", () => {
  it("writes each event as a data line containing the raw JSON", async () => {
    const sse = openSse({ heartbeatMs: 60_000 });
    sse.send({ type: "session.text.delta", data: { delta: "你好" } });
    sse.close();
    expect(await collect(sse.body)).toBe('data: {"type":"session.text.delta","data":{"delta":"你好"}}\n\n');
  });

  it("sends heartbeat comments while open", async () => {
    const sse = openSse({ heartbeatMs: 10 });
    await new Promise((r) => setTimeout(r, 35));
    sse.close();
    expect(await collect(sse.body)).toMatch(/^(: ping\n\n)+$/);
  });

  it("exposes event-stream headers", () => {
    const sse = openSse({ heartbeatMs: 60_000 });
    sse.close();
    expect(sse.headers["content-type"]).toBe("text/event-stream");
    expect(sse.headers["cache-control"]).toBe("no-cache");
  });
});
