// edu-dev1 schedules only the status probe in its persistent worker. This one-shot
// uses the active Core release so the expiry predicate cannot drift between jobs.
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const moduleUrl = pathToFileURL(resolve("app/lib/auth/temporary-test-users.server.ts"));
const { reapExpiredTemporaryTestUsers } = await import(moduleUrl.href);
const { default: prisma } = await import(pathToFileURL(resolve("app/lib/prisma.server.ts")).href);
try {
  const count = await reapExpiredTemporaryTestUsers();
  console.log("Expired temporary students deleted", count);
} finally {
  await prisma.$disconnect();
}
