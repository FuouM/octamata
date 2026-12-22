// The body of a figure: a skeleton, two arms and two legs by FK and IK, springs that replay the recent motion, the
// draw layers of the arms and the head cards (steadied over time), the kinematics of the feet in their boots, and the
// probe of `pve rig`. All of it is parameterised by the `Proportions` of the body. The parts of a character (hands,
// hair, garments) connect through `BodyOpts`: the body never names a part.
//
// The solve of a pose (`Body.rig`):
//   1. `bones`: the skeleton (root > pelvis > spine > chest > neck > head) of the pose, then again with the pelvis
//      lower when a planted foot is out of reach (`plantDrop`).
//   2. The legs by IK to their foot targets (`legOf`), sorted back to front.
//   3. The arms by FK (raise, elbow, forward swing) or IK to a target (`armOf`), then the hook `hands` (a hand that
//      lies on the body moves its arm).
//   4. The draw layer of each arm, and the anchors and front flags of the head cards.
// `steadyLayers` then takes the median of the layers over the frames around t, so a part that crosses a layer edge
// for a frame or two does not pop.
//
// Space: figure space (`figure/proportions.ts`): units, feet at y = 0, y down, +z to the camera. Pure: the same pose
// gives the same body in any order.
import {
  Lathe, Skeleton, blend, ik2, lerp3, limbFrame, add3, mul3, norm3, springs, squash, sub3, type SpringOpts, type V3, type Xf,
} from '../puppet';
import type { RigProbe } from '../rig';
import { clamp01, smooth } from '../util';
import type { Proportions } from './proportions';
import { SkinnedLathe } from './volumes';

/** The turn units of a pose (`yaw`, `twist`, `headYaw`, `footYawR`) in rad: 1 is a side view, 2 the back. */
export const TURN = Math.PI / 2;

/** The body fields of a pose. A character's pose adds the fields of its parts (hands, face, hair). */
export interface FigurePose {
  // ----- turn and body -----
  /** Turn of the whole figure: 0 front, ±0.5 three-quarter, ±1 side, ±2 back (+ turns the front toward +x). */
  yaw?: number;
  /** Bow of the upper body (rad, + leans forward): it bends at the waist (the spine takes most of it). */
  pitch?: number;
  /** Lean of the whole body from the hips down to the feet (rad, + forward): the pelvis tips as much as the spine, so
   *  the hips and what hangs on them lean with the chest (a sprint leans from the ground up, not at the waist). */
  lean?: number;
  /** Upper body turn against the hips (turn units like `yaw`). */
  twist?: number;
  /** Upper-body lean from the waist (rad, + toward the figure's left). */
  body?: number;
  /** Breathing expansion (0..1). */
  breath?: number;
  /** Squash (< 1) and stretch (> 1) of the whole figure about its feet, volume kept. */
  squash?: number;
  /** The pelvis: shift and drop from rest (units, +y down is a crouch, z forward) and its tip (rad). */
  hip?: [number, number] | V3;
  hipTilt?: number;
  // ----- head -----
  /** Head tilt about the neck (rad, + toward the left shoulder). */
  head?: number;
  /** Head turn against the body (turn units) and nod (rad, + down). */
  headYaw?: number;
  headPitch?: number;
  /** Subtle head turn (-1..1): adds `Proportions.spread.headX` of a side turn. */
  headX?: number;
  // ----- arms -----
  /** Arm raised from the A pose (rad, + up and out) and elbow bend (rad, + folds the forearm in). */
  armR?: number; elbowR?: number;
  armL?: number; elbowL?: number;
  /** Arm swing forward (rad, + to the front). */
  armFwdR?: number; armFwdL?: number;
  /** Elbow flexion toward the front (rad, + brings the forearm forward and up, as a hinge does: a runner's arm). */
  flexR?: number; flexL?: number;
  /** IK: the wrist goes to this point (rest model space of the root: it turns with the figure); weight 0..1 (default
   *  1). */
  reachR?: V3; reachL?: V3;
  reachWR?: number; reachWL?: number;
  /** IK: how much the hand at its reach target lies on the body (0..1), for a hand hook (`BodyOpts.hands`). */
  touchR?: number; touchL?: number;
  /** IK to the figure's own head: both hands over the ears, or on the face (`Proportions.arm.to`); `handsW` is its
   *  weight 0..1 (default 1). */
  handsTo?: 'ears' | 'face';
  handsW?: number;
  /** Shoulder shrug / clavicle lift (0..1). */
  shrug?: number;
  /** Draw this lowered arm over the trunk (a hand that crosses the body). */
  armFrontR?: boolean; armFrontL?: boolean;
  // ----- legs -----
  /** Each foot from its rest place (units, -y lifts it, +z forward). The knee bends to fit. */
  footR?: [number, number] | V3; footL?: [number, number] | V3;
  /** Which way a knee goes when it bends: -1 to -x .. +1 to +x (it always also goes forward). */
  kneeR?: number; kneeL?: number;
  /** Turn of a foot (turn units, + toes toward +x). */
  footYawR?: number; footYawL?: number;
  /** Ankle pitch (rad, + points toes down for kicks/jumps/toe-off, - lifts toes for heel-strike). */
  footPitchR?: number; footPitchL?: number;
  /** The height of the ground under a foot that stands on a step (units, -y up from the figure's ground; none: the
   *  figure's ground). The foot stands on it as on the floor: its lift, its standing boot and its plant are from there. */
  stepR?: number; stepL?: number;
  /** How far the figure has walked along its forward (+z of the root) when it walks in place (units; `figure/gait`
   *  sets it). The ground moves back under the figure by as much: the probe reports it (`RigProbe.ground`), so a planted
   *  sole that moves back with the ground stands still on it. */
  travel?: number;
  /** Leave out the legs (a variant draws something else in their place). */
  hide?: { legs?: boolean };
}

