// Feet on footholds (`figure/body.ts`): a figure that runs in place over a scrolling floor sets each foot on a list
// of footholds (the floor, the treads of a stair, a place in the air) and swings it from one to the next. A standing
// foot keeps its place on the floor, not in the picture, and holds its ankle joint there (`Body.plant`). Also the leap
// off the top of a stair. Pure functions of time.
import { lerp, smooth } from '../util';
import type { V3 } from '../puppet';
import type { FigurePose } from './body';
import { hermite } from './stride';

/**
 * A foothold of foot `side` (0 right, 1 left) from time `from` to `to` (s): its ankle joint at floor x `X` (px, in
 * the frame of the scrolling floor), on ground of picture height `y` (px). `kind`: 'floor' and 'step' are grounds the
 * foot stands on (off a step it lifts at once, to clear the riser ahead); 'air' is a place the foot only rides to
 * (past the top of a stair, while the figure is in the air): it is not planted there.
 */
export interface Foothold {
  side: number;
  kind: 'floor' | 'step' | 'air';
  from: number;
  to: number;
  X: number;
  y: number;
}

/** The shape of a swing between footholds (px and rad): how soon a foot off a step reaches the next height (part of
 *  the swing), its arc over a step and over the floor, how much clearance a swing gets when the grounds are near the
 *  same height (`clear` less their difference), and the toe: down as it pushes off (`toe` over the first `toeSpan`
 *  of the swing), up over the whole swing (`sweep`). */
export interface SwingShape {
  stepRise: number;
  arcStep: number;
  arcFloor: number;
  clear: number;
  toe: number;
  toeSpan: number;
  sweep: number;
}

/** What `footholds` needs: the body and the figure's free pose at u, the footholds, the time the feet leave the gait
 *  (`from`), the floor and the figure, and where the gait has a foot before then. */
export interface FootholdOpts<P extends FigurePose> {
  body: { plant(p: P, at: { R?: V3; L?: V3 }): P; pivots(p: P): { R: V3; L: V3 } };
  /** The pose at u before the feet are planted (`carry` false: without the carries of `footholds`). */
  free: (u: number, carry: boolean) => P;
  holds: readonly Foothold[];
  from: number;
  /** The floor x under the figure's feet centre at u (px): a point at floor x X is X - ground(u) px ahead. */
  ground: (u: number) => number;
  /** How fast the floor goes by under the figure at u (px/s). */
  speed: (u: number) => number;
  /** px per figure unit; the picture height of the floor (px). */
  scale: number;
  floor: number;
  /** Where the gait has foot `side` at u: px ahead of the feet centre, its picture height (px), its pitch. */
  stride: (side: number, u: number) => { x: number; y: number; pitch: number };
  swing: SwingShape;
}

/** Where `footholds` has a foot at u: px ahead of the feet centre (`x`), its picture height (`y`), the height of the
 *  ground under it (`ground`), its pitch, the carry of its plants (`c`, units x and z), and in a swing its `path`:
 *  the floor x of its ankle joint, the weight to hold it there, and the foothold it swings to. */
export interface FootAt {
  x: number;
  y: number;
  ground: number;
  pitch: number;
  c: [number, number];
  path?: { X: number; w: number; to: Foothold };
}

/**
 * Feet on footholds. `foot(side, u, carry)` gives where foot `side` is at u (none before `from`: the gait has it).
 * On a foothold it stands. In a swing it goes from where it was (the gait's foot, or a foothold it pushes off with
 * its toes down) to the next foothold: on the floor it only goes forward, from its own speed to rest where it lands,
 * so it reaches once and plants (no slide back). `pivot(side, u)` is the ankle joint of the free pose; `carryOf`
 * how far `Body.plant` moves the foot target of a foot that stands on a foothold (a swing carries it from the
 * foothold it leaves to the one it lands on, so the foot leaves and lands without a jump).
 *
 * Use for a new figure: list the footholds (each foot's grounds in turn: the floor on the beats, the treads of a
 * stair on its notes, places in the air past its top); in the pose at u set each foot to `foot(...)` (x px over the
 * figure scale to units along its forward, `y` from the feet height, `ground` as the step height `stepR`/`stepL`),
 * with `carry` true the carry `c` added to the foot target; then plant the drawn pose: a foot on a foothold holds
 * its ankle joint at the foothold's `X`, a foot in a swing at `path.X` by `path.w` (`Body.plant` with lifts false).
 */
