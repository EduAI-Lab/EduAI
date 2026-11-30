import { act, fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { Dialog, DialogContent, DialogDescription, DialogTitle } from "../ui/dialog";

function renderDialog(onOpenChange = vi.fn()) {
  render(
    <>
      <header data-app-header>
        <button type="button">Report a bug</button>
      </header>
      <button type="button">Page button</button>
      <Dialog open onOpenChange={onOpenChange}>
        <DialogContent>
          <DialogTitle>Edit course</DialogTitle>
          <DialogDescription>Details</DialogDescription>
        </DialogContent>
      </Dialog>
    </>,
  );
  return onOpenChange;
}

// Radix arms its outside-pointer listener a tick after mount, and in jsdom only
// dismisses once the matching click lands.
async function clickOutside(el: HTMLElement) {
  await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
  fireEvent.pointerDown(el);
  fireEvent.click(el);
}

describe("DialogContent outside clicks (#2020)", () => {
  it("stays open when the app header is clicked", async () => {
    const onOpenChange = renderDialog();
    await clickOutside(screen.getByText("Report a bug"));
    expect(onOpenChange).not.toHaveBeenCalled();
  });

  it("still closes on a click elsewhere outside", async () => {
    const onOpenChange = renderDialog();
    await clickOutside(screen.getByText("Page button"));
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it("still runs the caller's onInteractOutside", async () => {
    const onInteractOutside = vi.fn();
    render(
      <>
        <header data-app-header>
          <button type="button">Report a bug</button>
        </header>
        <Dialog open>
          <DialogContent onInteractOutside={onInteractOutside}>
            <DialogTitle>Edit course</DialogTitle>
            <DialogDescription>Details</DialogDescription>
          </DialogContent>
        </Dialog>
      </>,
    );
    await clickOutside(screen.getByText("Report a bug"));
    expect(onInteractOutside).toHaveBeenCalledTimes(1);
  });
});
