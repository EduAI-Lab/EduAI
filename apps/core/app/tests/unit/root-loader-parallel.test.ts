// @vitest-environment node
//
// #1369: the root loader's password-expiry check and `userPreference` lookup both depend
// only on `session.user.id`, so the preference read is now fired first and awaited last
// instead of serializing on every authenticated render. These tests pin the three things
// that change could plausibly break: the expiry redirect must still short-circuit the
// response, it must not queue behind the preference read (which is why this is not
// `Promise.all`/`allSettled`), and the two queries must genuinely overlap rather than just
// look parallel in the source.

import { describe, expect, it, vi, beforeEach } from "vitest";

vi.mock("~/lib/auth/server", () => ({
  auth: { api: { getSession: vi.fn() } },
}));

vi.mock("~/lib/auth/password-expiry.server", () => ({
  isPasswordExpiredForUser: vi.fn(),
  getExpiredPasswordRedirect: vi.fn(),
}));

vi.mock("~/lib/policy.server", () => ({
  getPolicies: vi.fn(),
}));

vi.mock("~/lib/cron-scheduler.server", () => ({
  ensureCronSchedulerRunning: vi.fn(),
}));

// #1822: the help assistant's render condition is resolved through its own gate.
vi.mock("~/lib/assistant/assistant-gate.server", () => ({
  loadAssistantGateSnapshot: vi.fn(),
}));

const prismaMock = vi.hoisted(() => ({
  userPreference: { findUnique: vi.fn() },
  enrollment: { findFirst: vi.fn() },
  course: { findMany: vi.fn() },
  user: { findUnique: vi.fn() },
}));

vi.mock("~/lib/prisma.server", () => ({ default: prismaMock }));

import { loader } from "~/root";
import { auth } from "~/lib/auth/server";
import { getExpiredPasswordRedirect } from "~/lib/auth/password-expiry.server";
import { getPolicies } from "~/lib/policy.server";
import { loadAssistantGateSnapshot } from "~/lib/assistant/assistant-gate.server";
import { livePreviewLease } from "~/lib/auth/student-preview-lease.server";
vi.mock("~/lib/auth/student-preview-lease.server", () => ({ livePreviewLease: vi.fn() }));

type RootData = {
  assistive: boolean;
  motionReduced: boolean;
  density: string;
  theme: string;
  canInvite: boolean;
  canUseCourseAssistant: boolean;
  hasTeachingAssistantEnrollment: boolean;
  assistant: { mounted: boolean; docs: boolean };
  policies: Record<string, boolean>;
};

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((resolvePromise) => {
    resolve = resolvePromise;
  });
  return { promise, resolve };
}

function run(path = "/dashboard") {
  const url = new URL(`http://localhost${path}`);
  return loader({
    request: new Request(url),
    url,
    pattern: "/",
    params: {},
    context: {} as never,
  });
}

function signedInAs(role: string, id = "u1") {
  vi.mocked(auth.api.getSession).mockResolvedValue({ user: { id, role } } as never);
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(loadAssistantGateSnapshot).mockResolvedValue({ mounted: true, docs: true });
  vi.mocked(getPolicies).mockResolvedValue({} as never);
  vi.mocked(getExpiredPasswordRedirect).mockResolvedValue(null);
  prismaMock.userPreference.findUnique.mockResolvedValue(null);
  prismaMock.enrollment.findFirst.mockResolvedValue(null);
  prismaMock.course.findMany.mockResolvedValue([]);
  prismaMock.user.findUnique.mockResolvedValue(null);
});

describe("root loader — guest", () => {
  it("returns the guest defaults without touching the DB", async () => {
    vi.mocked(auth.api.getSession).mockResolvedValue(null as never);
    vi.mocked(getPolicies).mockResolvedValue({ "unitAdmins.canInvite": true } as never);

    const data = (await run()) as RootData;

    expect(data.assistive).toBe(false);
    expect(data.canInvite).toBe(false);
    expect(data.policies).toEqual({ "unitAdmins.canInvite": true });
    expect(prismaMock.userPreference.findUnique).not.toHaveBeenCalled();
    expect(getExpiredPasswordRedirect).not.toHaveBeenCalled();
  });

  it("never mounts the help assistant for a guest (#1822)", async () => {
    vi.mocked(auth.api.getSession).mockResolvedValue(null as never);
    const data = (await run()) as RootData;
    expect(data.assistant).toEqual({ mounted: false, docs: false });
    expect(loadAssistantGateSnapshot).not.toHaveBeenCalled();
  });
});

