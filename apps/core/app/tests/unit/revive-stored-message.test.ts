import { describe, it, expect } from "vitest";
import {
  INCOMPLETE_REPLY_MODEL_NOTE,
  messageToText,
  reviveStoredMessage,
  toLearnerTranscript,
  withIncompleteReplyNote,
} from "~/lib/chat/revive-message.server";
import { encodeTextDataUrl } from "~/lib/chat/chat-attachments";

/**
 * Regression tests for chat-history restore rendering. The DB has accumulated
 * several historical content shapes from past save bugs; revive must flatten all
 * of them to the real markdown text so restore + read-only transcript never show
 * a blank bubble, "[object Object]", or a raw JSON blob.
 */
describe("messageToText", () => {
  it("returns a plain string as-is", () => {
    expect(messageToText("**hi**")).toBe("**hi**");
  });

  it("extracts text from an AI-SDK content array (Shape 1)", () => {
    expect(messageToText([{ type: "text", text: "**Knapsack**" }])).toBe("**Knapsack**");
  });

  it("unwraps a double-serialized message object in a text field (Shape 2)", () => {
    const inner = JSON.stringify({
      id: "msg-1",
      role: "assistant",
      content: [{ type: "text", text: "Yes, **ADHD Assist Mode is on.**" }],
    });
    expect(messageToText([{ type: "text", text: inner }])).toBe("Yes, **ADHD Assist Mode is on.**");
  });

  it("reads UIMessage parts", () => {
    expect(messageToText({ parts: [{ type: "text", text: "hello" }] })).toBe("hello");
  });

  it("returns empty string for null/undefined", () => {
    expect(messageToText(null)).toBe("");
    expect(messageToText(undefined)).toBe("");
  });
});

