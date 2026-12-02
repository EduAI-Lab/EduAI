// @vitest-environment node
// #2262: an error part is added before `finish` only when no visible text came through.
import type { TextStreamPart, ToolSet } from "ai";
import { describe, expect, it } from "vitest";
import { EmptyModelReplyError, emptyReplyTransform } from "~/lib/ai/empty-reply-guard";

type Part = TextStreamPart<ToolSet>;

const finish = { type: "finish", finishReason: "stop" } as Part;

async function run(parts: Part[]): Promise<Part[]> {
  const transform = emptyReplyTransform()({ tools: {}, stopStream: () => {} });
  const out: Part[] = [];
  const source = new ReadableStream<Part>({
    start(controller) {
      for (const part of parts) controller.enqueue(part);
      controller.close();
    },
  });
  const reader = source.pipeThrough(transform).getReader();
  while (true) {
    const { done, value } = await reader.read();
    if (done) return out;
    out.push(value);
  }
}

describe("emptyReplyTransform (#2262)", () => {
  it("adds an EmptyModelReplyError part before finish when there is no text", async () => {
    const out = await run([finish]);
    expect(out).toEqual([{ type: "error", error: expect.any(EmptyModelReplyError) }, finish]);
  });

  it("counts whitespace and thinking as no text", async () => {
    const out = await run([{ type: "text-delta", textDelta: "<think>x</think>  " }, finish]);
    expect(out[1]).toMatchObject({ type: "error" });
  });

  it("passes a reply with text through unchanged", async () => {
    const parts: Part[] = [{ type: "text-delta", textDelta: "Hi" }, finish];
    expect(await run(parts)).toEqual(parts);
  });

  it.each([
    { type: "tool-call", toolCallId: "t1", toolName: "createCourseEnrollment", args: {} },
    {
      type: "tool-result",
      toolCallId: "t1",
      toolName: "createCourseEnrollment",
      args: {},
      result: {},
    },
  ] as Part[])("treats a tool-only turn ($type) as not empty", async (toolPart) => {
    const parts: Part[] = [toolPart, finish];
    expect(await run(parts)).toEqual(parts);
  });

  it("adds nothing when the stream already reported an error", async () => {
    const parts: Part[] = [{ type: "error", error: new Error("boom") }, finish];
    expect(await run(parts)).toEqual(parts);
  });
});
