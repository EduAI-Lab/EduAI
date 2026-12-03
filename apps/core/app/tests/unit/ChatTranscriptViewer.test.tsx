import { describe, it, expect } from "vitest";
import { render, screen } from "@testing-library/react";
import { createMemoryRouter, RouterProvider } from "react-router";
import { ChatTranscriptViewer } from "~/components/chat/chat-transcript-viewer";

function renderViewer(props: React.ComponentProps<typeof ChatTranscriptViewer>) {
  const router = createMemoryRouter([{ path: "/", element: <ChatTranscriptViewer {...props} /> }], {
    initialEntries: ["/"],
  });
  return render(<RouterProvider router={router} />);
}

describe("ChatTranscriptViewer", () => {
  it("renders the read-only banner", () => {
    renderViewer({ messages: [] });
    expect(screen.getByText("Read-only transcript")).toBeInTheDocument();
    expect(screen.getByText("View only")).toBeInTheDocument();
  });

  it("notes a saved reply that was cut off (#2269)", () => {
    renderViewer({
      messages: [
        { id: "u1", role: "user", content: "Explain recursion." },
        {
          id: "a1",
          role: "assistant",
          content: "Recursion is when",
          metadata: { incomplete: true },
        },
      ],
    });
    expect(screen.getByText("This reply was cut off.")).toBeInTheDocument();
  });

  it("shows empty state when no messages", () => {
    renderViewer({ messages: [] });
    expect(screen.getByText("No messages")).toBeInTheDocument();
  });

  it("does NOT render a continue button when continueChatId is omitted", () => {
    renderViewer({ messages: [] });
    expect(screen.queryByText("Continue in chat")).not.toBeInTheDocument();
  });

  it("does NOT render a continue button when continueChatId is undefined", () => {
    renderViewer({ messages: [], continueChatId: undefined });
    expect(screen.queryByText("Continue in chat")).not.toBeInTheDocument();
  });

  it("renders a 'Continue in chat' link to the route-based chat URL when continueChatId is provided", () => {
    renderViewer({ messages: [], continueChatId: "chat-abc-123" });
    const link = screen.getByText("Continue in chat").closest("a");
    expect(link).toBeInTheDocument();
    expect(link).toHaveAttribute("href", "/chat/chat-abc-123");
  });

  it("shows a stored Assistive Mode reply in its Assist format (#2212)", async () => {
    const content = "**Top summary**\n- Overfitting memorises noise.\n\n**Next?** Want an example?";
    renderViewer({
      messages: [
        { id: "a1", role: "assistant", content, metadata: { adhdAssist: true } },
        {
          id: "a2",
          role: "assistant",
          content: content.replace("memorises", "fits"),
          metadata: { adhdAssist: false },
        },
      ],
    });
    expect(await screen.findByText(/TLDR/)).toBeInTheDocument();
    expect(screen.getByText(/Top summary/)).toBeInTheDocument();
    expect(screen.getAllByText(/TLDR/)).toHaveLength(1);
  });

  it("shows the loading spinner when isLoading is true", () => {
    const { container } = renderViewer({ messages: [], isLoading: true });
    // Spinner is an SVG with animate-spin class; check the container for it
    expect(container.querySelector(".animate-spin")).toBeInTheDocument();
    expect(screen.queryByText("No messages")).not.toBeInTheDocument();
  });
});
