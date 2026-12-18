import { z } from "zod";

const label = z.string().trim().min(1).max(64);
const value = z
  .number()
  .finite()
  .min(-1e15)
  .max(1e15)
  .refine((n) => n === 0 || Math.abs(n) >= 1e-100);
const x = z.number().min(0).max(600);
const y = z.number().min(0).max(320);
const color = z.enum(["blue", "teal", "amber", "violet", "ink"]);
const elementSpec = z.union([
  z.tuple([z.enum(["line", "arrow"]), color, x, y, x, y]),
  z.tuple([z.literal("ellipse"), color, x, y, x.positive(), y.positive()]),
  z.tuple([
    z.literal("polygon"),
    color,
    z
      .array(z.tuple([x, y]))
      .min(3)
      .max(32),
  ]),
  z.tuple([z.literal("label"), x, y, label.max(32)]),
]);

const title = z.string().trim().min(1).max(120);
const axes = { title, x: label, y: label };
// Models supply initial conditions and a presentation choice. Each renderer
// owns its math, controls, time limits and accessible text.
const continuous = z.enum(["animate", "explore"]).default("animate");
const discrete = z.enum(["animate", "steps"]).default("steps");
const integer = z.number().int().min(-999).max(999);
const drawing = z.array(elementSpec).min(1).max(40);
const schema = z.discriminatedUnion("type", [
  z
    .object({
      type: z.literal("projectile"),
      title: title.default("Projectile motion"),
      mode: continuous,
      speed: z.number().min(1).max(100),
      angle: z.number().min(1).max(89),
      gravity: z.number().min(0.1).max(30).default(9.81),
    })
    .strict(),
  z
    .object({
      type: z.literal("waves"),
      title: title.default("Wave interference"),
      mode: continuous,
      cycles: z.number().int().min(1).max(6).default(2),
      phase: z.number().min(0).max(360).default(0),
    })
    .strict(),
  z
    .object({
      type: z.literal("binary-search"),
      title: title.default("Binary search"),
      mode: discrete,
      values: z
        .array(integer)
        .min(2)
        .max(12)
        .refine((items) => items.every((v, i) => !i || items[i - 1] <= v)),
      target: integer,
    })
    .strict(),
  z
    .object({
      type: z.literal("sequence"),
      title,
      mode: z.enum(["animate", "steps", "compare"]).default("steps"),
      steps: z
        .array(
          z
            .object({
              label: label.max(24).optional(),
              note: z.string().trim().min(1).max(220),
              shapes: drawing,
            })
            .strict(),
        )
        .min(2)
        .max(8),
    })
    .strict(),
  z
    .object({
      ...axes,
      type: z.literal("bar"),
      data: z
        .array(z.tuple([label, value]))
        .min(1)
        .max(16),
    })
    .strict(),
  z
    .object({
      ...axes,
      type: z.enum(["line", "scatter"]),
      data: z
        .array(z.tuple([value, value]))
        .min(2)
        .max(100),
    })
    .strict(),
  z
    .object({
      title,
      type: z.literal("drawing"),
      description: z.string().trim().min(1).max(400),
      shapes: drawing,
    })
    .strict(),
]);

export type Visual = z.infer<typeof schema>;
export type Lesson = Extract<Visual, { mode: string }>;
export type StaticVisual = Exclude<Visual, Lesson>;
export type Chart = Exclude<StaticVisual, { type: "drawing" }>;

export function lessonText(spec: Lesson): string {
  switch (spec.type) {
    case "projectile":
      return `Launch at ${spec.speed} m/s and ${spec.angle}° with gravity ${spec.gravity} m/s². Level ground, no air resistance.`;
    case "waves":
      return `Two unit sine waves with ${spec.cycles} cycles and a phase difference of ${spec.phase}°.`;
    case "binary-search":
      return `Find ${spec.target} in [${spec.values.join(", ")}] using binary search.`;
    case "sequence":
      return spec.steps.map((s, i) => `${s.label ?? i + 1}. ${s.note}`).join("\n");
  }
}

export function parseVisual(raw: string): Visual | null {
  if (raw.length > 12000) return null;
  try {
    const result = schema.safeParse(JSON.parse(raw));
    if (!result.success) return null;
    const spec = result.data;
    if (spec.type === "line" && spec.data.some(([t], i) => i > 0 && t <= spec.data[i - 1][0]))
      return null;
    if (spec.type === "bar" && new Set(spec.data.map(([name]) => name)).size !== spec.data.length)
      return null;
    if (spec.type === "drawing" && spec.shapes.every(([kind]) => kind === "label")) return null;
    if (spec.type === "sequence" && spec.mode === "compare") {
      const labels = spec.steps.map((step) => step.label?.toLowerCase());
      if (labels.includes(undefined) || new Set(labels).size !== labels.length) return null;
    }
    if (
      spec.type === "sequence" &&
      spec.steps.some((step) => step.shapes.every(([kind]) => kind === "label"))
    )
      return null;
    return spec;
  } catch {
    return null;
  }
}

