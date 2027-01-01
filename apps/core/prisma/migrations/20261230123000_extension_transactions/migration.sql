-- Preserve withdrawn assignments for attribution while allowing a fresh grant.
CREATE TABLE "extension_assignment" (
  "id" TEXT NOT NULL,
  "extensionId" TEXT NOT NULL,
  "actorId" TEXT NOT NULL,
  "roleId" TEXT NOT NULL,
  "resourceId" TEXT NOT NULL,
  "revision" INTEGER NOT NULL,
  "grantedBy" TEXT NOT NULL,
  "type" TEXT NOT NULL,
  "startsAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "expiresAt" TIMESTAMP(3),
  "version" INTEGER NOT NULL DEFAULT 1,
  "revokedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "extension_assignment_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "extension_assignment_subject_fkey" FOREIGN KEY ("extensionId", "actorId") REFERENCES "extension_subject"("extensionId", "id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "extension_assignment_policy_fkey" FOREIGN KEY ("extensionId", "revision") REFERENCES "extension_registry_revision"("extensionId", "revision") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "extension_assignment_interval_check" CHECK ("expiresAt" IS NULL OR "expiresAt" > "startsAt")
);
CREATE UNIQUE INDEX "extension_assignment_extensionId_id_key" ON "extension_assignment"("extensionId", "id");
CREATE UNIQUE INDEX "extension_assignment_identity_key" ON "extension_assignment"("extensionId", "id", "actorId", "roleId", "resourceId");
CREATE INDEX "extension_assignment_tuple_idx" ON "extension_assignment"("extensionId", "actorId", "roleId", "resourceId");
-- Only active assignments must be unique; historical records remain immutable.
CREATE UNIQUE INDEX "extension_assignment_active_tuple_key" ON "extension_assignment"("extensionId", "actorId", "roleId", "resourceId") WHERE "revokedAt" IS NULL;
ALTER TABLE "extension_grant" ADD COLUMN "assignmentId" TEXT, ADD COLUMN "assignmentVersion" INTEGER;
ALTER TABLE "extension_grant" ADD CONSTRAINT "extension_grant_assignment_fkey" FOREIGN KEY ("extensionId", "assignmentId") REFERENCES "extension_assignment"("extensionId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Reservations remain after replay data is purged, preventing duplicate dispatch.
CREATE TABLE "extension_transaction" (
  "id" TEXT NOT NULL,
  "extensionId" TEXT NOT NULL,
  "keyId" TEXT NOT NULL,
  "actorId" TEXT NOT NULL,
  "roleId" TEXT NOT NULL,
  "resourceId" TEXT NOT NULL,
  "operation" TEXT NOT NULL,
  "idempotencyKey" TEXT NOT NULL,
  "requestHash" TEXT NOT NULL,
  "policyVersion" INTEGER NOT NULL,
  "assignmentId" TEXT NOT NULL,
  "assignmentVersion" INTEGER NOT NULL,
  "status" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "extension_transaction_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "extension_transaction_assignment_fkey" FOREIGN KEY ("extensionId", "assignmentId", "actorId", "roleId", "resourceId") REFERENCES "extension_assignment"("extensionId", "id", "actorId", "roleId", "resourceId") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "extension_transaction_key_fkey" FOREIGN KEY ("extensionId", "keyId") REFERENCES "extension_key"("extensionId", "id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "extension_transaction_idempotency_key" ON "extension_transaction"("extensionId", "actorId", "operation", "idempotencyKey");
CREATE INDEX "extension_transaction_actor_idx" ON "extension_transaction"("extensionId", "actorId", "createdAt");
CREATE TABLE "extension_transaction_attempt" (
  "id" TEXT NOT NULL,
  "transactionId" TEXT NOT NULL,
  "attempt" INTEGER NOT NULL,
  "status" TEXT NOT NULL,
  "reason" TEXT,
  "providerReference" TEXT,
  "usage" JSONB,
  "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "finishedAt" TIMESTAMP(3),
  CONSTRAINT "extension_transaction_attempt_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "extension_transaction_attempt_transaction_fkey" FOREIGN KEY ("transactionId") REFERENCES "extension_transaction"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "extension_transaction_attempt_number_key" ON "extension_transaction_attempt"("transactionId", "attempt");
-- UTC minute buckets are shared across instances and independent of credential rotation.
CREATE TABLE "extension_quota_bucket" (
  "extensionId" TEXT NOT NULL,
  "dimension" TEXT NOT NULL,
  "subject" TEXT NOT NULL,
  "windowStart" TIMESTAMP(3) NOT NULL,
  "count" INTEGER NOT NULL DEFAULT 0,
  CONSTRAINT "extension_quota_bucket_pkey" PRIMARY KEY ("extensionId", "dimension", "subject", "windowStart"),
  CONSTRAINT "extension_quota_bucket_count_check" CHECK ("count" >= 0),
  CONSTRAINT "extension_quota_bucket_minute_check" CHECK ("windowStart" = date_trunc('minute', "windowStart"))
);
