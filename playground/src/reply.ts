import type { FormField } from "./form.ts";
import type { StreamEvent } from "./sse.ts";

export type ReplyStatus = "streaming" | "succeeded" | "failed" | "interrupted";
export type PendingForm = { id: string; title?: string; fields: FormField[] };
export type ToolPart = {
  kind: "tool";
  id: string;
  name: string;
  status: "running" | "done" | "failed";
  output?: string;
  patches: string[];
  error?: string;
  agent?: string;
  description?: string;
  subagentSessionID?: string;
};
export type Part = { kind: "text" | "reasoning"; key: string; text: string } | ToolPart;
export const isSubagentPart = (part: Part) =>
  part.kind === "tool" && (part.name === "task" || part.name === "subagent" || Boolean(part.agent || part.description));
export type Reply = { parts: Part[]; status: ReplyStatus; forms: PendingForm[]; live?: boolean };
export type Attachment = { name: string };
export type Message = { role: "user"; text: string; id?: string; files?: Attachment[] } | { role: "agent"; reply: Reply };
export type Block = { kind: "text"; text: string } | { kind: "work"; parts: Part[] };

const TERMINAL: Partial<Record<string, ReplyStatus>> = {
  "session.execution.succeeded": "succeeded",
  "session.execution.failed": "failed",
  "session.execution.interrupted": "interrupted",
};

export const contentText = (content?: { type: string; text?: string }[]) =>
  (content ?? [])
    .filter((part) => part.type === "text")
    .map((part) => part.text ?? "")
    .join("");

export const patchesOf = (metadata?: { files?: { patch?: string }[] }) =>
  (metadata?.files ?? []).map((file) => file.patch ?? "").filter(Boolean);

function appendPart(parts: Part[], kind: "text" | "reasoning", key: string, delta = ""): Part[] {
  const index = parts.findIndex((part) => part.kind === kind && part.key === key);
  if (index < 0) return [...parts, { kind, key, text: delta }];
  return parts.map((part, i) => (i === index && part.kind !== "tool" ? { ...part, text: part.text + delta } : part));
}

function updateTool(reply: Reply, id: string, update: Partial<ToolPart>): Reply {
  return { ...reply, parts: reply.parts.map((part) => (part.kind === "tool" && part.id === id ? { ...part, ...update } : part)) };
}

export function applyEvent(reply: Reply, event: StreamEvent): Reply {
  const data = event.data ?? {};
  const key = `${data.assistantMessageID}:${data.ordinal}`;
  if (event.type === "session.text.delta") return { ...reply, parts: appendPart(reply.parts, "text", key, data.delta) };
  if (event.type === "session.reasoning.delta") return { ...reply, parts: appendPart(reply.parts, "reasoning", key, data.delta) };
  if (event.type === "session.tool.input.started") {
    const tool: ToolPart = { kind: "tool", id: data.id, name: data.name, status: "running", patches: [] };
    return { ...reply, parts: [...reply.parts, tool] };
  }
  if (event.type === "session.tool.called") {
    const input = data.input ?? {};
    const agent = typeof input.agent === "string" ? input.agent : input.subagent_type;
    return updateTool(reply, data.id, {
      ...(typeof input.description === "string" ? { description: input.description } : {}),
      ...(typeof agent === "string" ? { agent } : {}),
      ...(typeof input.sessionID === "string" ? { subagentSessionID: input.sessionID } : {}),
    });
  }
  if (event.type === "session.tool.success") {
    const subagentSessionID = data.metadata?.sessionID;
    return updateTool(reply, data.id, {
      status: "done",
      output: contentText(data.content),
      patches: patchesOf(data.metadata),
      ...(typeof subagentSessionID === "string" ? { subagentSessionID } : {}),
    });
  }
  if (event.type === "session.tool.failed") return updateTool(reply, data.id, { status: "failed", error: data.error?.message });
  if (event.type === "form.created") {
    const form = data.form;
    return form ? { ...reply, forms: [...reply.forms, { id: form.id, title: form.title, fields: form.fields ?? [] }] } : reply;
  }
  if (event.type === "form.replied" || event.type === "form.cancelled") {
    const id = data.id;
    return id === undefined ? reply : { ...reply, forms: reply.forms.filter((f) => f.id !== id) };
  }
  const status = TERMINAL[event.type];
  return status ? { ...reply, status } : reply;
}

export function toBlocks(parts: Part[]): Block[] {
  return parts.reduce<Block[]>((blocks, part) => {
    if (part.kind === "text") return [...blocks, { kind: "text", text: part.text }];
    const last = blocks.at(-1);
    if (last?.kind === "work") return [...blocks.slice(0, -1), { kind: "work", parts: [...last.parts, part] }];
    return [...blocks, { kind: "work", parts: [part] }];
  }, []);
}

export function finishReply(reply: Reply, status: "interrupted" | "failed"): Reply {
  return reply.status === "streaming" ? { ...reply, status, forms: [] } : reply;
}

export function updateLastAgent(messages: Message[], update: (reply: Reply) => Reply): Message[] {
  const last = messages.length - 1;
  const message = messages[last];
  if (message?.role !== "agent") return messages;
  return [...messages.slice(0, last), { role: "agent", reply: update(message.reply) }];
}
