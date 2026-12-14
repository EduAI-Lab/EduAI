-- Additive foundation: no change to any existing user's role, credentials or enrollment.
ALTER TABLE "user" ADD COLUMN "isTestStudent" BOOLEAN NOT NULL DEFAULT false,
                   ADD COLUMN "testStudentCourseId" TEXT;

-- Multiple ordinary users may have NULL here, but a course has at most one synthetic learner.
CREATE UNIQUE INDEX "user_testStudentCourseId_key" ON "user"("testStudentCourseId");
ALTER TABLE "user" ADD CONSTRAINT "user_testStudentCourseId_fkey"
    FOREIGN KEY ("testStudentCourseId") REFERENCES "courses"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- A marked account cannot be promoted, or detached from its owner and treated as a real user.
ALTER TABLE "user" ADD CONSTRAINT "user_course_test_student_shape" CHECK (
    (NOT "isTestStudent" AND "testStudentCourseId" IS NULL) OR
    ("isTestStudent" AND "testStudentCourseId" IS NOT NULL AND "role" = 'STUDENT')
);