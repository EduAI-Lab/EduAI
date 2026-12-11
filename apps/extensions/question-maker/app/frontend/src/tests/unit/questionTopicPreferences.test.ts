import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import {
  loadQuestionTopicPreferences,
  saveQuestionTopicPreferences,
} from "@/lib/questionTopicPreferences";

const topics = [{ id: "trees" }, { id: "sorting" }, { id: "graphs" }];
const chosen = { primaryTopicId: "sorting", secondaryTopicIds: ["graphs"] };
beforeEach(() => localStorage.clear());
afterEach(() => vi.restoreAllMocks());

describe("question topic preferences", () => {
  it("remembers clearing topics without auto-selecting the first course topic", () => {
    saveQuestionTopicPreferences("alice", 5, { primaryTopicId: "", secondaryTopicIds: [] });
    expect(loadQuestionTopicPreferences("alice", 5, topics)).toEqual({
      primaryTopicId: "",
      secondaryTopicIds: [],
    });
  });
  it("restores both primary and secondary selections", () => {
    saveQuestionTopicPreferences("alice", 5, chosen);
    expect(loadQuestionTopicPreferences("alice", 5, topics)).toEqual(chosen);
  });
  it("restores the latest choice, including clearing secondary topics", () => {
    saveQuestionTopicPreferences("alice", 5, chosen);
    const latest = { primaryTopicId: "graphs", secondaryTopicIds: [] };
    saveQuestionTopicPreferences("alice", 5, latest);
    expect(loadQuestionTopicPreferences("alice", 5, topics)).toEqual(latest);
  });
  it("keeps independent remembered choices for two accounts and two courses", () => {
    const other = { primaryTopicId: "graphs", secondaryTopicIds: ["trees"] };
    saveQuestionTopicPreferences("alice", 5, chosen);
    saveQuestionTopicPreferences("alice", 6, other);
    saveQuestionTopicPreferences("bob", 5, other);
    expect(loadQuestionTopicPreferences("alice", 5, topics)).toEqual(chosen);
    expect(loadQuestionTopicPreferences("alice", 6, topics)).toEqual(other);
    expect(loadQuestionTopicPreferences("bob", 5, topics)).toEqual(other);
  });
  it("does not write a preference before the account is known", () => {
    const write = vi.spyOn(Storage.prototype, "setItem");
    saveQuestionTopicPreferences(undefined, 5, chosen);
    expect(write).not.toHaveBeenCalled();
  });
  it("isolates selections by user and course", () => {
    saveQuestionTopicPreferences("alice", 5, chosen);
    const defaults = { primaryTopicId: "", secondaryTopicIds: [] };
    expect(loadQuestionTopicPreferences("bob", 5, topics)).toEqual(defaults);
    expect(loadQuestionTopicPreferences("alice", 6, topics)).toEqual(defaults);
    expect(loadQuestionTopicPreferences(undefined, 5, topics)).toEqual(defaults);
  });
  it("drops deleted topics, duplicates and the primary topic from secondary selections", () => {
    saveQuestionTopicPreferences("alice", 5, {
      primaryTopicId: "deleted",
      secondaryTopicIds: ["graphs", "graphs", "trees", "deleted"],
    });
    expect(loadQuestionTopicPreferences("alice", 5, topics)).toEqual({
      primaryTopicId: "",
      secondaryTopicIds: ["graphs", "trees"],
    });
    expect(loadQuestionTopicPreferences("alice", 5, [])).toEqual({
      primaryTopicId: "",
      secondaryTopicIds: [],
    });
  });
  it.each(["broken JSON", '{"primaryTopicId":123,"secondaryTopicIds":[false,"graphs"]}'])(
    "handles invalid storage: %s",
    (value) => {
      vi.spyOn(Storage.prototype, "getItem").mockReturnValue(value);
      expect(loadQuestionTopicPreferences("alice", 5, topics)).toEqual({
        primaryTopicId: "",
        secondaryTopicIds: value.startsWith("{") ? ["graphs"] : [],
      });
    },
  );
  it("keeps authoring available when storage access is blocked", () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    expect(() => saveQuestionTopicPreferences("alice", 5, chosen)).not.toThrow();
    expect(loadQuestionTopicPreferences("alice", 5, topics)).toEqual({
      primaryTopicId: "",
      secondaryTopicIds: [],
    });
  });
});
