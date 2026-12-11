-- Long answer (LA) is folded into written response, stored as SA.
-- Postgres can't drop an enum value, so the type is rebuilt without LA.
CREATE TYPE "QuestionType_new" AS ENUM ('MCQ', 'SA');

ALTER TABLE "question_metadata"
  ALTER COLUMN "type" TYPE "QuestionType_new"
  USING (CASE WHEN "type"::text = 'LA' THEN 'SA' ELSE "type"::text END)::"QuestionType_new";

DROP TYPE "QuestionType";
ALTER TYPE "QuestionType_new" RENAME TO "QuestionType";
