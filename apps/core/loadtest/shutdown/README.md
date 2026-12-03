# Shutdown repro (#2194)

Runs the production Core image with production's Redis/cron flags and stops it the way systemd does (`docker stop`: SIGTERM, wait, SIGKILL), so shutdown behaviour can be checked on real Linux.

```sh
# from the repo root, once per commit you want to test
docker build -f apps/core/Dockerfile -t eduai-repro/core:base .
cd apps/core/loadtest/shutdown
./run.sh base cold       # no requests
./run.sh base redis      # one request that opens the rate-limit Redis client
./run.sh base inflight   # a ~30s streamed completion from the mock model is in flight
docker compose down -v   # clean up
```

`run.sh <image tag> <scenario> [stop timeout s, default 120]` prints how long the stop took and the exit code (137 means it was SIGKILLed), plus what the streaming client received. `SHUTDOWN_DRAIN_MS` and `MOCK_TOKEN_DELAY_MS` can be set in the environment. Core is published on 127.0.0.1:3190.

Results on 2026-11-30, base `7013a3fc8` vs this PR:

| Image | Scenario | Stop | Client |
|---|---|---|---|
| base | cold | exit 0, 1.3s | |
| base | redis | SIGKILL, 134s | |
| base | inflight | SIGKILL, 126s | stream finished at 33s |
| this PR | redis | exit 0, 1.2s | |
| this PR | inflight | exit 0, 28.5s | cut at the 25s drain (curl exit 18) |