type Part =
  | { kind: "markdown"; text: string }
  | { kind: "visual"; spec: Visual }
  | { kind: "pending" | "invalid" };

const plain = (text: string): Part => ({ kind: "markdown", text });

// Smaller models sometimes answer an explicit plot request with a Markdown
// table. Only translate a single, complete, unambiguous two-column data set.
// Leave code, mixed units, missing cells, multiple tables and prose alone.
export function chartFromTable(request: string, text: string): Chart | null {
  if (!text.includes("|") || /```|~~~|eduai-visual/i.test(text)) return null;
  if (
    !/\b(?:plot|graph|draw|make|create|show|generate|visuali[sz]e)\b/i.test(request) ||
    !/\b(?:graphs?|charts?|plot|scatterplot)\b/i.test(request) ||
    /\b(?:don['’]t|not|no|without|code|table|pie|histogram|explain|interpret)\b/i.test(request)
  )
    return null;
  const rows = text.split(/\r?\n/).filter((line) => line.includes("|"));
  if (
    rows.length < 4 ||
    rows.length > 102 ||
    !/^\s*\|\s*:?-{3,}:?\s*\|\s*:?-{3,}:?\s*\|\s*$/.test(rows[1])
  )
    return null;
  const cells = rows.map((line) =>
    line
      .trim()
      .split("|")
      .map((cell) => cell.trim()),
  );
  if (cells.some((row) => row.length !== 4 || row[0] || row[3] || !row[1] || !row[2])) return null;
  const [, category, measure] = cells[0];
  const numeric = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i;
  const dataRows = cells.slice(2);
  if (!dataRows.every((row) => numeric.test(row[2]))) return null;
  const categories = dataRows.every((row) => !numeric.test(row[1]));
  const type = /\bscatter/i.test(request)
    ? "scatter"
    : /\bbar\b/i.test(request)
      ? "bar"
      : /\bline\b/i.test(request)
        ? "line"
        : categories
          ? "bar"
          : "scatter";
  if (type !== "bar" && !dataRows.every((row) => numeric.test(row[1]))) return null;
  const data = dataRows.map(([, a, b]) => [type === "bar" ? a : Number(a), Number(b)]);
  const result = parseVisual(
    JSON.stringify({ type, title: measure + " by " + category, x: category, y: measure, data }),
  );
  return result && "data" in result ? result : null;
}

// Track other markdown fences as well, so examples inside code stay literal.
// Never parse or show a partially streamed JSON object.
export function splitVisuals(text: string, streaming: boolean): Part[] {
  if (!/eduai-visual/i.test(text)) return [plain(text)];
  const parts: Part[] = [];
  let fence: { marker: string; start: number; body: number; visual: boolean } | undefined;
  let cursor = 0;
  for (const match of text.matchAll(/^ {0,3}(`{3,}|~{3,})([^\n]*)$/gm)) {
    const [line, marker, info] = match;
    const start = match.index!;
    if (!fence) {
      fence = {
        marker,
        start,
        body: start + line.length,
        visual: info.trim().toLowerCase() === "eduai-visual",
      };
      continue;
    }
    if (!marker.startsWith(fence.marker) || info.trim()) continue;
    if (fence.visual) {
      if (fence.start > cursor) parts.push(plain(text.slice(cursor, fence.start)));
      const spec = parseVisual(text.slice(fence.body, start));
      parts.push(spec ? { kind: "visual", spec } : { kind: "invalid" });
      cursor = start + line.length;
    }
    fence = undefined;
  }
  if (fence?.visual) {
    if (fence.start > cursor) parts.push(plain(text.slice(cursor, fence.start)));
    parts.push({ kind: streaming ? "pending" : "invalid" });
  } else if (cursor < text.length) parts.push(plain(text.slice(cursor)));
  return parts;
}

export function copyVisuals(text: string): string {
  return splitVisuals(text, false)
    .map((part) => {
      if (part.kind === "markdown") return part.text;
      if (part.kind !== "visual") return "[Visual unavailable]";
      const v = part.spec;
      if ("mode" in v) return v.title + "\n" + lessonText(v);
      if (v.type === "drawing") return v.title + "\n" + v.description;
      return [v.title, v.x + "\t" + v.y, ...v.data.map((row) => row.join("\t"))].join("\n");
    })
    .join("");
}
