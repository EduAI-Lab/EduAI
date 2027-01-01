-- Never null a removed account's internal restriction reference or infer links by email.
CREATE TABLE "extension_subject" (
 "consentVersion" INTEGER NOT NULL DEFAULT 0 CHECK ("consentVersion" >= 0),
 "id" TEXT PRIMARY KEY, "extensionId" TEXT NOT NULL REFERENCES "extension_registry"("id") ON DELETE RESTRICT,
 "coreUserId" TEXT, "issuer" TEXT, "externalRef" TEXT, "blocked" BOOLEAN NOT NULL DEFAULT false,
 "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
 CHECK (("issuer" IS NULL) = ("externalRef" IS NULL)),
 CHECK ("blocked" OR "coreUserId" IS NOT NULL OR "issuer" IS NOT NULL),
 UNIQUE ("extensionId","id"), UNIQUE ("extensionId","issuer","externalRef"), UNIQUE ("extensionId","coreUserId")
);
-- A digest shared across purposes cannot be consumed twice.
CREATE TABLE "extension_proof" (
 "digest" TEXT PRIMARY KEY, "extensionId" TEXT NOT NULL REFERENCES "extension_registry"("id") ON DELETE RESTRICT,
 "kind" TEXT NOT NULL, "data" JSONB NOT NULL, "expiresAt" TIMESTAMP(3) NOT NULL,
 "consumedAt" TIMESTAMP(3), "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX "extension_proof_expiresAt_idx" ON "extension_proof"("expiresAt");
-- Composite references prevent cross-application grants.
CREATE TABLE "extension_grant" (
 "consentVersion" INTEGER NOT NULL DEFAULT 0 CHECK ("consentVersion" >= 0),
 "digest" TEXT PRIMARY KEY, "extensionId" TEXT NOT NULL, "actorId" TEXT NOT NULL,
 "keyId" TEXT NOT NULL, "revision" INTEGER NOT NULL, "credentialEpoch" INTEGER NOT NULL,
 "roleId" TEXT NOT NULL, "resourceId" TEXT NOT NULL, "scopes" TEXT[] NOT NULL,
 "sessionId" TEXT, "sourceSession" TEXT, "expiresAt" TIMESTAMP(3) NOT NULL, "revokedAt" TIMESTAMP(3),
 "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
 CHECK ("sessionId" IS NOT NULL OR "sourceSession" IS NOT NULL),
 FOREIGN KEY ("extensionId","actorId") REFERENCES "extension_subject"("extensionId","id") ON DELETE RESTRICT,
 FOREIGN KEY ("extensionId","keyId") REFERENCES "extension_key"("extensionId","id") ON DELETE RESTRICT,
 FOREIGN KEY ("extensionId","revision") REFERENCES "extension_registry_revision"("extensionId","revision") ON DELETE RESTRICT
);
CREATE INDEX "extension_grant_extensionId_actorId_idx" ON "extension_grant"("extensionId","actorId");
CREATE INDEX "extension_grant_extensionId_sourceSession_idx" ON "extension_grant"("extensionId","sourceSession");
CREATE INDEX "extension_grant_expiresAt_idx" ON "extension_grant"("expiresAt");
