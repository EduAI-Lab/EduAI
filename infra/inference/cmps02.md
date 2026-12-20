# CMPS02 host

Core on edu-dev1 verified the authenticated edge on 2026-12-19. It advertised
`qwen4-35b-a3b` (262,144 input tokens) and `qwen3.8-27b-instruct`
(65,536).

The backend bindings below were inspected on the host on 2026-12-19.

CMPS02 is a heterogeneous inference host. Its large-model backend is
Qwen 4 35B-A3B (FP8, MoE) mirroring the CMPS03 Qwen 4 configuration, and its
Assist Auto backend is Qwen 3.8 27B. This file is a host snapshot and role
boundary; the shared implementation procedure is
[`../cmps01/README.md`](../cmps01/README.md).

## Host-specific inventory

| Component | Binding | GPU | Served model or role |
| --- | --- | --- | --- |
| Component | Binding | GPU | Served model or role |
| --- | --- | --- | --- |
| `eduai-qwen4-256k` | `127.0.0.1:18001` | 0 | `qwen4-35b-a3b-cmps02-gpu0`, 262,144 context, custom `eduai-qwen4-engine:svc1` (replaced 2B on 2026-12-19; LiteLLM ID renamed 2026-12-19 for the cross-host pool) |
| `eduai-vllm-t3` | `127.0.0.1:18002` | 1 | `qwen3.8-27b-instruct` for Assist Auto, 65,536 context, vLLM 0.35.0 (upgraded 2026-12-18), qwen3 reasoning parser |
| LiteLLM `eduai-vllm-proxy` | `127.0.0.1:18091` | — | Config volume `eduai-litellm-info-1797535612` at `/app/metadata` (ro) |
| nginx edge `eduai-edge-proxy` | host `:8001` | — | Authenticated public inference edge |
| energy sidecar | `127.0.0.1:9100` | — | Research energy measurements |
| Ollama | no listener observed on `11434` | — | Not currently available on this host |

The direct backends and authenticated port-8001 edge returned HTTP 200 during
the 2026-12-18 verification. All active containers use `unless-stopped`;
Docker is enabled at boot. The 27B flags match
[`../cmps02/migrate-qwen38.sh`](../cmps02/migrate-qwen38.sh) for the listed
settings only (single GPU 1, memory utilization 0.90, 16 maximum sequences);
a full `docker inspect` diff shows other drift, such as default shm and the
absence of `--kv-cache-dtype fp8` on the live container.

## vLLM upgrade record · 2026-12-18

Both backends were upgraded in a staged swap (one at a time) from their
previous builds (2B: 0.26.0; 27B: 0.28.0 on `vllm/vllm-openai:latest`) to
0.35.0, pinned by digest
`sha256:626d4b152473e627bf5e90e91e4e37a654e9e3701c27926e89acec55a6cc3c56`.
GPU placement, context limits, memory targets, and all serving flags are
unchanged. The 27B checkpoint `Qwen/Qwen3.8-27B-FP8` loads from the host
Hugging Face cache in offline mode.

Rollback containers `eduai-vllm-before-upgrade-1797635115` and
`eduai-vllm-t3-before-upgrade-1797635357` are preserved (stopped) and are
the primary rollback asset. The JSON definitions and the full pre-upgrade
capture are preserved in the protected Docker volume
`eduai-before-upgrade-1797634543`; the original copy under
`/home/mmoham26/cmps02-pre-upgrade-1797634543/` is supplementary.

Post-upgrade verification passed: direct health, version, and inference on
both backends, plus authenticated edge discovery, inference for both aliases,
and a parallel tool-call test from edu-dev1.

## Qwen 4 replacement record · 2026-12-19

The 2B backend (`qwen3.5-2b-instruct`) was replaced with `qwen4-35b-a3b`
(Qwen4-35B-A3B-FP8) using the same configuration as the CMPS03 Qwen 4
replicas:

- Weights: Hugging Face `Qwen/Qwen4-35B-A3B-FP8` (168 files, 56.1 GB) in the
  protected Docker volume `eduai-qwen4-weights`, mounted read-only at
  `/weights`. Volume permissions were fixed to be readable by the engine's
  non-root user (UID/GID 47129).
