import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { ApiKeySettings } from "~/components/chat/api-key-settings";
import type { UserProviderSettings } from "~/lib/ai/providers";

const noKeys: UserProviderSettings = {};
const withOpenAIKey: UserProviderSettings = {
  openai: { apiKey: "sk-testkey12345", isEnabled: true },
};

const noConfigure = (_p: string) => false;
const onlyOpenAI = (p: string) => p === "openai";

const makeProps = (overrides: Partial<React.ComponentProps<typeof ApiKeySettings>> = {}) => ({
  open: true,
  onOpenChange: vi.fn(),
  apiKeys: noKeys,
  isProviderConfigured: noConfigure,
  onUpdateProvider: vi.fn(),
  onRemoveProvider: vi.fn(),
  ...overrides,
});

// ---------------------------------------------------------------------------
// Rendering
// ---------------------------------------------------------------------------

describe("ApiKeySettings — rendering", () => {
  it("renders OpenAI and Google provider tabs when open, with OpenAI selected by default", () => {
    render(<ApiKeySettings {...makeProps()} />);
    expect(screen.getByText("OpenAI API key")).toBeInTheDocument();
    expect(screen.queryByText("Google AI API key")).not.toBeInTheDocument();
    expect(screen.queryByText("Ollama (Local)")).not.toBeInTheDocument();
  });

  it("switches to the Google AI panel when Google AI provider is selected", async () => {
    render(<ApiKeySettings {...makeProps()} />);
    fireEvent.click(screen.getByRole("combobox"));
    const googleOption = await screen.findByRole("option", { name: "Google AI" });
    fireEvent.click(googleOption);
    await waitFor(() => expect(screen.getByText("Google AI API key")).toBeInTheDocument());
    expect(screen.queryByText("OpenAI API key")).not.toBeInTheDocument();
  });

  // #2205: any user can open this dialog from chat, so it carries no server setup note.
  it("leaves the server setup note out", () => {
    render(<ApiKeySettings {...makeProps()} />);
    expect(screen.queryByText(/OLLAMA_BASE_URL/)).not.toBeInTheDocument();
    expect(screen.queryByText(/docs\/rag-ai\/VLLM\.md/)).not.toBeInTheDocument();
  });

  it("renders nothing when closed", () => {
    render(<ApiKeySettings {...makeProps({ open: false })} />);
    expect(screen.queryByText("OpenAI API key")).not.toBeInTheDocument();
  });
});

// ---------------------------------------------------------------------------
// Unconfigured providers
// ---------------------------------------------------------------------------

describe("ApiKeySettings — unconfigured providers", () => {
  it("shows the Save OpenAI Key button for an unconfigured OpenAI provider on the OpenAI tab", () => {
    render(<ApiKeySettings {...makeProps()} />);
    expect(screen.getByRole("button", { name: /save openai key/i })).toBeInTheDocument();
  });

  it("disables the Save OpenAI Key button when the input is empty", () => {
    render(<ApiKeySettings {...makeProps()} />);
    expect(screen.getByRole("button", { name: /save openai key/i })).toBeDisabled();
  });

  it("enables the Save OpenAI Key button after typing a key", () => {
    render(<ApiKeySettings {...makeProps()} />);
    fireEvent.change(screen.getByPlaceholderText("sk-..."), {
      target: { value: "sk-mykey" },
    });
    expect(screen.getByRole("button", { name: /save openai key/i })).not.toBeDisabled();
  });

  it("calls onUpdateProvider with the key when Save OpenAI Key is clicked", () => {
    const onUpdateProvider = vi.fn();
    render(<ApiKeySettings {...makeProps({ onUpdateProvider })} />);
    fireEvent.change(screen.getByPlaceholderText("sk-..."), {
      target: { value: "sk-mykey" },
    });
    fireEvent.click(screen.getByRole("button", { name: /save openai key/i }));
    expect(onUpdateProvider).toHaveBeenCalledWith("openai", {
      apiKey: "sk-mykey",
      isEnabled: true,
    });
  });

  it("shows the Save Google AI Key button after selecting the Google AI provider", async () => {
    render(<ApiKeySettings {...makeProps()} />);
    fireEvent.click(screen.getByRole("combobox"));
    const googleOption = await screen.findByRole("option", { name: "Google AI" });
    fireEvent.click(googleOption);
    await waitFor(() =>
      expect(screen.getByRole("button", { name: /save google ai key/i })).toBeInTheDocument(),
    );
  });

  it("selects OpenCode Go and saves its account-scoped key", async () => {
    const onUpdateProvider = vi.fn();
    render(<ApiKeySettings {...makeProps({ onUpdateProvider })} />);
    fireEvent.click(screen.getByRole("combobox"));
    fireEvent.click(await screen.findByRole("option", { name: "OpenCode Go" }));

    const input = await screen.findByPlaceholderText("OpenCode Go API key");
    expect(screen.getByText(/requires an opencode go subscription/i)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "OpenCode Go setup" })).toHaveAttribute(
      "href",
      "https://opencode.ai/docs/go/",
    );
    fireEvent.change(input, { target: { value: "opencode-secret" } });
    fireEvent.click(screen.getByRole("button", { name: /save opencode go key/i }));

    expect(onUpdateProvider).toHaveBeenCalledWith("opencode", {
      apiKey: "opencode-secret",
      isEnabled: true,
    });
  });
});

// ---------------------------------------------------------------------------
// Configured provider
// ---------------------------------------------------------------------------

describe("ApiKeySettings — configured provider", () => {
  it("shows an Active badge for a configured provider", () => {
    render(
      <ApiKeySettings
        {...makeProps({ apiKeys: withOpenAIKey, isProviderConfigured: onlyOpenAI })}
      />,
    );
    expect(screen.getByText("Active")).toBeInTheDocument();
  });

  it("renders a readOnly masked input for a configured provider", () => {
    render(
      <ApiKeySettings
        {...makeProps({ apiKeys: withOpenAIKey, isProviderConfigured: onlyOpenAI })}
      />,
    );
    // Dialog portals render into document.body, not the render container
    const readonlyInput = document.body.querySelector("input[readonly]");
    expect(readonlyInput).toBeInTheDocument();
    expect(readonlyInput).toHaveAttribute("type", "password");
  });

  it("switches the key input to type=text when the show key button is clicked", () => {
    render(
      <ApiKeySettings
        {...makeProps({ apiKeys: withOpenAIKey, isProviderConfigured: onlyOpenAI })}
      />,
    );
    const readonlyInput = document.body.querySelector("input[readonly]")!;
    // Eye button is first in the configured provider row
    const [eyeBtn] = screen.getAllByRole("button");
    fireEvent.click(eyeBtn);
    expect(readonlyInput).toHaveAttribute("type", "text");
  });

  it("calls onRemoveProvider with the provider id when the delete button is clicked", () => {
    const onRemoveProvider = vi.fn();
    render(
      <ApiKeySettings
        {...makeProps({
          apiKeys: withOpenAIKey,
          isProviderConfigured: onlyOpenAI,
          onRemoveProvider,
        })}
      />,
    );
    // Trash button is second (eye button is first) among all buttons
    const [, trashBtn] = screen.getAllByRole("button");
    fireEvent.click(trashBtn);
    expect(onRemoveProvider).toHaveBeenCalledWith("openai");
  });
});
