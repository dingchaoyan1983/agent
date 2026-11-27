import type { FormField } from "./form.ts";
import type { StreamEvent } from "./sse.ts";

export type ReplyStatus = "streaming" | "succeeded" | "failed" | "interrupted";
export type PendingForm = { id: string; title?: string; fields: FormField[] };
export type Reply = { text: string; status: ReplyStatus; forms: PendingForm[] };
export type Message = { role: "user"; text: string } | { role: "agent"; reply: Reply };

const TERMINAL: Partial<Record<string, ReplyStatus>> = {
  "session.execution.succeeded": "succeeded",
  "session.execution.failed": "failed",
  "session.execution.interrupted": "interrupted",
};

export function applyEvent(reply: Reply, event: StreamEvent): Reply {
  if (event.type === "session.text.delta") return { ...reply, text: reply.text + (event.data?.delta ?? "") };
  if (event.type === "form.created") {
    const form = event.data?.form;
    return form ? { ...reply, forms: [...reply.forms, { id: form.id, title: form.title, fields: form.fields ?? [] }] } : reply;
  }
  if (event.type === "form.replied" || event.type === "form.cancelled") {
    const id = event.data?.id;
    return id === undefined ? reply : { ...reply, forms: reply.forms.filter((f) => f.id !== id) };
  }
  const status = TERMINAL[event.type];
  return status ? { ...reply, status } : reply;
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
