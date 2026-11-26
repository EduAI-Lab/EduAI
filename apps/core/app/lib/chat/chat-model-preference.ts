import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import { isBrowser } from "@eduai/ui/runtime-env";

import type { ChatModelOption } from "~/components/chat/chat-view-types";
import { defaultChatModelId } from "~/lib/chat-auto-model";

export const CHAT_MODEL_PREFERENCE_KEY = "eduai:chat-model";

function storageKey(userId: string): string {
  return `${CHAT_MODEL_PREFERENCE_KEY}:${userId}`;
}

export function readStoredChatModel(userId: string): string | null {
  if (!isBrowser()) return null;
  try {
    return window.localStorage.getItem(storageKey(userId));
  } catch {
    return null;
  }
}

export function storeChatModel(userId: string, modelId: string): void {
  if (!isBrowser()) return;
  try {
    window.localStorage.setItem(storageKey(userId), modelId);
  } catch {
    // Private browsing / quota: the choice just won't survive a reload.
  }
}

/** The first candidate still in the allowed model list, else the default (#2208). */
export function resolveChatModel(
  candidates: Array<string | null | undefined>,
  chatModels: ChatModelOption[],
  routerAutoEnabled: boolean,
): string {
  const allowed = candidates.find(
    (id): id is string => !!id && chatModels.some((model) => model.id === id),
  );
  return allowed ?? defaultChatModelId(chatModels, routerAutoEnabled);
}

const noopSubscribe = () => () => {};

/**
 * Selected chat model, remembered per user across reloads and new chats (#2208).
 * Hydration renders the default like the server did (a reload keeps the
 * navigated model in history.state); storage and state are applied after mount.
 */
export function usePersistedChatModel({
  userId,
  chatModels,
  routerAutoEnabled,
  navigatedModel,
}: {
  userId: string;
  chatModels: ChatModelOption[];
  routerAutoEnabled: boolean;
  navigatedModel?: string;
}) {
  const hydrating = useSyncExternalStore(
    noopSubscribe,
    () => false,
    () => true,
  );
  const [selectedModel, setSelectedModelState] = useState(() =>
    resolveChatModel(hydrating ? [] : [navigatedModel], chatModels, routerAutoEnabled),
  );

  useEffect(() => {
    setSelectedModelState(
      resolveChatModel(
        [navigatedModel, readStoredChatModel(userId)],
        chatModels,
        routerAutoEnabled,
      ),
    );
    // Mount-only: later changes come from the user via setSelectedModel.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const setSelectedModel = useCallback(
    (modelId: string) => {
      setSelectedModelState(modelId);
      storeChatModel(userId, modelId);
    },
    [userId],
  );

  return [selectedModel, setSelectedModel] as const;
}
