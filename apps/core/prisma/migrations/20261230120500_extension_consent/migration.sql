-- Choices are bound to an existing subject and immutable approval revision.
CREATE TABLE "extension_consent" (
  "extensionId" TEXT NOT NULL,
  "actorId" TEXT NOT NULL,
  "roleId" TEXT NOT NULL,
  "direction" TEXT NOT NULL CHECK ("direction" IN ('eduai_to_extension', 'extension_to_eduai')),
  "revision" INTEGER NOT NULL,
  "fields" TEXT[] NOT NULL,
  "version" INTEGER NOT NULL DEFAULT 1 CHECK ("version" > 0),
  "withdrawnAt" TIMESTAMP(3),
  "updatedAt" TIMESTAMP(3) NOT NULL,
  PRIMARY KEY ("extensionId", "actorId", "roleId", "direction", "revision"),
  FOREIGN KEY ("extensionId", "actorId") REFERENCES "extension_subject"("extensionId", "id") ON DELETE RESTRICT,
  FOREIGN KEY ("extensionId", "revision") REFERENCES "extension_registry_revision"("extensionId", "revision") ON DELETE RESTRICT
);
-- Audit rows carry decision metadata only and survive withdrawal.
CREATE TABLE "extension_consent_audit" (
  "id" TEXT PRIMARY KEY,
  "extensionId" TEXT NOT NULL,
  "actorId" TEXT NOT NULL,
  "roleId" TEXT NOT NULL,
  "direction" TEXT NOT NULL CHECK ("direction" IN ('eduai_to_extension', 'extension_to_eduai')),
  "revision" INTEGER NOT NULL,
  "version" INTEGER NOT NULL CHECK ("version" > 0),
  "action" TEXT NOT NULL CHECK ("action" IN ('edit', 'withdraw')),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY ("extensionId", "actorId") REFERENCES "extension_subject"("extensionId", "id") ON DELETE RESTRICT,
  FOREIGN KEY ("extensionId", "revision") REFERENCES "extension_registry_revision"("extensionId", "revision") ON DELETE RESTRICT
);
CREATE INDEX "extension_consent_audit_extensionId_actorId_createdAt_idx" ON "extension_consent_audit"("extensionId", "actorId", "createdAt");
