import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// #2384: the supervisor sees the answer key but only checked drafts for leaks,
// so it approved Guide me drafts that steered students toward a wrong option.
const prismaDir = join(dirname(fileURLToPath(import.meta.url)), "../../prisma");
const MIGRATION = "20261217000000_supervisor_prompt_answer_key_check";

// The seed is TypeScript, the migration SQL; read both as text so the test
// needs neither a database nor a TS loader. Normalize CRLF from autocrlf checkouts.
const read = (path) => readFileSync(join(prismaDir, path), "utf8").replace(/\r\n/g, "\n");

function seededSupervisorPrompt() {
  const match = read("seed.ts").match(
    /slug: "supervisor-prompt",[\s\S]*?systemPrompt: `([\s\S]*?)`,/,
  );
  if (!match) throw new Error("supervisor-prompt not found in seed.ts");
  return match[1];
}

function migratedSupervisorPrompt() {
  const match = read(`migrations/${MIGRATION}/migration.sql`).match(
    /SET "systemPrompt" = '((?:[^']|'')*)'/,
  );
  if (!match) throw new Error("systemPrompt update not found in migration");
  return match[1].replace(/''/g, "'");
}

describe("supervisor-prompt answer key rule (#2384)", () => {
  it("tells the supervisor to reject drafts that contradict the answer key", () => {
    const prompt = seededSupervisorPrompt();
    expect(prompt).toMatch(/ANSWER KEY/);
    expect(prompt).toMatch(/contradict/i);
    expect(prompt).toMatch(/already matches the key/i);
  });

  it("migrates existing databases to the same prompt the seed writes", () => {
    // Deploys run seed:if-empty, so only the migration reaches existing databases.
    expect(migratedSupervisorPrompt()).toBe(seededSupervisorPrompt());
  });
});
