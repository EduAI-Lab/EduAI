/** Read-only capability report. Null means the probe was inconclusive. */
export function checkModel(
  base: string,
  key: string,
  model: string,
  request?: typeof fetch,
  mode?: "chat" | "embedding" | "conflict",
): Promise<{
  review: boolean;
  card?: string;
  task?: string;
  reason?: string;
  type?: "CHAT" | "EMBEDDING";
  dimensions?: number | null;
  streaming?: boolean | null;
  image?: boolean | null;
  video?: boolean | null;
}>;
