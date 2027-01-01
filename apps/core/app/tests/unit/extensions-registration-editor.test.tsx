/** Protect registry authority controls, revision fences and policy comparison. */
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { RegistrationEditor } from "~/components/extensions-v1/registration-editor";
import {
  emptyPolicy,
  policyChanges,
  policyPayload,
} from "~/components/extensions-v1/registration-policy";
import type { registryView } from "~/lib/extensions-v1/registry/service";

function fixture(): ReturnType<typeof registryView> {
  return {
    extension_id: "ext_demo",
    owner_id: "owner",
    status: "PENDING",
    revision: 2,
    version: 3,
    approved_revision: null,
    candidate_status: "PENDING",
    policy: {
      ...emptyPolicy(),
      name: "Demo",
      app_url: "https://demo.example.org",
      allowed_origins: ["https://demo.example.org"],
    },
    approved_policy: null,
  };
}

afterEach(() => vi.unstubAllGlobals());

describe("registration editor", () => {
  it("hides creation and registrar decisions from owners", () => {
    const { rerender } = render(
      <RegistrationEditor record={null} registrar={false} onSaved={vi.fn()} />,
    );
    expect(screen.queryByText("Create draft")).toBeNull();
    rerender(<RegistrationEditor record={fixture()} registrar={false} onSaved={vi.fn()} />);
    expect(screen.queryByText("Approve")).toBeNull();
    expect(screen.queryByText("Role grants")).toBeNull();
  });

  it("requires exact origin attestation and fences approval by revision and version", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue({ ok: true, json: async () => ({ extension_id: "ext_demo" }) });
    vi.stubGlobal("fetch", fetchMock);
    const onSaved = vi.fn();
    render(<RegistrationEditor record={fixture()} registrar onSaved={onSaved} />);
    expect(screen.getByRole("button", { name: "Approve" })).toBeDisabled();
    fireEvent.click(screen.getByLabelText("Verified https://demo.example.org"));
    fireEvent.click(screen.getByRole("button", { name: "Approve" }));
    await waitFor(() => expect(onSaved).toHaveBeenCalledWith("ext_demo"));
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/extensions/v1/registry/ext_demo/approve",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({
          revision: 2,
          version: 3,
          verified_origins: ["https://demo.example.org"],
        }),
      }),
    );
  });

  it("keeps form entries when the server rejects a save", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({ ok: false, status: 409, json: async () => ({}) }),
    );
    render(<RegistrationEditor record={fixture()} registrar onSaved={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "All settings" }));
    fireEvent.change(screen.getByLabelText("Application name"), { target: { value: "Changed" } });
    fireEvent.click(screen.getByRole("button", { name: "Save draft" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("changed in another session");
    expect(screen.getByLabelText("Application name")).toHaveValue("Changed");
  });

  it("compares policy changes and excludes role grants from ordinary saves", () => {
    const original = emptyPolicy();
    const proposed = { ...original, scopes: ["openapi:read" as const] };
    expect(policyChanges(original, proposed)).toEqual([
      expect.objectContaining({ field: "scopes", increased: true }),
    ]);
    expect(policyPayload(proposed)).not.toHaveProperty("roles");
  });
});
