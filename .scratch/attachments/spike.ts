import { mkdir } from "node:fs/promises";
import { join, resolve } from "node:path";
import { createSdk } from "../../src/host.ts";

const dir = resolve(".scratch/attachments/spike");
await mkdir(dir, { recursive: true });
const sdk = await createSdk({ isolatedHome: join(dir, "home"), providers: {} });
try {
  const { id } = await sdk.sessions.create({
    location: { directory: dir },
    model: { providerID: "dmxapi", id: "deepseek-v4.1-flash-1017" },
  });
  const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";
  const result = await sdk.sessions
    .prompt({ sessionID: id, text: "spike", files: [{ uri: `data:image/png;base64,${png}`, name: "a.png" }] })
    .then(() => "accepted")
    .catch((err) => `error: ${err.message}`);
  console.log("prompt:", result);
  await new Promise((r) => setTimeout(r, 3000));

  const page = await sdk.message.list({ sessionID: id, limit: 10 });
  console.log("all messages:", page.data.length);
  console.log(JSON.stringify(page.data, null, 2).slice(0, 4000));
} finally {
  await sdk.close();
}
