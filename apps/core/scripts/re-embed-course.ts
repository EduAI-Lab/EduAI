/**
 * Re-embed all course materials for a course (after dimension / provider change).
 * Run from apps/core:
 *   npm run re-embed:course -- --list
 *   npm run re-embed:course -- <courseId-or-code>
 *   npm run re-embed:course -- --cloud-indexed   (every course last indexed by a cloud model)
 *
 * See docs/rag-ai/EMBEDDINGS.md
 */
import { readFileSync, existsSync } from "node:fs";
import { resolve } from "node:path";
import {
  isIndexBlockedByCloudPolicy,
  loadEffectiveEmbeddingSettings,
  reEmbedCourseMaterials,
  resolveEffectiveEmbeddingSettings,
} from "../app/lib/ai/embedding";
import { areCloudProvidersEnabled } from "../app/lib/ai/cloud-providers.server";
import prisma from "../app/lib/prisma.server";

function loadEnvFile() {
  const envPath = resolve(process.cwd(), ".env");
  if (!existsSync(envPath)) return;
  for (const line of readFileSync(envPath, "utf8").split("\n")) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eq = trimmed.indexOf("=");
    if (eq === -1) continue;
    const key = trimmed.slice(0, eq).trim();
    let value = trimmed.slice(eq + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    if (!(key in process.env)) process.env[key] = value;
  }
}

async function listCourses(): Promise<void> {
  const courses = await prisma.course.findMany({
    orderBy: { code: "asc" },
    select: {
      id: true,
      code: true,
      name: true,
      _count: { select: { materials: true } },
    },
  });

  if (courses.length === 0) {
    console.log("No courses in the database.");
    return;
  }

  console.log("Courses (use id or code with re-embed:course):\n");
  for (const c of courses) {
    console.log(`  ${c.code.padEnd(16)}  ${c.name}  (${c._count.materials} materials)`);
    console.log(`    id: ${c.id}`);
  }
}

async function reEmbedOne(course: { id: string; code: string; name: string }): Promise<boolean> {
  const settings = await loadEffectiveEmbeddingSettings(course.id);
  console.log("[re-embed] starting", {
    courseId: course.id,
    code: course.code,
    title: course.name,
    provider: settings.provider,
    model: settings.model,
    dimension: process.env.EMBEDDING_DIMENSION ?? "1024",
  });
  const result = await reEmbedCourseMaterials(course.id);
  console.log("[re-embed] done", result);
  return result.failed.length === 0;
}

async function reEmbedCloudIndexed(): Promise<boolean> {
  if (await areCloudProvidersEnabled()) {
    console.error(
      "Cloud AI providers are on, so cloud-indexed courses still work. Turn them off first.",
    );
    return false;
  }
  const candidates = await prisma.course.findMany({
    where: { materials: { some: { deletedAt: null } } },
    orderBy: { code: "asc" },
    select: {
      id: true,
      code: true,
      name: true,
      embeddingProvider: true,
      embeddingModel: true,
      embeddedWithProvider: true,
      embeddedWithModel: true,
      lastEmbeddedAt: true,
    },
  });
  // Same test RAG uses to skip a course while cloud is off, so this fixes exactly those.
  const courses = candidates.filter((course) =>
    isIndexBlockedByCloudPolicy(course, resolveEffectiveEmbeddingSettings(course, false), false),
  );
  if (courses.length === 0) {
    console.log("No courses are indexed by a cloud embedding model.");
    return true;
  }
  let ok = true;
  for (const course of courses) {
    if (!(await reEmbedOne(course))) ok = false;
  }
  return ok;
}

async function resolveCourse(ref: string) {
  const byId = await prisma.course.findUnique({
    where: { id: ref },
    select: { id: true, code: true, name: true },
  });
  if (byId) return byId;

  // `code` is not unique on its own (see @@unique([code, startDate, section])),
  // so resolve the first course matching the code.
  const byCode = await prisma.course.findFirst({
    where: { code: ref },
    select: { id: true, code: true, name: true },
  });
  if (byCode) return byCode;

  const needle = ref.toLowerCase();
  const suggestions = await prisma.course.findMany({
    where: {
      OR: [
        { code: { contains: ref, mode: "insensitive" } },
        { name: { contains: ref, mode: "insensitive" } },
      ],
    },
    orderBy: { code: "asc" },
    take: 10,
    select: { id: true, code: true, name: true },
  });

  return { notFound: true as const, ref, suggestions };
}

async function main() {
  loadEnvFile();

  const arg = process.argv[2]?.trim();
  if (!arg || arg === "--list" || arg === "-l") {
    if (!arg) {
      console.error("Usage:");
      console.error("  npm run re-embed:course -- --list");
      console.error("  npm run re-embed:course -- <courseId-or-code>");
      console.error("  npm run re-embed:course -- --cloud-indexed");
      process.exit(1);
    }
    await listCourses();
    return;
  }

  if (arg === "--cloud-indexed") {
    if (!(await reEmbedCloudIndexed())) process.exit(1);
    return;
  }

  const resolved = await resolveCourse(arg);

  if ("notFound" in resolved) {
    console.error(`Course not found: ${resolved.ref}`);
    console.error(
      "(Lookup accepts the internal id or exact course code, e.g. COSC 111 — not a partial nickname.)",
    );
    if (resolved.suggestions.length > 0) {
      console.error("\nDid you mean one of these?");
      for (const c of resolved.suggestions) {
        console.error(`  ${c.code} — ${c.name}`);
        console.error(`    npm run re-embed:course -- ${JSON.stringify(c.code)}`);
      }
    } else {
      console.error("\nRun `npm run re-embed:course -- --list` to see all courses.");
    }
    process.exit(1);
  }

  if (!(await reEmbedOne(resolved))) process.exit(1);
}

main()
  .catch((err) => {
    console.error("[re-embed] failed:", err);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
