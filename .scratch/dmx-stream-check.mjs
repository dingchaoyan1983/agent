const started = Date.now();
const res = await fetch("https://www.dmxapi.cn/v1/chat/completions", {
  method: "POST",
  headers: { "content-type": "application/json", authorization: `Bearer ${process.env.DMXAPI_API_KEY}` },
  body: JSON.stringify({
    model: "deepseek-v4.1-flash-1017",
    stream: true,
    messages: [{ role: "user", content: "用中文写一段约 300 字的短文，分段输出。" }],
  }),
});
console.log("STATUS", res.status, res.headers.get("content-type"));
const reader = res.body.getReader();
const decoder = new TextDecoder();
let buffer = "";
const frames = [];
for (;;) {
  const { value, done } = await reader.read();
  if (done) break;
  buffer += decoder.decode(value, { stream: true });
  let i;
  while ((i = buffer.indexOf("\n\n")) >= 0) {
    const frame = buffer.slice(0, i);
    buffer = buffer.slice(i + 2);
    const t = Date.now() - started;
    const payload = frame.replace(/^data: /, "");
    if (payload === "[DONE]") {
      frames.push({ t, done: true });
      continue;
    }
    const delta = JSON.parse(payload).choices?.[0]?.delta ?? {};
    frames.push({ t, content: delta.content ?? "", reasoning: delta.reasoning_content ?? "" });
  }
}
const withContent = frames.filter((f) => f.content);
const withReasoning = frames.filter((f) => f.reasoning);
const bursts = [...new Set(frames.map((f) => Math.round(f.t / 100) * 100))];
console.log("FRAMES", frames.length, "TOTAL_MS", Date.now() - started);
console.log("CONTENT_FRAMES", withContent.length, "CONTENT_CHARS", withContent.map((f) => f.content).join("").length);
console.log("REASONING_FRAMES", withReasoning.length, "REASONING_CHARS", withReasoning.map((f) => f.reasoning).join("").length);
console.log("FIRST_CONTENT_MS", withContent[0]?.t, "LAST_CONTENT_MS", withContent.at(-1)?.t);
console.log("ARRIVAL_BUCKETS_100MS", bursts.join(","));
console.log("CONTENT_PREVIEW", JSON.stringify(withContent.slice(0, 5).map((f) => f.content)));
