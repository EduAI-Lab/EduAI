-- NULL means video input has not been verified. VIDEO is a generation type.
ALTER TABLE "ai_models" ADD COLUMN "supportsVideoInput" BOOLEAN;
