// Horizontal launch and landing plane, constant downward acceleration, no drag.
export function flight(speed: number, angle: number, gravity: number, fraction: number) {
  const radians = (angle * Math.PI) / 180;
  const vx = speed * Math.cos(radians);
  const vy = speed * Math.sin(radians);
  const duration = (2 * vy) / gravity;
  const range = vx * duration;
  const peak = (vy * vy) / (2 * gravity);
  return {
    range,
    peak,
    duration,
    time: duration * fraction,
    distance: range * fraction,
    height: 4 * peak * fraction * (1 - fraction),
  };
}

export function superposition(cycles: number, phase: number, fraction: number) {
  const offset = (phase * Math.PI) / 180;
  const amplitude = 2 * Math.abs(Math.cos(offset / 2));
  const samples = Array.from({ length: 241 }, (_, i) => {
    const t = 2 * Math.PI * ((cycles * i) / 240 - fraction);
    const a = Math.sin(t),
      b = Math.sin(t + offset);
    return { a, b, sum: a + b };
  });
  return { amplitude, samples };
}

type Comparison = { low: number; high: number; mid: number; note: string };
export function searchSteps(values: number[], target: number) {
  const steps: Comparison[] = [];
  let low = 0,
    high = values.length - 1;
  while (low <= high) {
    const mid = Math.floor((low + high) / 2);
    const value = values[mid];
    const found = value === target;
    const note = found
      ? `Found ${target} at index ${mid}.`
      : value < target
        ? `${value} is below ${target}. Discard index ${mid} and everything to its left.`
        : `${value} is above ${target}. Discard index ${mid} and everything to its right.`;
    steps.push({ low, high, mid, note });
    if (found) return steps;
    if (value < target) low = mid + 1;
    else high = mid - 1;
  }
  steps.push({
    low,
    high,
    mid: -1,
    note: `No candidates remain. ${target} is absent from this array.`,
  });
  return steps;
}
