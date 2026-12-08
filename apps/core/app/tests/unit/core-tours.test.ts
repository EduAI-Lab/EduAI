import { describe, expect, it } from "vitest";

import { CORE_TOURS } from "~/components/tour/core-tours";

describe("dashboard tour", () => {
  it("points at the rail's Ask AI link right after the welcome (#2305)", () => {
    const ids = CORE_TOURS.dashboard.steps.map((step) => step.id);
    expect(ids.slice(0, 2)).toEqual(["welcome", "ask-ai"]);
    expect(CORE_TOURS.dashboard.steps[1]).toMatchObject({ target: "ask-ai" });
  });
});
