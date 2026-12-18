// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const scheduleMock = vi.hoisted(() => vi.fn());
const reapExpiredCronRunsMock = vi.hoisted(() => vi.fn());
const startCronRunMock = vi.hoisted(() => vi.fn());
const triggerCronJobAsyncMock = vi.hoisted(() => vi.fn());
const overrideFindManyMock = vi.hoisted(() => vi.fn());

vi.mock("node-cron", () => ({
  default: { schedule: scheduleMock },
}));

vi.mock("~/lib/db.cron-jobs.server", () => ({
  dispatchManualCronRuns: vi.fn(),
  KNOWN_CRON_JOBS: [
    {
      name: "backup-nightly",
      schedule: "0 2 * * *",
      script: "backup-nightly.sh",
    },
    {
      name: "external-job",
      schedule: "0 3 * * *",
      script: "",
      triggerEnabled: false,
    },
    {
      name: "core-handler-job",
      schedule: "*/15 * * * *",
      script: "Core handler",
      execution: "CORE",
    },
  ],
  reapExpiredCronRuns: reapExpiredCronRunsMock,
  startCronRun: startCronRunMock,
  triggerCronJobAsync: triggerCronJobAsyncMock,
}));

vi.mock("~/lib/prisma.server", () => ({
  default: {
    cronJobScheduleOverride: { findMany: overrideFindManyMock },
  },
}));

const { ensureCronSchedulerRunning, rescheduleJob } = await import("~/lib/cron-scheduler.server");

beforeEach(() => {
  vi.clearAllMocks();
  scheduleMock.mockReset();
  reapExpiredCronRunsMock.mockReset().mockResolvedValue(0);
  startCronRunMock.mockReset().mockResolvedValue({
    runId: "run-1",
    created: true,
    leaseOwner: "owner-1",
  });
  triggerCronJobAsyncMock.mockReset();
  overrideFindManyMock.mockReset().mockResolvedValue([]);
  delete globalThis.__cronSchedulerInitPromise;
  globalThis.__cronTasks?.forEach((task) => task.stop());
  delete globalThis.__cronTasks;
  delete globalThis.__cronTaskSchedules;
});

