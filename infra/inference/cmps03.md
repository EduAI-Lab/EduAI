# CMPS03 host

On 2026-12-17, the authenticated edge at `http://cmps03.ok.ubc.ca:8001/v1/models`
returned HTTP 200 to edu-dev1 and advertised only `qwen4-35b-a3b`. CMPS03
remains in the interactive fleet. The former Qwen 3.5 2B and 9B assignments
are obsolete. Discovery alone does not assign an Auto tier.

The edge check did not inspect GPU placement, containers or backend ports.
Verify those on the host before adapting the [CMPS01 procedure](../cmps01/README.md).
See the [fleet snapshot](README.md#verified-host-snapshot) for the other servers.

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
