ALTER TABLE "question_banks" ADD COLUMN "topicIds" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];
ALTER TABLE "question_bank_memberships" ADD COLUMN "topicIds" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];
