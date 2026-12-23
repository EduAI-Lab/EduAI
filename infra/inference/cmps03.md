# CMPS03 host

On 2026-12-18, the authenticated edge at `http://cmps03.ok.ubc.ca:8001/v1/models`
returned HTTP 200 to edu-dev1 and advertised only `qwen4-35b-a3b` (262,144
input tokens). CMPS03 remains in the interactive fleet. The former Qwen 3.5
2B and 9B assignments are obsolete. Discovery alone does not assign an Auto
tier.

The host was inspected on 2026-12-18. The dual-replica layout matches the
December 17 handoff:

| Component | Binding | GPU | Role |
| --- | --- | --- | --- |
| `eduai-qwen4-256k` | `127.0.0.1:18004` | 1 | Qwen4 256K replica |
| `eduai-qwen4-256k-gpu0` | `127.0.0.1:18005` | 0 | Qwen4 256K replica |
| LiteLLM `eduai-qwen4-live` | `127.0.0.1:18091` | — | LiteLLM 1.114.0; `eduai-qwen4-dual-config` at `/app/service-config` (ro) |
| nginx edge `eduai-edge-proxy` | host `:8001` | — | Authenticated public inference edge |

Both replicas run the same image (`eduai-qwen4-engine:svc1`), share the
read-only `eduai-qwen4-weights` volume, and use `--max-model-len 262144`,
FP8 KV cache, prefix caching, MTP speculative decoding, and the media limits
recorded in the handoff. Generation counters were active on both backends.
All active containers use `unless-stopped`; Docker is enabled at boot. The
recovery containers (`-text-`, `-single-`, `eduai-litellm-before-114`,
`eduai-9b-held`, `eduai-proxy-held`, `eduai-qwen4-recovery-check`) are
present and stopped, as documented.

## LiteLLM model IDs and cross-host pool · 2026-12-19

The CMPS03 LiteLLM config (`eduai-qwen4-dual-config`) advertises:

| Model ID | Deployments |
| --- | --- |
| `qwen4-35b-a3b` | Both local replicas (18004, 18005) — unchanged |
| `qwen4-35b-a3b-cmps03-gpu1` | Local replica 18004 |
| `qwen4-35b-a3b-cmps03-gpu0` | Local replica 18005 |
| `qwen4-35b-a3b-pool` | 18004, 18005, and CMPS02's edge (`http://cmps02.ok.ubc.ca:8001/v1`, model `qwen4-35b-a3b-cmps02-gpu0`) |

The pool uses `routing_strategy: simple-shuffle` and load-balances across all
three Qwen4 replicas fleet-wide. The cross-host deployment authenticates with
the shared edge master key; host-to-host port 8001 is open between the hosts.
CMPS02 renamed its own ID to `qwen4-35b-a3b-cmps02-gpu0` in the same change
(its bare `qwen4-35b-a3b` ID was removed — a breaking change for any consumer
still requesting it on CMPS02).

Pre-change backups: volumes `eduai-qwen4-dual-config-pre-pool-1797738963`
(CMPS03) and `eduai-litellm-info-1797535612-pre-pool-1797738871` (CMPS02),
plus in-volume `config.yaml.pre-pool` copies. Rollback: restore the backup
config and restart the LiteLLM container.

Verification (2026-12-19): discovery on both edges returned the expected IDs;
the CMPS02 backend counter rose during the verification window (11 → 45
successful requests), consistent with cross-host routing — note that other
production traffic shared the backend, so the increase is not solely the
pool's share; LiteLLM logs on both hosts showed sustained 200s with no errors
after the initial cross-host model-name mismatch was fixed (the pool's remote
deployment must request the ID CMPS02 actually serves).

Reboot recovery has not been tested. Keep the named volumes and the offline
`eduai-qwen4-recovery-check` container; the recovery records are local to
CMPS03 and need an independent backup for disk failure recovery.

## Readiness and key alignment

- Keep CMPS03's host-scoped declarations aligned with its live model ID.
- The previous `HTTP 400 no_db_connection` / `No connected db.` response was
  caused by the CMPS03 LiteLLM `master_key` not matching Core's `VLLM_API_KEY`.
- This deployment is DB-less; the error did not mean that a new LiteLLM database
  was required. If it returns again, verify the shared key and restart the edge
  proxy after changing its secret.

## Recovery verification

Run the authenticated check from an approved server without printing the key:

```bash
curl -fsS --max-time 10 \
  -H "Authorization: Bearer \${VLLM_API_KEY}" \
  http://cmps03.ok.ubc.ca:8001/v1/models
```

Confirm that the response is HTTP 200 and includes
`qwen4-35b-a3b`. Then test the consuming
application and record the timestamp, commit/image, model IDs, and role.
