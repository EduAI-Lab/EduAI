import { useId } from "react";
import { flight, superposition } from "./lesson-math";

export function measure(n: number) {
  return Math.abs(n) < 1e-10 ? "0" : String(Number(n.toPrecision(4)));
}

export function Trajectory({
  state,
  reference,
}: {
  state: ReturnType<typeof flight>;
  reference: ReturnType<typeof flight>;
}) {
  const { height, peak, distance, range } = state;
  const fillId = useId();
  // A common physical scale preserves the launch angle. Leave space for labels.
  const fullRange = Math.max(reference.range, range);
  const scale = Math.min(502 / fullRange, 176 / Math.max(peak, reference.peak));
  const span = range * scale,
    rise = peak * scale;
  const left = (600 - fullRange * scale) / 2,
    ground = 232;
  const center = left + span / 2;
  const x = left + distance * scale,
    y = ground - height * scale;
  const arc = `M${left} ${ground} q${span / 2} ${-2 * rise} ${span} 0`;
  const t = distance / range;
  const trail = `M${left} ${ground} Q${left + (span * t) / 2} ${ground - 2 * rise * t} ${x} ${y}`;
  return (
    <svg
      viewBox="0 0 600 274"
      className="w-full"
      role="img"
      aria-label={`Projectile at ${measure(distance)} metres across and ${measure(height)} metres high. Peak ${measure(peak)} metres, range ${measure(range)} metres.`}
      fill="currentColor"
    >
      <defs>
        <linearGradient id={fillId} x2="0" y2="1">
          <stop stopColor="var(--lesson-blue)" stopOpacity=".22" />
          <stop offset="1" stopColor="var(--lesson-blue)" stopOpacity=".015" />
        </linearGradient>
      </defs>
      {(reference.range !== range || reference.peak !== peak) && (
        <path
          d={`M${left} ${ground} q${(reference.range * scale) / 2} ${-2 * reference.peak * scale} ${reference.range * scale} 0`}
          stroke="currentColor"
          opacity=".35"
          strokeDasharray="2 4"
          strokeWidth="2"
          fill="none"
        />
      )}
      <path d={arc + " Z"} fill={`url(#${fillId})`} />
      <path d="M20 232 H580" stroke="currentColor" opacity=".35" />
      <path
        d={arc}
        stroke="var(--lesson-blue)"
        strokeWidth="2.5"
        strokeDasharray="6 6"
        fill="none"
        opacity=".75"
      />
      <path d={trail} stroke="var(--lesson-blue)" strokeWidth="3.5" fill="none" />
      <path
        d={`M${center} ${ground - rise} V232`}
        stroke="currentColor"
        strokeDasharray="4 5"
        opacity=".32"
      />
      <text
        x={Math.max(106, center)}
        y={ground - rise - 22}
        fontSize="16"
        fontWeight="600"
        textAnchor="middle"
      >
        Peak · {measure(peak)} m
      </text>
      <path d={`M${left} 232 v7 M${left + span} 232 v7`} stroke="currentColor" />
      <text x={Math.max(106, center)} y="259" fontSize="16" textAnchor="middle">
        {measure(range)} m range
      </text>
      <circle cx={x} cy={y} r="16" fill="var(--lesson-orange)" opacity=".19" />
      <circle
        cx={x}
        cy={y}
        r="8.5"
        fill="var(--lesson-orange)"
        stroke="var(--card)"
        strokeWidth="2"
      />
    </svg>
  );
}

export function Interference({ state }: { state: ReturnType<typeof superposition> }) {
  const path = (wave: "a" | "b" | "sum", base: number) =>
    state.samples
      .map(
        (sample, i) =>
          (i ? "L" : "M") +
          (28 + (i * 544) / 240).toFixed(2) +
          " " +
          (base - sample[wave] * 32).toFixed(2),
      )
      .join("");
  return (
    <svg
      viewBox="0 0 600 294"
      className="w-full"
      role="img"
      aria-label={`Two unit waves and their sum. Resulting amplitude ${measure(state.amplitude)}.`}
      fill="currentColor"
    >
      <text x="28" y="26" fontSize="16" fontWeight="600">
        Two unit waves
      </text>
      <text x="28" y="147" fontSize="16" fontWeight="600">
        Sum
      </text>
      <path d="M28 74 H572 M28 219 H572" stroke="currentColor" opacity=".26" />
      <g fill="none" strokeWidth="3" strokeLinejoin="round">
        <path d={path("a", 74)} stroke="var(--lesson-blue)" />
        <path d={path("b", 74)} stroke="var(--lesson-orange)" strokeDasharray="7 5" />
        <path d={path("sum", 219)} stroke="var(--lesson-green)" strokeWidth="4" />
      </g>
      <path d={path("sum", 219) + " L572 219 H28Z"} fill="var(--lesson-green)" opacity=".12" />
      <text
        x="572"
        y="147"
        fontSize="16"
        textAnchor="end"
        fill="var(--lesson-green)"
        fontWeight="600"
      >
        Amplitude · {measure(state.amplitude)}
      </text>
    </svg>
  );
}
