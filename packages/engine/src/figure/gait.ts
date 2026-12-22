// Gaits of a figure body (`figure/body.ts`): a walk, a run or a sprint as pure functions of the cycle phase. `gait`
// solves the legs, the hip and the arm swing from kinogram keys, for the leg lengths, the hip and the feet of the
// body's `Proportions`. The result is a fragment of a `FigurePose`.
import { periodicAt, periodicEnvelope, type V3 } from '../puppet';
import { clamp01, smooth, TAU } from '../util';
import type { Bones, FigurePose } from './body';
import type { Proportions } from './proportions';

/**
 * A gait: how a figure walks or runs. Units: the figure's; angles in rad. The swing leg is posed by the angle of its
 * thigh to the trunk (+ forward) and the bend of its knee (0 straight), as sprint kinograms measure them (ALTIS:
 * toe-off, MVP, strike, touch-down, full support): the heel comes up under the seat with the thigh near vertical, then
 * the knee drives up in front with the shin under it, then the shin casts out and the foot lands. The planted leg
 * holds the ground: its foot moves back under the hip at one speed, and the hip sits where that leg, with its knee
 * bend, reaches the ground.
 */
export interface Gait {
  /** Part of a cycle each foot is on the ground (walk > 0.5: double support; run < 0.5: a flight phase). */
  duty: number;
  /** How far the ankle travels under the hip while the foot is planted. */
  stride: number;
  /** The part of the stride that lies in front of the hip at touch-down (the rest is behind it at toe-off). */
  front: number;
  /** The knee bend of the planted leg: at touch-down, the most at mid-support (it yields), and at toe-off. */
  kneeTD: number;
  kneeMid: number;
  kneeTO: number;
  /** The swing leg: the knee bend when the heel comes up under the seat (`recover`, with the thigh at `thighRecover`),
   *  the highest thigh (`thighMax`, with the knee bent by `kneeHigh`: the shin about vertical under it), and the knee
   *  bend at the strike just before touch-down (`kneeStrike`: the shin cast out). */
  recover: number;
  thighRecover: number;
  thighMax: number;
  kneeHigh: number;
  kneeStrike: number;
  /** How far the hip rises over the flight between two steps (units). */
  float: number;
  /** Foot pitch (+ toes down) at touch-down and at toe-off. */
  pitchTD: number;
  pitchTO: number;
  /** Forward lean of the whole body (rad), arm swing (rad), elbow flexion (rad), counter-twist of the chest (turns). */
  lean: number;
  arm: number;
  flex: number;
  twist: number;
}

/** A walk: the knee of the swing leg bends to ~55° while the thigh already swings forward (~15°), then the thigh
 *  reaches ~25° and the knee straightens to land on the heel. */
export const WALK: Gait = {
  duty: 0.62, stride: 150, front: 0.5, kneeTD: 0.05, kneeMid: 0.12, kneeTO: 0.35, recover: 0.92, thighRecover: 0.26, thighMax: 0.45,
  kneeHigh: 0.46, kneeStrike: 0.08, float: 0, pitchTD: -0.22, pitchTO: 0.6, lean: 0.06, arm: 0.38, flex: 0.35, twist: 0.08,
};
// A run for a figure whose shin (knee to the ankle joint in the boot) is longer than its thigh: a heel tucked with the
// thigh vertical would rise above the hip, far behind the figure (a butt kick). So the heel tucks with the thigh
// already in front (`thighRecover` ~0.35..0.55): the heel stays at the seat.
export const RUN: Gait = {
  duty: 0.3, stride: 200, front: 0.32, kneeTD: 0.3, kneeMid: 0.62, kneeTO: 0.4, recover: 2.065, thighRecover: 0.38, thighMax: 0.9,
  kneeHigh: 1.25, kneeStrike: 0.55, float: 8, pitchTD: 0.02, pitchTO: 0.7, lean: 0.2, arm: 0.75, flex: 1.45, twist: 0.12,
};
/** A flat-out sprint: a short ground contact (a fifth of the stride), a long flight, the heel tucked at the seat, the
 *  knee to ~70° in front, the whole body leaning from the ground. */
