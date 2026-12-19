# CMPS01 host

Core on edu-dev1 verified the authenticated edge on 2026-12-18. It advertised
`qwen3.5-2b-instruct` (65,536 input tokens), `qwen3.5-9b-instruct` (131,072),
`mxbai-embed-large` (512), and `qwen3.8-27b-instruct` (131,072).

The backend bindings below were inspected on the host on 2026-12-18 and match
the December 18 GPU-swap deployment recorded in the CMPS handoff series.

CMPS01 is the repository-managed reference inference host. Its implementation
runbook and deployment scripts remain in [`../cmps01/README.md`](../cmps01/README.md).
This file records the host-specific fleet role and the latest verified inventory.

## Host-specific inventory

Current layout (2026-12-18): 2B and 9B share GPU 0; embeddings and 27B share
GPU 1. All six active containers use `unless-stopped`; Docker is enabled at
boot. No host reboot has been tested.

| Component | Binding | GPU | Served model or role |
| --- | --- | --- | --- |
| `eduai-vllm` | `127.0.0.1:18001` | 0 | `qwen3.5-2b-instruct`, 65,536 context, FP8 KV, eager |
| `eduai-vllm-t3` | `127.0.0.1:18002` | 0 | `qwen3.5-9b-instruct`, 131,072 context |
| `eduai-vllm-embed` | `127.0.0.1:18003` | 1 | `mxbai-embed-large`, 512 context, pooling runner |
| `eduai-vllm-27b` | `127.0.0.1:18004` | 1 | `qwen3.8-27b-instruct`, 131,072 context, FP8 KV, qwen3 reasoning parser |
| LiteLLM `eduai-vllm-proxy` | `127.0.0.1:18091` | — | LiteLLM 1.114.1; config volume `eduai-128k-config-1797619612` at `/app/metadata` (ro) |
| nginx edge `eduai-edge-proxy` | host `:8001` | — | Authenticated public inference edge |
| energy sidecar | `127.0.0.1:9100` | — | Research energy measurements |
| Ollama | observed `*:11434` (2026-12-18) | — | Host-local auxiliary model service; see security note below |

The authenticated port-8001 edge and all four direct backends returned HTTP
200 during the 2026-12-18 verification.

## Runtime versions (verified 2026-12-18, post-upgrade)

| Backend | vLLM build | Image |
| --- | --- | --- |
| 2B | 0.35.0 (upgraded 2026-12-18) | `vllm/vllm-openai@sha256:626d4b152473e627bf5e90e91e4e37a654e9e3701c27926e89acec55a6cc3c56` (tag `v0.35.0`) |
| 9B | 0.35.0 (upgraded 2026-12-18) | same digest-pinned image |
| Embeddings | 0.22.0 | ID `6b1c0c57fe1a` |
| 27B FP8 | `0.1.dev19754+g3a0914114` | `vllm/vllm-openai:qwen38` (ID `a0facb04cacc`), weights volume `eduai-optionb-qwen38-weights` |

The 2026-12-18 staged upgrade moved the 2B and 9B backends from 0.27.1 to
0.35.0, one backend at a time, keeping GPU placement, context limits and
memory targets unchanged. The candidate was pinned by digest. Rollback
containers `eduai-vllm-before-upgrade-1797633045` and
`eduai-vllm-t3-before-upgrade-1797633762` are preserved (stopped). Post-
upgrade verification passed: direct health, version, and inference on both
backends, plus authenticated edge discovery and inference for all four
aliases from edu-dev1.

Remaining upgrade work: the embeddings package version is still unverified
and the 27B specialized build's patch status is unverified; verify both
before replacing them. Recheck upstream releases and advisories before the
next maintenance window.

## Runtime differences to preserve

- The repository migration target now uses the vLLM 0.35.0 image pinned by
  digest (`sha256:626d4b15...c56`, tag `v0.35.0`) in
  [`../cmps01/migrate.sh`](../cmps01/migrate.sh) and
  [`../cmps01/README.md`](../cmps01/README.md), matching the live 2B/9B
  containers upgraded on 2026-12-18. The script's GPU assignment and 9B flags
  still differ from the live December 18 layout (both backends on GPU 0,
  131,072 context); review before running it against the live host.
- The repository's Qwen 3.5 9B target uses `--max-model-len 32768`; the live
  container serves `131072`. Capture and review runtime flags before replacing it.
- `18003` is occupied by embeddings. New vLLM backends must use the next
  confirmed free loopback port, not `18003`.
- Only nginx should be reachable on host port `8001`; raw backend and LiteLLM
  ports remain loopback-only.
- The intended Ollama binding is localhost-only. The 2026-12-18 inspection
  again observed `*:11434` (systemd `OLLAMA_HOST=0.0.0.0:11434` in a
  root-owned drop-in). Resolving this requires sudo on the host; run
  `verify-edge-security.sh` and fix the binding before calling the host
  security-compliant.

## Rollback references

- 64K context: volume `eduai-before-128k-1797619612`; restore the two
  `-before-128k-1797619612` containers (27B before the proxy).
- Option B layout: volume `eduai-before-swap-1797618065`; five saved
  containers ending `-before-swap-1797618564`.
- Pre-deployment: volume `eduai-optionb-backup-1797616662`; containers ending
  `-before-b-1797617191` (restores LiteLLM 1.82.6).
- A pre-upgrade capture of the live 128K setup (container definitions, image
  digests, mounts, gateway config, GPU baseline) is preserved in the protected
  Docker volume `eduai-before-upgrade-1797621944` on the host. The original
  copy under `/home/mmoham26/cmps01-pre-upgrade-1797621944/` is supplementary;
  the stopped `-before-upgrade-` containers above are the primary rollback
  asset.

## Change path

For model replacement, proxy changes, key validation, or firewall changes:

1. Read the shared fleet contract in [`./README.md`](./README.md).
2. Read the implementation runbook in [`../cmps01/README.md`](../cmps01/README.md).
3. Capture `docker inspect` and current model IDs before stopping anything.
4. Apply the reviewed change through `deploy-edge-proxy.sh` or `migrate.sh`.
5. Verify direct backends, authenticated port-8001, and the consuming EduAI
   environment without printing secrets.

