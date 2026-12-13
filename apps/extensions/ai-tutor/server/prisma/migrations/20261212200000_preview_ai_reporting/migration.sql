-- Mark transient conversations at write time so oversight can filter before counting or paging.
ALTER TABLE "AiChatSession" ADD COLUMN "isPreview" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "AiInteractionTrace" ADD COLUMN "isPreview" BOOLEAN NOT NULL DEFAULT false;

-- Older fenced sessions may still be awaiting their cleanup receipt during an upgrade.
UPDATE "AiChatSession" s SET "isPreview" = true
WHERE EXISTS (SELECT 1 FROM "PreviewWriteFence" f WHERE f."testUserId" = s."userId");
UPDATE "AiInteractionTrace" t SET "isPreview" = true
WHERE EXISTS (SELECT 1 FROM "PreviewWriteFence" f WHERE f."testUserId" = t."userId");