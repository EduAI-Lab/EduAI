export type PreviewTurn = { role: "user" | "assistant"; content: string };

export const PREVIEW_MESSAGE_LIMIT = 8000;

export type PreviewChatLimits = { messageChars: number; totalChars: number; messageCount: number };

export function buildPreviewChatHistory(
  history: PreviewTurn[],
  question: string,
  limits: PreviewChatLimits,
): PreviewTurn[] {
  const latest: PreviewTurn = { role: "user", content: question };
  const recent: PreviewTurn[] = [];
  let remaining = limits.totalChars - latest.content.length;
  for (
    let index = history.length - 2;
    index >= 0 && recent.length + 3 <= limits.messageCount;
    index -= 2
  ) {
    const user = history[index];
    const assistant = history[index + 1];
    if (user.role !== "user" || assistant.role !== "assistant") break;
    const prompt = user.content.slice(0, limits.messageChars).trim();
    const reply = assistant.content.slice(0, limits.messageChars).trim();
    if (!prompt || !reply || prompt.length + reply.length > remaining) break;
    remaining -= prompt.length + reply.length;
    recent.unshift({ ...user, content: prompt }, { ...assistant, content: reply });
  }
  return [...recent, latest];
}