export function footholds<P extends FigurePose>(o: FootholdOpts<P>) {
  const { body: B, free, holds, ground, speed, scale: PX, floor, swing: S } = o;
  /** The ankle joint of foot `side` (0 right, 1 left) in the free pose at u (figure units). */
  const pivot = (side: number, u: number) => B.pivots(free(u, false))[side ? 'L' : 'R'];
  const carries = new Map<Foothold, Map<number, [number, number]>>();
  const carryOf = (h: Foothold, u: number): [number, number] => {
    if (h.kind === 'air') return [0, 0];
    let at = carries.get(h);
    if (!at) carries.set(h, (at = new Map()));
    const known = at.get(u);
    if (known) return known;
    const p = free(u, false), q = B.plant(p, { [h.side ? 'L' : 'R']: [(h.X - ground(u)) / PX, 0, pivot(h.side, h.from)[2]] });
    const f0 = (h.side ? p.footL : p.footR) ?? [0, 0, 0], f1 = (h.side ? q.footL : q.footR) ?? [0, 0, 0];
    const d: [number, number] = [f1[0] - f0[0], (f1[2] ?? 0) - (f0[2] ?? 0)];
    at.set(u, d);
    return d;
  };
  const foot = (side: number, u: number, carry: boolean): FootAt | null => {
    const start = o.from;
    if (u < start) return null;
    const hs = holds.filter((h) => h.side === side);
    let i = -1;
    while (i + 1 < hs.length && hs[i + 1]!.from <= u) i++;
    const h = hs[i];
    if (h && h.kind === 'air') return { x: h.X - ground(h.from), y: h.y, ground: h.y, pitch: 0, c: [0, 0] };
    if (h && u < h.to) {
      const a0 = carry ? carryOf(h, h.from) : [0, 0], a1 = carry ? carryOf(h, h.to) : [0, 0], s = (u - h.from) / (h.to - h.from);
      return { x: h.X - ground(u), y: h.y, ground: h.y, pitch: 0, c: [lerp(a0[0]!, a1[0]!, s), lerp(a0[1]!, a1[1]!, s)] };
    }
    const n = hs[i + 1]!, ta = h ? h.to : start, T = n.from - ta, s = (u - ta) / T, e = smooth(s);
    const sf0 = h ? null : o.stride(side, ta), sf1 = h ? null : o.stride(side, ta + 1e-3);
    const from = !h ? { ...sf0!, v: (sf1!.x - sf0!.x) / 1e-3, vy: (sf1!.y - sf0!.y) / 1e-3, ground: floor } : { x: h.X - ground(ta), v: -speed(ta), vy: 0, y: h.y, ground: h.y, pitch: 0 };
    const a0 = carry && h ? carryOf(h, ta) : [0, 0], a1 = carry ? carryOf(n, n.from) : [0, 0];
    // off a step the foot rises at once: the next riser is just ahead of its toes. Off the floor it rises as it comes
    // forward, with a higher arc. Out of the gait it goes on at the gait foot's height and speed and comes down onto
    // its ground; a foot that leaves the gait low lifts up to `clear` on the way
    const tread = !!h && h.kind === 'step', up = smooth(s / (tread ? S.stepRise : 1)), arc = tread ? S.arcStep : S.arcFloor;
    const lift = Math.max(0, S.clear - Math.abs(n.y - from.y));
    const y = h ? lerp(from.y, n.y, up) - arc * Math.sin(Math.PI * s) : Math.min(n.y, lerp(from.y, n.y, e) + from.vy * T * s * (1 - s) ** 3 - lift * Math.sin(Math.PI * s));
    // on the floor: from the foot's own speed (none off a foothold) to rest on the next one, never back. `path`: where
    // its ankle joint goes on the floor, which the drawn pose holds: fully off a foothold, more and more out of the gait
    const Xa = ground(ta) + from.x, D = n.X - Xa, va = (from.v + speed(ta)) * T, xw = hermite(Xa, Math.min(Math.max(va, 0), 3 * D), n.X, 0, s);
    return {
      x: xw - ground(u),
      y,
      ground: lerp(from.ground, n.y, up),
      pitch: lerp(from.pitch, 0, e) + (h ? S.toe * Math.sin(Math.PI * Math.min(1, s / S.toeSpan)) : 0) - S.sweep * Math.sin(Math.PI * s),
      c: [lerp(a0[0]!, a1[0]!, e), lerp(a0[1]!, a1[1]!, e)],
      path: { X: xw, w: h ? 1 : e, to: n },
    };
  };
  return { pivot, carryOf, foot };
}

/**
 * A leap off the top of a stair down to the floor `drop` px below, under gravity `g` (px/s²), leaving the edge at
 * `up` px/s. `at(u, off)`: px down from the top at u for a leap at time `off` (negative while it rises; it stops at
 * `drop`). `land(off)`: when it lands. Use: add `at` to the feet height, and land the lead foot at `land`.
 */
export function leap(g: number, up: number, drop: number) {
  const at = (u: number, off: number) => {
    const f = Math.max(0, u - off);
    return Math.min(drop, 0.5 * g * f * f - up * f);
  };
  const land = (off: number) => off + (up + Math.sqrt(up * up + 2 * g * drop)) / g;
  return { at, land };
}