describe("root loader — help assistant gate (#1822)", () => {
  it("hands the signed-in user's gate snapshot to the shell, asked with their role", async () => {
    signedInAs("INSTRUCTOR");
    vi.mocked(loadAssistantGateSnapshot).mockResolvedValue({ mounted: true, docs: false });
    const data = (await run()) as RootData;
    expect(data.assistant).toEqual({ mounted: true, docs: false });
    expect(loadAssistantGateSnapshot).toHaveBeenCalledWith("INSTRUCTOR");
  });
});

describe("root loader — student view", () => {
  it("projects only the live course for the authenticated test session", async () => {
    vi.mocked(auth.api.getSession).mockResolvedValue({
      user: { id: "learner", role: "STUDENT", isTestStudent: true },
      session: { id: "child" },
    } as never);
    vi.mocked(livePreviewLease).mockResolvedValue({
      courseId: "c1",
      courseName: "Algebra",
      leaseId: "private",
      expiresAt: new Date(),
    });
    const result = await run("/settings");
    expect(result).toHaveProperty("studentPreview", { courseId: "c1", courseName: "Algebra" });
    expect(livePreviewLease).toHaveBeenCalledWith("child", "learner");
  });
  it("does not look up a lease for an ordinary student", async () => {
    signedInAs("STUDENT");
    expect(await run()).toHaveProperty("studentPreview", null);
    expect(livePreviewLease).not.toHaveBeenCalled();
  });
});

describe("root loader — #1369 parallel awaits", () => {
  it("issues the preference query without waiting for the expiry check to settle", async () => {
    signedInAs("STUDENT");

    // Hold the expiry check open. If the two awaits were still sequential, the preference
    // query could not have been issued while this promise is unresolved. `vi.waitFor`
    // rather than a fixed number of microtask ticks, so the assertion does not break when
    // an unrelated `await` is added upstream in the loader — a serial implementation can
    // never satisfy it either way, since the gate is still closed.
    const expiryGate = deferred<null>();
    vi.mocked(getExpiredPasswordRedirect).mockReturnValue(expiryGate.promise);

    const pending = run();
    await vi.waitFor(() => expect(prismaMock.userPreference.findUnique).toHaveBeenCalledTimes(1));

    expiryGate.resolve(null);
    await pending;
  });

  it("returns the stored preferences when the password is valid", async () => {
    signedInAs("STUDENT");
    prismaMock.userPreference.findUnique.mockResolvedValue({
      assistDefault: true,
      motionReduced: true,
      density: "compact",
      theme: "dark",
    });

    const data = (await run()) as RootData;

    expect(data).toMatchObject({
      assistive: true,
      motionReduced: true,
      density: "compact",
      theme: "dark",
    });
    expect(prismaMock.userPreference.findUnique).toHaveBeenCalledWith({
      where: { userId: "u1" },
      select: { assistDefault: true, motionReduced: true, density: true, theme: true },
    });
  });

  it("falls back to defaults when the user has no preference row or an unknown value", async () => {
    signedInAs("STUDENT");
    prismaMock.userPreference.findUnique.mockResolvedValue({
      assistDefault: null,
      motionReduced: null,
      density: "enormous",
      theme: "chartreuse",
    });

    const data = (await run()) as RootData;

    expect(data.assistive).toBe(false);
    expect(data.motionReduced).toBe(false);
    expect(data.density).toBe("comfortable");
    expect(data.theme).toBe("system");
  });

  it("still short-circuits with the redirect when the password has expired", async () => {
    signedInAs("STUDENT");
    vi.mocked(getExpiredPasswordRedirect).mockResolvedValue(
      new Response(null, { status: 302, headers: { Location: "/settings?expired=1" } }),
    );

    const result = await run();

    expect(result).toBeInstanceOf(Response);
    expect((result as Response).status).toBe(302);
    expect((result as Response).headers.get("Location")).toBe("/settings?expired=1");
    // The preference read is fired in parallel and simply discarded here — that wasted
    // primary-key lookup is the deliberate cost of not serializing the common path.
    expect(prismaMock.userPreference.findUnique).toHaveBeenCalledTimes(1);
  });

  it("still redirects when the parallel preference read rejects", async () => {
    signedInAs("STUDENT");
    vi.mocked(getExpiredPasswordRedirect).mockResolvedValue(
      new Response(null, { status: 302, headers: { Location: "/settings?expired=1" } }),
    );
    // Running the two queries together must not let the preference read's health decide
    // whether the user can reach the change-password form.
    prismaMock.userPreference.findUnique.mockRejectedValue(
      new Error("Timed out fetching a new connection from the connection pool"),
    );

    const result = await run();

    expect(result).toBeInstanceOf(Response);
    expect((result as Response).status).toBe(302);
  });

  it("returns the redirect without waiting for a hung preference read", async () => {
    signedInAs("STUDENT");
    vi.mocked(getExpiredPasswordRedirect).mockResolvedValue(
      new Response(null, { status: 302, headers: { Location: "/settings?expired=1" } }),
    );
    // Never settles. Under `Promise.all`/`allSettled` this test would hang until the
    // suite timeout, which is exactly the pool-timeout delay it exists to rule out.
    const hung = deferred<null>();
    prismaMock.userPreference.findUnique.mockReturnValue(hung.promise);

    const result = await run();

    expect(result).toBeInstanceOf(Response);
    expect((result as Response).status).toBe(302);
    hung.resolve(null);
  });

  it("surfaces a preference-read failure when the password is not expired", async () => {
    signedInAs("STUDENT");
    prismaMock.userPreference.findUnique.mockRejectedValue(new Error("DB down"));

    await expect(run()).rejects.toThrow("DB down");
  });

  it.each(["/settings", "/settings/account", "/auth/sign-in"])(
    "skips the expiry check on the exempt path %s but still loads preferences",
    async (path) => {
      signedInAs("STUDENT");

      const data = (await run(path)) as RootData;

      expect(getExpiredPasswordRedirect).not.toHaveBeenCalled();
      expect(prismaMock.userPreference.findUnique).toHaveBeenCalledTimes(1);
      expect(data.assistive).toBe(false);
    },
  );
});

