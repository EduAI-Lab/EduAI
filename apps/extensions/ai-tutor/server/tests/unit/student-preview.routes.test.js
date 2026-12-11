import request from "supertest";
import { expect, it, vi } from "vitest";
import { createApp } from "../../src/app.js";
import { validateCoreStudentPreview } from "../../src/services/eduaiClient.js";
import { loadStudentPreview } from "../../src/services/studentPreview.js";

vi.mock("../../src/services/eduaiClient.js", async (importOriginal) => ({
  ...(await importOriginal()),
  validateCoreStudentPreview: vi.fn(),
}));
vi.mock("../../src/services/studentPreview.js", () => ({ loadStudentPreview: vi.fn() }));

it("lets an admin reach the preview endpoint, which still checks their own enrollment", async () => {
  const app = await createApp({ mockUser: { id: "teacher-admin", role: "ADMIN" } });
  vi.mocked(validateCoreStudentPreview).mockResolvedValue({ id: "course", name: "DATA 301" });
  vi.mocked(loadStudentPreview)
    .mockResolvedValueOnce({ status: 200, data: { title: "DATA 301" } })
    .mockResolvedValueOnce({ status: 404 });
  await request(app).get("/api/student-preview/course").expect(200, { title: "DATA 301" });
  expect(loadStudentPreview).toHaveBeenCalledWith({ id: "course", name: "DATA 301" }, { page: 1 });
  await request(app).get("/api/student-preview/another-course").expect(404);
  await request(app).get("/api/student-preview/course/extra").expect(403);
});

it("rejects expired previews and figures before reading course content", async () => {
  const app = await createApp({ mockUser: { id: "teacher-admin", role: "ADMIN" } });
  vi.mocked(loadStudentPreview).mockClear();
  vi.mocked(validateCoreStudentPreview).mockResolvedValue(null);
  await request(app)
    .get("/api/student-preview/course?moduleId=1&lessonId=2&figureId=3")
    .set("Cookie", "preview=expired")
    .expect(410);
  expect(validateCoreStudentPreview).toHaveBeenLastCalledWith("course", "preview=expired");
  expect(loadStudentPreview).not.toHaveBeenCalled();
});

it("serves image bytes only through the scoped preview endpoint", async () => {
  const app = await createApp({ mockUser: { id: "teacher-admin", role: "ADMIN" } });
  vi.mocked(validateCoreStudentPreview).mockResolvedValue({ id: "course", name: "DATA 301" });
  vi.mocked(loadStudentPreview).mockResolvedValueOnce({
    status: 200,
    figure: { mimeType: "image/png", bytes: Buffer.from([1, 2, 3]) },
  });
  const response = await request(app)
    .get("/api/student-preview/course?moduleId=1&lessonId=2&figureId=3")
    .set("Cookie", "preview=valid")
    .expect(200)
    .expect("Content-Type", /image\/png/)
    .expect("X-Content-Type-Options", "nosniff")
    .expect("Cache-Control", "private, no-store");
  expect(response.body).toEqual(Buffer.from([1, 2, 3]));
  expect(loadStudentPreview).toHaveBeenLastCalledWith(
    { id: "course", name: "DATA 301" },
    { moduleId: 1, lessonId: 2, figureId: 3, page: 1 },
  );
});