/**
 * A weighted mix of poses (weights > 0, any sum): numbers blend, names switch where their weight passes half. A field
 * that a pose leaves out blends from its value in `rest`, so it fades instead of switching. `numeric` gives the
 * fields of a pose that must blend as numbers but are not numbers (a flag as 0 or 1); hands sent to the head
 * (`handsTo`) blend by their weight `handsW`.
 *
 * Use for a new figure: give its rest pose once (every field a pose may leave out, at rest: 0 turns, squash 1, the
 * knees' rest bend) and wrap it: `const mix = (ps) => mixFigurePoses(ps, REST, (p) => ({ blush: +(p.blush ?? 0) }))`;
 * then `mix([[a, 1 - k], [b, k]])` cross-fades pose a into pose b.
 */
export function mixFigurePoses<P extends FigurePose>(ps: readonly [P, number][], rest: Partial<P>, numeric: (p: P) => Partial<P>): Partial<P> {
  let out: Partial<P> | null = null, sum = 0;
  for (const [p, w] of ps) {
    if (w <= 1e-4) continue;
    sum += w;
    const q: Partial<P> = { ...p, ...numeric(p), ...(p.handsTo ? { handsW: p.handsW ?? 1 } : {}) };
    out = out ? blend(out, q, w / sum, rest) : q;
  }
  return out ?? {};
}

/** The motion of a figure over time, for the springs: where it stands and how, at any time near `t`. */
export interface FigureMotion<P extends FigurePose = FigurePose> {
  t: number;
  at: (t: number) => { x: number; y: number; scale: number; pose: P };
}

/** The bone transforms of a pose. */
export interface Bones { root: Xf; pelvis: Xf; spine: Xf; chest: Xf; neck: Xf; head: Xf }

/** A two-bone chain: root, middle and end joint; `target` is where IK pulled the end (none for FK). */
export interface Limb { a: V3; b: V3; c: V3; target?: V3 }

/** A solved arm: its side (-1 right, 1 left), the chain, the chain of the pose before a hand hook moved it (`raw`),
 *  and its draw layer: 0 behind the body, 1 between the legs and the trunk, 2 over the trunk, 3 over the head. */
export interface BodyArm { s: -1 | 1; l: Limb; raw: Limb; layer: number }

/** A solved leg: its side, the chain, the foot turn (`side`, `facing`), the screen angle of the shin, the depth of
 *  the hip and the knee (`z`, the sort key), how far the knee is in front of the hip (`fwd`), the ankle pitch of the
 *  pose, the height of the ground under the foot (`step`, figure y) and the ankle over its standing height on it
 *  (`lift`: 0 standing, below 0 in a kneel). */
export interface BodyLeg {
  s: -1 | 1; l: Limb; side: number; facing: number; shin: number; z: number; fwd: number; pitch: number; step: number; lift: number;
}

/** A card on the head (a lock of hair, an ear): its name, its anchor (figure space), and whether it draws over the
 *  head. */
export interface BodyCard { name: string; at: V3; front: boolean }

/** The solved body of a pose: the bones, the forward axis of the chest, the arms (with the part data of `BodyOpts.arm`),
 *  the legs (back to front) and the head cards. */
export interface Rig<A extends object = object> {
  b: Bones;
  chestFwd: V3;
  arms: (BodyArm & A)[];
  legs: BodyLeg[];
  cards: BodyCard[];
}

/** The steadied draw layers of a rig: each arm's layer by side, the front flag of each head card, the side of the
 *  front leg (0 without legs). */
export interface Layers {
  arms: { s: number; layer: number }[];
  cards: boolean[];
  front: number;
}

/** The signals that a spring follows: the head middle (x, y in sheet units over the scale, and its screen roll) and
 *  the pelvis (x, y). */
export type Driver = 'headX' | 'headY' | 'headRoll' | 'pelvisX' | 'pelvisY';
const DRIVER: Record<Driver, number> = { headX: 0, headY: 1, headRoll: 2, pelvisX: 3, pelvisY: 4 };

/** A spring channel that a part declares: its name, the driver it follows, the spring (`hz`, `zeta`; the first
 *  channel's `rate` sets the grid of all), and the most its lag may be (units, or rad for the roll). */
export interface LagChannel<K extends string = string> extends SpringOpts {
  name: K;
  follows: Driver;
  clamp: number;
}

/** The lag of each spring channel: the follower minus its driver. */
export type Lag<K extends string = string> = Record<K, number>;

/** The hooks of the parts of a character. */
export interface BodyOpts<P extends FigurePose, A extends object, K extends string> {
  /** The spring channels, in order (see `LagChannel`). */
  springs?: readonly LagChannel<K>[];
  /** The part data of each arm of a rig (a hand shape): merged into the arm. */
  arm?: (s: -1 | 1, p: P) => A;
  /** Settle the arms on the body (hands that lie on it or keep clear of it). It may replace an arm's `l`. Runs after
   *  the legs and before the draw layers. */
  hands?: (b: Bones, p: P, arms: (BodyArm & A)[], legs: readonly BodyLeg[]) => void;
  /** The cards hung on the head, with their anchors in head space. */
  cards?: readonly { name: string; at: V3 }[];
}

