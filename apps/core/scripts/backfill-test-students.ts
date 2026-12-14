/** Idempotent rollout utility: report missing permanent learners by default, provision only on explicit opt-in. */
import prisma from "../app/lib/prisma.server";
import {
  courseTestStudentsEnabled,
  ensureCourseTestStudent,
} from "../app/lib/courses/test-student.server";

/** Use bounded pages and per-course transactions; reruns resume safely after interruption. */
async function main() {
  const args = process.argv.slice(2);
  if (args.some((arg) => !["--apply", "--dry-run"].includes(arg)) || args.length > 1) {
    throw new Error("Expected --dry-run (default) or --apply");
  }
  const apply = args.includes("--apply");
  if (apply && !courseTestStudentsEnabled()) throw new Error("Preview provisioning is not enabled");
  let after: string | undefined;
  let total = 0;
  for (;;) {
    const courses: { id: string }[] = await prisma.course.findMany({
      where: { deletedAt: null, testStudent: null, id: after ? { gt: after } : undefined },
      orderBy: { id: "asc" },
      select: { id: true },
      take: 100,
    });
    if (!courses.length) break;
    for (const course of courses) {
      if (apply) await prisma.$transaction((tx) => ensureCourseTestStudent(tx, course.id));
      total++;
      after = course.id;
    }
  }
  console.info(`${apply ? "Processed" : "Would provision"} ${total} courses.`);
}

// Always release the connection pool, including after a rejected provisioning transaction.
try {
  await main();
} catch (error) {
  console.error(error instanceof Error ? error.message : "Backfill failed");
  process.exitCode = 1;
} finally {
  await prisma.$disconnect();
}
