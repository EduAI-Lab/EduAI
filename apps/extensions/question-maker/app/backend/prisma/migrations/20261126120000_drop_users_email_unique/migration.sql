-- A Core account that is deleted and recreated keeps its email but gets a new
-- id. The stale local row then blocked the new id's first-login upsert with a
-- unique violation, so every QM request for that user answered 503. The local
-- row exists only for FK integrity and nothing looks users up by email.
DROP INDEX "users_email_key";

CREATE INDEX "users_email_idx" ON "users"("email");
