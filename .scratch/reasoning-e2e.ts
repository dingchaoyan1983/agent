import { startE2eApp, readEvents, textOf } from "../test/helpers/e2e-app.ts";

const app = await startE2eApp();
try {
  const sessionId = await app.provisionSession("reasoner");
  const controller = new AbortController();
  const res = await app.startMessage(
    "reasoner",
    sessionId,
    "一个水池有两个进水管和一个出水管，甲管单独注满需要 6 小时，乙管单独注满需要 12 小时，丙管单独放空需要 9 小时。三管同时打开，多久能注满？请先推理再给出答案。",
    controller.signal,
  );
  const events = await readEvents(res, (e) => e.at(-1)?.type === "session.execution.succeeded", controller, 180_000);
  const types = events.map((e) => e.type);
  const reasoningDeltas = events.filter((e) => e.type === "session.reasoning.delta");
  const reasoningText = reasoningDeltas.map((e) => e.data?.delta ?? "").join("");
  console.log(`REASONING_EVENT_TYPES=${JSON.stringify([...new Set(types.filter((t) => t.includes("reasoning")))])}`);
  console.log(`REASONING_DELTA_COUNT=${reasoningDeltas.length}`);
  console.log(`REASONING_CHARS=${reasoningText.length}`);
  console.log(`REASONING_SAMPLE=${JSON.stringify(reasoningText.slice(0, 80))}`);
  console.log(`ANSWER_TEXT=${JSON.stringify(textOf(events).slice(0, 120))}`);
  console.log(`LAST_TYPE=${events.at(-1)?.type}`);
} finally {
  await app.close();
}
