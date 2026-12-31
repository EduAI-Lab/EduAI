/** Protect registrar credential disclosure and lifecycle controls against accidental HTTP issuance. */
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CredentialsPanel } from "~/components/extensions-v1/credentials-panel";
import type { registryView } from "~/lib/extensions-v1/registry/service";

const record = {
  extension_id: "ext_demo",
  owner_id: "owner",
  status: "ACTIVE",
  revision: 2,
  version: 3,
  approved_revision: 2,
  candidate_status: null,
  policy: null,
  approved_policy: null,
} as ReturnType<typeof registryView>;
const key = {
  key_id: "key_demo",
  display_prefix: "prefix",
  status: "ACTIVE",
  revision: 2,
  scopes: ["openapi:read"],
  resource_ids: [],
  allowed_origins: [],
  callback_urls: [],
  logout_urls: [],
  expires_at: "2027-03-01T00:00:00Z",
  overlap_until: null,
  previous_key_id: null,
};

afterEach(() => vi.unstubAllGlobals());

describe("registrar credentials", () => {
  it("lists metadata and permits confirmed revocation without issuing on HTTP", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(Response.json({ items: [key] }))
      .mockResolvedValueOnce(Response.json({ key_id: key.key_id, status: "REVOKED" }))
      .mockResolvedValueOnce(Response.json({ items: [{ ...key, status: "REVOKED" }] }));
    vi.stubGlobal("fetch", fetchMock);
    render(<CredentialsPanel record={record} />);
    await screen.findByText(/key_demo · ACTIVE/);
    expect(screen.getByText(/require HTTPS/)).toBeTruthy();
    expect(screen.queryByText("Issue credential")).toBeNull();
    expect(screen.queryByRole("button", { name: "Rotate" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Revoke" }));
    fireEvent.click(screen.getByRole("button", { name: "Confirm revoke" }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(3));
    expect(fetchMock.mock.calls[1][0]).toBe(
      "/api/extensions/v1/registry/ext_demo/keys/key_demo/revoke",
    );
    expect(JSON.parse(fetchMock.mock.calls[1][1].body)).toEqual({ revision: 2, reason: "retired" });
    await screen.findByText(/key_demo · REVOKED/);
  });

  it("reports an unavailable metadata service without exposing response data", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("private", { status: 503 })));
    render(<CredentialsPanel record={record} />);
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Unable to load credential metadata.",
    );
    expect(screen.queryByText("private")).toBeNull();
  });
});