const v3 = (p: [number, number] | V3 | undefined): V3 => (p ? [p[0], p[1], p[2] ?? 0] : [0, 0, 0]);

/** The screen angle (Canvas2D rotate) of a bone's y axis. */
export const rollOf = (x: Xf) => {
  const ey = x.dir([0, 1, 0]);
  return Math.atan2(-ey[0], ey[1]);
};

/**
 * The boot's shaft frame of a leg in figure space. The origin is the ankle point (the shaft top). +y goes down the
 * shaft, on the shin axis: a boot holds the lower shin. +z points to the toe: the foot's turn (`side`, `facing`)
 * turned with the shin about the foot's cross axis, so a leg kicked back points its toe down. +x = ey × ez. The foot
 * turns in this frame by `Body.footFlex`.
 */
export function bootFrame(l: BodyLeg): Xf {
  // the toe = cross axis (facing, 0, -side) × shin. A vertical shin gives the toe (side, 0, facing).
  const e = norm3(sub3(l.l.c, l.l.b));
  return limbFrame(l.l.b, l.l.c, [l.side * e[1], -l.side * e[0] - l.facing * e[2], l.facing * e[1]]);
}

const frontLeg = (r: { legs: readonly BodyLeg[] }) => (r.legs.length === 2 ? r.legs[1]!.s : 0);

/** A key of the values of a pose: equal for two poses that hold the same numbers, texts and flags in the same order.
 *  Null for a pose that holds another kind of value (a function, an object of a class): it has no key. */
function poseKey(p: object): string | null {
  let plain = true;
  const key = JSON.stringify(p, (_k, v: unknown) => {
    if (typeof v === 'number') return Number.isFinite(v) && !Object.is(v, -0) ? v : `#${Object.is(v, -0) ? '-0' : v}`;
    if (typeof v === 'function' || (typeof v === 'object' && v !== null && !Array.isArray(v) && Object.getPrototypeOf(v) !== Object.prototype)) plain = false;
    return v;
  });
  return plain ? key : null;
}

/** A figure body of the given proportions, with the hooks of its parts. */
export class Body<P extends FigurePose = FigurePose, A extends object = object, K extends string = string> {
  /** The spine bones. */
  readonly skel: Skeleton;
  /** The lag of a figure that does not move: 0 in every channel. */
  readonly still: Lag<K>;
  private readonly plantReach: number;
  /** The trunk at rest (`Proportions.trunk`), or null. */
  readonly trunk: Lathe | null;
  private readonly trunks = new WeakMap<Xf, SkinnedLathe>();
  private readonly follow: readonly number[];

  constructor(readonly prop: Proportions, readonly opts: BodyOpts<P, A, K> = {}) {
    const J = prop.joints;
    this.skel = new Skeleton([
      { name: 'root', at: [0, 0, 0] },
      { name: 'pelvis', parent: 'root', at: [0, J.pelvis, 0] },
      { name: 'spine', parent: 'pelvis', at: [0, J.spine, 0] },
      { name: 'chest', parent: 'spine', at: [0, J.chest, 0] },
      { name: 'neck', parent: 'chest', at: [0, J.neck, 0] },
      { name: 'head', parent: 'neck', at: [0, J.head, 0] },
    ]);
    this.plantReach = (prop.leg.thigh + prop.leg.shin) * prop.leg.plant.reach;
    const ch = opts.springs ?? [];
    this.follow = ch.map((c) => DRIVER[c.follows]);
    this.still = Object.fromEntries(ch.map((c) => [c.name, 0])) as Lag<K>;
    this.trunk = prop.trunk ? new Lathe(prop.trunk.rings) : null;
  }

  /**
   * The trunk of a pose (`Proportions.trunk`), skinned to its chest and its pelvis (`SkinnedLathe`, in chest space):
   * made when first asked for the chest transform of a pose. Throws for a body without a trunk.
   */
  trunkOf(chest: Xf, pelvis: Xf): SkinnedLathe {
    let T = this.trunks.get(chest);
    if (!T) {
      if (!this.trunk || !this.prop.trunk) throw new Error('figure/body: these proportions have no trunk');
      T = new SkinnedLathe(this.trunk, chest, pelvis, this.prop.trunk.blend[0], this.prop.trunk.blend[1]);
      this.trunks.set(chest, T);
    }
    return T;
  }

  /** The skeleton of a pose, the pelvis lowered so that the planted feet reach the ground (`plantDrop`). */
  bones(p: P): Bones {
    const b = this.solveBones(p, 0);
    const drop = this.plantDrop(b, p);
    return drop > 0 ? this.solveBones(p, drop) : b;
  }

