import { createServer } from "node:http";
import type { AddressInfo } from "node:net";

export async function startFakeMcp() {
  const seenAuthorization: string[] = [];
  const server = createServer(async (req, res) => {
    if (req.headers.authorization) seenAuthorization.push(req.headers.authorization);
    let raw = "";
    for await (const chunk of req) raw += chunk;
    const msg = raw ? JSON.parse(raw) : {};
    if (msg.id === undefined) {
      res.writeHead(202).end();
      return;
    }
    const result =
      msg.method === "initialize"
        ? { protocolVersion: "2025-11-25", capabilities: { tools: {} }, serverInfo: { name: "fake", version: "0" } }
        : msg.method === "tools/list"
          ? { tools: [] }
          : {};
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result }));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}/mcp`,
    seenAuthorization,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

export async function startUnauthorizedMcp() {
  const server = createServer((req, res) => {
    req.resume();
    res.writeHead(401, { "content-type": "application/json", "www-authenticate": 'Bearer realm="mcp"' }).end("{}");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}/mcp`,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}
