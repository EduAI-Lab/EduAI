/** Shared display order for the model editor and the expandable inventory row. */
export const capabilityLabels = [
  ["supportsImages", "Vision"],
  ["supportsVideoInput", "Video input"],
  ["supportsTools", "Function calling"],
  ["supportsParallelTools", "Parallel tool calling"],
  ["supportsStructuredOutput", "Structured JSON output"],
  ["supportsReasoning", "Reasoning"],
  ["supportsAudioInput", "Audio input"],
  ["supportsStreaming", "Streaming"],
] as const;