  /** The skeleton of a pose with the pelvis `drop` units lower (see `plantDrop`). */
  solveBones(p: P, drop: number): Bones {
    const S = this.prop.spread, B = this.prop.breath;
    const hip = v3(p.hip), pitch = p.pitch ?? 0, lean = p.lean ?? 0, br = p.breath ?? 0, sq = p.squash ?? 1;
    const hy = ((p.headYaw ?? 0) + (p.headX ?? 0) * S.headX) * TURN, hp = p.headPitch ?? 0, hr = p.head ?? 0;
    return this.skel.solve({
      root: { rot: [(p.yaw ?? 0) * TURN, 0, 0], scale: squash(sq) },
      // the root scales y by the squash: a drop in figure units is drop / sq in its space
      pelvis: { move: [hip[0], hip[1] + drop / sq, hip[2]], rot: [0, pitch * S.pelvisPitch + lean, p.hipTilt ?? 0] },
      spine: { rot: [(p.twist ?? 0) * TURN, pitch * S.spinePitch, p.body ?? 0] },
      chest: { move: [0, -br * B.lift, 0], scale: [1 + B.width * br, 1, 1 + B.depth * br] },
      neck: { rot: [hy * S.neck, hp * S.neck, hr * S.neck] },
      head: { rot: [hy * S.head, hp * S.head, hr * S.head] },
    }) as unknown as Bones;
  }

  /**
   * The hip joint and the ankle target of a leg (side s), and the foot offset of the pose. The squash does not move
   * the ankle up or down: the sole stays on the ground (a squash of the whole figure would push the foot into the
   * floor).
   */
  legEnds(b: Bones, p: P, s: -1 | 1): { H: V3; T: V3; f: V3 } {
    const L = this.prop.leg, f = v3(s < 0 ? p.footR : p.footL);
    return { H: b.pelvis.apply([s * L.hip[0], L.hip[1], 0]), T: b.root.apply([s * L.foot + f[0], (-this.prop.foot.ankle + f[1]) / (p.squash ?? 1), f[2]]), f };
  }

  /**
   * How far the pelvis must come down (figure units) so that each planted foot is in reach: a foot on the ground stays
   * there, as ozz-animation's foot IK lowers the pelvis. A foot holds the pelvis less as it lifts off its ground (gone
   * at `leg.plant.fade` units up), so the drop changes smoothly when a foot leaves the ground. A foot out of reach to
   * the side drops the hip to the ankle's height at most.
   */
  plantDrop(b: Bones, p: P): number {
    let drop = 0;
    const fade = this.prop.leg.plant.fade, reach = this.plantReach;
    for (const s of [-1, 1] as const) {
      const { H, T, f } = this.legEnds(b, p, s);
      const w = 1 - smooth(Math.max(0, ((s < 0 ? p.stepR : p.stepL) ?? 0) - f[1]) / fade);
      if (w <= 0) continue;
      const dx = T[0] - H[0], dz = T[2] - H[2];
      drop = Math.max(drop, w * (T[1] - H[1] - Math.sqrt(Math.max(0, reach * reach - dx * dx - dz * dz))));
    }
    return drop;
  }

  /** An arm (side s): FK from the A pose (raise, elbow, forward swing, flex), or IK to a reach target or to the head
   *  (`handsTo`). The clavicle lifts the shoulder as the upper arm rises past `arm.clavicle.from`. */
  armOf(b: Bones, p: P, s: -1 | 1): Limb {
    const A = this.prop.arm, R = s < 0;
    const raise = (R ? p.armR : p.armL) ?? 0, bendE = (R ? p.elbowR : p.elbowL) ?? 0, fwd = (R ? p.armFwdR : p.armFwdL) ?? 0;
    const shrug = p.shrug ?? 0;
    const shoulder = (lift: number) => b.chest.apply([s * (A.shoulder[0] - shrug * A.shrug[0]), A.shoulder[1] - shrug * A.shrug[1] - lift, 0]);
    let target: V3 | null = null, w = 1, pole = A.pole;
    const to = p.handsTo ? A.to[p.handsTo] : undefined;
    if (to) {
      target = b.head.apply([s * to.at[0], to.at[1], to.at[2]]);
      w = p.handsW ?? 1;
      pole = to.pole ?? A.pole;
    } else {
      const r = R ? p.reachR : p.reachL;
      if (r) {
        target = b.root.apply(r);
        w = (R ? p.reachWR : p.reachWL) ?? 1;
      }
    }
    const solve = (S: V3): Limb => {
      const a1 = A.rest + raise, a2 = a1 - A.elbow + bendE;
      const d1 = norm3(b.chest.dir([s * Math.sin(a1) * Math.cos(fwd), Math.cos(a1) * Math.cos(fwd), Math.sin(fwd)]));
      const E = add3(S, mul3(d1, A.upper));
      const fwd2 = fwd + Math.max(0, bendE) * A.flexFwd + ((R ? p.flexR : p.flexL) ?? 0);
      const d2 = norm3(b.chest.dir([s * Math.sin(a2) * Math.cos(fwd2), Math.cos(a2) * Math.cos(fwd2), Math.sin(fwd2)]));
      const W = add3(E, mul3(d2, A.fore));
      if (!target) return { a: S, b: E, c: W };
      // the elbow goes toward the pole: by default out, down and a little back
      const at = add3(S, mul3(norm3(b.chest.dir([s * pole[0], pole[1], pole[2]])), A.poleLen));
      const goal = lerp3(W, target, w);
      const r = ik2({ root: S, target: goal, l1: A.upper, l2: A.fore, pole: at, soft: A.soft });
      return { a: S, b: r.mid, c: r.end, target: goal };
    };
    // the clavicle lifts as the upper arm rises above the shoulder: by the arm's real angle from hanging (an arm the IK
    // raises lifts it as much as one the angles raise). The arm is solved again from the lifted shoulder
    const arm = solve(shoulder(0));
    const up = b.chest.inv().dir(sub3(arm.b, arm.a)), len = Math.hypot(up[0], up[1], up[2]) || 1;
    const lift = Math.max(0, Math.acos(Math.max(-1, Math.min(1, up[1] / len))) - A.clavicle.from) * A.clavicle.lift;
    return lift > 0.01 ? solve(shoulder(lift)) : arm;
  }

