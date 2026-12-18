-- Concurrent partial edits can each pass the application check against stale
-- values. PostgreSQL enforces the final pair while allowing either to be unset.
ALTER TABLE "ai_models" ADD CONSTRAINT "ai_models_request_window_check"
  CHECK ("maxTokens" <= "contextWindowTokens");