describe("reviveStoredMessage", () => {
  it("recovers array content and exposes both content + parts as text", () => {
    const revived = reviveStoredMessage({
      messageId: "m1",
      role: "assistant",
      content: {
        id: "x",
        role: "assistant",
        content: [{ type: "text", text: "real answer" }],
      },
    });
    expect(revived.content).toBe("real answer");
    expect(revived.parts).toEqual([{ type: "text", text: "real answer" }]);
    expect(revived.id).toBe("x");
  });

  it("recovers double-serialized assistant message", () => {
    const inner = JSON.stringify({
      role: "assistant",
      content: [{ type: "text", text: "recovered" }],
    });
    const revived = reviveStoredMessage({
      messageId: "m2",
      role: "assistant",
      content: {
        id: "y",
        role: "assistant",
        parts: [{ type: "text", text: inner }],
      },
    });
    expect(revived.content).toBe("recovered");
  });

  it("keeps clean string content untouched", () => {
    const revived = reviveStoredMessage({
      messageId: "m3",
      role: "user",
      content: { id: "z", role: "user", content: "hello." },
    });
    expect(revived.content).toBe("hello.");
  });

  it("falls back to messageId/role when missing", () => {
    const revived = reviveStoredMessage({
      messageId: "m4",
      role: "user",
      content: "plain",
    });
    expect(revived.id).toBe("m4");
    expect(revived.role).toBe("user");
    expect(revived.content).toBe("plain");
  });

  it("preserves validated resolved-model metadata on assistant messages", () => {
    const revived = reviveStoredMessage({
      messageId: "m5",
      role: "assistant",
      content: {
        id: "m5",
        role: "assistant",
        content: "answer",
        metadata: { resolvedModelId: "openai:gpt-4o" },
      },
    });

    expect(revived.metadata).toEqual({
      resolvedModelId: "openai:gpt-4o",
      wasAutoRouted: false,
    });
  });

  it("preserves the auto-routed flag across reload (#829 regression)", () => {
    const revived = reviveStoredMessage({
      messageId: "m8",
      role: "assistant",
      content: {
        id: "m8",
        role: "assistant",
        content: "answer",
        metadata: {
          resolvedModelId: "vllm:qwen2.5-7b-instruct",
          wasAutoRouted: true,
        },
      },
    });

    expect(revived.metadata).toEqual({
      resolvedModelId: "vllm:qwen2.5-7b-instruct",
      wasAutoRouted: true,
    });
  });

  it("preserves durable long-output-cap metadata on assistant messages", () => {
    const revived = reviveStoredMessage({
      messageId: "m6",
      role: "assistant",
      content: {
        id: "m6",
        role: "assistant",
        content: "truncated answer",
        metadata: {
          resolvedModelId: "openai:gpt-4o",
          hitLongOutputCap: true,
        },
      },
    });

    expect(revived.metadata).toEqual({
      resolvedModelId: "openai:gpt-4o",
      wasAutoRouted: false,
      hitLongOutputCap: true,
    });
  });

  it("preserves the long-output-cap flag without resolved-model metadata", () => {
    const revived = reviveStoredMessage({
      messageId: "m7",
      role: "assistant",
      content: {
        content: "truncated answer",
        metadata: { hitLongOutputCap: true },
      },
    });

    expect(revived.metadata).toEqual({ hitLongOutputCap: true });
  });

  it("drops malformed or non-assistant resolved-model metadata", () => {
    const malformed = reviveStoredMessage({
      messageId: "m8",
      role: "assistant",
      content: {
        content: "answer",
        metadata: { resolvedModelId: "not-a-registry-id" },
      },
    });
    const user = reviveStoredMessage({
      messageId: "m9",
      role: "user",
      content: {
        content: "question",
        metadata: { resolvedModelId: "openai:gpt-4o" },
      },
    });

    expect(malformed).not.toHaveProperty("metadata");
    expect(user).not.toHaveProperty("metadata");
  });

  it("restores the course-scope redirect flag on assistant messages", () => {
    const revived = reviveStoredMessage({
      messageId: "m8",
      role: "assistant",
      content: {
        id: "m8",
        role: "assistant",
        content: "That looks outside the scope of this course.",
        metadata: { courseScopeRedirect: true },
      },
    });

    expect(revived.metadata).toEqual({ courseScopeRedirect: true });
  });

  it("does not restore the course-scope redirect flag on non-assistant messages", () => {
    const revived = reviveStoredMessage({
      messageId: "m9",
      role: "user",
      content: {
        content: "question",
        metadata: { courseScopeRedirect: true },
      },
    });

    expect(revived).not.toHaveProperty("metadata");
  });

  it("preserves a recorded Assist mode across reload, distinguishing true/false from legacy-absent (#1671)", () => {
    const assistOn = reviveStoredMessage({
      messageId: "m11",
      role: "assistant",
      content: {
        id: "m11",
        role: "assistant",
        content: "answer",
        metadata: { adhdAssist: true },
      },
    });
    const assistOff = reviveStoredMessage({
      messageId: "m12",
      role: "assistant",
      content: {
        id: "m12",
        role: "assistant",
        content: "answer",
        metadata: { adhdAssist: false },
      },
    });
    const legacyRow = reviveStoredMessage({
      messageId: "m13",
      role: "assistant",
      content: { id: "m13", role: "assistant", content: "answer" },
    });

    expect(assistOn.metadata).toEqual({ adhdAssist: true });
    // A stored `false` must survive as `false`, not be dropped like an
    // absent value would be — otherwise the consuming layout couldn't tell
    // "Assist was off" apart from "this row predates the field".
    expect(assistOff.metadata).toEqual({ adhdAssist: false });
    expect(legacyRow).not.toHaveProperty("metadata");
  });

  it("does not restore the Assist flag on non-assistant messages", () => {
    const revived = reviveStoredMessage({
      messageId: "m14",
      role: "user",
      content: { content: "question", metadata: { adhdAssist: true } },
    });

    expect(revived).not.toHaveProperty("metadata");
  });

  it("preserves both resolved-model and course-scope-redirect metadata together", () => {
    const revived = reviveStoredMessage({
      messageId: "m10",
      role: "assistant",
      content: {
        id: "m10",
        role: "assistant",
        content: "That looks outside the scope of this course.",
        metadata: {
          resolvedModelId: "openai:gpt-4o",
          courseScopeRedirect: true,
        },
      },
    });

    expect(revived.metadata).toEqual({
      resolvedModelId: "openai:gpt-4o",
      wasAutoRouted: false,
      courseScopeRedirect: true,
    });
  });
});