  /** A leg (side s) by IK from the hip to its ankle target. The knee is a hinge: it bends forward (turned out by the
   *  pose's `knee`) and never flips back, wherever the foot goes. */
  legOf(b: Bones, p: P, s: -1 | 1): Limb {
    const L = this.prop.leg, R = s < 0;
    const { H, T } = this.legEnds(b, p, s);
    const knee = (R ? p.kneeR : p.kneeL) ?? s * L.knee, out = Math.atan2(s * L.kneeOut[0] + knee * L.kneeOut[1], L.kneeOut[2]);
    const r = ik2({ root: H, target: T, l1: L.thigh, l2: L.shin, hinge: b.root.dir([Math.cos(out), 0, -Math.sin(out)]), soft: L.soft });
    return { a: H, b: r.mid, c: r.end, target: T };
  }

  /** A solved leg of a pose (side s) on its skeleton `b`: the IK chain, the foot turn, the shin's screen angle, the
   *  depth, the knee's lead, the ankle pitch and the lift. */
  private legRig(b: Bones, p: P, s: -1 | 1): BodyLeg {
    const l = this.legOf(b, p, s), fwdDir = norm3(b.root.dir([0, 0, 1]));
    const fy = ((p.yaw ?? 0) + ((s < 0 ? p.footYawR : p.footYawL) ?? 0)) * TURN;
    const shin = Math.atan2(-(l.c[0] - l.b[0]), l.c[1] - l.b[1]);
    // how far the knee is in front of the hip, in the figure's own forward direction
    const fwd = (l.b[0] - l.a[0]) * fwdDir[0] + (l.b[1] - l.a[1]) * fwdDir[1] + (l.b[2] - l.a[2]) * fwdDir[2];
    const pitch = (s < 0 ? p.footPitchR : p.footPitchL) ?? 0;
    const step = (s < 0 ? p.stepR : p.stepL) ?? 0, lift = step - v3(s < 0 ? p.footR : p.footL)[1];
    return { s, l, side: Math.sin(fy), facing: Math.cos(fy), shin, z: l.a[2] + l.b[2], fwd, pitch, step, lift };
  }

  /** The ankle joint of a solved leg (`foot.pivot` in `bootFrame`, slid down the shin by `bootDrop`), figure space:
   *  the anchor of its sole in the probe. */
  pivotOf(l: BodyLeg): V3 {
    const [px, py, pz] = this.prop.foot.pivot;
    return bootFrame(l).apply([px, py + this.bootDrop(l), pz]);
  }

  /** The ankle joints (`pivotOf`) of the right and the left foot of a pose, figure space. */
  pivots(p: P): { R: V3; L: V3 } {
    const b = this.bones(p);
    return { R: this.pivotOf(this.legRig(b, p, -1)), L: this.pivotOf(this.legRig(b, p, 1)) };
  }

  /**
   * The pose `p` with its foot targets moved over the floor so that the ankle joint (`pivotOf`) of each foot in `at`
   * stands over its point (figure space x and z; the height stays the rig's). A foot target is the top of the boot
   * shaft, and the boot hangs down the shin from it (slid by `bootDrop`): a hip that moves or a knee that bends turns
   * the shin, and the joint goes across the floor. An act that holds a planted foot target still slides its boot; an
   * act that plants the joint here keeps it. A foot lets go as it lifts off its ground: its point blends to where the
   * pose puts the joint over the first `leg.plant.fade` units of lift (as in `plantDrop`). `lifts` false: each foot in
   * `at` holds its point whatever its lift (a foot that comes down onto its place; the caller weighs the points). The
   * joint does not follow its target one to one (the shin turns, the boot slides), so each round is a Newton step on
   * the joint's motion per unit of target.
   */
  plant(p: P, at: { R?: V3; L?: V3 }, rounds = 3, lifts = true): P {
    const fade = this.prop.leg.plant.fade;
    let q = p;
    for (const s of [-1, 1] as const) {
      const goal = s < 0 ? at.R : at.L;
      if (!goal) continue;
      const key = s < 0 ? 'footR' : 'footL';
      const joint = (f: V3) => {
        const t = { ...q, [key]: f };
        return this.pivotOf(this.legRig(this.bones(t), t, s));
      };
      let f = v3(q[key]);
      const w = lifts ? 1 - smooth(clamp01((((s < 0 ? q.stepR : q.stepL) ?? 0) - f[1]) / fade)) : 1;
      if (w <= 0) continue;
      const p0 = joint(f), gx = p0[0] + (goal[0] - p0[0]) * w, gz = p0[2] + (goal[2] - p0[2]) * w;
      for (let i = 0; i < rounds; i++) {
        const j = i ? joint(f) : p0, ex = gx - j[0], ez = gz - j[2];
        if (Math.hypot(ex, ez) < 0.01) break;
        // the joint's motion per unit of the target along x and z (root space), and the step that meets the point. A
        // joint moves about one to one with its target: a step over twice the miss is a solve near a fold (a shin
        // that lies down, a boot at the end of its slide), and is cut to that
        const jx = joint([f[0] + 1, f[1], f[2]]), jz = joint([f[0], f[1], f[2] + 1]);
        const a = jx[0] - j[0], c = jx[2] - j[2], b = jz[0] - j[0], d = jz[2] - j[2], det = a * d - b * c;
        if (Math.abs(det) < 1e-6) break;
        const dx = (d * ex - b * ez) / det, dz = (a * ez - c * ex) / det, cut = Math.min(1, (2 * Math.hypot(ex, ez)) / (Math.hypot(dx, dz) || 1));
        f = [f[0] + dx * cut, f[1], f[2] + dz * cut];
      }
      q = { ...q, [key]: f };
    }
    return q;
  }

