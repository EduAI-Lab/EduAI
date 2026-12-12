-- Keep both identities as plain IDs for cleanup even when the originating user or course disappears.
CREATE TABLE "student_preview_sessions" (
    "id" TEXT PRIMARY KEY, "courseId" TEXT NOT NULL, "testUserId" TEXT NOT NULL,
    "instructorUserId" TEXT NOT NULL, "instructorSessionId" TEXT, "testSessionId" TEXT,
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMP(3) NOT NULL, "endedAt" TIMESTAMP(3),
    CONSTRAINT "student_preview_sessions_instructorSessionId_fkey" FOREIGN KEY ("instructorSessionId") REFERENCES "session"("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "student_preview_sessions_testSessionId_fkey" FOREIGN KEY ("testSessionId") REFERENCES "session"("id") ON DELETE SET NULL ON UPDATE CASCADE
);
-- Pending cleanup owns the same slot as an active lease; another teacher cannot see the previous teacher's data.
CREATE UNIQUE INDEX "student_preview_sessions_courseId_key" ON "student_preview_sessions"("courseId");
CREATE UNIQUE INDEX "student_preview_sessions_testUserId_key" ON "student_preview_sessions"("testUserId");
CREATE UNIQUE INDEX "student_preview_sessions_instructorSessionId_key" ON "student_preview_sessions"("instructorSessionId");
CREATE UNIQUE INDEX "student_preview_sessions_testSessionId_key" ON "student_preview_sessions"("testSessionId");
CREATE INDEX "student_preview_sessions_expiresAt_idx" ON "student_preview_sessions"("expiresAt");