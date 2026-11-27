import { PassThrough } from "node:stream";

export function openSse(options: { heartbeatMs?: number } = {}) {
  const body = new PassThrough();
  const write = (chunk: string) => {
    if (!body.destroyed && !body.writableEnded) body.write(chunk);
  };
  const heartbeat = setInterval(() => write(": ping\n\n"), options.heartbeatMs ?? 15_000);
  return {
    body,
    headers: {
      "content-type": "text/event-stream",
      "cache-control": "no-cache",
      connection: "keep-alive",
    },
    send: (event: unknown) => write(`data: ${JSON.stringify(event)}\n\n`),
    close: () => {
      clearInterval(heartbeat);
      body.end();
    },
  };
}
