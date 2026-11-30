import { act } from "@testing-library/react";
import { hydrateRoot } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { ChatModelOption } from "~/components/chat/chat-view-types";
import { usePersistedChatModel } from "~/lib/chat/chat-model-preference";

const MODELS = [
  { id: "openai:gpt-4", name: "GPT-4", description: "", provider: "openai" },
  { id: "ollama:qwen", name: "Qwen", description: "", provider: "ollama" },
] satisfies ChatModelOption[];

function Probe({ navigatedModel }: { navigatedModel?: string }) {
  const [model] = usePersistedChatModel({
    userId: "user-1",
    chatModels: MODELS,
    routerAutoEnabled: false,
    navigatedModel,
  });
  return <span>{model}</span>;
}

afterEach(() => {
  window.localStorage.clear();
  document.body.innerHTML = "";
});

describe("usePersistedChatModel hydration (#2208)", () => {
  it("hydrates with the server's default, then applies the reload's history.state model", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const html = renderToString(<Probe navigatedModel="ollama:qwen" />);
    expect(html).toContain("openai:gpt-4");

    const container = document.createElement("div");
    container.innerHTML = html;
    document.body.appendChild(container);
    const recoverable = vi.fn();
    await act(async () => {
      hydrateRoot(container, <Probe navigatedModel="ollama:qwen" />, {
        onRecoverableError: recoverable,
      });
    });

    expect(recoverable).not.toHaveBeenCalled();
    expect(container.textContent).toBe("ollama:qwen");
    errors.mockRestore();
  });

  it("hydrates with the default, then applies the stored model", async () => {
    window.localStorage.setItem("eduai:chat-model:user-1", "ollama:qwen");
    const html = renderToString(<Probe />);
    const container = document.createElement("div");
    container.innerHTML = html;
    document.body.appendChild(container);
    const recoverable = vi.fn();
    await act(async () => {
      hydrateRoot(container, <Probe />, { onRecoverableError: recoverable });
    });
    expect(recoverable).not.toHaveBeenCalled();
    expect(container.textContent).toBe("ollama:qwen");
  });
});
