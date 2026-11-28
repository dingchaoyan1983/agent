import { spawn } from "node:child_process";
import { createServer } from "node:http";

if (!process.env.DMXAPI_API_KEY) throw new Error("请先设置环境变量 DMXAPI_API_KEY");

const me = createServer((req, res) => {
  if (!req.headers.cookie?.includes("Admin-Token=")) return void res.writeHead(401).end();
  res.setHeader("content-type", "application/json").end(JSON.stringify({ code: 200, data: { user: { userId: "dev-user" } } }));
});
me.listen(9100, "127.0.0.1");

const env = {
  BACKEND_ME_URL: "http://127.0.0.1:9100/me",
  PUBLIC_BASE_URL: "http://localhost:4400",
  TOKEN_KEY: "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff",
  MODEL_PROVIDER: "dmxapi",
  MODEL_ID: "deepseek-v4.1-flash-1017",
  ...process.env,
};

const children = ["pnpm start", "pnpm playground"].map((command) => spawn(command, { shell: true, stdio: "inherit", env }));
for (const child of children) {
  child.on("exit", () => {
    for (const other of children) other.kill();
    me.close();
    process.exit();
  });
}
