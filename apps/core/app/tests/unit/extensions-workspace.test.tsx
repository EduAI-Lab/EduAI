/** The registry workspace and Studio launcher must not elevate a delegated owner. */
import { beforeEach, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { StudioCard } from "~/components/admin/studio-card";
import { extensionWorkspace } from "~/lib/extensions-v1/workspace.server";
import { RegistryError } from "~/lib/extensions-v1/registry/policy";
import { getNavForUser } from "~/lib/rbac/nav";
const f = vi.hoisted(() => ({
  session: vi.fn(),
  actor: vi.fn(),
  get: vi.fn(),
  list: vi.fn(),
  reports: vi.fn(),
}));
vi.mock("~/lib/auth/request-session.server", () => ({ getRequestSession: f.session }));
vi.mock("~/lib/extensions-v1/registry/http.server", () => ({
  registryActorFor: f.actor,
  registryService: { get: f.get, list: f.list },
}));
vi.mock("~/lib/extensions-v1/reports.server", () => ({ loadExtensionReports: f.reports }));
const visit = (query = "") =>
  extensionWorkspace(new Request("https://core.example/extensions" + query));
beforeEach(() => {
  vi.resetAllMocks();
  f.session.mockResolvedValue({ user: { id: "owner" } });
  f.actor.mockResolvedValue({ id: "owner", registrar: false, requestId: "r" });
  f.list.mockResolvedValue([]);
});
it("requires a login and keeps an unassigned user outside the queue", async () => {
  f.session.mockResolvedValueOnce(null);
  await expect(visit()).rejects.toMatchObject({ status: 302 });
  expect(f.actor).not.toHaveBeenCalled();
  await expect(visit()).rejects.toMatchObject({ status: 404 });
});
it("rejects direct credential and creation links before any delegated read", async () => {
  for (const q of ["?id=test&tab=credentials", "?tab=new", "?tab=rehearsal"])
    await expect(visit(q)).rejects.toMatchObject({ status: 404 });
  expect(f.get).not.toHaveBeenCalled();
  expect(f.reports).not.toHaveBeenCalled();
});
it("cannot request a report for a foreign registration", async () => {
  f.get.mockRejectedValue(new RegistryError("not_found", 404));
  await expect(visit("?id=foreign&tab=reports")).rejects.toMatchObject({ status: 404 });
  expect(f.reports).not.toHaveBeenCalled();
});
it("allows an approved registrar to open the new registration form", async () => {
  f.actor.mockResolvedValue({ id: "admin", registrar: true, requestId: "r" });
  expect(await visit("?tab=new")).toMatchObject({ tab: "new", registrar: true, record: null });
});
it("shows the workspace in the admin group and links to Studio without any user data", () => {
  const links = (role: string) =>
    getNavForUser({ role })
      .flatMap((item) => ("children" in item ? item.children : [item]))
      .map((item) => item.url);
  expect(links("ADMIN")).toContain("/extensions");
  expect(links("STUDENT")).not.toContain("/extensions");
  render(<StudioCard />);
  expect(screen.getByRole("link", { name: /Open development API Studio/ })).toHaveAttribute(
    "href",
    "https://edu-dev1.ok.ubc.ca/eduai-api-studio/",
  );
  expect(screen.getByText(/guided examples/)).toBeVisible();
});
