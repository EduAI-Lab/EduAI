# EduAI inference fleet

Last verified: 2026-12-18

This directory documents the CMPS fleet as a set of related hosts. The fleet is
not homogeneous, so host-specific model inventory and readiness are kept separate
from the shared proxy/deployment contract.

## Shared contract

EduAI reaches an approved inference host through one authenticated HTTP edge:

| Layer | Port/binding | Responsibility |
| --- | --- | --- |
| nginx edge | host `:8001` | Publicly reachable fleet API boundary |
| LiteLLM | `127.0.0.1:18091` | Routes model IDs to local vLLM backends |
| vLLM backends | `127.0.0.1:18001`, `:18002`, etc. | One loaded model per backend |
| Embeddings | host-specific; CMPS01 currently `127.0.0.1:18003` | Local embedding model where installed |
| Energy sidecar | host-specific; CMPS01 currently `127.0.0.1:9100` | Research energy measurements |

Raw vLLM, LiteLLM, embedding, and energy ports must not be opened as public
alternatives to port 8001. The bearer key belongs only in server-side environment
files. Never place it in documentation, browser URLs, client bundles, or command
output.

For server-related escalation, use the contacts in the canonical
[`deployment guide`](../../docs/DEPLOYMENT.md#operational-contacts). Do not
duplicate contact details in individual host runbooks.

The implementation procedure for the nginx/LiteLLM/vLLM stack is currently
[`../cmps01/README.md`](../cmps01/README.md). It is written for CMPS01's
repository-managed deployment and should be reused for other hosts only after
reviewing their GPU, model, port, and proxy differences.

## Model tiers

The standard application model IDs are:

- small tier: `qwen3.5-2b-instruct`;
- large tier: `qwen3.5-9b-instruct`, only where the host advertises it;
- Assist Auto: `qwen3.8-27b-instruct`, on CMPS02 (also served on CMPS01 since the 2026-12-18 GPU swap)

The fleet is heterogeneous. CMPS02 intentionally does not serve the standard
`qwen3.5-9b-instruct` large tier; its 27B model is reserved for Assist Auto and
must not be substituted for the standard large tier in the general model catalog.
CMPS02 and CMPS03 serve Qwen 4 35B-A3B as a large-tier option with identical
configuration. CMPS02's ID is `qwen4-35b-a3b-cmps02-gpu0` (renamed
2026-12-19); CMPS03 additionally exposes `qwen4-35b-a3b-pool`, which
load-balances across all three Qwen4 replicas on both hosts.

## Verified host snapshot

On 2026-12-19, Core on edu-dev1 queried each authenticated port-8001
`/v1/models` endpoint, and each host was inspected over SSH. The ten
server/model pairs represent nine unique IDs; CMPS02 and CMPS03 both serve
the Qwen 4 family (CMPS02 adopted it on 2026-12-19, replacing its 2B model),
each with its own per-GPU ID and CMPS03 additionally exposing the
cross-host `qwen4-35b-a3b-pool`. No Qwen 4 ID is shared across hosts; the
only shared ID is `qwen3.8-27b-instruct` (CMPS01 and CMPS02).
These checks establish visibility from development. They do not measure
generation quality or production access.

See [`../rag-ai/MODEL_ROUTING.md`](../../docs/rag-ai/MODEL_ROUTING.md) for
application routing and the model catalog contract.

| Host | Models observed | Authenticated edge | Fleet disposition |
| --- | --- | --- | --- |
| [CMPS01](./cmps01.md) | `qwen3.5-2b-instruct` (65,536), `qwen3.5-9b-instruct` (131,072), `mxbai-embed-large` (512), `qwen3.8-27b-instruct` (131,072) | HTTP 200 | Healthy; small, large, embedding, and 27B capacity after the 2026-12-18 GPU swap |
| [CMPS02](./cmps02.md) | `qwen4-35b-a3b-cmps02-gpu0` (262,144), `qwen3.8-27b-instruct` (65,536) | HTTP 200 | Healthy; Qwen 4 large tier (2026-12-19) and Assist Auto |
| [CMPS03](./cmps03.md) | `qwen4-35b-a3b` (262,144), `qwen4-35b-a3b-cmps03-gpu1`/`-gpu0`, `qwen4-35b-a3b-pool` | HTTP 200 | Healthy; interactive dual-replica plus a cross-host load-balanced pool over all three Qwen4 replicas (2026-12-19) |

CMPS02's missing 9B model is intentional and should be represented in the
host-scoped fleet configuration. A smoke-test warning about that missing global
model is expected; the host is still healthy. CMPS03's former `no_db_connection`
response was resolved by aligning the CMPS03 LiteLLM `master_key` with Core's
`VLLM_API_KEY`. In this DB-less deployment, that message can indicate an
authentication mismatch rather than a missing database.

## Fleet validation

Run the edge check from an approved server with the existing key, without
printing the key:

```bash
for host in cmps01.ok.ubc.ca cmps02.ok.ubc.ca cmps03.ok.ubc.ca; do
  curl -fsS --max-time 10 \
    -H "Authorization: Bearer \${VLLM_API_KEY}" \
    "http://\${host}:8001/v1/models"
done
```

Use direct backend checks only to distinguish a vLLM failure from an edge failure:

```bash
curl -fsS http://127.0.0.1:18001/v1/models
curl -fsS http://127.0.0.1:18002/v1/models
```

A host is ready only when the authenticated edge returns the expected model IDs,
the required application can reach it, and the owner has accepted its operational
role. Re-run this validation after model replacement, proxy changes, firewall
changes, or a server reboot.
