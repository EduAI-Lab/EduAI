/** The admin walkthrough must reuse the reference and show server decisions without issuing credentials. */
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { createMemoryRouter, RouterProvider } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("~/components/layout/core-app-shell", () => ({
  CoreAppShell: ({ children }: { children: ReactNode }) => <>{children}</>,
}));
vi.mock("~/lib/auth/request-session.server", () => ({ getRequestSession: vi.fn() }));
vi.mock("~/lib/api-keys/access.server", () => ({ isActiveAdminUser: vi.fn() }));

import { ExtensionRehearsalAdminView as ExtensionRehearsal } from "~/components/admin/extension-rehearsal-admin-view";

function renderPage() {
  const router = createMemoryRouter(
    [
      {
        path: "/admin/extension-rehearsal",
        element: <ExtensionRehearsal />,
        loader: () => ({ user: { id: "admin-1", role: "ADMIN", name: "Admin" } }),
      },
    ],
    { initialEntries: ["/admin/extension-rehearsal"] },
  );
  render(<RouterProvider router={router} />);
}

afterEach(() => vi.unstubAllGlobals());

describe("Admin extension rehearsal", () => {
  it("previews policy, repeats a draft reference, and displays withdrawn-student denial", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(Response.json({}))
      .mockResolvedValueOnce(
        Response.json({ status: "DRAFT", extension_id: "ext-1" }, { status: 201 }),
      )
      .mockResolvedValueOnce(Response.json({ status: "DRAFT", extension_id: "ext-1" }))
      .mockResolvedValueOnce(
        Response.json({ result: { result: "DENY", reason: "NO_ACCOUNT_GRANT" } }),
      );
    vi.stubGlobal("fetch", fetchMock);
    renderPage();
    fireEvent.click(await screen.findByRole("button", { name: /preview policy/i }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    const save = screen.getByRole("button", { name: /save test draft/i });
    fireEvent.click(save);
    await waitFor(() => expect(save).toBeEnabled());
    fireEvent.click(save);
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(3));
    const mapping = screen.getByRole("button", { name: /test withdrawn student/i });
    await waitFor(() => expect(mapping).toBeEnabled());
    fireEvent.click(mapping);
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(4));
    const calls = fetchMock.mock.calls;
    expect(calls.map(([url]) => url)).toEqual([
      "/api/extensions/v1/registry/preview",
      "/api/extensions/v1/registry",
      "/api/extensions/v1/registry",
      "/api/extensions/v1/registry/preview",
    ]);
    const bodies = calls.map(([, options]) => JSON.parse(options.body));
    expect(bodies[1]).toEqual(bodies[2]);
    expect(bodies[1].client_reference).toBeTruthy();
    expect(bodies[3]).toMatchObject({
      kind: "mapping",
      mapping: { account: { linked: true, grants: [] } },
    });
    expect(
      await screen.findByText(/withdrawn student.*DENY.*NO_ACCOUNT_GRANT/i),
    ).toBeInTheDocument();
    expect(screen.getAllByText(/DRAFT.*ext-1/i)).toHaveLength(2);
  });
});
