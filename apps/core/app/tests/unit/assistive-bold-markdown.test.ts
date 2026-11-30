// @vitest-environment node
import { describe, expect, it } from "vitest";
import { normalizeMathMarkdown } from "@eduai/ui/math-markdown";
import { transformAssistiveDisplayCopy } from "~/components/chat/assistive-display-transform";

// The display path ChatMessage runs for an Assist reply.
const display = (stored: string) => transformAssistiveDisplayCopy(normalizeMathMarkdown(stored));

describe("Assist reply bold markers (#2212)", () => {
  it("keeps bold key terms out of display-maths blocks", () => {
    const stored = `**Top summary**
- **MSE** = (1/n) sum (y_i - y_hat)^2
- **R^2** = 1 - SSE/SST

### Step ladder
Start here: Fit the model (~5 min)
1. **Fit** y = b_0 + b_1 x — why it matters: gives the slope

**Next?** Want to compute $R^2$ yourself?`;

    const shown = display(stored);

    expect(shown).toContain("- **MSE** = (1/n) sum (y_i - y_hat)^2");
    expect(shown).toContain("- **R^2** = 1 - SSE/SST");
    expect(shown).toContain("1. **Fit** y = b_0 + b_1 x");
    expect(shown).toContain("$$R^2$$");
    // No KaTeX block may swallow markdown bold.
    for (const block of shown.match(/\$\$[\s\S]*?\$\$/g) ?? []) {
      expect(block).not.toContain("**");
    }
  });
});
