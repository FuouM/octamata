// The stride clock of a figure that runs to a grid (`figure/gait.ts`): its gait phase over time when its step rate
// changes (a run that quickens into short steps), a gait whose planted foot keeps to a moving floor, and the landing
// of a swing foot. Pure functions of time.
import { clamp01, mod } from '../util';
import type { Gait } from './gait';

/** The cubic from p0 (slope m0) to p1 (slope m1) at s (0..1): Hermite. */
export function hermite(p0: number, m0: number, p1: number, m1: number, s: number) {
  const s2 = s * s, s3 = s2 * s;
  return (2 * s3 - 3 * s2 + 1) * p0 + (s3 - 2 * s2 + s) * m0 + (3 * s2 - 2 * s3) * p1 + (s3 - s2) * m1;
}

/** The slope of `hermite` at s (per unit of s). */
export function hermiteSlope(p0: number, m0: number, p1: number, m1: number, s: number) {
  return 6 * s * (1 - s) * (p1 - p0) + (3 * s * s - 4 * s + 1) * m0 + (3 * s * s - 2 * s) * m1;
}

/** A knot of a stride clock: at time `at` (s) the phase is `phase` (gait cycles) and goes at `rate` (cycles/s). */
export type StrideKnot = readonly [at: number, phase: number, rate: number];

/** A stride clock (`strideClock`): the gait phase at u, its rate (cycles/s), its cycle (s), and when the phase is p. */
export interface StrideClock {
  phaseAt: (u: number) => number;
  rateAt: (u: number) => number;
  cycleAt: (u: number) => number;
  timeAt: (p: number) => number;
}

/**
 * The gait phase of a figure whose step rate changes. Before the first knot the phase goes steady at `rate` from 0 at
 * time t0; between knots it is a cubic through their phases and rates (so every foot lands where the knots put it:
 * the right foot on whole cycles, the left on halves); after the last knot it goes on at that knot's rate. Give two
 * or more knots in time order, each within 2 s of the steady clock (`timeAt` searches there).
 *
 * Use: put the knots on the footfalls you want (for a run that quickens from a step a beat to a step an eighth, a knot
 * on beat 1 at the old rate and knots on the next eighths at the new rate), feed `phaseAt(u)` to `gait`, and use
 * `cycleAt(u)` wherever the gait needs its cycle in seconds (`swingLanding`, `groundGait`).
 */
export function strideClock(t0: number, rate: number, knots: readonly StrideKnot[]): StrideClock {
  const first = knots[0]!, last = knots[knots.length - 1]!;
  /** The knot segment of u: its ends (time, phase, rate). None before the first knot or after the last. */
  const segOf = (u: number) => {
    if (u <= first[0] || u >= last[0]) return null;
    let i = 0;
    while (u > knots[i + 1]![0]) i++;
    return [knots[i]!, knots[i + 1]!] as const;
  };
  const phaseAt = (u: number) => {
    const sg = segOf(u);
    if (!sg) return u <= first[0] ? (u - t0) * rate : last[1] + last[2] * (u - last[0]);
    const [[ta, pa, ra], [tb, pb, rb]] = sg, h = tb - ta;
    return hermite(pa, ra * h, pb, rb * h, (u - ta) / h);
  };
  const rateAt = (u: number) => {
    const sg = segOf(u);
    if (!sg) return u <= first[0] ? rate : last[2];
    const [[ta, pa, ra], [tb, pb, rb]] = sg, h = tb - ta;
    return hermiteSlope(pa, ra * h, pb, rb * h, (u - ta) / h) / h;
  };
  const cycleAt = (u: number) => 1 / rateAt(u);
  const timeAt = (p: number) => {
    let lo = t0 + p / rate - 2, hi = t0 + p / rate + 2;
    for (let i = 0; i < 40; i++) { const m = (lo + hi) / 2; if (phaseAt(m) < p) lo = m; else hi = m; }
    return (lo + hi) / 2;
  };
  return { phaseAt, rateAt, cycleAt, timeAt };
}

/**
 * Gait `g` with its stride set so that a planted foot keeps to a floor that goes by at `speed` (px/s), for a cycle
 * of `cycle` s and a figure of `scale` px per unit along its forward (the figure's scale times the sine of its turn
 * from the picture). Use it for a figure that runs in place over a scrolling floor: its feet do not skate.
 */
export function groundGait(g: Gait, speed: number, cycle: number, scale: number): Gait {
  return { ...g, stride: (speed * cycle * g.duty) / scale };
}

/**
 * How much foot `side` (0 right, 1 left: half a cycle later) is in the last `window` s of its swing at gait phase u:
 * 0 while it stands, a sin² bump that ends as it lands. Lift the foot by its height times this, so that a short low
 * gait does not skim the floor as the foot reaches forward: it comes down onto the floor from above.
 */
export function swingLanding(u: number, side: number, duty: number, cycle: number, window: number): number {
  const q = mod(u - 0.5 * side, 1), tt = (1 - q) * cycle;
  return q < duty ? 0 : Math.sin(Math.PI * clamp01(tt / window)) ** 2;
}
