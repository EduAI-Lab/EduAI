import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  IconPlayerPlayFilled,
  IconPlayerPauseFilled,
  IconRotateClockwise,
  IconChevronLeft,
  IconChevronRight,
} from "@tabler/icons-react";
import { useMotionReducedPreference } from "~/components/assistive/ui-preferences-provider";
import { DrawingGraphic } from "./visual-graphic";
import { flight, searchSteps, superposition } from "./lesson-math";
import { Trajectory, Interference, measure } from "./lesson-scenes";
import type { Lesson } from "./visual";
import "./interactive-lesson.css";

function Dial({
  name,
  value,
  min,
  max,
  unit = "",
  change,
  step = 1,
}: {
  name: string;
  value: number;
  min: number;
  max: number;
  unit?: string;
  change: (v: number) => void;
  step?: number | "any";
}) {
  return (
    <label className="grid gap-1 text-sm font-medium">
      <span className="flex justify-between gap-3">
        {name}
        <span className="tabular-nums">
          {value}
          {unit}
        </span>
      </span>
      <input
        type="range"
        aria-label={name}
        min={min}
        max={max}
        step={Number.isInteger(value) ? step : "any"}
        value={value}
        aria-valuetext={value + unit}
        onChange={(e) => change(e.currentTarget.valueAsNumber)}
      />
    </label>
  );
}

// One clock per playing lesson. Playback is always user-initiated. Stop when
// hidden or unmounted, and leave manual scrubbing available with reduced motion.
function usePlayback(last: number, discrete: boolean, canPlay: boolean) {
  const [position, setPosition] = useState(0);
  const [playing, setPlaying] = useState(false);
  const origin = useRef(0);
  function seek(value: number) {
    setPlaying(false);
    setPosition(value);
  }
  function toggle() {
    origin.current = position === last ? 0 : position;
    setPosition(origin.current);
    setPlaying(!playing);
  }
  useEffect(() => {
    if (!playing) return;
    if (!canPlay) {
      setPlaying(false);
      return;
    }
    const pause = () => {
      if (document.hidden) setPlaying(false);
    };
    document.addEventListener("visibilitychange", pause);
    const start = performance.now();
    let frame: number;
    function advance(now: number) {
      const elapsed = Math.max(0, now - start);
      const at =
        origin.current +
        (discrete ? Math.floor(elapsed / 2200) : Math.floor((last * elapsed) / 6000));
      setPosition(Math.min(at, last));
      if (at >= last) setPlaying(false);
      else frame = requestAnimationFrame(advance);
    }
    frame = requestAnimationFrame(advance);
    return () => {
      cancelAnimationFrame(frame);
      document.removeEventListener("visibilitychange", pause);
    };
  }, [playing, last, discrete, canPlay]);
  return { position, seek, toggle, playing };
}

