import { expect, it, vi } from "vitest";
import { clientLoader } from "~/routes/student-preview";
import api from "~/lib/api";
import { requireClientUser } from "~/lib/client-auth";

vi.mock("~/lib/client-auth", () => ({ requireClientUser: vi.fn() }));
vi.mock("~/lib/api", () => ({ default: { studentPreview: vi.fn() } }));

const args = {
  params: { coreOfferingId: "data301" },
  request: new Request("http://localhost:3001/student-preview/data301?moduleId=8"),
} as Parameters<typeof clientLoader>[0];

it("lets the backend authorize an instructor with a student platform role", async () => {
  vi.mocked(requireClientUser).mockResolvedValue({ id: "instructor", role: "STUDENT" } as never);
  vi.mocked(api.studentPreview).mockResolvedValue({ course: { title: "DATA 301" } } as never);
  const result = await clientLoader(args);
  expect(requireClientUser).toHaveBeenCalledWith();
  expect(api.studentPreview).toHaveBeenCalledWith("data301", new URLSearchParams("moduleId=8"));
  expect(result).toMatchObject({ role: "INSTRUCTOR", course: { title: "DATA 301" } });
});

it("does not replace a backend denial with a frontend role decision", async () => {
  vi.mocked(requireClientUser).mockResolvedValue({ id: "admin", role: "ADMIN" } as never);
  const denied = new Response(null, { status: 410 });
  vi.mocked(api.studentPreview).mockRejectedValue(denied);
  await expect(clientLoader(args)).rejects.toBe(denied);
});
