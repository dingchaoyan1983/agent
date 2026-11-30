import { failureMessage, type FailureBody } from "./errors.ts";
import type { PendingForm } from "./reply.ts";
import { parseSse, type StreamEvent } from "./sse.ts";

export class HttpError extends Error {
  readonly status: number;
  readonly servers?: string[];

  constructor(status: number, message: string, servers?: string[]) {
    super(message);
    this.status = status;
    this.servers = servers;
  }
}

async function httpError(res: Response): Promise<HttpError> {
  const body: FailureBody = await res.json().catch(() => ({}));
  return new HttpError(res.status, failureMessage(res.status, body), body.servers);
}

async function formError(res: Response): Promise<HttpError> {
  if (res.status === 401) return httpError(res);
  const body: FailureBody = await res.json().catch(() => ({}));
  return new HttpError(res.status, body.error ?? `请求失败（${res.status}）`, body.servers);
}

export type McpAuthAttempt = {
  attemptID: string;
  url: string;
  instructions: string;
  mode: "auto" | "code";
};

export async function authorizeMcp(name: string): Promise<McpAuthAttempt> {
  const res = await fetch(`/mcp/${encodeURIComponent(name)}/authorize`, { method: "POST" });
  if (!res.ok) throw await httpError(res);
  return res.json();
}

export async function mcpAuthStatus(name: string, attemptID: string): Promise<{ status: string; message?: string }> {
  const res = await fetch(
    `/mcp/${encodeURIComponent(name)}/authorize/${encodeURIComponent(attemptID)}`,
  );
  if (!res.ok) throw await httpError(res);
  return res.json();
}

export async function completeMcpAuth(name: string, attemptID: string, code?: string): Promise<void> {
  const res = await fetch(
    `/mcp/${encodeURIComponent(name)}/authorize/${encodeURIComponent(attemptID)}/complete`,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(code === undefined ? {} : { code }),
    },
  );
  if (!res.ok && res.status !== 404) throw await httpError(res);
}

export async function cancelMcpAuth(name: string, attemptID: string): Promise<void> {
  await fetch(`/mcp/${encodeURIComponent(name)}/authorize/${encodeURIComponent(attemptID)}`, {
    method: "DELETE",
  });
}

export type McpStatus = {
  name: string;
  url: string;
  oauth: boolean;
  authorized: boolean;
  disabled: boolean;
  configDisabled: boolean;
  personal: boolean;
  status: string;
};

export async function addMcp(input: {
  name: string;
  url: string;
  oauth: boolean;
  auth_server_metadata_url?: string;
}): Promise<void> {
  const res = await fetch("/mcp", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(input),
  });
  if (!res.ok) throw await httpError(res);
}

export async function deleteMcp(name: string): Promise<void> {
  const res = await fetch(`/mcp/${encodeURIComponent(name)}`, { method: "DELETE" });
  if (!res.ok && res.status !== 404) throw await httpError(res);
}

export async function setMcpDisabled(name: string, disabled: boolean): Promise<void> {
  const res = await fetch(`/mcp/${encodeURIComponent(name)}`, {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ disabled }),
  });
  if (!res.ok) throw await httpError(res);
}

export async function listMcp(): Promise<McpStatus[]> {
  const res = await fetch("/mcp");
  if (!res.ok) throw await httpError(res);
  return (await res.json()).data;
}

export async function provisionWorkspace(): Promise<void> {
  const res = await fetch("/workspace", { method: "POST" });
  if (!res.ok) throw await httpError(res);
}

export async function createSession(): Promise<string> {
  const res = await fetch("/sessions", { method: "POST" });
  if (!res.ok) throw await httpError(res);
  return (await res.json()).sessionId;
}

export const attachmentUrl = (sessionId: string, messageId: string, index: number, preview = false) =>
  `/sessions/${sessionId}/messages/${messageId}/files/${index}${preview ? "/preview" : ""}`;

export type OutgoingAttachment = { name: string; data: string };

export async function sendMessage(
  sessionId: string,
  input: { text: string; attachments: OutgoingAttachment[] },
  signal: AbortSignal,
  onEvent: (event: StreamEvent) => void,
): Promise<void> {
  const res = await fetch(`/sessions/${sessionId}/messages`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(input),
    signal,
  });
  if (!res.ok) throw await httpError(res);
  await readEvents(res.body!, onEvent);
}

export async function readEvents(body: ReadableStream<Uint8Array>, onEvent: (event: StreamEvent) => void): Promise<void> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const parsed = parseSse(buffer);
    buffer = parsed.rest;
    parsed.events.forEach(onEvent);
  }
}

export async function replyForm(sessionId: string, formId: string, answer: Record<string, unknown>): Promise<void> {
  const res = await fetch(`/sessions/${sessionId}/forms/${formId}/reply`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ answer }),
  });
  if (!res.ok) throw await formError(res);
}

export async function cancelForm(sessionId: string, formId: string): Promise<void> {
  const res = await fetch(`/sessions/${sessionId}/forms/${formId}/cancel`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({}),
  });
  if (!res.ok) throw await formError(res);
}

export type HistoryPage = {
  data: unknown[];
  cursor: { previous?: string; next?: string };
  // Only the first page carries the Session's pending Forms.
  forms?: PendingForm[];
};

export async function history(
  sessionId: string,
  query: { cursor?: string; limit?: number; order?: "asc" | "desc" } = {},
): Promise<HistoryPage> {
  const params = new URLSearchParams();
  if (query.cursor) params.set("cursor", query.cursor);
  if (query.limit !== undefined) params.set("limit", String(query.limit));
  if (query.order) params.set("order", query.order);
  const suffix = params.size ? `?${params}` : "";
  const res = await fetch(`/sessions/${sessionId}/messages${suffix}`);
  if (!res.ok) throw await httpError(res);
  return res.json();
}

export async function interrupt(sessionId: string): Promise<void> {
  const res = await fetch(`/sessions/${sessionId}/interrupt`, { method: "POST" });
  if (res.status === 404) return;
  if (!res.ok) throw await httpError(res);
}

export type SessionSummary = {
  id: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  archived?: number;
  running?: boolean;
};
export type SessionPage = { data: SessionSummary[]; cursor: { previous?: string; next?: string } };

export async function listSessions(query: { limit?: number; cursor?: string } = {}): Promise<SessionPage> {
  const params = new URLSearchParams();
  if (query.limit !== undefined) params.set("limit", String(query.limit));
  if (query.cursor) params.set("cursor", query.cursor);
  const suffix = params.size ? `?${params}` : "";
  const res = await fetch(`/sessions${suffix}`);
  if (!res.ok) throw await httpError(res);
  return res.json();
}

async function deleteError(res: Response): Promise<HttpError> {
  if (res.status === 409) {
    const body: FailureBody = await res.json().catch(() => ({}));
    return new HttpError(409, failureMessage(409, body));
  }
  if (res.status === 502) return new HttpError(502, "删除失败，请稍后重试");
  return formError(res);
}

export async function deleteSession(sessionId: string): Promise<void> {
  const res = await fetch(`/sessions/${sessionId}`, { method: "DELETE" });
  if (!res.ok) throw await deleteError(res);
}
