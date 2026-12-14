import { expect, it } from "vitest";
import { resolvePreviewChatLimits } from "~/lib/chat/student-preview-limits.server";
import { buildPreviewChatHistory, type PreviewTurn } from "~/lib/chat/student-preview-history";

it("bounds long model replies without altering the displayed conversation", () => {
  const turns: PreviewTurn[] = Array.from({ length: 15 }, () => [
    { role: "user" as const, content: "Question" },
    { role: "assistant" as const, content: "x".repeat(10_000) },
  ]).flat();
  const history = buildPreviewChatHistory(turns, "Follow-up", resolvePreviewChatLimits());
  expect(turns[1].content).toHaveLength(10_000);
  expect(history[1].content).toHaveLength(8000);
  expect(history.reduce((total, turn) => total + turn.content.length, 0)).toBeLessThanOrEqual(
    64_000,
  );
  expect(history.at(-1)).toEqual({ role: "user", content: "Follow-up" });
  expect(history.length % 2).toBe(1);
});

it("honors lower server per-message and transcript bounds", () => {
  const limits = resolvePreviewChatLimits({
    maxBodyBytes: 1000,
    maxMessageChars: 15,
    maxTotalMessageChars: 36,
    maxMessages: 3,
  });
  const turns: PreviewTurn[] = [
    { role: "user", content: "p".repeat(80) },
    { role: "assistant", content: "r".repeat(80) },
  ];
  const result = buildPreviewChatHistory(turns, "Next", limits);
  expect(result.map((turn) => turn.content.length)).toEqual([15, 15, 4]);
});

it("leaves room for a short question with a 1 KiB request limit", () => {
  const limits = resolvePreviewChatLimits({
    maxBodyBytes: 1024,
    maxMessageChars: 8000,
    maxTotalMessageChars: 64_000,
    maxMessages: 100,
  });
  expect(limits.messageCount).toBeLessThan(25);
  expect(limits.messageChars).toBeGreaterThan(0);
  expect(buildPreviewChatHistory([], "Explain a loop", limits)).toEqual([
    { role: "user", content: "Explain a loop" },
  ]);
});
