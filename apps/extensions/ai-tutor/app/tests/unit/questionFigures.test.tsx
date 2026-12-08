import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import ActivityDetailsCard from "~/components/ActivityDetailsCard";
import EditActivityPanel from "~/components/EditActivityPanel";
import { buildUpdatePayload, figureFileError, FIGURE_ALT_REQUIRED } from "~/lib/activityForm";
import type { Activity } from "~/lib/types";

const figure = { url: "/api/activities/7/figure?v=1", alt: "Flowchart of the if/else" };
const newImage = { dataUrl: "data:image/png;base64,AA==", alt: "Flowchart of the if/else" };

function baseActivity(overrides: Partial<Activity> = {}): Activity {
  return {
    id: 7,
    title: null,
    instructionsMd: "",
    position: 0,
    question: "What does the program in Figure 2.1 print when score = 55?",
    type: "MCQ",
    options: { choices: ["Pass", "Fail"] },
    answer: { correctIndex: 1 },
    hints: [],
    mainTopic: null,
    secondaryTopics: [],
    enableTeachMode: true,
    enableGuideMode: true,
    enableCustomMode: false,
    customPrompt: null,
    customPromptTitle: null,
    ...overrides,
  };
}

describe("figure helpers (#2295)", () => {
  it("only accepts raster images up to 2 MB", () => {
    expect(figureFileError({ type: "image/png", size: 1024 })).toBeNull();
    expect(figureFileError({ type: "image/svg+xml", size: 1024 })).toMatch(/PNG, JPEG/);
    expect(figureFileError({ type: "image/jpeg", size: 3 * 1024 * 1024 })).toMatch(/2 MB/);
  });

  it("requires alt text and sends null to remove a figure", () => {
    const values = {
      title: "",
      instructionsMd: "",
      question: "Q",
      type: "SHORT_TEXT" as const,
      choices: [],
      correctIndex: 0,
      textAnswer: "A",
      hintsText: "",
    };
    expect(buildUpdatePayload({ ...values, figure: { ...newImage, alt: " " } }).error).toBe(
      FIGURE_ALT_REQUIRED,
    );
    expect(buildUpdatePayload({ ...values, figure: newImage }).payload?.figure).toEqual(newImage);
    // A stored figure only has a URL, so only the alt text is sent.
    expect(buildUpdatePayload({ ...values, figure }).payload?.figure).toEqual({ alt: figure.alt });
    expect(buildUpdatePayload({ ...values, figure: null }).payload?.figure).toBeNull();
    expect(buildUpdatePayload(values).payload).not.toHaveProperty("figure");
  });
});

describe("EditActivityPanel figure controls", () => {
  it("warns when the question cites a figure that isn't attached", () => {
    render(<EditActivityPanel activity={baseActivity()} onSubmit={vi.fn()} onCancel={vi.fn()} />);
    expect(screen.getByRole("status")).toHaveTextContent(/mentions “Figure 2\.1”/);
  });

  it("attaches an uploaded image, requiring alt text before saving", async () => {
    const onSubmit = vi.fn();
    render(<EditActivityPanel activity={baseActivity()} onSubmit={onSubmit} onCancel={vi.fn()} />);

    const file = new File([new Uint8Array([137, 80, 78, 71])], "fig.png", { type: "image/png" });
    fireEvent.change(screen.getByTestId("activity-7-figure-file"), { target: { files: [file] } });
    const alt = await screen.findByLabelText(/Alt text/);
    expect(screen.queryByRole("status")).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
    expect(screen.getByText(FIGURE_ALT_REQUIRED)).toBeInTheDocument();
    expect(onSubmit).not.toHaveBeenCalled();

    fireEvent.change(alt, { target: { value: "Flowchart" } });
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(onSubmit).toHaveBeenCalled());
    expect(onSubmit.mock.calls[0][0].figure).toEqual({
      dataUrl: expect.stringMatching(/^data:image\/png;base64,/),
      alt: "Flowchart",
    });
  });

  it("rejects a non-raster file without attaching it", () => {
    render(<EditActivityPanel activity={baseActivity()} onSubmit={vi.fn()} onCancel={vi.fn()} />);
    const file = new File(["<svg/>"], "fig.svg", { type: "image/svg+xml" });
    fireEvent.change(screen.getByTestId("activity-7-figure-file"), { target: { files: [file] } });
    expect(screen.getByText(/Use a PNG, JPEG, GIF, or WebP image/)).toBeInTheDocument();
    expect(screen.queryByLabelText(/Alt text/)).not.toBeInTheDocument();
  });

  it("leaves an unchanged figure out of the payload and sends null on remove", () => {
    const onSubmit = vi.fn();
    render(
      <EditActivityPanel
        activity={baseActivity({ figure })}
        onSubmit={onSubmit}
        onCancel={vi.fn()}
      />,
    );
    expect(screen.getByRole("img", { name: figure.alt })).toHaveAttribute(
      "src",
      expect.stringMatching(/\/api\/activities\/7\/figure\?v=1$/),
    );

    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
    expect(onSubmit.mock.calls[0][0]).not.toHaveProperty("figure");

    fireEvent.click(screen.getByRole("button", { name: "Remove figure" }));
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
    expect(onSubmit.mock.calls[1][0].figure).toBeNull();
  });

  it("sends only the new alt text when the stored image is unchanged", async () => {
    const onSubmit = vi.fn();
    render(
      <EditActivityPanel
        activity={baseActivity({ figure })}
        onSubmit={onSubmit}
        onCancel={vi.fn()}
      />,
    );
    fireEvent.change(screen.getByLabelText(/Alt text/), { target: { value: "Decision tree" } });
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(onSubmit).toHaveBeenCalled());
    expect(onSubmit.mock.calls[0][0].figure).toEqual({ alt: "Decision tree" });
  });
});

describe("ActivityDetailsCard figure", () => {
  it("shows the figure in the details and no warning when attached", () => {
    render(<ActivityDetailsCard activity={baseActivity({ figure })} />);
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Question details/i }));
    expect(screen.getByRole("img", { name: figure.alt })).toBeInTheDocument();
  });

  it("flags a figure reference with no image even while collapsed", () => {
    render(<ActivityDetailsCard activity={baseActivity()} />);
    expect(screen.getByRole("status")).toHaveTextContent(/Figure 2\.1/);
  });
});