describe("reviveStoredMessage — attachments (#1902)", () => {
  const attachment = {
    name: "notes.md",
    contentType: "text/plain",
    url: encodeTextDataUrl("body"),
  };

  it("keeps a user message's text attachments", () => {
    const revived = reviveStoredMessage({
      messageId: "u1",
      role: "user",
      content: {
        id: "u1",
        role: "user",
        content: "see file",
        experimental_attachments: [attachment],
      },
    });
    expect(revived.experimental_attachments).toEqual([attachment]);
  });

  it("drops malformed or image attachments", () => {
    const revived = reviveStoredMessage({
      messageId: "u1",
      role: "user",
      content: {
        id: "u1",
        role: "user",
        content: "x",
        experimental_attachments: [
          { name: "p.png", contentType: "image/png", url: "data:image/png;base64,AA" },
        ],
      },
    });
    expect(revived).not.toHaveProperty("experimental_attachments");
  });

  it("never adds attachments to an assistant message", () => {
    const revived = reviveStoredMessage({
      messageId: "a1",
      role: "assistant",
      content: {
        id: "a1",
        role: "assistant",
        content: "ok",
        experimental_attachments: [attachment],
      },
    });
    expect(revived).not.toHaveProperty("experimental_attachments");
  });

  it("keeps only valid text attachments, dropping ones with invalid decodable URLs", () => {
    const revived = reviveStoredMessage({
      messageId: "u2",
      role: "user",
      content: {
        id: "u2",
        role: "user",
        content: "mixed attachments",
        experimental_attachments: [
          attachment,
          { name: "bad.txt", contentType: "text/plain", url: "https://x" },
        ],
      },
    });
    expect(revived.experimental_attachments).toEqual([attachment]);
  });
});

describe("reviveStoredMessage — course-material sources (#1936)", () => {
  it("carries an assistant turn's ragSources back to the client", () => {
    const revived = reviveStoredMessage({
      messageId: "m1",
      role: "assistant",
      content: { content: "answer", metadata: { ragSources: ["301_1_Intro"] } },
    });
    expect(revived.metadata).toEqual({ ragSources: ["301_1_Intro"] });
  });

  it("does not attach ragSources to a user turn", () => {
    const revived = reviveStoredMessage({
      messageId: "m2",
      role: "user",
      content: { content: "question", metadata: { ragSources: ["301_1_Intro"] } },
    });
    expect(revived.metadata).toBeUndefined();
  });
});

