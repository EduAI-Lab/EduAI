/** Core's confirmation link is read-only. Only an explicit form POST can change the browser session. */
import { render, screen } from "@testing-library/react";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { beforeEach, describe, expect, it, vi } from "vitest";
import StudentPreviewPage, { action, headers, loader } from "~/routes/student-preview.$courseId";

const mocks = vi.hoisted(() => ({
  session: vi.fn(),
  lease: vi.fn(),
  course: vi.fn(),
  enabled: vi.fn(),
  handle: vi.fn(),
  loaderData: vi.fn(),
  actionData: vi.fn(),
}));
vi.mock("~/lib/auth/request-session.server", () => ({ getRequestSession: mocks.session }));
vi.mock("~/lib/auth/student-preview-lease.server", () => ({ livePreviewLease: mocks.lease }));
vi.mock("~/lib/auth/student-preview-plugin.server", () => ({
  interactivePreviewEnabled: mocks.enabled,
}));
vi.mock("~/lib/auth/server", () => ({ auth: { handler: mocks.handle } }));
vi.mock("~/lib/prisma.server", () => ({ default: { course: { findFirst: mocks.course } } }));
vi.mock("react-router", async (original) => ({
  ...(await original<typeof import("react-router")>()),
  useLoaderData: mocks.loaderData,
  useActionData: mocks.actionData,
}));

const teacher = { user: { id: "teacher" }, session: { id: "parent" } };
const learner = { user: { id: "student", isTestStudent: true }, session: { id: "child" } };
const lease = { courseId: "c1", courseName: "Algebra" };
function args(intent?: string) {
  const url = new URL("https://core.example.test/student-preview/c1");
  return {
    url,
    pattern: "/student-preview/:courseId",
    params: { courseId: "c1" },
    context: {} as never,
    request: intent
      ? new Request(url, {
          method: "POST",
          headers: { origin: url.origin },
          body: new URLSearchParams({ intent }),
        })
      : new Request(url),
  } satisfies LoaderFunctionArgs & ActionFunctionArgs;
}
beforeEach(() => {
  vi.resetAllMocks();
  mocks.enabled.mockReturnValue(true);
  mocks.session.mockResolvedValue(teacher);
  mocks.lease.mockResolvedValue(lease);
});

describe("preview confirmation", () => {
  it.each([true, false])(
    "explains the switch without entering on GET (published: %s)",
    async (published) => {
      mocks.course.mockResolvedValue({ id: "c1", name: "Algebra", isPublished: published });
      mocks.loaderData.mockReturnValue(await loader(args()));
      expect(mocks.course).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            id: "c1",
            deletedAt: null,
            enrollments: { some: { userId: "teacher", role: "INSTRUCTOR", isActive: true } },
          },
        }),
      );
      render(<StudentPreviewPage />);
      expect(screen.getByRole("heading")).toHaveTextContent("Preview as student · Algebra");
      expect(screen.getByRole("link", { name: "Back to course" })).toHaveAttribute(
        "href",
        "/courses/c1",
      );
      if (published) {
        expect(screen.getByText(/All EduAI tabs.*two hours/)).toBeVisible();
        const button = screen.getByRole("button", { name: "Start student view" });
        expect(button).toHaveAttribute("value", "start");
        expect(button.closest("form")).toHaveAttribute("method", "post");
      } else {
        expect(screen.getByText(/until it is published/)).toBeVisible();
        expect(screen.queryByRole("button")).toBeNull();
      }
      expect(mocks.handle).not.toHaveBeenCalled();
      expect(headers()["Cache-Control"]).toContain("no-store");
    },
  );

  it("denies guests, disabled entry and non-teachers without issuing a session", async () => {
    mocks.session.mockResolvedValueOnce(null);
    expect(await loader(args())).toMatchObject({ status: 302 });
    mocks.enabled.mockReturnValueOnce(false);
    await expect(loader(args())).rejects.toMatchObject({ status: 404 });
    expect(mocks.course).not.toHaveBeenCalled();
    mocks.course.mockResolvedValue(null);
    await expect(loader(args())).rejects.toMatchObject({ status: 404 });
    expect(mocks.handle).not.toHaveBeenCalled();
  });

  it("offers exit for the live course even when new entries are disabled", async () => {
    mocks.enabled.mockReturnValue(false);
    mocks.session.mockResolvedValue(learner);
    mocks.loaderData.mockReturnValue(await loader(args()));
    render(<StudentPreviewPage />);
    expect(screen.getByRole("button", { name: "Exit preview" })).toHaveAttribute("value", "exit");
    expect(screen.getByText(/clear this test student’s activity/)).toBeVisible();
    expect(mocks.lease).toHaveBeenCalledWith("child", "student");
    expect(mocks.handle).not.toHaveBeenCalled();
  });

  it.each([null, { ...lease, courseId: "other" }])(
    "rejects stale exit confirmations on GET and POST",
    async (current) => {
      mocks.session.mockResolvedValue(learner);
      mocks.lease.mockResolvedValue(current);
      await expect(loader(args())).rejects.toMatchObject({ status: 404 });
      await expect(action(args("exit"))).rejects.toMatchObject({ status: 404 });
      expect(mocks.handle).not.toHaveBeenCalled();
    },
  );

  it.each([
    ["start", "start"],
    ["exit", "stop"],
  ])(
    "routes the %s POST to Better Auth, then redirects to the ordinary course",
    async (intent, endpoint) => {
      if (intent === "exit") mocks.session.mockResolvedValue(learner);
      mocks.handle.mockResolvedValue(new Response(null));
      const result = await action(args(intent));
      const [request] = mocks.handle.mock.calls[0] as [Request];
      expect(new URL(request.url).pathname).toBe(`/api/auth/student-view/${endpoint}`);
      expect(request.method).toBe("POST");
      expect(await request.json()).toEqual({ courseId: "c1" });
      expect(result).toBeInstanceOf(Response);
      const redirect = result as Response;
      expect(redirect.status).toBe(303);
      expect(redirect.headers.get("Location")).toBe("/courses/c1");
    },
  );

  it("reports a busy learner without redirecting or exposing the auth handler body", async () => {
    mocks.handle.mockResolvedValue(new Response("internal detail", { status: 409 }));
    const result = await action(args("start"));
    if (result instanceof Response) throw new Error("unexpected redirect");
    expect(result.init?.status).toBe(409);
    mocks.loaderData.mockReturnValue({ ...lease, mode: "start" });
    mocks.actionData.mockReturnValue(result.data);
    render(<StudentPreviewPage />);
    expect(screen.getByRole("alert")).toHaveTextContent(/in use or awaiting cleanup/);
  });

  it("rejects obsolete chat intents and non-POST switches", async () => {
    await expect(action(args("chat"))).rejects.toMatchObject({ status: 400 });
    const get = args();
    await expect(
      action({ ...get, request: new Request(get.url, { method: "PUT" }) }),
    ).rejects.toMatchObject({ status: 405 });
    expect(mocks.handle).not.toHaveBeenCalled();
  });
});
