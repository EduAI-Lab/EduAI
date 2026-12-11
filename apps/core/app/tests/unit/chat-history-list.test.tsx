import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ChatHistoryList } from "~/components/chat/chat-history-list";
import type { ChatHistoryItem } from "~/hooks/api/use-chat-history";

const { mockApiFetch, mockToastError } = vi.hoisted(() => ({
  mockApiFetch: vi.fn(),
  mockToastError: vi.fn(),
}));

vi.mock("~/hooks/api/config", () => ({ apiFetch: mockApiFetch }));
vi.mock("sonner", () => ({ toast: { error: mockToastError } }));

const chat = {
  id: "chat-1",
  title: "Pilot conversation",
  preview: null,
  courseId: "course-1",
  courseCode: "COSC 101",
  courseName: "Introduction to Computer Science",
  userId: "user-1",
  userName: "Student",
  userEmail: "student@example.com",
  messageCount: 2,
  createdAt: "2026-08-30T00:00:00.000Z",
  updatedAt: "2026-08-30T00:00:00.000Z",
} satisfies ChatHistoryItem;

describe("ChatHistoryList deletion", () => {
  beforeEach(() => vi.clearAllMocks());

  it("confirms first and surfaces a failed delete without refreshing", async () => {
    mockApiFetch.mockRejectedValueOnce(new Error("network unavailable"));
    const onRefresh = vi.fn();

    render(
      <ChatHistoryList
        chats={[chat]}
        isLoading={false}
        error={null}
        activeChatId={chat.id}
        onSelect={vi.fn()}
        onNewChat={vi.fn()}
        onRefresh={onRefresh}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Delete conversation" }));
    expect(mockApiFetch).not.toHaveBeenCalled();
    expect(screen.getByRole("alertdialog")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Delete" }));

    await waitFor(() =>
      expect(mockToastError).toHaveBeenCalledWith("Could not delete conversation", {
        description: "network unavailable",
      }),
    );
    expect(onRefresh).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.getByRole("button", { name: /Pilot conversation/ })).toBeInTheDocument();
  });
});

describe("ChatHistoryList rename (#2302)", () => {
  beforeEach(() => vi.clearAllMocks());

  const renderList = (onRefresh = vi.fn().mockResolvedValue(undefined)) =>
    render(
      <ChatHistoryList
        chats={[chat]}
        isLoading={false}
        error={null}
        activeChatId={null}
        onSelect={vi.fn()}
        onNewChat={vi.fn()}
        onRefresh={onRefresh}
      />,
    );

  it("starts an untitled chat's rename empty, with the preview only as a placeholder", () => {
    render(
      <ChatHistoryList
        chats={[{ ...chat, title: null, preview: "What is recursion?" }]}
        isLoading={false}
        error={null}
        activeChatId={null}
        onSelect={vi.fn()}
        onNewChat={vi.fn()}
        onRefresh={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Rename conversation" }));
    const input = screen.getByRole("textbox", { name: "Conversation title" });
    expect(input).toHaveValue("");
    expect(input).toHaveAttribute("placeholder", "What is recursion?");
  });

  it("saves on Enter via PATCH and refreshes the list", async () => {
    mockApiFetch.mockResolvedValueOnce({ chat: { id: chat.id, title: "Recursion notes" } });
    const onRefresh = vi.fn().mockResolvedValue(undefined);
    renderList(onRefresh);

    fireEvent.click(screen.getByRole("button", { name: "Rename conversation" }));
    const input = screen.getByRole("textbox", { name: "Conversation title" });
    expect(input).toHaveValue("Pilot conversation");
    fireEvent.change(input, { target: { value: "  Recursion notes " } });
    fireEvent.keyDown(input, { key: "Enter" });

    await waitFor(() => expect(onRefresh).toHaveBeenCalled());
    expect(mockApiFetch).toHaveBeenCalledWith("/api/chats/chat-1", {
      method: "PATCH",
      body: JSON.stringify({ title: "Recursion notes" }),
    });
    await waitFor(() =>
      expect(screen.queryByRole("textbox", { name: "Conversation title" })).toBeNull(),
    );
  });

  it("shows the server error and keeps the editor open", async () => {
    mockApiFetch.mockRejectedValueOnce(new Error("Title must be 80 characters or fewer"));
    const onRefresh = vi.fn();
    renderList(onRefresh);

    fireEvent.click(screen.getByRole("button", { name: "Rename conversation" }));
    fireEvent.keyDown(screen.getByRole("textbox", { name: "Conversation title" }), {
      key: "Enter",
    });

    await waitFor(() =>
      expect(mockToastError).toHaveBeenCalledWith("Could not rename conversation", {
        description: "Title must be 80 characters or fewer",
      }),
    );
    expect(onRefresh).not.toHaveBeenCalled();
    expect(screen.getByRole("textbox", { name: "Conversation title" })).toBeInTheDocument();
  });

  it("cancels on Escape without saving", () => {
    renderList();
    fireEvent.click(screen.getByRole("button", { name: "Rename conversation" }));
    fireEvent.keyDown(screen.getByRole("textbox", { name: "Conversation title" }), {
      key: "Escape",
    });
    expect(screen.queryByRole("textbox", { name: "Conversation title" })).toBeNull();
    expect(mockApiFetch).not.toHaveBeenCalled();
  });
});

describe("ChatHistoryList refresh", () => {
  it("keeps the rows on screen during a background refresh", () => {
    render(
      <ChatHistoryList
        chats={[chat]}
        isLoading
        error={null}
        activeChatId={null}
        onSelect={vi.fn()}
        onNewChat={vi.fn()}
        onRefresh={vi.fn()}
      />,
    );
    expect(screen.getByRole("button", { name: /Pilot conversation/ })).toBeInTheDocument();
  });
});