describe("root loader — canInvite", () => {
  it("derives canInvite from the policy map for a UNIT_ADMIN", async () => {
    signedInAs("UNIT_ADMIN");
    vi.mocked(getPolicies).mockResolvedValue({ "unitAdmins.canInvite": true } as never);

    expect(((await run()) as RootData).canInvite).toBe(true);
  });

  it("is false for a UNIT_ADMIN when the policy is unset", async () => {
    signedInAs("UNIT_ADMIN");
    vi.mocked(getPolicies).mockResolvedValue({} as never);

    expect(((await run()) as RootData).canInvite).toBe(false);
  });

  it("is false for a non-UNIT_ADMIN even when the policy is on", async () => {
    signedInAs("ADMIN");
    vi.mocked(getPolicies).mockResolvedValue({ "unitAdmins.canInvite": true } as never);

    expect(((await run()) as RootData).canInvite).toBe(false);
  });
});

// #1745: must match the /instructor/chat loader's gate, or the link bounces
// to /dashboard.
describe("root loader — canUseCourseAssistant (#1745)", () => {
  it("is true when the caller teaches a published course", async () => {
    signedInAs("STUDENT");
    prismaMock.course.findMany.mockResolvedValue([{ id: "c1", department: "COSC" }]);

    expect(((await run()) as RootData).canUseCourseAssistant).toBe(true);
    expect(prismaMock.course.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          isPublished: true,
          deletedAt: null,
          enrollments: { some: { userId: "u1", isActive: true, role: "INSTRUCTOR" } },
        },
      }),
    );
  });

  it("is false for a platform INSTRUCTOR with no published course", async () => {
    signedInAs("INSTRUCTOR");

    expect(((await run()) as RootData).canUseCourseAssistant).toBe(false);
  });

  it("is false for a UNIT_ADMIN whose only course is in their own unit", async () => {
    signedInAs("UNIT_ADMIN");
    prismaMock.user.findUnique.mockResolvedValue({ authorizedUnits: ["COSC"] });
    prismaMock.course.findMany.mockResolvedValue([{ id: "c1", department: "COSC" }]);

    expect(((await run()) as RootData).canUseCourseAssistant).toBe(false);
  });

  it("is false for ADMIN without querying courses or enrollments", async () => {
    signedInAs("ADMIN");

    expect(((await run()) as RootData).canUseCourseAssistant).toBe(false);
    expect(prismaMock.course.findMany).not.toHaveBeenCalled();
    expect(prismaMock.enrollment.findFirst).not.toHaveBeenCalled();
  });

  it("is false for a guest", async () => {
    vi.mocked(auth.api.getSession).mockResolvedValue(null as never);

    expect(((await run()) as RootData).canUseCourseAssistant).toBe(false);
    expect(prismaMock.course.findMany).not.toHaveBeenCalled();
  });
});

describe("root loader — Question Maker TA projection", () => {
  it("marks a platform STUDENT with an active TA enrollment", async () => {
    signedInAs("STUDENT");
    prismaMock.enrollment.findFirst.mockResolvedValue({ id: "e1" });

    const data = (await run()) as RootData;

    expect(data.hasTeachingAssistantEnrollment).toBe(true);
    expect(data.canUseCourseAssistant).toBe(false);
    expect(prismaMock.enrollment.findFirst).toHaveBeenCalledWith({
      where: { userId: "u1", role: "TA", isActive: true },
      select: { id: true },
    });
  });

  it("does not promote an ordinary platform STUDENT", async () => {
    signedInAs("STUDENT");

    expect(((await run()) as RootData).hasTeachingAssistantEnrollment).toBe(false);
  });
});
