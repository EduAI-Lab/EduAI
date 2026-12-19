-- Unknown capabilities stay NULL until a deployment reports them.
ALTER TABLE "ai_models"
  ADD COLUMN "supportsParallelTools" BOOLEAN,
  ADD COLUMN "supportsStructuredOutput" BOOLEAN,
  ADD COLUMN "supportsReasoning" BOOLEAN,
  ADD COLUMN "supportsAudioInput" BOOLEAN,
  ADD COLUMN "contextWindowTokens" INTEGER;