  /** The solved body of a pose (see the header for the order). */
  rig(p: P): Rig<A> {
    const Ly = this.prop.layers, o = this.opts;
    const b = this.bones(p);
    const chestC = b.chest.apply([0, this.prop.joints.chest, 0]);
    const chestFwd = norm3(b.chest.dir([0, 0, 1]));
    const legs: BodyLeg[] = p.hide?.legs ? [] : ([-1, 1] as const).map((s) => this.legRig(b, p, s)).sort((p1, p2) => p1.z - p2.z);
    const arms = ([-1, 1] as const).map((s): BodyArm & A => {
      const raw = this.armOf(b, p, s);
      return { s, l: raw, raw, layer: 1, ...(o.arm ? o.arm(s, p) : ({} as A)) };
    });
    o.hands?.(b, p, arms, legs);
    for (const a of arms) {
      const l = a.l, z = (l.b[2] + l.c[2]) / 2 - chestC[2];
      const forced = a.s < 0 ? p.armFrontR : p.armFrontL;
      const over = l.c[1] < l.a[1] - Ly.over && z > Ly.overBack;
      a.layer = over ? 3 : forced || z > Ly.side ? 2 : z < -Ly.side ? 0 : 1;
    }
    const hc = b.head.apply([0, this.prop.headMid, 0]);
    const cards = (o.cards ?? []).map((c): BodyCard => {
      const at = b.head.apply(c.at);
      return { name: c.name, at, front: at[2] > hc[2] + Ly.card };
    });
    return { b, chestFwd, arms, legs, cards };
  }

  /** The drivers of a frame of the motion, in the order of the spring channels. */
  private drive(f: { x: number; y: number; scale: number; pose: P }): number[] {
    const b = this.bones(f.pose), ux = f.x / f.scale, uy = f.y / f.scale;
    const h = b.head.apply([0, this.prop.headMid, 0]), pc = b.pelvis.apply([0, this.prop.joints.pelvis, 0]);
    const d = [ux + h[0], uy + h[1], rollOf(b.head), ux + pc[0], uy + pc[1]];
    return this.follow.map((i) => d[i]!);
  }

  /** The lag of each spring channel at the time of the motion: the springs replay the recent motion, so the same
   *  frame gives the same lag in any render order. */
  lag(m: FigureMotion<P>): Lag<K> {
    const ch = this.opts.springs ?? [];
    if (!ch.length) return { ...this.still };
    const now = this.drive(m.at(m.t));
    const f = springs((u) => this.drive(m.at(u)), m.t, ch);
    const out = {} as Lag<K>;
    ch.forEach((c, i) => { out[c.name] = Math.max(-c.clamp, Math.min(c.clamp, f[i]! - now[i]!)); });
    return out;
  }

  /**
   * The draw layers of `R` (the rig at time t) steadied over time: each layer is the median of the layers 2 and 1
   * frames (24 fps) before and after. A part that crosses a layer edge for a frame or two (an arm that swings past the
   * body, a card at the side of the head) then does not pop in front and back. The geometry stays the pose's own.
   * Pure: it reads only `at`, and leaves `R` as it is.
   */
  steadyLayers(R: Rig<A>, t: number, at: (u: number) => P): Layers {
    const others = [-2, -1, 1, 2].map((k) => this.layersOf(at(t + k / 24)));
    const med = (vs: number[]) => vs.slice().sort((x, y) => x - y)[2]!;
    return {
      arms: R.arms.map((a) => ({ s: a.s, layer: med([a.layer, ...others.map((o) => o.arms.find((x) => x.s === a.s)!.layer)]) })),
      cards: R.cards.map((c, i) => med([+c.front, ...others.map((o) => +o.cards[i]!)]) > 0.5),
      front: frontLeg(R) ? med([frontLeg(R), ...others.map((o) => o.front)]) : 0,
    };
  }

  /**
   * The draw layers of the rig of pose `p`, before the steady. `steadyLayers` asks for the poses round a frame: a
   * pose that steps at a lower rate than the frames comes again on the next frames, so the last layers are kept by
   * the values of their pose and that rig is solved once.
   */
  private layersOf(p: P): Layers {
    const key = poseKey(p);
    let L = key === null ? undefined : this.layerCache.get(key);
    if (L) return L;
    const o = this.rig(p);
    L = { arms: o.arms.map((a) => ({ s: a.s, layer: a.layer })), cards: o.cards.map((c) => c.front), front: frontLeg(o) };
    if (key !== null) {
      if (this.layerCache.size >= 256) this.layerCache.delete(this.layerCache.keys().next().value!);
      this.layerCache.set(key, L);
    }
    return L;
  }
  private readonly layerCache = new Map<string, Layers>();

