import { describe, it, expect } from "vitest";
import { normalizeMathMarkdown } from "../lib/math-markdown";

describe("normalizeMathMarkdown", () => {
  it("converts \\( ... \\) to double-dollar inline math delimiters", () => {
    expect(normalizeMathMarkdown("Solve \\(x^2 + 1\\) for x.")).toContain("$$x^2 + 1$$");
  });

  it("converts \\[ ... \\] to display math delimiters", () => {
    const result = normalizeMathMarkdown("Formula: \\[E = mc^2\\]");
    expect(result).toContain("$$");
    expect(result).toContain("E = mc^2");
  });

  it("leaves bare LaTeX in prose unchanged (no equation context)", () => {
    const result = normalizeMathMarkdown("The value is \\frac{1}{2} of the total.");
    expect(result).toBe("The value is \\frac{1}{2} of the total.");
  });

  it("converts existing inline $math$ to $$...$$ delimiters", () => {
    expect(normalizeMathMarkdown("Already $x^2$ formatted.")).toBe("Already $$x^2$$ formatted.");
  });

  it("leaves currency amounts in prose unchanged", () => {
    const input = "The subscription costs $9.99 per month and the premium plan is $19.";
    expect(normalizeMathMarkdown(input)).toBe(input);
  });

  it("returns plain text unchanged when no math is present", () => {
    expect(normalizeMathMarkdown("Hello world")).toBe("Hello world");
  });

  it("wraps bare display-math lines in $$ delimiters", () => {
    const input = "Divide by a:\nx^2 + \\frac{b}{a}x = -\\frac{c}{a}\nNext step.";
    const result = normalizeMathMarkdown(input);
    expect(result).toContain("x^2 + \\frac{b}{a}x");
    expect(result).toContain("- \\frac{c}{a}");
    expect(result).toContain("$$");
  });

  it("wraps standalone quadratic formula lines", () => {
    const input = "x = \\frac{-b \\pm \\sqrt{b^2 - 4ac}}{2a}";
    const result = normalizeMathMarkdown(input);
    expect(result).toContain("$$");
    expect(result).toContain("\\pm \\sqrt{b^2 - 4ac}");
  });

  it("does not wrap prose lines that mention math", () => {
    const input = "**2. Move the constant term $c$ to the other side:** $ax^2 + bx = -c$";
    const result = normalizeMathMarkdown(input);
    expect(result).not.toContain("$$\n**2.");
  });

  it("repairs spaced bold markers from model output", () => {
    const input = "* * S i m p l i f y t h e r i g h t - h a n d s i d e : * *";
    expect(normalizeMathMarkdown(input)).toBe("**Simplifytheright-handside:**");
  });

  it("consolidates fragmented inline math on a step line into display math", () => {
    const input =
      "3. **Divide every term by $a$ to normalize the coefficient of $x^2$:** x^2 + $\\frac{b}{a}$x = -$\\frac{c}{a}$";
    const result = normalizeMathMarkdown(input);
    expect(result).toContain(
      "3. **Divide every term by $$a$$ to normalize the coefficient of $$x^2$$:**",
    );
    expect(result).toContain("x^2 + \\frac{b}{a}x");
    expect(result).toContain("- \\frac{c}{a}");
    expect(result).toContain("$$");
  });

  it("repairs nested dollar fragments in left/right delimiters", () => {
    const input =
      "x^2 + $\\frac{b}{a}$x + $\\left($\\frac{b}{2a}\\right$)^2 = -$\\frac{c}{a}$ + $\\frac{b^2}{4a^2}$";
    const result = normalizeMathMarkdown(input);
    expect(result).toContain("$$");
    expect(result).toContain("\\left(\\frac{b}{2a}\\right)^2");
    expect(result).not.toContain("$\\left($");
  });

  it("does not emit stray $$ around superscripts on a\\left lines", () => {
    const input = "a\\left(x + \\frac{b}{2a}\\right)^2 - a\\left(\\frac{b}{2a}\\right)^2 = - c";
    const result = normalizeMathMarkdown(input);
    expect(result).toContain("$$");
    expect(result).toContain("\\right)^2");
    expect(result).not.toMatch(/\$\$\^2/);
    expect(result).not.toMatch(/\\right\)\s*\$\$/);
  });

  it("does not split existing display math blocks during line normalization", () => {
    const input = "\\[ a(x^2 + \\frac{b}{a}x) = -c \\]";
    const result = normalizeMathMarkdown(input);
    expect(result).toBe("$$a(x^2 + \\frac{b}{a}x) = -c$$");
    expect(result).not.toMatch(/\$\$\s*\$\$/);
  });

  it("wraps step lines with trailing a\\left equations", () => {
    const input =
      "**Distribute a:** a\\left(x + \\frac{b}{2a}\\right)^2 - a\\left(\\frac{b}{2a}\\right)^2 = - c";
    const result = normalizeMathMarkdown(input);
    expect(result).toContain("**Distribute a:**");
    expect(result).toContain("\\right)^2");
    expect(result).not.toMatch(/\$\$\^2/);
  });

  it("keeps euler prose with inline math out of display blocks", () => {
    const raw = `This identity elegantly links five fundamental mathematical constants: the number \\(e\\), the imaginary unit \\(i\\), \\(\\pi\\), 1, and 0. To prove this identity, we need to start with Euler's formula.

where \\(i\\) is the imaginary unit, satisfying \\(i^2 = -1\\).`;

    const result = normalizeMathMarkdown(raw);
    expect(result).toContain("This identity elegantly links");
    expect(result).toContain("$$e$$");
    expect(result).toContain("$$i$$");
    expect(result).not.toContain("Thisidentity");
    expect(result).not.toContain("$$This identity");
    expect(result).not.toContain("$$where i");
  });

  describe("inline $…$ maths (#2212)", () => {
    it.each([
      ["The slope $\\beta_1$ is estimated.", "The slope $$\\beta_1$$ is estimated."],
      ["Minimise the $MSE$ on the test set.", "Minimise the $$MSE$$ on the test set."],
      ["We report $R^2$ and $x_1$.", "We report $$R^2$$ and $$x_1$$."],
      ["Reject when $p < 0.05$.", "Reject when $$p < 0.05$$."],
      ["Use $\\hat{y}$ for predictions.", "Use $$\\hat{y}$$ for predictions."],
      ["The $n$th term.", "The $$n$$th term."],
    ])("renders %j", (input, expected) => {
      expect(normalizeMathMarkdown(input)).toBe(expected);
    });

    it("keeps display $$…$$ and \\[…\\] as display maths", () => {
      expect(normalizeMathMarkdown("$$\\hat{\\beta} = (X^TX)^{-1}X^Ty$$")).toBe(
        "$$\\hat{\\beta} = (X^TX)^{-1}X^Ty$$",
      );
      expect(normalizeMathMarkdown("\\[\\sum_i x_i\\]")).toBe("$$\\sum_i x_i$$");
    });

    it.each([
      "It costs $5 and $10 for the two plans.",
      "Tickets are $5-$10 each.",
      "Pay $5, $10, or $15.",
      "Between $1,000 and $2,500 a year.",
      "I paid $20 for it and he paid 15$ back.",
      "A US$5 fee.",
    ])("leaves currency unchanged: %j", (input) => {
      expect(normalizeMathMarkdown(input)).toBe(input);
    });
  });

  it.each([
    "- **MSE** = (1/n) sum (y_i - y_hat)^2",
    "1. **Fit** y = x^2",
    "- **R^2** = 1 - SSE/SST",
    "- y = x^2 + 1",
  ])("does not wrap bold or list lines in display maths (#2212): %j", (input) => {
    expect(normalizeMathMarkdown(input)).toBe(input);
  });

  describe("code is left untouched (#2212)", () => {
    it.each([
      ["R fence", "```r\nxy.df$ydf = xy.df$x\nfit <- lm(xy.df$ydf ~ xy.df$x)\n```"],
      ["tilde fence", "~~~\nx$a = y$b\n~~~"],
      ["indented fence in a list", "1. Run:\n   ```r\n   df$y = df$x^2\n   ```"],
      ["unclosed fence mid-stream", "Try:\n```r\nxy.df$ydf = xy.df$x"],
      ["inline code", "Use `xy.df$ydf = xy.df$x` to set it."],
      ["double-backtick code", "Use ``a$b = c$d`` here."],
      ["HTML entities in code", "```html\n&lt;b&gt; x = $a$\n```"],
    ])("%s", (_name, input) => {
      expect(normalizeMathMarkdown(input)).toBe(input);
    });

    it("still renders maths around code", () => {
      expect(normalizeMathMarkdown("Here $\\beta_1$ is `fit$coef[2]` in R.")).toBe(
        "Here $$\\beta_1$$ is `fit$coef[2]` in R.",
      );
      expect(normalizeMathMarkdown("```r\nxy.df$y = 1\n```\nThen $R^2$ = 0.9")).toContain(
        "```r\nxy.df$y = 1\n```",
      );
    });
  });
});
