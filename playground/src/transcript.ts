import type { Message, Reply, ReplyStatus } from "./reply.ts";

export type RawMessage = {
  type: string;
  text?: string;
  outcome?: string;
  content?: { type: string; text?: string }[];
  [key: string]: unknown;
};

const OUTCOMES: Partial<Record<string, ReplyStatus>> = {
  succeeded: "succeeded",
  failed: "failed",
  interrupted: "interrupted",
};

function appendText(reply: Reply | null, text: string): Reply {
  return reply ? { ...reply, text: reply.text + text } : { text, status: "streaming", forms: [] };
}

export function toMessages(raw: unknown[], newestFirst = false): Message[] {
  const messages: Message[] = [];
  let open: Reply | null = null;
  const push = (reply: Reply) => messages.push({ role: "agent", reply });
  const close = () => {
    if (open) push(open);
    open = null;
  };

  const ordered = newestFirst ? [...raw].reverse() : raw;
  for (const item of ordered) {
    const message = item as RawMessage;
    if (message.type === "user" && typeof message.text === "string") {
      close();
      messages.push({ role: "user", text: message.text });
      continue;
    }
    if (message.type === "assistant") {
      const text = (message.content ?? [])
        .filter((part) => part.type === "text")
        .map((part) => part.text ?? "")
        .join("");
      open = appendText(open, text);
      continue;
    }
    if (message.type === "idle") {
      const status = OUTCOMES[message.outcome ?? ""] ?? "streaming";
      if (open) {
        open = { ...open, status };
        close();
      } else {
        messages.push({ role: "agent", reply: { text: "", status, forms: [] } });
      }
    }
  }
  close();
  return messages;
}

export function needsInterrupt(messages: Message[]): boolean {
  const last = messages.at(-1);
  if (!last) return false;
  return last.role === "user" || last.reply.status === "streaming";
}

export function mergeOlder(newestFirst: unknown[], older: unknown[]): unknown[] {
  return [...newestFirst, ...older];
}