describe("cron scheduler initialization", () => {
  it("has no import-time scheduler or database side effects", () => {
    expect(reapExpiredCronRunsMock).not.toHaveBeenCalled();
    expect(overrideFindManyMock).not.toHaveBeenCalled();
    expect(scheduleMock).not.toHaveBeenCalled();
  });

  it("shares one initialization, reaps expired leases, and schedules local jobs once", async () => {
    scheduleMock.mockReturnValue({ stop: vi.fn() });

    const first = ensureCronSchedulerRunning();
    const second = ensureCronSchedulerRunning();

    expect(second).toBe(first);
    await Promise.all([first, second]);
    expect(reapExpiredCronRunsMock).toHaveBeenCalledOnce();
    expect(overrideFindManyMock).toHaveBeenCalledOnce();
    expect(scheduleMock).toHaveBeenCalledOnce();
    expect(scheduleMock).toHaveBeenCalledWith("0 2 * * *", expect.any(Function), {
      timezone: "UTC",
    });
  });

  it("passes the acquired owner token to the spawned job", async () => {
    let scheduledCallback: (() => void) | undefined;
    scheduleMock.mockImplementation((_schedule, callback) => {
      scheduledCallback = callback;
      return { stop: vi.fn() };
    });

    await ensureCronSchedulerRunning();
    scheduledCallback?.();
    await Promise.resolve();
    await Promise.resolve();

    expect(startCronRunMock).toHaveBeenCalledWith("backup-nightly", "SCHEDULE");
    expect(triggerCronJobAsyncMock).toHaveBeenCalledWith(
      "backup-nightly",
      "backup-nightly.sh",
      "run-1",
      "owner-1",
      "SCRIPT",
    );
  });

  it("clears a rejected initialization so the process runtime can retry", async () => {
    reapExpiredCronRunsMock
      .mockRejectedValueOnce(new Error("database unavailable"))
      .mockResolvedValueOnce(0);
    scheduleMock.mockReturnValue({ stop: vi.fn() });

    await expect(ensureCronSchedulerRunning()).rejects.toThrow("database unavailable");
    await Promise.resolve();
    await expect(ensureCronSchedulerRunning()).resolves.toBeUndefined();

    expect(reapExpiredCronRunsMock).toHaveBeenCalledTimes(2);
    expect(scheduleMock).toHaveBeenCalledOnce();
  });

  it("never registers an in-process timer for an execution: CORE job", async () => {
    scheduleMock.mockReturnValue({ stop: vi.fn() });

    await ensureCronSchedulerRunning();

    // Only the SCRIPT job is scheduled; the CORE job belongs to the worker.
    expect(scheduleMock).toHaveBeenCalledOnce();
    expect(scheduleMock).not.toHaveBeenCalledWith(
      "*/15 * * * *",
      expect.any(Function),
      expect.anything(),
    );
  });

  it("rescheduleJob ignores an execution: CORE job", () => {
    scheduleMock.mockReturnValue({ stop: vi.fn() });

    rescheduleJob("core-handler-job", "*/30 * * * *");

    expect(scheduleMock).not.toHaveBeenCalled();
  });

  describe("with CRON_WEB_SCHEDULER=false (production: the worker owns scheduling)", () => {
    beforeEach(() => {
      vi.stubEnv("CRON_WEB_SCHEDULER", "false");
    });
    afterEach(() => {
      vi.unstubAllEnvs();
    });

    it("does not schedule SCRIPT jobs or touch the database from the web server", async () => {
      const consoleLog = vi.spyOn(console, "log").mockImplementation(() => undefined);
      try {
        await ensureCronSchedulerRunning();
        await ensureCronSchedulerRunning();
      } finally {
        consoleLog.mockRestore();
      }

      expect(scheduleMock).not.toHaveBeenCalled();
      expect(reapExpiredCronRunsMock).not.toHaveBeenCalled();
      expect(overrideFindManyMock).not.toHaveBeenCalled();
    });

    it("rescheduleJob does not register a timer for a SCRIPT job", () => {
      rescheduleJob("backup-nightly", "0 4 * * *");

      expect(scheduleMock).not.toHaveBeenCalled();
    });

    it("accepts the value case-insensitively", async () => {
      vi.stubEnv("CRON_WEB_SCHEDULER", " FALSE ");
      const consoleLog = vi.spyOn(console, "log").mockImplementation(() => undefined);
      try {
        await ensureCronSchedulerRunning();
      } finally {
        consoleLog.mockRestore();
      }

      expect(scheduleMock).not.toHaveBeenCalled();
    });
  });

  it("rescheduleJob still schedules a SCRIPT job when CRON_WEB_SCHEDULER is unset", () => {
    scheduleMock.mockReturnValue({ stop: vi.fn() });

    rescheduleJob("backup-nightly", "0 4 * * *");

    expect(scheduleMock).toHaveBeenCalledWith("0 4 * * *", expect.any(Function), expect.anything());
  });
});

it("limits the development worker to the AI probe and honors schedule overrides", async () => {
  const { KNOWN_CRON_JOBS, dispatchManualCronRuns } = await import("~/lib/db.cron-jobs.server");
  const { refreshCronSchedules } = await import("~/lib/cron-scheduler.server");
  // Keep unrelated jobs in the fixture to catch accidental scheduling of
  // every Core handler when the development worker requests just the probe.
  KNOWN_CRON_JOBS.push({
    name: "ai-status-probe",
    schedule: "*/15 * * * *",
    script: "Core handler",
    execution: "CORE",
    description: "Probe",
    scheduleLabel: "Every 15 minutes",
  });
  overrideFindManyMock.mockResolvedValue([{ jobName: "ai-status-probe", schedule: "*/5 * * * *" }]);
  scheduleMock.mockReturnValue({ stop: vi.fn() });
  try {
    await refreshCronSchedules("ai-status-probe");
    expect(dispatchManualCronRuns).toHaveBeenCalledWith("ai-status-probe");
    expect(scheduleMock).toHaveBeenCalledOnce();
    expect(scheduleMock).toHaveBeenCalledWith("*/5 * * * *", expect.any(Function), {
      timezone: "UTC",
    });
  } finally {
    KNOWN_CRON_JOBS.pop();
  }
});
