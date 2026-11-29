import { useSyncExternalStore } from "react";
import type { ChatClient, ChatState } from "./core/chat.ts";
import type { Message } from "./core/reply.ts";

export function useChat(client: ChatClient): ChatState {
  return useSyncExternalStore(client.subscribe, client.getSnapshot);
}

export function useMessages(client: ChatClient, id: string | null): Message[] {
  return useSyncExternalStore(client.subscribeMessages, () => client.getMessages(id));
}
