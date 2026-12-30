import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

// Run generators in separate processes because each owns its source discovery.
// Checks stage outputs outside the worktree and never replace developer changes.
const root = fileURLToPath(new URL("../../", import.meta.url));
const generators = [
  "apps/core/openapi/generate.mjs",
  "apps/core/openapi/extensions-v1.mjs",
  "scripts/openapi/build-extensions.mjs",
];
const contracts = [
  ["core.yaml", "apps/core/openapi/openapi.yaml"],
  ["extensions-v1.yaml", "apps/core/openapi/extensions-v1.yaml"],
  ["tutor.yaml", "apps/extensions/ai-tutor/openapi/openapi.yaml"],
  ["question-maker.yaml", "apps/extensions/question-maker/openapi/openapi.yaml"],
];

function run(output) {
  const env = { ...process.env };
  delete env.OPENAPI_OUTPUT_DIR;
  if (output) env.OPENAPI_OUTPUT_DIR = output;
  for (const generator of generators) {
    const result = spawnSync(process.execPath, [generator], { cwd: root, env, stdio: "inherit" });
    if (result.error) throw result.error;
    if (result.status !== 0) throw new Error(generator + " failed with status " + result.status);
  }
}

// Git may check out text with CRLF on Windows. Compare content consistently
// while retaining all other whitespace and ordering differences.
function content(path) {
  return readFileSync(path, "utf8").replace(/\r\n/g, "\n");
}

if (process.argv[2] === "--check") {
  const temporary = mkdtempSync(resolve(tmpdir(), "eduai-openapi-"));
  try {
    const first = resolve(temporary, "first");
    const second = resolve(temporary, "second");
    run(first);
    run(second);
    const errors = [];
    for (const [name, tracked] of contracts) {
      const generated = content(resolve(first, name));
      if (generated !== content(resolve(second, name)))
        errors.push(name + ": nondeterministic output");
      if (generated !== content(resolve(root, tracked)))
        errors.push(tracked + ": generated contract is stale");
    }
    if (errors.length)
      throw new Error(errors.join("\n") + "\nRun npm run openapi:generate and review the changes.");
    console.log("All OpenAPI contracts are reproducible and current.");
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
} else if (process.argv.length === 2) {
  run();
  console.log("OpenAPI contracts regenerated. Review the changes before committing.");
} else {
  throw new Error("Usage: generate.mjs [--check]");
}
