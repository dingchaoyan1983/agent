import { createServer } from "node:http";
import type { AddressInfo } from "node:net";

export type FakeModelRequest = { url: string; tools: string[]; stream: boolean };

export async function startFakeModel() {
  const requests: FakeModelRequest[] = [];
  const server = createServer(async (req, res) => {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    const body = raw ? JSON.parse(raw) : {};
    requests.push({
      url: req.url ?? "",
      tools: (body.tools ?? []).map((t: any) => t.function?.name ?? t.name ?? "?"),
      stream: Boolean(body.stream),
    });
    const base = { id: "chatcmpl-fake", object: "chat.completion.chunk", created: 1, model: body.model ?? "fake" };
    const usage = { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 };
    if (body.stream) {
      res.writeHead(200, { "content-type": "text/event-stream" });
      const send = (payload: unknown) => res.write(`data: ${JSON.stringify(payload)}\n\n`);
      send({ ...base, choices: [{ index: 0, delta: { role: "assistant", content: "ok" }, finish_reason: null }] });
      send({ ...base, choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage });
      res.end("data: [DONE]\n\n");
    } else {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          ...base,
          object: "chat.completion",
          choices: [{ index: 0, message: { role: "assistant", content: "ok" }, finish_reason: "stop" }],
          usage,
        }),
      );
    }
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    baseURL: `http://127.0.0.1:${port}/v1`,
    requests,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}