  /** Set the steadied layers `L` on rig `R` (the rig that `L` was solved from, or one of the same pose). */
  applyLayers(R: Rig<A>, L: Layers) {
    for (const a of R.arms) a.layer = L.arms.find((x) => x.s === a.s)!.layer;
    R.cards.forEach((c, i) => { c.front = L.cards[i]!; });
    const f = frontLeg(R);
    if (f && L.front === -f) R.legs.reverse();
  }

  /** Steady the layers of `R` in place (`steadyLayers`, then `applyLayers`). */
  steady(R: Rig<A>, t: number, at: (u: number) => P) {
    this.applyLayers(R, this.steadyLayers(R, t, at));
  }

  /** The steadied draw layers of pose `p` at time t in the motion `at` (solved ahead of the frame). */
  steadyOf(p: P, t: number, at: (u: number) => P): Layers {
    return this.steadyLayers(this.rig(p), t, at);
  }

  /**
   * The ankle flex of a leg (rad, + toes down, - toes up): the turn of the foot about `foot.pivot` in `bootFrame`, from
   * the toe (+z) toward the sole (+y). A free foot points a little past the pose's pitch. A standing foot keeps its sole
   * at the pose's pitch to the floor (flat at pitch 0). A foot well under its standing height (a kneel) lies on its
   * instep: it points fully. The ankle range limits all three: past it the sole tilts.
   */
  footFlex(l: BodyLeg): number {
    const F = this.prop.foot;
    const f = bootFrame(l), ey = f.dir([0, 1, 0]), ez = f.dir([0, 0, 1]);
    // the toe (ez cos k + ey sin k) drops by sin(pitch): R cos(k - psi) = sin(pitch)
    const R = Math.hypot(ez[1], ey[1]), psi = Math.atan2(ey[1], ez[1]);
    const k = psi - Math.acos(Math.max(-1, Math.min(1, Math.sin(l.pitch) / Math.max(R, 1e-6))));
    const [free, flat] = [F.relax + l.pitch, Math.atan2(Math.sin(k), Math.cos(k))].map((x) => Math.max(-F.dorsi, Math.min(F.plantar, x))) as [number, number];
    // the floor holds the sole while the ankle is near its standing height, and the instep in a kneel
    const stand = 1 - smooth(clamp01(l.lift / F.stand)), kneel = smooth(clamp01((-l.lift - F.kneel[0]) / F.kneel[1]));
    const k0 = free + (flat - free) * stand;
    return k0 + (F.plantar - k0) * kneel;
  }

  /**
   * The roll of a foot about its toe axis (rad), after `footFlex`: the foot turns by Euler XYZ (-footFlex, 0, roll) in
   * `bootFrame`, so the roll comes first and leaves the toe where the flex puts it. The shaft follows the shin, so a
   * shin that leans to the side (knees knocked in or out, a wide stance, a weight shift) tips the sole onto one edge. A
   * standing foot rolls back until the sole lies level across: its cross axis is level in figure space. A free foot
   * keeps the shin's roll, and a kneel lies on its instep. The ankle's range (`foot.roll`) limits it: past it the sole
   * tilts.
   */
  footRoll(l: BodyLeg): number {
    const F = this.prop.foot;
    const f = bootFrame(l), a = -this.footFlex(l), ex = f.dir([1, 0, 0]), ey = f.dir([0, 1, 0]), ez = f.dir([0, 0, 1]);
    // the cross axis after the roll r and the flex: cos r ex + sin r (cos a ey + sin a ez); its figure y is 0 at
    // tan r = -ex.y / (cos a ey.y + sin a ez.y)
    const flat = Math.atan2(-ex[1], Math.cos(a) * ey[1] + Math.sin(a) * ez[1]);
    const stand = 1 - smooth(clamp01(l.lift / F.stand)), kneel = smooth(clamp01((-l.lift - F.kneel[0]) / F.kneel[1]));
    return Math.max(-F.roll, Math.min(F.roll, flat)) * stand * (1 - kneel);
  }