describe("ragTopics and the learner transcript (#1963)", () => {
  it("carries a student turn's topics back with its file titles", () => {
    const revived = reviveStoredMessage({
      messageId: "m1",
      role: "assistant",
      content: { content: "answer", metadata: { ragSources: ["L14.pdf"], ragTopics: ["Labs"] } },
    });

    expect(revived.metadata).toEqual({ ragSources: ["L14.pdf"], ragTopics: ["Labs"] });
  });

  it("keeps a student turn's Based-on materials and topics (#2304)", () => {
    const [current, legacy, plain] = toLearnerTranscript(
      [
        reviveStoredMessage({
          messageId: "m1",
          role: "assistant",
          content: { content: "a", metadata: { ragSources: ["L14.pdf"], ragTopics: ["Labs"] } },
        }),
        reviveStoredMessage({
          messageId: "m2",
          role: "assistant",
          content: { content: "b (Source: W1.pdf)", metadata: { ragSources: ["W1.pdf"] } },
        }),
        reviveStoredMessage({ messageId: "m3", role: "user", content: { content: "q" } }),
      ],
      new Set(["Labs"]),
      new Set(["L14.pdf", "W1.pdf"]),
    );

    expect(current.metadata).toEqual({ ragSources: ["L14.pdf"], ragTopics: ["Labs"] });
    expect(legacy.metadata).toEqual({ ragSources: ["W1.pdf"] });
    expect(legacy.content).toBe("b");
    expect(plain.metadata).toBeUndefined();
  });

  it("cuts the model's own file citations from a student's transcript text", () => {
    const [preFileList, listed, question] = toLearnerTranscript(
      [
        // A pre-#1936 turn: the only trace of the file is the citation in its text.
        reviveStoredMessage({
          messageId: "m1",
          role: "assistant",
          content: {
            content: "Trees are hierarchical (Source: Week 3 Lecture.pdf).\n\nSources:\n- L14.pdf",
          },
        }),
        reviveStoredMessage({
          messageId: "m2",
          role: "assistant",
          content: {
            content: "Graphs have edges.\n\nSource: W1.pdf",
            metadata: { ragSources: ["W1.pdf"] },
          },
        }),
        reviveStoredMessage({
          messageId: "m3",
          role: "user",
          content: { content: "(Source: my notes)" },
        }),
      ],
      new Set(),
      new Set(["W1.pdf"]),
    );

    expect(preFileList.content).toBe("Trees are hierarchical.");
    expect(preFileList.parts).toEqual([{ type: "text", text: "Trees are hierarchical." }]);
    expect(preFileList.metadata).toBeUndefined();
    expect(listed.content).toBe("Graphs have edges.");
    expect(listed.metadata).toEqual({ ragSources: ["W1.pdf"] });
    // A student's own words are theirs to see as written.
    expect(question.content).toBe("(Source: my notes)");
    expect(JSON.stringify(preFileList)).not.toMatch(/Week 3 Lecture|L14\.pdf/);
  });

  it("drops a topic hidden from students since the turn was answered (#2002)", () => {
    const [turn] = toLearnerTranscript(
      [
        reviveStoredMessage({
          messageId: "m1",
          role: "assistant",
          content: {
            content: "a",
            metadata: { ragSources: ["L14.pdf"], ragTopics: ["Labs", "Exams"] },
          },
        }),
      ],
      new Set(["Labs"]),
      new Set(["L14.pdf"]),
    );

    expect(turn.metadata).toEqual({ ragSources: ["L14.pdf"], ragTopics: ["Labs"] });
  });

  it("drops a Based-on file hidden from students since the turn was answered (#2304)", () => {
    const [turn] = toLearnerTranscript(
      [
        reviveStoredMessage({
          messageId: "m1",
          role: "assistant",
          content: {
            content: "a",
            metadata: {
              ragSources: ["Week 3 (slides 3–5)", "Midterm 2 – Answer Key (pages 1–3)", "L14.pdf"],
              ragTopics: ["Labs"],
            },
          },
        }),
      ],
      new Set(["Labs"]),
      new Set(["Week 3", "L14.pdf"]),
    );

    expect(turn.metadata).toEqual({
      ragSources: ["Week 3 (slides 3–5)", "L14.pdf"],
      ragTopics: ["Labs"],
    });
  });
});

describe("a reply cut off mid-stream (#2269)", () => {
  const stored = {
    id: "a1",
    role: "assistant",
    content: "Recursion is when",
    metadata: { finishReason: "error", incomplete: true },
  };

  it("revives the incomplete marker", () => {
    const revived = reviveStoredMessage({ messageId: "a1", role: "assistant", content: stored });
    expect(revived.metadata).toEqual({ incomplete: true });
  });

  it("gives the model the reply with a cut-off note, in content and the last text part", () => {
    const noted = withIncompleteReplyNote({
      ...stored,
      parts: [
        { type: "text", text: "Recursion is when" },
        { type: "tool-invocation", toolInvocation: {} },
      ],
    });
    expect(noted.content).toBe(`Recursion is when\n\n${INCOMPLETE_REPLY_MODEL_NOTE}`);
    expect(noted.parts[0]).toEqual({
      type: "text",
      text: `Recursion is when\n\n${INCOMPLETE_REPLY_MODEL_NOTE}`,
    });
    expect(noted.parts[1]).toEqual({ type: "tool-invocation", toolInvocation: {} });
  });

  it("leaves finished replies and user turns unchanged", () => {
    const finished = { ...stored, metadata: { finishReason: "stop" } };
    expect(withIncompleteReplyNote(finished)).toBe(finished);
    const user = { ...stored, role: "user" };
    expect(withIncompleteReplyNote(user)).toBe(user);
  });
});
