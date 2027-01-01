-- Existing users receive no developer grant or temporary identity marker.
ALTER TABLE "user"
  ADD COLUMN "hasDeveloperAccess" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "isTemporaryTestUser" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "temporaryTestUserExpiresAt" TIMESTAMP(3);
-- Temporary identities must always be restricted student previews with a deadline.
ALTER TABLE "user" ADD CONSTRAINT "user_temporary_test_identity_check" CHECK (
  NOT "isTemporaryTestUser" OR (
    "isTestStudent" AND "role" = 'STUDENT' AND NOT "hasDeveloperAccess"
    AND "temporaryTestUserExpiresAt" IS NOT NULL AND "testStudentCourseId" IS NULL
  )
);
CREATE INDEX "user_isTemporaryTestUser_temporaryTestUserExpiresAt_idx"
  ON "user"("isTemporaryTestUser", "temporaryTestUserExpiresAt");
