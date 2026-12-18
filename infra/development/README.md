# AI discovery and status on edu-dev1

## Check a newly installed model

1. Compare the authenticated edge response with the [CMPS inventory](../inference/README.md#verified-host-snapshot).
   Use the exact served ID, including case. A downloaded model is visible to Core
   only after its proxy advertises it to Core's key.
2. In **Admin → AI Management → Servers**, check each host's URL and job types.
   The development registry is `/etc/eduai/fleet/fleet.config.json`. Keep each
   host's declared models aligned with its own inventory. A declaration helps
   identify an unavailable host's models but cannot make a model routable.
3. In **AI Management**, choose **Sync vLLM Models**. Opening the table only
   reads locations. Sync tests known IDs on each reporting host, registers missing
   models, updates verified capabilities and leaves a new model's Auto
   tier unset. Review its active state and capabilities before assigning a tier.
   Keep `mxbai-embed-large` for embeddings. Do not assign it to a chat tier.
4. Compare the results with the Admin Chatbot's model list. Both use the same
   discovery function. If a host fails, healthy hosts can still return results.
   Resolve any incomplete discovery warning before treating an ID as absent.

With Core's environment already loaded, run this from `apps/core` to compare
the primary proxy with CMPS03 without printing credentials.

```bash
node scripts/diagnose-cmps03.mjs qwen4-35b-a3b
```

An ID exclusive to CMPS03 is expected. The command exits nonzero for an
unavailable inventory, an empty CMPS03 list or a missing requested ID.
It does not check CMPS02. Use the [fleet check](../inference/README.md#fleet-validation)
to verify all three servers.

## Verify model capabilities

Run `node --import tsx scripts/check-model-capabilities.ts` from `apps/core`
with Core's environment for a read-only report. The admin sync uses the same
checks. It queries public Hugging Face model metadata for reviewed aliases in
`scripts/lib/capability-check.mjs`. The shared inference key stays on the
configured fleet. Unknown IDs and inconclusive results need manual review.

A synthetic color image and short clip test input understanding. Video input
does not imply video generation or a video uploader. A model advertised by
multiple reporting hosts gets a feature only when all of them support it.
The server must return multiple text chunks for streaming verification.
An explicit zero-media limit overrides upstream model-card claims.

### LiteLLM metadata

**Sync vLLM Models** also reads authenticated `/model/info` on each trusted
host, falling back to `/v1/model/info` on HTTP 404. The command-line probe
above only tests live inputs, embeddings and streaming. In AI Management,
expand **Capabilities** on a vLLM chat row to inspect its stored values.

| LiteLLM model_info | EduAI |
| --- | --- |
| `supports_function_calling` | Function calling (Tools) |
| `supports_parallel_function_calling` | Parallel tool calling |
| `supports_vision` | Vision, subject to the live image check |
| `supports_response_schema` | Structured JSON output |
| `supports_reasoning` | Reasoning |
| `max_input_tokens` | Context window in tokens |
| `supports_audio_input` | Audio input |

Only matching `model_name` entries contribute. When replicas disagree, an
explicit denial wins. Positive flags require agreement and the smallest
reported input limit applies when every replica reports one. Missing fields
leave existing settings intact. Admin Max Tokens remains independent because
LiteLLM's legacy `max_tokens` may represent an output limit.

Sync preserves prices, names, active states and chat tiers. Embeddings leave
the chat pool. Apply both the video-input and LiteLLM migrations before
starting Core. A null field indicates that support has not been recorded.

## Restore a gray AI indicator

The top-right AI indicator and the status page read saved samples. Refresh
rereads them. After three missed intervals the indicator shows Unknown.
The history panel covers 72 hours and fills as samples arrive. Missing
intervals cannot be reconstructed from a new check.

On edu-dev1, the [status worker](../../apps/core/scripts/ai-status-worker.ts)
checks for schedule overrides and manual requests every 30 seconds. Sampling
defaults to every 15 minutes. Run this worker only when the full cron worker
is absent. Two workers could dispatch the same manual request.

After deploying the Core files and confirming the service account can read
the fleet file, install the [unit](eduai-ai-status.service) from the release root.

```bash
sudo install -m 0644 infra/development/eduai-ai-status.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now eduai-ai-status.service
sudo systemctl status eduai-ai-status.service --no-pager
```

Restart `eduai-ai-status.service` after a release switch or fleet file change.
If editing the file outside AI Management, also restart `eduai-core.service`
to refresh its cached registry. Back up the file first and preserve ownership
and permissions. Restore that copy and restart both services if validation fails.

In **Admin → Cron Jobs**, inspect the latest `ai-status-probe` run. Confirm
a successful run, a recent check time and all three servers in history.
If the worker is active but the timestamp stops advancing, inspect its journal
and check the schedule override, database access and inference environment.
An open tab can take up to five minutes to poll again.