export const SPRINT: Gait = {
  duty: 0.2, stride: 210, front: 0.3, kneeTD: 0.32, kneeMid: 0.6, kneeTO: 0.42, recover: 2.42, thighRecover: 0.55, thighMax: 1.16,
  kneeHigh: 1.45, kneeStrike: 0.6, float: 10, pitchTD: 0.15, pitchTO: 0.85, lean: 0.42, arm: 1.02, flex: 1.65, twist: 0.15,
};

/** A gait between `a` (k = 0) and `b` (k = 1). */
export function mixGait(a: Gait, b: Gait, k: number): Gait {
  const o = { ...a };
  for (const key of Object.keys(a) as (keyof Gait)[]) o[key] = a[key] + (b[key] - a[key]) * k;
  return o;
}

/** Ground speed of a gait (units per cycle): a planted foot travels `stride` in `duty` of a cycle. */
export const gaitSpeed = (g: Gait) => g.stride / g.duty;

/**
 * Where a foot of gait `g` stands at cycle phase u (figure space): its ankle joint (`Body.pivotOf`) a quarter into the
 * stance it is in, carried along the ground walked since then (`FigurePose.travel`). The foot holds it from the
 * second half of its swing (the sole comes down onto it) until its heel peels off (the joint then turns up and forward
 * about the toes, so the point blends back to where the gait puts the joint). Its stance starts at phase `o` (0 right,
 * 0.5 left). `at` is the figure's pose with the gait at a phase; `B` its body.
 *
 * Use: plant both feet of a gait pose with it, so the soles do not slide on the floor:
 * `B.plant(at(u), { R: gaitPlant(B, g, at, u, 0, 'R'), L: gaitPlant(B, g, at, u, 0.5, 'L') })`. For a pose that
 * stands still (a kick, a slam), plant the feet where the pose at rest has them instead: `B.plant(at(u),
 * B.pivots(at(0)))`.
 */
export function gaitPlant<P extends FigurePose>(B: { pivots(p: P): { R: V3; L: V3 }; bones(p: P): Bones }, g: Gait, at: (v: number) => P, u: number, o: number, side: 'R' | 'L'): V3 {
  const D = g.duty, q = (((u - o) % 1) + 1) % 1, next = q >= (1 + D) / 2;
  const s = q / D, sw = (q - D) / (1 - D);
  const w = q < D ? 1 - smooth(clamp01((s - 0.55) / 0.45)) : next ? smooth(clamp01((sw - 0.5) / 0.5)) : 0;
  const free = B.pivots(at(u))[side];
  if (w <= 0) return free;
  const ref = u - q + (next ? 1 : 0) + D * 0.25;
  const p = at(ref), pv = B.pivots(p)[side], fw = B.bones(p).root.dir([0, 0, 1]);
  const k = ((ref - u) * gaitSpeed(g)) / (Math.hypot(fw[0], fw[2]) || 1);
  return [free[0] + (pv[0] + fw[0] * k - free[0]) * w, pv[1], free[2] + (pv[2] + fw[2] * k - free[2]) * w];
}

/** Catmull-Rom through keys `v` at times `t` (ascending, 0..1), at time x. `d0` and `d1` set the slope (per unit of
 *  x) at the first and the last key, else one-sided. */
function spline(t: readonly number[], v: readonly number[], x: number, d0?: number, d1?: number): number {
  let i = 0;
  while (i < t.length - 2 && x > t[i + 1]!) i++;
  const u = Math.max(0, Math.min(1, (x - t[i]!) / (t[i + 1]! - t[i]!)));
  const p1 = v[i]!, p2 = v[i + 1]!;
  // the tangents by the neighbouring keys (or the given end slopes), scaled to this segment's time
  const dt = t[i + 1]! - t[i]!;
  const m1 = i > 0 ? ((v[i + 1]! - v[i - 1]!) / (t[i + 1]! - t[i - 1]!)) * dt : d0 !== undefined ? d0 * dt : p2 - p1;
  const m2 = i + 2 < t.length ? ((v[i + 2]! - v[i]!) / (t[i + 2]! - t[i]!)) * dt : d1 !== undefined ? d1 * dt : p2 - p1;
  const u2 = u * u, u3 = u2 * u;
  return (2 * u3 - 3 * u2 + 1) * p1 + (u3 - 2 * u2 + u) * m1 + (-2 * u3 + 3 * u2) * p2 + (u3 - u2) * m2;
}