- Engine image: `eduai-qwen4-engine:svc1` (ID `1565be34145b`, built from
  `vllm/vllm-openai:qwen4` commit `f247de72ba79`), transferred from CMPS03 as
  a `docker save` tarball over HTTP because host-to-host ports are filtered.
- Container `eduai-qwen4-256k` on GPU 0, `127.0.0.1:18001`,
  `--restart unless-stopped`, flags mirroring CMPS03 exactly:
  `--max-model-len 262144 --max-num-seqs 64 --max-num-batched-tokens 2048
  --gpu-memory-utilization 0.94 --kv-cache-dtype fp8 --reasoning-parser qwen4
  --enable-auto-tool-choice --tool-call-parser qwen4 --enable-prefix-caching
  --speculative-config '{"method":"mtp","num_speculative_tokens":3}'` plus the
  same `--limit-mm-per-prompt` and `--allowed-media-domains` settings.
- LiteLLM config (volume `eduai-litellm-info-1797535612`): the
  `qwen3.5-2b-instruct` entry was replaced with `qwen4-35b-a3b` pointing at
  `http://127.0.0.1:18001/v1` (262,144 tokens, reasoning enabled); the 27B
  entry and master key are unchanged. Pre-edit backup volume
  `eduai-litellm-info-1797535612-pre-q4-1797699376` and in-volume
  `config.yaml.pre-q4` are preserved.

Rollback: the old 2B container is preserved stopped as
`eduai-vllm-before-qwen4-1797697479` with its JSON definition at
`~/eduai-vllm-before-qwen4-1797697479.json`.

Post-swap verification passed: direct health/version/models/inference on
18001, gateway discovery and inference on 18091, a tool-call test returning
`finish_reason: tool_calls`, and authenticated edge discovery plus inference
(`EDGE-Q4OK`) from edu-dev1.

## LiteLLM ID rename for the cross-host pool · 2026-12-19

The LiteLLM entry `qwen4-35b-a3b` was renamed to `qwen4-35b-a3b-cmps02-gpu0`
(the bare ID was removed from this host) so the CMPS03 load-balanced pool
`qwen4-35b-a3b-pool` can address this replica unambiguously across hosts. The
27B entry and master key are unchanged. Backup: volume
`eduai-litellm-info-1797535612-pre-pool-1797738871` and in-volume
`config.yaml.pre-pool`. This is a breaking change for any consumer still
requesting `qwen4-35b-a3b` on CMPS02; use `qwen4-35b-a3b-cmps02-gpu0` or the
CMPS03 pool instead. See [`./cmps03.md`](./cmps03.md) for the pool design.

## Role boundary

- Use `qwen4-35b-a3b` as the large tier where the application selects it; it
  mirrors the CMPS03 Qwen 4 configuration (256K context, reasoning, tools,
  vision, MTP speculative decoding).
- Treat `qwen3.8-27b-instruct` as the separate Assist Auto capability.
- Do not label the 27B model as the standard large tier; that name is reserved
  for `qwen3.5-9b-instruct` where installed.
- `qwen3.5-2b-instruct` is no longer served on this host (replaced 2026-12-19;
  rollback container preserved).
- A fleet smoke warning that CMPS02 lacks `qwen3.5-9b-instruct` is expected; the
  host-scoped configuration intentionally assigns CMPS02 the 27B Assist Auto
  model instead.
- Do not assume CMPS02 has an embedding backend or Ollama service; none was
  observed during the audit.
- Keep backend ports `18001`, `18002`, and `18091` loopback-only.

## Change path

Before changing CMPS02:

1. Confirm the intended model role and consuming application configuration.
2. Capture `docker inspect` output, GPU assignment, image tag, and model IDs.
3. Review the shared fleet contract in [`./README.md`](./README.md).
4. Adapt the CMPS01 implementation procedure to this host and have the change
   reviewed before stopping a live backend.
5. Verify the authenticated edge and the exact model IDs after the change.
