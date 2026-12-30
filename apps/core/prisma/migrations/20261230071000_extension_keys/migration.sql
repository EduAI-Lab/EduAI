-- Credentials are additive and bound to an immutable approved revision.
ALTER TABLE "extension_registry" ADD COLUMN "credentialEpoch" INTEGER NOT NULL DEFAULT 0
  CHECK ("credentialEpoch" >= 0);
CREATE TABLE "extension_key" (
  "id" TEXT PRIMARY KEY,
  "extensionId" TEXT NOT NULL,
  "revision" INTEGER NOT NULL CHECK ("revision" > 0),
  "credentialEpoch" INTEGER NOT NULL CHECK ("credentialEpoch" >= 0),
  "verifier" TEXT NOT NULL CHECK ("verifier" ~ '^[0-9a-f]{64}$'),
  "displayPrefix" TEXT NOT NULL,
  "restrictions" JSONB NOT NULL CHECK (jsonb_typeof("restrictions") = 'object'),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "expiresAt" TIMESTAMP(3) NOT NULL,
  "previousKeyId" TEXT,
  "overlapUntil" TIMESTAMP(3),
  "revokedAt" TIMESTAMP(3),
  "revokedReason" TEXT,
  CHECK ("expiresAt" > "createdAt"),
  CHECK ("overlapUntil" IS NULL OR "overlapUntil" <= "expiresAt"),
  CHECK ("previousKeyId" IS NULL OR "previousKeyId" <> "id"),
  FOREIGN KEY ("extensionId","revision") REFERENCES "extension_registry_revision"("extensionId","revision") ON DELETE RESTRICT,
  UNIQUE ("extensionId","id"),
  UNIQUE ("extensionId","previousKeyId"),
  FOREIGN KEY ("extensionId","previousKeyId") REFERENCES "extension_key"("extensionId","id") ON DELETE RESTRICT
);
CREATE INDEX "extension_key_extensionId_expiresAt_idx" ON "extension_key"("extensionId","expiresAt");
