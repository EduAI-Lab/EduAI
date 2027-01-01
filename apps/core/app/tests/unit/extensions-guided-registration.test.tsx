/** Protect registrar search cancellation and explicit manifest application. */
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AccountPicker } from "~/components/extensions-v1/account-picker";
import { ManifestImport } from "~/components/extensions-v1/manifest-import";
import { emptyPolicy } from "~/components/extensions-v1/registration-policy";

afterEach(() => vi.unstubAllGlobals());

describe("guided registration controls", () => {
  it("searches only after two characters and selects an eligible account by keyboard", async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        items: [
          { id: "u1", name: "Alex", email: "alex@example.org", eligible: true, reason: null },
        ],
        page: 1,
        hasMore: false,
      }),
    });
    vi.stubGlobal("fetch", fetchMock);
    const onChange = vi.fn();
    render(
      <AccountPicker
        label="Owner"
        context={{ purpose: "owner" }}
        value={null}
        onChange={onChange}
      />,
    );
    const input = screen.getByRole("combobox", { name: "Owner" });
    fireEvent.change(input, { target: { value: "A" } });
    expect(fetchMock).not.toHaveBeenCalled();
    fireEvent.change(input, { target: { value: "Alex" } });
    await screen.findByRole("option");
    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringContaining("purpose=owner"),
      expect.objectContaining({ cache: "no-store" }),
    );
    fireEvent.keyDown(input, { key: "ArrowDown" });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ id: "u1" }));
  });

  it("requires validation and explicit review before applying a manifest", async () => {
    const policy = { ...emptyPolicy(), name: "Demo" };
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValue({ ok: true, json: async () => ({ manifest: { version: 1, policy } }) }),
    );
    const onApply = vi.fn();
    render(<ManifestImport onApply={onApply} />);
    fireEvent.change(screen.getByLabelText("Manifest JSON"), {
      target: { value: '{"version":1}' },
    });
    fireEvent.click(screen.getByRole("button", { name: "Validate and preview" }));
    await screen.findByLabelText("Manifest preview");
    expect(onApply).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Apply reviewed proposal" }));
    await waitFor(() => expect(onApply).toHaveBeenCalledWith(policy));
  });

  it("clears the previous selection while searching and prevents accidental submission", () => {
    const onChange = vi.fn();
    render(
      <AccountPicker
        label="Owner"
        context={{ purpose: "owner" }}
        value={{ id: "u1", name: "Alex", email: "alex@example.org", eligible: true, reason: null }}
        onChange={onChange}
      />,
    );
    const input = screen.getByRole("combobox", { name: "Owner" });
    fireEvent.change(input, { target: { value: "Bo" } });
    expect(onChange).toHaveBeenCalledWith(null);
    expect(fireEvent.keyDown(input, { key: "Enter" })).toBe(false);
  });
});
