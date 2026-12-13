-- Keep only opaque identity/lease IDs after cleanup. A late first write must encounter the closed receipt.
CREATE TABLE "PreviewWriteFence" (
  "leaseId" TEXT PRIMARY KEY,
  "testUserId" TEXT NOT NULL,
  "courseId" TEXT NOT NULL,
  "closed" BOOLEAN NOT NULL DEFAULT false
);
CREATE INDEX "PreviewWriteFence_testUserId_closed_idx" ON "PreviewWriteFence"("testUserId", "closed");

-- A real submission can refresh analytics while another user is previewing.
ALTER TABLE "ActivityFeedback" ADD COLUMN "isPreview" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "Submission" ADD COLUMN "isPreview" BOOLEAN NOT NULL DEFAULT false;