/** The hip tables of the gaits drawn last, per body (a table depends on the gait and the body only, and a sweep
 *  plays one gait for frames). */
const hipTables = new WeakMap<Proportions, Map<string, number[]>>();

/**
 * The legs, hips, arms and lean of a gait at phase u for a body of proportions `P` (one cycle of two steps per unit;
 * the right foot lands at u = 0, the left at u = 0.5). Pure function of u.
 *
 * The leg that the gait poses runs from the hip to the ankle joint inside the boot (`foot.pivot`): the rig's ankle
 * point is the top of the boot shaft (`leg.shin` below the knee), and the shaft runs on down the shin to the joint.
 * The planted leg: its ankle joint goes from `front` of the stride ahead of the hip to the rest of it behind, at one
 * speed (no skating), its knee bends to `kneeMid` and back, and the hip sits where that leg reaches the ground. In a
 * flight the hip goes from the toe-off height to the next touch-down height over an arc `float` high. Two planted feet
 * (a walk) hold the hip at the lower of their heights. The swing leg runs through its kinogram keys in thigh angle and
 * knee bend (`spline`), from its own toe-off pose to its own touch-down pose, so a step joins the stance on both ends.
 * The whole body leans by `lean` from the hips (`FigurePose.lean`): the swing angles are to the trunk, so they turn
 * back with it, and the stance moves back under the figure by as much. The foot targets (`footR`, the top of the boot
 * shaft) lie on the shin of that pose, under the hip joints.
 */
