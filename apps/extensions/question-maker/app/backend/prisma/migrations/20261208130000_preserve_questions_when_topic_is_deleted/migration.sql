ALTER TABLE "question_metadata"
    DROP CONSTRAINT "question_metadata_primary_topic_id_fkey",
    ADD CONSTRAINT "question_metadata_primary_topic_id_fkey"
        FOREIGN KEY ("primary_topic_id") REFERENCES "topics"("id")
        ON DELETE SET NULL ON UPDATE CASCADE;
