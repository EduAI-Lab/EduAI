import { afterEach, expect, it, vi } from "vitest";
import { validateCoreStudentPreview } from "../../src/services/eduaiClient.js";

const cookie = "eduai-dev.eduai_student_preview_session=preview; eduai-dev.session_token=session";
const course = {
  id: "core-course",
  name: "DATA 301",
  code: "DATA301",
  description: null,
  term: "W1",
  year: 2026,
};

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

it("forwards the shared browser cookie and uses Core's preview projection", async () => {
  vi.stubEnv("EDUAI_BASE_URL", "https://core.example.test/api");
  const fetchCore = vi
    .fn()
    .mockResolvedValue(Response.json({ ...course, aiInstructions: "private" }));
  vi.stubGlobal("fetch", fetchCore);
  expect(await validateCoreStudentPreview(course.id, cookie)).toEqual(course);
  expect(fetchCore).toHaveBeenCalledExactlyOnceWith(
    "https://core.example.test/api/student-preview/core-course/session",
    expect.objectContaining({ method: "GET", headers: expect.objectContaining({ cookie }) }),
  );
  expect(fetchCore.mock.calls[0][1].headers).not.toHaveProperty("Authorization");
});

it.each([401, 403])("treats a Core %d decision as denied preview access", async (status) => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(null, { status })));
  expect(await validateCoreStudentPreview(course.id, cookie)).toBeNull();
});

it("fails closed on a valid response for a different course", async () => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json(course)));
  await expect(validateCoreStudentPreview("different-course", cookie)).rejects.toThrow(
    "Core returned the wrong preview course",
  );
});

it("fails closed on an unexpected success response", async () => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(null, { status: 204 })));
  await expect(validateCoreStudentPreview(course.id, cookie)).rejects.toThrow();
});