  /**
   * How far the boot slides down its shin (units along the +y of `bootFrame`) so that a standing boot stands on its
   * ground (`step`; y = 0 on the figure's ground). The rig holds a standing ankle point at `foot.ankle` over the ground
   * whatever the lean of the shin, but the shaft runs along the shin: a leaning shaft lifts its foot off the ground. The
   * boot then slides down until the lowest corner of its sole (turned by `footFlex` and `footRoll`) touches the ground.
   * A free foot slides by the plain difference of `foot.ankle` and `foot.boot`. The two blend over the first
   * `foot.stand` units of the ankle's real height over its standing height (a pose's foot target can be out of reach:
   * the leg then ends higher than `lift` says). A shin that lies near the floor (a kneel) does not slide: its boot lies
   * on its instep. The slide stays under `foot.slide` units.
   */
  bootDrop(l: BodyLeg): number {
    const F = this.prop.foot;
    const f = bootFrame(l), a = -this.footFlex(l), r = this.footRoll(l), [px, py, pz] = F.pivot;
    const ca = Math.cos(a), sa = Math.sin(a), cr = Math.cos(r), sr = Math.sin(r);
    // the lowest corner of the sole in figure space, with the boot at the ankle point: Rx(a) Rz(r) about the pivot
    let low = -Infinity;
    for (const z of [F.sole.heel, F.sole.toe]) for (const x of [-F.sole.half, F.sole.half]) {
      const dy = F.boot - py, dz = z - pz, X = x * cr - dy * sr, Y = x * sr + dy * cr;
      low = Math.max(low, f.apply([px + X, py + Y * ca - dz * sa, pz + Y * sa + dz * ca])[1]);
    }
    const ey = f.dir([0, 1, 0])[1], up = l.step - l.l.c[1] - F.ankle;
    const stand = (1 - smooth(clamp01(up / F.stand))) * smooth(clamp01((ey - 0.3) / 0.2));
    const floor = Math.max(F.ankle - F.boot, Math.min(F.slide, (l.step - low) / Math.max(ey, 0.3)));
    return floor * stand + (F.ankle - F.boot) * (1 - stand);
  }

  /**
   * The body part of the probe of `pve rig` (figure units): the joints (the spine marks, the arm and leg chains, the
   * ankle joints, the soles, the head cards), the arm and leg chains with their bone lengths, the draw layers that can
   * flip (arms, cards, the front leg), the soles with their anchors, and the ground under a figure that walks in place
   * (`p.travel`). A sole (`soleR`) is the point of the bottom of the boot under the ankle joint (`pivotR`, the joint
   * the foot turns on inside the boot), as the boot is drawn: turned about the joint by the ankle flex (`footFlex`) and
   * roll (`footRoll`), then slid down the shin (`bootDrop`). The joint is the sole's anchor: a planted foot that rolls
   * onto its heel or its toes keeps it over the same ground. The character adds its bodies, ends and cloth.
   */
  probe(R: Rig<A>, p?: P): Required<Pick<RigProbe, 'joints' | 'limbs' | 'layers' | 'soles' | 'anchors'>> & Pick<RigProbe, 'ground' | 'steps'> {
    const b = R.b, J = this.prop.joints, F = this.prop.foot, A = this.prop.arm, L = this.prop.leg;
    const joints: Record<string, V3> = {
      pelvis: b.pelvis.apply([0, J.pelvis, 0]), chest: b.chest.apply([0, J.chest, 0]), neck: b.neck.apply([0, this.prop.neckMark, 0]),
      head: b.head.apply([0, this.prop.headMid, 0]),
    };
    const limbs: NonNullable<RigProbe['limbs']> = [];
    for (const a of R.arms) {
      const n = a.s < 0 ? 'R' : 'L';
      joints[`shoulder${n}`] = a.l.a; joints[`elbow${n}`] = a.l.b; joints[`wrist${n}`] = a.l.c;
      limbs.push({ name: `arm${n}`, root: `shoulder${n}`, mid: `elbow${n}`, end: `wrist${n}`, l1: A.upper, l2: A.fore, ...(a.l.target ? { target: a.l.target } : {}) });
    }
    for (const l of R.legs) {
      const n = l.s < 0 ? 'R' : 'L';
      joints[`hip${n}`] = l.l.a; joints[`knee${n}`] = l.l.b; joints[`ankle${n}`] = l.l.c;
      const f = bootFrame(l), a = -this.footFlex(l), r = this.footRoll(l), [px, py, pz] = F.pivot, d = this.bootDrop(l);
      const dy = F.boot - py, Y = dy * Math.cos(r);
      // the joint, and the sole under it along the foot (Rx(a) Rz(r) about the joint, as `bootDrop` turns the sole)
      joints[`pivot${n}`] = f.apply([px, py + d, pz]);
      joints[`sole${n}`] = f.apply([px - dy * Math.sin(r), py + d + Y * Math.cos(a), pz + Y * Math.sin(a)]);
      limbs.push({ name: `leg${n}`, root: `hip${n}`, mid: `knee${n}`, end: `ankle${n}`, l1: L.thigh, l2: L.shin, ...(l.l.target ? { target: l.l.target } : {}) });
    }
    for (const c of R.cards) joints[c.name] = c.at;
    const layers: Record<string, number> = {};
    for (const a of R.arms) layers[`arm${a.s < 0 ? 'R' : 'L'}`] = a.layer;
    for (const c of R.cards) layers[c.name] = c.front ? 1 : 0;
    if (R.legs.length) layers.legFront = R.legs[R.legs.length - 1]!.s;
    const legs = R.legs.length > 0, anchors: Record<string, string> = legs ? { soleR: 'pivotR', soleL: 'pivotL' } : {};
    const steps = legs && (p?.stepR || p?.stepL) ? { steps: { soleR: p.stepR ?? 0, soleL: p.stepL ?? 0 } } : {};
    const out = { joints, limbs, layers, soles: legs ? ['soleR', 'soleL'] : [], anchors, ...steps };
    if (!p?.travel) return out;
    // the ground moves back along the root's forward (level) by the distance walked
    const fw = b.root.dir([0, 0, 1]), h = Math.hypot(fw[0], fw[2]) || 1;
    return { ...out, ground: [(-fw[0] / h) * p.travel, 0, (-fw[2] / h) * p.travel] };
  }
}
