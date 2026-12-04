INSERT INTO ai_providers (id, name, "displayName", description, "requiresApiKey", "updatedAt")
VALUES ('repro_vllm', 'vllm', 'vLLM', 'repro', false, now()) ON CONFLICT (name) DO UPDATE SET "isActive" = true;
INSERT INTO ai_models (id, "modelId", name, description, type, "updatedAt", "providerId")
VALUES ('repro_qwen', 'qwen2.5-7b-instruct', 'Qwen 7B', 'repro', 'CHAT', now(), (SELECT id FROM ai_providers WHERE name = 'vllm'))
ON CONFLICT (id) DO NOTHING;
