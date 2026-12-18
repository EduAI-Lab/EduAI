import { useId, useState, type PointerEvent } from "react";
import type { Chart, Visual } from "./visual";

// Paint is always chosen by the renderer. No generated markup, CSS, URLs or
// executable expressions reach the SVG.
const paint = {
  blue: "#3976e8",
  teal: "#09847d",
  amber: "#c36508",
  violet: "#8041c6",
  ink: "currentColor",
};
type Drawing = Extract<Visual, { type: "drawing" }>;

export function DrawingGraphic({ spec }: { spec: Drawing }) {
  const id = useId().replace(/[^a-zA-Z0-9_-]/g, "");
  return (
    <svg
      role="img"
      aria-label={spec.title}
      aria-describedby={id + "-description"}
      viewBox="0 0 600 320"
      className="w-full"
      fill="currentColor"
      fontSize={18}
      fontWeight={500}
    >
      <desc id={id + "-description"}>{spec.description}</desc>
      <defs>
        {Object.entries(paint).map(([name, color]) => (
          <marker
            key={name}
            id={id + name}
            orient="auto"
            markerWidth="6"
            markerHeight="6"
            refX="5"
            refY="3"
            viewBox="0 0 6 6"
          >
            <path fill={color} d="M0 0 L6 3 L0 6 Z" />
          </marker>
        ))}
      </defs>
      {spec.shapes.map((element, i) => {
        if (element[0] === "label") {
          const [, cx, cy, text] = element;
          const half = Math.min(290, text.length * 5.5);
          return (
            <text
              key={i}
              x={Math.max(half + 4, Math.min(596 - half, cx))}
              y={Math.max(14, Math.min(306, cy))}
              textAnchor="middle"
              dominantBaseline="middle"
            >
              {text}
            </text>
          );
        }
        const color = paint[element[1]];
        if (element[0] === "polygon")
          return (
            <polygon
              key={i}
              points={element[2].map((p) => p.join(",")).join(" ")}
              stroke={color}
              strokeWidth={2.5}
              fill={color}
              fillOpacity={0.15}
              strokeLinejoin="round"
            />
          );
        const [kind, name, a, b, c, d] = element;
        if (kind === "ellipse")
          return (
            <ellipse
              key={i}
              cx={a}
              cy={b}
              rx={c}
              ry={d}
              stroke={color}
              strokeWidth={2.5}
              fill={color}
              fillOpacity={0.15}
            />
          );
        return (
          <line
            key={i}
            x1={a}
            y1={b}
            x2={c}
            y2={d}
            stroke={color}
            strokeWidth={3.5}
            strokeLinecap="round"
            markerEnd={kind === "arrow" ? "url(#" + id + name + ")" : undefined}
          />
        );
      })}
    </svg>
  );
}

function extent(values: number[]) {
  const lo = Math.min(...values),
    hi = Math.max(...values);
  if (lo !== hi) return [lo, hi] as const;
  const pad = Math.abs(lo) * 0.1 || 1;
  return [lo - pad, hi + pad] as const;
}

function axis(values: number[], from: number, to: number, intervals: number) {
  const [lo, hi] = extent(values);
  const scale = (v: number) => from + ((v - lo) / (hi - lo)) * (to - from);
  const step = (hi - lo) / intervals;
  const power = 10 ** Math.floor(Math.log10(step));
  const tick = ([1, 2, 2.5, 5, 10].find((n) => n * power >= step) ?? 10) * power;
  const first = Math.ceil(lo / tick);
  // Bounded iteration also handles adjacent floating point values.
  const ticks = Array.from({ length: intervals + 1 }, (_, i) => (first + i) * tick).filter(
    (v) => v >= lo && v <= hi,
  );
  return { scale, ticks };
}

function format(n: number) {
  const rounded = Number(n.toPrecision(10));
  return Math.abs(rounded) >= 1e6 || (rounded !== 0 && Math.abs(rounded) < 0.001)
    ? rounded.toExponential(2).replace(/\.?0+e/, "e")
    : String(rounded);
}

