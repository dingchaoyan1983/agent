import { useMemo, useSyncExternalStore } from "react";
import { browserPlatform } from "./browserPlatform.ts";
import { createChatClient, type ChatClient, type ChatState } from "./core/chat.ts";
import { latestSubagentIds, type Message } from "./core/reply.ts";

export const chat: ChatClient = createChatClient({ platform: browserPlatform });

export function useChat(): ChatState {
  return useSyncExternalStore(chat.subscribe, chat.getSnapshot);
}

export function useRunning(): Set<string> {
  return useSyncExternalStore(chat.subscribe, () => chat.getSnapshot().running);
}

export function useMessages(id: string | null): Message[] {
  return useSyncExternalStore(chat.subscribeMessages, () => chat.getMessages(id));
}

export function useLiveSubagentIds(): Set<string> {
  const messages = useMessages(chat.getSnapshot().sessionId);
  return useMemo(() => latestSubagentIds(messages), [messages]);
}

if (import.meta.hot) import.meta.hot.dispose(() => chat.dispose());
