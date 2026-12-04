// @vitest-environment node
import { describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  stopCronScheduler: vi.fn(),
  prismaDisconnect: vi.fn().mockResolvedValue(undefined),
  redisDisconnect: vi.fn(),
  rateLimitRedisDisconnect: vi.fn(),
}));

vi.mock("~/lib/cron-scheduler.server", () => ({
  ensureCronSchedulerRunning: vi.fn().mockResolvedValue(undefined),
  stopCronScheduler: mocks.stopCronScheduler,
}));
vi.mock("~/lib/prisma.server", () => ({ default: { $disconnect: mocks.prismaDisconnect } }));
vi.mock("~/lib/queue/connection.server", () => ({
  default: { disconnect: mocks.redisDisconnect },
  rateLimitRedis: { disconnect: mocks.rateLimitRedisDisconnect },
}));

describe("stopCoreServerRuntime (#2194)", () => {
  it("stops timers, the scheduler, Redis and Prisma so the process can exit", async () => {
    const retry = setTimeout(() => undefined, 60_000);
    const sweeper = setInterval(() => undefined, 60_000);
    globalThis.__coreServerRuntimeRetryTimer = retry;
    globalThis.__materialSweeperTimer = sweeper;
    const clearTimeoutSpy = vi.spyOn(globalThis, "clearTimeout");
    const clearIntervalSpy = vi.spyOn(globalThis, "clearInterval");

    const { stopCoreServerRuntime } = await import("~/lib/server-runtime.server");
    await stopCoreServerRuntime();

    expect(clearTimeoutSpy).toHaveBeenCalledWith(retry);
    expect(clearIntervalSpy).toHaveBeenCalledWith(sweeper);
    expect(mocks.stopCronScheduler).toHaveBeenCalledTimes(1);
    expect(mocks.redisDisconnect).toHaveBeenCalledTimes(1);
    expect(mocks.rateLimitRedisDisconnect).toHaveBeenCalledTimes(1);
    expect(mocks.prismaDisconnect).toHaveBeenCalledTimes(1);
  });
});