// A single turning point is useful for reading a trajectory. Don't infer
// a trend for scatter plots or choose between multiple peaks.
function turningPoint(values: number[]) {
  const peak = values.indexOf(Math.max(...values));
  const trough = values.indexOf(Math.min(...values));
  const i = peak > 0 && peak < values.length - 1 ? peak : trough;
  if (i <= 0 || i === values.length - 1) return null;
  const direction = i === peak ? 1 : -1;
  return values.every((v, j) => j === 0 || (v - values[j - 1]) * direction * (j <= i ? 1 : -1) > 0)
    ? i
    : null;
}

export function ChartGraphic({ spec, width }: { spec: Chart; width: number }) {
  const [active, setActive] = useState<number | null>(null);
  const left = width < 400 ? 52 : 66,
    right = width - 26;
  const height = width < 400 ? 210 : 260;
  const top = 38,
    bottom = height - 30;
  const bars = spec.type === "bar";
  const ys = spec.data.map((row) => row[1]);
  const y = axis(bars ? [0, ...ys] : ys, bars ? 12 : bottom, bars ? width - 12 : top, 5);
  const x = axis(bars ? [0, 1] : spec.data.map((p) => p[0]), left, right, width < 420 ? 3 : 6);
  const points = bars ? [] : spec.data.map(([a, b]) => [x.scale(a), y.scale(b)]);
  const cue = spec.type === "line" ? turningPoint(ys) : null;
  const highlighted = active ?? cue;
  function inspectPoint(event: PointerEvent<SVGSVGElement>) {
    const box = event.currentTarget.getBoundingClientRect();
    if (!box.width || !box.height || !points.length) return;
    const px = ((event.clientX - box.left) * width) / box.width;
    const py = ((event.clientY - box.top) * height) / box.height;
    const distance = ([a, b]: number[]) =>
      spec.type === "line" ? Math.abs(a - px) : Math.hypot(a - px, b - py);
    setActive(points.reduce((best, p, i) => (distance(p) < distance(points[best]) ? i : best), 0));
  }
  const selected = highlighted === null ? null : spec.data[highlighted];
  const readout = selected ? spec.x + " " + selected[0] + " · " + spec.y + " " + selected[1] : "";
  const summary =
    spec.title + ". " + spec.y + " by " + spec.x + ". Exact values in the data table.";
  return (
    <>
      <div className="text-xs font-medium break-words">{spec.y}</div>
      {bars ? (
        <svg
          role="img"
          aria-label={summary}
          viewBox={"0 0 " + width + " " + (spec.data.length * 50 + 8)}
          className="w-full"
          fontSize="13"
          fill="currentColor"
        >
          {spec.data.map(([label, v], i) => {
            const zero = y.scale(0);
            return (
              <g key={label} transform={"translate(0 " + (i * 50 + 6) + ")"}>
                <text x={12} y={14}>
                  {shorten(label, Math.max(8, Math.floor((width - 125) / 8)))}
                </text>
                <text x={width - 12} y={14} textAnchor="end" fontWeight={600}>
                  {format(v)}
                </text>
                <rect x={12} y={22} width={width - 24} height={14} rx={3} fillOpacity={0.065} />
                <rect
                  x={Math.min(zero, y.scale(v))}
                  y={22}
                  width={Math.abs(y.scale(v) - zero)}
                  height={14}
                  rx={3}
                  fill={paint.teal}
                />
                <path d={"M" + zero + " 19v20"} stroke="currentColor" strokeOpacity={0.6} />
                <title>{label + " · " + v}</title>
              </g>
            );
          })}
        </svg>
      ) : (
        <svg
          viewBox={"0 0 " + width + " " + height}
          className="w-full rounded focus-visible:outline-2 focus-visible:outline-primary"
          fontSize="12"
          fill="currentColor"
          role="slider"
          tabIndex={0}
          aria-label={summary}
          aria-valuemin={1}
          aria-valuemax={points.length}
          aria-valuenow={(highlighted ?? 0) + 1}
          aria-valuetext={readout || spec.data[0].join(", ")}
          onFocus={() => setActive((i) => i ?? cue ?? 0)}
          onBlur={() => setActive(null)}
          onKeyDown={(event) => {
            const i = highlighted ?? 0;
            const next = new Map(
              Object.entries({
                ArrowLeft: i - 1,
                ArrowDown: i - 1,
                ArrowRight: i + 1,
                ArrowUp: i + 1,
                Home: 0,
                End: points.length - 1,
              }),
            ).get(event.key);
            if (next !== undefined) {
              event.preventDefault();
              setActive(Math.min(points.length - 1, Math.max(0, next)));
            }
          }}
          onPointerLeave={(event) => {
            if (event.pointerType === "mouse" && document.activeElement !== event.currentTarget)
              setActive(null);
          }}
          onPointerDown={inspectPoint}
          onPointerMove={inspectPoint}
        >
          {y.ticks.map((v) => (
            <g key={v}>
              <line
                x1={left}
                x2={right}
                y1={y.scale(v)}
                y2={y.scale(v)}
                stroke="currentColor"
                strokeOpacity={v === 0 ? 0.5 : 0.14}
              />
              <text x={left - 9} y={y.scale(v) + 4} textAnchor="end">
                {format(v)}
              </text>
            </g>
          ))}
          {x.ticks.map((v) => (
            <g key={v}>
              <line
                x1={x.scale(v)}
                x2={x.scale(v)}
                y1={top}
                y2={bottom}
                stroke="currentColor"
                strokeOpacity={v === 0 ? 0.45 : 0.09}
              />
              <text x={x.scale(v)} y={bottom + 21} textAnchor="middle">
                {format(v)}
              </text>
            </g>
          ))}
          {spec.type === "line" && (
            <polyline
              fill="none"
              stroke={paint.blue}
              strokeWidth={3}
              strokeLinejoin="round"
              points={points.map((p) => p.join(",")).join(" ")}
            />
          )}
          {points.map(([a, b], i) => (
            <circle
              key={i}
              cx={a}
              cy={b}
              r={spec.type === "scatter" ? 5 : points.length > 28 ? 1.8 : 4}
              fill={spec.type === "scatter" ? paint.teal : paint.blue}
            />
          ))}
          {highlighted !== null && points[highlighted] && selected && (
            <g data-pointer={active === null ? undefined : ""}>
              <line
                x1={points[highlighted][0]}
                x2={points[highlighted][0]}
                y1={points[highlighted][1]}
                y2={bottom}
                stroke="currentColor"
                strokeDasharray="4 4"
                opacity={0.55}
              />
              <circle
                cx={points[highlighted][0]}
                cy={points[highlighted][1]}
                r={6}
                stroke="white"
                strokeWidth={1.5}
                fill={spec.type === "scatter" ? paint.teal : paint.blue}
              />
              <text
                x={Math.min(right - 30, Math.max(left + 30, points[highlighted][0]))}
                y={points[highlighted][1] - 14}
                fontWeight={600}
                textAnchor="middle"
              >
                {active === null ? (selected[1] === Math.max(...ys) ? "Max " : "Min ") : ""}
                {format(selected[1])}
              </text>
            </g>
          )}
        </svg>
      )}
      <div className="text-center text-xs font-medium break-words">{spec.x}</div>
      {!bars && (
        <div className="mt-3 text-center text-xs tabular-nums text-muted-foreground">
          {readout || "Select a point or use the arrow keys to explore"}
        </div>
      )}
    </>
  );
}

function shorten(text: string, length: number) {
  return text.length <= length ? text : text.slice(0, length - 1) + "…";
}
