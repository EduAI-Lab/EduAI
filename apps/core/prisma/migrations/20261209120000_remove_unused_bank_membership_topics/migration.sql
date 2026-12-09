BEGIN;
LOCK TABLE "question_bank_memberships" IN ACCESS EXCLUSIVE MODE;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM "question_bank_memberships" WHERE cardinality("topicIds") > 0) THEN
    RAISE EXCEPTION 'Question bank membership topics contain data';
  END IF;
END
$$;

ALTER TABLE "question_bank_memberships" DROP COLUMN "topicIds";
COMMIT;
