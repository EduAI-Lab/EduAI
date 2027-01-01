-- Phase 1 is additive. Deferred pointers allow an extension and its first revision
-- to be created in one transaction while enforcing tenant isolation at commit.
CREATE TABLE "extension_registry" (
  "id" TEXT PRIMARY KEY,
  "ownerId" TEXT NOT NULL,
  "clientReference" TEXT,
  "status" TEXT NOT NULL CHECK ("status" IN ('DRAFT','PENDING','ACTIVE','SUSPENDED','REJECTED','REVOKED')),
  "version" INTEGER NOT NULL DEFAULT 1 CHECK ("version" > 0),
  "approvedRevision" INTEGER,
  "candidateRevision" INTEGER,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL
);
CREATE UNIQUE INDEX "extension_registry_ownerId_clientReference_key" ON "extension_registry"("ownerId","clientReference");
CREATE INDEX "extension_registry_ownerId_status_idx" ON "extension_registry"("ownerId","status");
CREATE TABLE "extension_registry_revision" (
  "extensionId" TEXT NOT NULL REFERENCES "extension_registry"("id") ON DELETE RESTRICT,
  "revision" INTEGER NOT NULL CHECK ("revision" > 0),
  "status" TEXT NOT NULL CHECK ("status" IN ('DRAFT','PENDING','APPROVED','REJECTED','SUPERSEDED')),
  "policy" JSONB NOT NULL CHECK (jsonb_typeof("policy") = 'object'),
  "decidedBy" TEXT,
  "decidedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY ("extensionId","revision"),
  CHECK (("decidedBy" IS NULL) = ("decidedAt" IS NULL))
);
ALTER TABLE "extension_registry" ADD CONSTRAINT "extension_registry_approved_fk"
  FOREIGN KEY ("id","approvedRevision") REFERENCES "extension_registry_revision"("extensionId","revision")
  DEFERRABLE INITIALLY DEFERRED;
ALTER TABLE "extension_registry" ADD CONSTRAINT "extension_registry_candidate_fk"
  FOREIGN KEY ("id","candidateRevision") REFERENCES "extension_registry_revision"("extensionId","revision")
  DEFERRABLE INITIALLY DEFERRED;
CREATE TABLE "extension_registry_callback" (
  "extensionId" TEXT NOT NULL,
  "revision" INTEGER NOT NULL,
  "url" TEXT NOT NULL,
  PRIMARY KEY ("extensionId","revision","url"),
  FOREIGN KEY ("extensionId","revision") REFERENCES "extension_registry_revision"("extensionId","revision") ON DELETE RESTRICT
);
