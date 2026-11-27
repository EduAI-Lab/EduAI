-- A Core account that is deleted and recreated keeps its email but gets a new
-- id. The stale local row then blocked the new id's first-login upsert with a
-- unique violation, so every QM request for that user answered 503. The local
-- row exists only for FK integrity and nothing looks users up by email.
--
-- The unique index has no single name to drop. A database created by the
-- Prisma init migration has "users_email_key". One baselined from Sequelize
-- (scripts/baselineExistingDatabase.js skips init's DDL) has whatever its
-- models produced: a column-level `unique: true` made a "users_email_key"
-- constraint, which `sync({ alter: true })` could duplicate as
-- "users_email_key1", "users_email_key2", ..., and the later
-- `indexes: [{ unique: true, fields: ['email'] }]` made "users_email". So drop
-- every plain unique index on exactly (email), by catalog lookup rather than
-- by name, dropping the constraint where one owns the index.
DO $$
DECLARE
  idx record;
BEGIN
  FOR idx IN
    SELECT index_class.relname AS index_name, owning_constraint.conname AS constraint_name
    FROM pg_index ix
    JOIN pg_class table_class ON table_class.oid = ix.indrelid
    JOIN pg_namespace ns ON ns.oid = table_class.relnamespace
    JOIN pg_class index_class ON index_class.oid = ix.indexrelid
    JOIN pg_attribute email_col
      ON email_col.attrelid = table_class.oid AND email_col.attname = 'email'
    LEFT JOIN pg_constraint owning_constraint ON owning_constraint.conindid = ix.indexrelid
    WHERE ns.nspname = current_schema()
      AND table_class.relname = 'users'
      AND ix.indisunique
      AND NOT ix.indisprimary
      AND ix.indnatts = 1
      AND ix.indkey[0] = email_col.attnum
      AND ix.indexprs IS NULL
      AND ix.indpred IS NULL
  LOOP
    IF idx.constraint_name IS NOT NULL THEN
      EXECUTE format('ALTER TABLE %I.users DROP CONSTRAINT %I', current_schema(), idx.constraint_name);
    ELSE
      EXECUTE format('DROP INDEX %I.%I', current_schema(), idx.index_name);
    END IF;
  END LOOP;
END $$;

CREATE INDEX IF NOT EXISTS "users_email_idx" ON "users"("email");