export function gait(P: Proportions, u: number, g: Gait): FigurePose & { footR: V3; footL: V3 } {
  const LEG1 = P.leg.thigh, LEG2 = P.leg.shin, ANKLE = P.foot.ankle, SHIN = LEG2 + P.foot.pivot[1];
  /** The leg from the hip with the thigh at angle `th` from straight down (+ forward) and the knee bent by `k`: the
   *  ankle joint's forward and downward offsets. */
  const legFK = (th: number, k: number): [number, number] => [LEG1 * Math.sin(th) + SHIN * Math.sin(th - k), LEG1 * Math.cos(th) + SHIN * Math.cos(th - k)];
  /** The length from the hip to the ankle joint with the knee bent by k. */
  const legLen = (k: number) => Math.sqrt(LEG1 * LEG1 + SHIN * SHIN + 2 * LEG1 * SHIN * Math.cos(k));
  /** The knee bend of a leg whose ankle joint is d from the hip. */
  const kneeOf = (d: number) => Math.acos(Math.max(-1, Math.min(1, (d * d - LEG1 * LEG1 - SHIN * SHIN) / (2 * LEG1 * SHIN))));
  /** The thigh angle (+ forward) of a leg whose ankle joint is `z` ahead of the hip and `y` below it with the knee
   *  bent by k. */
  const thighOf = (z: number, y: number, k: number) => {
    const L = legLen(k), a = Math.atan2(z, y), b = Math.asin(Math.max(-1, Math.min(1, (SHIN * Math.sin(k)) / L)));
    return a + b;
  };
  // the ankle joint of a standing foot: the height of the rig's ankle point less the joint's depth in the boot
  const HIP_Y = P.leg.hip[1], ANKLE_Y = -(ANKLE - P.foot.pivot[1]), lean = g.lean * 0.7;
  // the stance under a leaning body: the ankle path moves back by half the lean's sway at the hip's height
  const back = Math.tan(lean) * (ANKLE_Y - HIP_Y) * 0.5;
  const zTD = g.stride * g.front - back, zTO = -g.stride * (1 - g.front) - back;
  const wrap = (q: number) => ((q % 1) + 1) % 1;
  // the planted leg at stance phase s: the ankle's offset ahead of the hip, its rise (the heel lifts at toe-off), the
  // knee bend, the ankle's depth below the hip, the foot pitch
  const stance = (s: number) => {
    const z = zTD + (zTO - zTD) * s;
    const k = s < 0.4 ? g.kneeTD + (g.kneeMid - g.kneeTD) * smooth(s / 0.4) : g.kneeMid + (g.kneeTO - g.kneeMid) * smooth((s - 0.4) / 0.6);
    // the heel rises as the foot turns over its toes: the ankle goes up by the foot's length times the pitch. It
    // speeds up into toe-off (an ease-in): the foot leaves the ground moving, and the swing carries that speed on
    const peel = Math.max(0, (s - 0.55) / 0.45) ** 2;
    const rise = P.foot.length * Math.sin(g.pitchTO * peel);
    const L = legLen(k), depth = Math.sqrt(Math.max(1, L * L - z * z));
    const pitch = s < 0.25 ? g.pitchTD * (1 - smooth(s / 0.25)) : g.pitchTO * peel;
    return { z, rise, k, depth, pitch };
  };
  // how far the hip must sit below its standing height (`need`, units, + down) for the planted legs to reach the
  // ground: the lowest of their heights. A leg holds it less as it lifts off (its weight fades over the end of the
  // push-off), so the hip passes to the other leg without a step. In a flight the hip goes from the toe-off height to
  // the next touch-down height on a curve that leaves and lands at the planted leg's own vertical speed, `float` higher
  // in the middle
  const held = (q: number) => {
    const st = stance(q / g.duty);
    return ANKLE_Y - st.rise - st.depth - HIP_Y;
  };
  const eh = g.duty * 0.02, T = 0.5 - g.duty;
  const f0 = held(g.duty), f1 = held(0), m0 = ((f0 - held(g.duty - eh)) / eh) * T, m1 = ((held(eh) - f1) / eh) * T;
  const need = (v: number): number => {
    let d = -Infinity;
    for (const o of [0, 0.5]) {
      const q = wrap(v - o);
      if (q >= g.duty) continue;
      // the fade hands the hip to the other planted leg (a walk); a lone planted leg (a run) holds it to toe-off, where
      // the flight's arc starts from the same height
      const s = q / g.duty, st = stance(s), other = wrap(v - o - 0.5) < g.duty;
      const w = other ? 1 - smooth(Math.max(0, (s - 0.8) / 0.2)) : 1;
      d = Math.max(d, w * (ANKLE_Y - st.rise - st.depth - HIP_Y) + (1 - w) * -60);
    }
    if (d > -Infinity) return d;
    const f = (wrap(v - g.duty) % 0.5) / T, f2 = f * f, f3 = f2 * f;
    const curve = (2 * f3 - 3 * f2 + 1) * f0 + (f3 - 2 * f2 + f) * m0 + (-2 * f3 + 3 * f2) * f1 + (f3 - f2) * m1;
    return curve - g.float * 16 * f2 * (1 - f) * (1 - f);
  };
  // ...and it moves only so fast and changes speed only so fast: on a table of the need over one cycle (periodic),
  // `periodicEnvelope` (at most 420 units per cycle, cones 20 samples wide, a blur of 4) only lowers the hip against
  // the need (a lower hip only bends the knees more), so the hip sinks early into a landing and rises late out of a
  // push-off, like a body that anticipates
  let tables = hipTables.get(P);
  if (!tables) {
    tables = new Map();
    hipTables.set(P, tables);
  }
  const key = Object.values(g).join(',');
  let env = tables.get(key);
  if (!env) {
    env = periodicEnvelope(Array.from({ length: 96 }, (_, i) => need(i / 96)), 420, 20, 4);
    if (tables.size >= 64) tables.delete(tables.keys().next().value!);
    tables.set(key, env);
  }
  const drop = (v: number) => Math.max(need(v), periodicAt(env, wrap(v)));
  const hy = HIP_Y + drop(u);
  // the swing keys in the timing of the ALTIS kinograms. Toe-off: the thigh at its most extended turns forward, the
  // knee folds. The heel under the seat with the thigh in front (`thighRecover`), early: the recovery is a front-side
  // cycle, not a butt kick behind the figure. "Knees together" when the other foot lands (s ~0.4): the thigh already
  // well in front. The highest thigh while the other leg pushes off. The strike: the shin cast out.
  // Touch-down. Thigh angles to the trunk (turned forward by the lean). The first and the last key are the planted
  // leg's own pose at toe-off and at touch-down, with the hip where it is then, and the swing leaves and lands at the
  // planted leg's own angular speed there: the step joins the stance on both ends without a jerk of the knee
  const planted = (q: number): [number, number] => {
    const st = stance(q / g.duty), y = ANKLE_Y - st.rise - (HIP_Y + drop(q)), k = kneeOf(Math.min(LEG1 + SHIN - 0.01, Math.hypot(st.z, y)));
    return [thighOf(st.z, y, k) + lean, k];
  };
  const e = g.duty * 0.02, per = (1 - g.duty) / e;
  const [thTO, kTO] = planted(g.duty), [thTD, kTD] = planted(0), preTO = planted(g.duty - e), postTD = planted(e);
  // at toe-off the hip is at its most extended: the thigh stops there and turns forward (slope 0), the knee keeps its
  // speed. At touch-down both keep the planted leg's speed
  const dTO = [0, (kTO - preTO[1]) * per], dTD = [(postTD[0] - thTD) * per, (postTD[1] - kTD) * per];
  const ST = [0, 0.28, 0.4, 0.66, 0.84, 1];
  // the strike lies a quarter of the way from the touch-down thigh to the highest one: the thigh comes back over the
  // last third of the swing, not in one frame (at a quick cadence the pawback of a real sprint would be a pop). The
  // highest thigh and the strike are set by the DPoser-X body prior: a higher thigh there scores as less plausible
  // than real running
  const TH = [thTO, g.thighRecover, g.thighRecover + 0.45 * (g.thighMax - g.thighRecover), g.thighMax, thTD + 0.25 * (g.thighMax - thTD), thTD];
  const KN = [kTO, g.recover, g.recover * 0.95, g.kneeHigh, g.kneeStrike, kTD];
  const leg = (q: number) => {
    q = wrap(q);
    if (q < g.duty) {
      const st = stance(q / g.duty);
      return { z: st.z, y: ANKLE_Y - st.rise, pitch: st.pitch };
    }
    const s = (q - g.duty) / (1 - g.duty);
    const [z, d] = legFK(spline(ST, TH, s, dTO[0], dTD[0]) - lean, Math.max(0, spline(ST, KN, s, dTO[1], dTD[1])));
    // the foot of a low swing (a walk) never goes into the floor
    const y = Math.min(hy + d, ANKLE_Y - 4 * Math.sin(Math.PI * s));
    // the foot points down off the ground, flexes up through the early swing, and points down again from the middle
    // of the swing to land (the keys from the DPoser-X body prior)
    const pitch = spline([0, 0.3, 0.55, 0.8, 1], [g.pitchTO, -0.34, -0.22, -0.15, g.pitchTD], s);
    return { z, y, pitch };
  };
  const R = leg(u), L = leg(u + 0.5);
  // the foot target: the top of the boot shaft (`leg.shin` down the shin from the knee) under the hip joint, its
  // height from the standing one (`footR`, - up)
  const foot = (f: { z: number; y: number }, s: -1 | 1): V3 => {
    const z = f.z, y = f.y - hy, k = kneeOf(Math.min(LEG1 + SHIN - 0.01, Math.hypot(z, y))), th = thighOf(z, y, k);
    const kz = LEG1 * Math.sin(th), ky = LEG1 * Math.cos(th), w = LEG2 / SHIN;
    return [(P.leg.hip[0] - P.leg.foot) * s, hy + ky + (y - ky) * w + ANKLE, kz + (z - kz) * w];
  };
  const cs = Math.cos(TAU * u);
  return {
    // the body leans from the hips (`lean`: the pelvis and what hangs on it tip with the chest), the waist bends only
    // a little more. The head counters only part of the lean: the figure looks ahead, but the head goes forward with
    // the body
    hip: [-5 * cs, hy - HIP_Y, 0], hipTilt: 0.04 * cs, lean, pitch: g.lean * 0.3, twist: -g.twist * cs, headPitch: -g.lean * 0.45,
    footR: foot(R, -1), footL: foot(L, 1), footPitchR: R.pitch, footPitchL: L.pitch, kneeR: 0, kneeL: 0,
    // the right leg is forward at u = 0: the left arm is
    armR: -0.42, armL: -0.42, armFwdR: -g.arm * cs, armFwdL: g.arm * cs,
    flexR: g.flex * (1 + 0.15 * Math.max(0, -cs)), flexL: g.flex * (1 + 0.15 * Math.max(0, cs)),
    elbowR: 0, elbowL: 0,
    // the walk is in place: the ground it walks on moves back under the planted foot (`FigurePose.travel`)
    travel: u * gaitSpeed(g),
  };
}
