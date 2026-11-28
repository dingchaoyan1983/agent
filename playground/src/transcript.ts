import { contentText, patchesOf, type Attachment, type Message, type Part, type Reply, type ReplyStatus } from "./reply.ts";

type RawPart = {
  type: string;
  text?: string;
  id?: string;
  name?: string;
  state?: {
    status?: string;
    input?: { agent?: unknown; description?: unknown; subagent_type?: unknown };
    content?: { type: string; text?: string }[];
    metadata?: { files?: { patch?: string }[]; sessionID?: unknown };
    error?: { message?: string };
  };
};

export type RawMessage = {
  type: string;
  text?: string;
  outcome?: string;
  content?: RawPart[];
  files?: unknown[];
  [key: string]: unknown;
};

const attachmentsOf = (files: unknown[] = []): Attachment[] =>
  files.map((file) => ({ name: String((file as { name?: unknown }).name ?? "附件") }));

const OUTCOMES: Partial<Record<string, ReplyStatus>> = {
  succeeded: "succeeded",
  failed: "failed",
  interrupted: "interrupted",
};

const partsOf = (content: RawPart[]): Part[] =>
  content.flatMap((part, i): Part[] => {
    const key = String(i);
    if (part.type === "text") return [{ kind: "text", key, text: part.text ?? "" }];
    if (part.type === "reasoning") return [{ kind: "reasoning", key, text: part.text ?? "" }];
    if (part.type === "tool") {
      const state = part.state ?? {};
      const status = state.status === "completed" ? "done" : state.status === "failed" ? "failed" : "running";
      const input = state.input ?? {};
      const agent = typeof input.agent === "string" ? input.agent : input.subagent_type;
      const subagentSessionID = state.metadata?.sessionID;
      return [
        {
          kind: "tool",
          id: String(part.id),
          name: String(part.name),
          status,
          output: contentText(state.content),
          patches: patchesOf(state.metadata),
          error: state.error?.message,
          ...(typeof input.description === "string" ? { description: input.description } : {}),
          ...(typeof agent === "string" ? { agent } : {}),
          ...(typeof subagentSessionID === "string" ? { subagentSessionID } : {}),
        },
      ];
    }
    return [];
  });

function appendParts(reply: Reply | null, parts: Part[]): Reply {
  return reply ? { ...reply, parts: [...reply.parts, ...parts] } : { parts, status: "streaming", forms: [] };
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
      messages.push({ role: "user", text: message.text, id: typeof message.id === "string" ? message.id : undefined, files: message.files?.length ? attachmentsOf(message.files) : undefined });
      continue;
    }
    if (message.type === "assistant") {
      open = appendParts(open, partsOf(message.content ?? []));
      continue;
    }
    if (message.type === "idle") {
      const status = OUTCOMES[message.outcome ?? ""] ?? "streaming";
      if (open) {
        open = { ...open, status };
        close();
      } else {
        messages.push({ role: "agent", reply: { parts: [], status, forms: [] } });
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