export function InteractiveLesson({ spec }: { spec: Lesson }) {
  const reduced = useMotionReducedPreference();
  const canPlay = spec.mode === "animate" && !reduced;
  const [speed, setSpeed] = useState(spec.type === "projectile" ? spec.speed : 20);
  const [angle, setAngle] = useState(spec.type === "projectile" ? spec.angle : 45);
  const [cycles, setCycles] = useState(spec.type === "waves" ? spec.cycles : 2);
  const [phase, setPhase] = useState(spec.type === "waves" ? spec.phase : 0);
  const [target, setTarget] = useState(spec.type === "binary-search" ? spec.target : 0);
  const steps = spec.type === "binary-search" ? searchSteps(spec.values, target) : [];
  const discrete = spec.type === "binary-search" || spec.type === "sequence";
  const last =
    spec.type === "sequence"
      ? spec.steps.length - 1
      : spec.type === "binary-search"
        ? steps.length - 1
        : 600;
  const { position, seek, playing, toggle } = usePlayback(last, discrete, canPlay);
  const fraction = last ? position / last : 0;
  const dialProps = {
    min: 0,
    max: last,
    step: 1,
    value: position,
    onChange: (e: React.ChangeEvent<HTMLInputElement>) => seek(e.currentTarget.valueAsNumber),
  };
  let scene: ReactNode, controls: ReactNode, caption: string, progress: string;
  switch (spec.type) {
    case "projectile": {
      const model = flight(speed, angle, spec.gravity, fraction);
      scene = (
        <Trajectory state={model} reference={flight(spec.speed, spec.angle, spec.gravity, 0)} />
      );
      progress = measure(model.time) + " s";
      caption = `Height ${measure(model.height)} m · Distance ${measure(model.distance)} m · Flight time ${measure(model.duration)} s`;
      controls = (
        <>
          <Dial
            name="Launch angle"
            min={1}
            max={89}
            unit="°"
            value={angle}
            change={(v) => {
              seek(position);
              setAngle(Math.round(v));
            }}
          />
          <Dial
            name="Speed"
            min={1}
            max={100}
            unit=" m/s"
            value={speed}
            change={(v) => {
              seek(position);
              setSpeed(Math.round(v));
            }}
          />
        </>
      );
      break;
    }
    case "waves": {
      const model = superposition(cycles, phase, fraction);
      scene = <Interference state={model} />;
      progress = Math.round(100 * fraction) + "%";
      caption =
        phase === 180
          ? "The waves cancel at every point. Their sum is zero."
          : phase === 0 || phase === 360
            ? "The crests line up. The amplitude doubles."
            : "Move the phase to 180° to see complete cancellation.";
      controls = (
        <>
          <Dial
            name="Phase difference"
            min={0}
            max={360}
            unit="°"
            value={phase}
            step={1}
            change={(v) => setPhase(Math.round(v))}
          />
          <Dial name="Cycles" min={1} max={6} value={cycles} step={1} change={setCycles} />
        </>
      );
      break;
    }
    case "binary-search": {
      const current = steps[position];
      progress = `${position + 1} / ${last + 1}`;
      caption = current.note;
      scene = (
        <div className="px-3 py-6 text-center">
          <div className="mb-5 text-sm">
            Find <strong>{target}</strong> ·{" "}
            {current.mid === -1
              ? "Empty range"
              : `Search indices ${current.low} to ${current.high}`}
          </div>
          <ol className="flex flex-wrap justify-center gap-1.5" aria-label="Sorted values">
            {spec.values.map((n, i) => (
              <li key={i}>
                <button
                  type="button"
                  className="lesson-cell"
                  aria-label={`Find ${n} at index ${i}`}
                  aria-current={current.mid === i ? "step" : undefined}
                  data-discarded={i < current.low || i > current.high}
                  onClick={() => {
                    seek(0);
                    setTarget(n);
                  }}
                >
                  {n}
                </button>
                <div className="mt-1 text-xs text-muted-foreground">{i}</div>
              </li>
            ))}
          </ol>
          <p className="mt-4 text-xs text-muted-foreground">Select a value to search for it.</p>
        </div>
      );
      break;
    }
    case "sequence": {
      const step = spec.steps[position];
      progress = `${position + 1} / ${last + 1}`;
      caption = step.note;
      scene = (
        <DrawingGraphic
          spec={{ type: "drawing", title: spec.title, description: step.note, shapes: step.shapes }}
        />
      );
    }
  }

  function reset() {
    seek(0);
    if (spec.type === "binary-search") setTarget(spec.target);
    if (spec.type === "projectile") {
      setSpeed(spec.speed);
      setAngle(spec.angle);
    }
    if (spec.type === "waves") {
      setPhase(spec.phase);
      setCycles(spec.cycles);
    }
  }
  return (
    <figure className="edu-lesson my-2 w-full max-w-2xl overflow-hidden rounded-xl border border-border bg-card text-card-foreground">
      <figcaption className="flex items-center justify-between gap-2 px-4 py-3">
        <strong className="min-w-0 text-base leading-snug [overflow-wrap:anywhere]">
          {spec.title}
        </strong>
        <button
          type="button"
          className="lesson-icon"
          onClick={reset}
          aria-label="Reset visual"
          title="Reset visual"
        >
          <IconRotateClockwise size={18} />
        </button>
      </figcaption>
      <div className="lesson-stage">{scene}</div>
      <div className="px-4 py-3">
        {spec.type === "sequence" && spec.mode === "compare" ? (
          <div className="flex flex-wrap gap-2" role="group" aria-label="Compare states">
            {spec.steps.map((step, i) => (
              <button
                key={step.label}
                type="button"
                className="lesson-play [overflow-wrap:anywhere]"
                aria-pressed={position === i}
                onClick={() => seek(i)}
              >
                {step.label}
              </button>
            ))}
          </div>
        ) : (
          <div className="flex items-center gap-2">
            {canPlay && last > 0 && (
              <button type="button" className="lesson-play" onClick={toggle}>
                {playing ? <IconPlayerPauseFilled size={14} /> : <IconPlayerPlayFilled size={14} />}
                {playing ? "Pause" : position === last ? "Replay" : "Play"}
              </button>
            )}
            {discrete && (
              <button
                type="button"
                className="lesson-icon"
                aria-label="Previous step"
                disabled={position === 0}
                onClick={() => seek(position - 1)}
              >
                <IconChevronLeft size={18} />
              </button>
            )}
            <input
              type="range"
              className="min-w-0 flex-1"
              aria-label={discrete ? "Step" : "Time"}
              aria-valuetext={progress}
              disabled={!last}
              {...dialProps}
            />
            {discrete && (
              <button
                type="button"
                className="lesson-icon"
                aria-label="Next step"
                disabled={position === last}
                onClick={() => seek(position + 1)}
              >
                <IconChevronRight size={18} />
              </button>
            )}
            <span className="text-xs font-semibold tabular-nums">{progress}</span>
          </div>
        )}
        <p
          className="mt-3 text-sm leading-relaxed tabular-nums [overflow-wrap:anywhere]"
          aria-live={discrete ? "polite" : "off"}
        >
          {caption}
        </p>
        {controls && <div className="lesson-parameters">{controls}</div>}
        {spec.type === "projectile" && (
          <p className="mt-2 text-xs text-muted-foreground">
            Level ground · No air resistance · Gravity {spec.gravity} m/s²
            {(angle !== spec.angle || speed !== spec.speed) &&
              " · Dotted line shows the original launch"}
          </p>
        )}
      </div>
    </figure>
  );
}
