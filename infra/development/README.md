# AI discovery and status on edu-dev1

## Check a newly installed model

1. Compare the authenticated edge response with the [CMPS inventory](../../docs/DEPLOYMENT.md#inference-fleet).
   Use the exact served ID, including case. A downloaded model is visible to Core
   only after its proxy advertises it to Core's key.
2. In **Admin → AI Management → Servers**, check each host's URL and job types.
   The development registry is `/etc/eduai/fleet/fleet.config.json`. Keep each
   host's declared models aligned with its own inventory. A declaration helps
   identify an unavailable host's models but cannot make a model routable.
3. In **AI Management**, choose **Sync vLLM Models**. Opening the table only
   reads locations. Sync probes aliases on each reporting host, registers verified
   models, updates verified capabilities and leaves a new model's Auto
   tier unset. Review its active state and capabilities before assigning a tier.
   Keep `mxbai-embed-large` for embeddings. Do not assign it to a chat tier.
4. Compare the results with the Admin Chatbot's model list. Both use the same
   discovery function. If a host fails, healthy hosts can still return results.
   Incomplete discovery pauses sync writes and disables automatic hiding. Retry after every server responds.

Use the [fleet check](../inference/README.md#fleet-validation) to verify all three servers.

## Sync timeouts

Configure the proxy in front of Core with a read timeout longer than 50 seconds.
The shared 50-second audit budget starts before discovery and covers all hosts.
If the budget expires during the audit, Core returns HTTP 504 with the discovered
server inventory. The browser skips registry reconciliation. From `apps/core`,
run `node --import tsx scripts/check-model-capabilities.ts` with Core's environment
to identify slow hosts. Check their load and connectivity before retrying sync.

## Verify model capabilities

Run `node --import tsx scripts/check-model-capabilities.ts` from `apps/core`
with Core's environment for a read-only report. The admin sync uses the same
checks. It queries public Hugging Face model metadata for reviewed aliases in
`scripts/lib/capability-check.mjs`. The shared inference key stays on the
configured fleet. For a private alias, LiteLLM must report a consistent
`chat` or `embedding` mode and local probes must confirm the type. Private
aliases stay on the fleet.

A synthetic color image and short clip test input understanding. Video input
does not imply video generation or a video uploader. A model advertised by
multiple reporting hosts gets a feature only when all of them support it.
The server must return multiple text chunks for streaming verification.
An explicit zero-media limit overrides upstream model-card claims.

### LiteLLM metadata

**Sync vLLM Models** also reads authenticated `/model/info` on each trusted
host, falling back to `/v1/model/info` on HTTP 404. The command-line probe
above also reads deployment mode to select a probe. In AI Management,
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
leave existing settings intact. LiteLLM declares function calling and parallel
calls. The probes do not execute tools. Parallel calls require function calling.
A new entry needs positive evidence to enable tools.

Enter positive whole numbers or leave the limits blank. **Max Request Tokens**
may equal the context window. A larger value blocks
saving. Clear the field to remove the saved limit. Without a known context
window there is no model-specific upper bound. LiteLLM's legacy `max_tokens`
can describe output capacity, so Core reads `max_input_tokens` for the window.

Sync preserves prices, names, active states and chat tiers. Embeddings leave
the chat pool. Apply the video-input, LiteLLM capabilities and request-window
migrations in order. Check for existing rows with `maxTokens` above
`contextWindowTokens` before applying the last migration. A null capability
means support has not been recorded.

### Interpret sync results

- **Not hosted** identifies saved entries missing from a complete inventory.
  Select **Show models not hosted on the fleet** to see them. Hiding an entry
  preserves its activation, routing and pricing.
- **Needs review** means the audit could not confirm the model's capabilities.
  A saved chat entry can receive a metadata update and also need review.
- **Failed** identifies individual writes that did not succeed. Earlier writes
  remain saved. Check the named model and retry after correcting the cause.

Sync reads every provider page in batches of 200. If a page repeats a row,
ends early or reports a different total, reload the catalogue and retry.
Hosting and sync use the exact proxy alias, including case. Free-text search
is case-insensitive.

A failed discovery can still show responding servers and individual errors.
The hosting filter stays off until a complete discovery succeeds. If an image
probe reports that images are disabled, an advertised vision flag cannot
override that result. An inconclusive probe cannot enable vision.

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

## Temporary developer accounts on edu-dev1

The dedicated status worker does not run the full Core job list. Use the
`eduai-temporary-test-cleanup` service and timer here for expired student
cleanup, without enabling unrelated jobs. On hosts running the complete Core
scheduler, use the registered Core job alone.

After deploying Core with the additive developer migration, set
`TEMPORARY_TEST_USERS_ENABLED=1` in the development Core service drop-in.
Keep it disabled outside development. Install the companion
`temporary-test-cleanup.mjs` as root-owned mode 0644 in `/etc/eduai` and the
two unit files in `/etc/systemd/system`. Run `systemctl daemon-reload`,
start the oneshot service, verify its result, then enable the timer with
`systemctl enable --now eduai-temporary-test-cleanup.timer`. Expiry checks on
each session request do not depend on the cleanup schedule. Leave cleanup
running after disabling new account creation until no test students remain.

Administrators grant Developer access separately under Admin → API Access.
Use the [standalone tester](https://github.com/EduAI-Lab/eduai-extension-demo-tester)
with a real verified account. Public demo passwords work only in its sandbox.
