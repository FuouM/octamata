// The hand of a figure: one skeleton, a solve on the body, a Canvas2D painter, a GPU painter and a part. The numbers
// of one hand (its size, its fingers, its palm, the sleeve round the forearm, its look) are a `HandDef`. The engine
// has no character's hand: a character gives its own definition, the mannequin a plain one (`plainHand`).
//   skeleton  the finger chains (`fingerJoints`) that the mesh is built on, and spheres that fill the palm and the
//             fingers (`handBalls`). The mesh and the solve read the same bones.
//   solve     `solveHandRig` puts a hand on the body (a contact: the palm lies on the surface, the wrist turns to its
//             normal, the fingers curl until they rest on it) or keeps it a margin off (the wrist moves out along the
//             normal). The arm takes the new wrist by 2-bone IK. Pure: the same pose gives the same hand. The body is
//             the volumes of `figure/volumes`. `settleHands` makes the `hands` hook of `figure/body` from a
//             definition, the contacts of a character (`HandContacts`: where a palm lies on the head, the face, the
//             hip) and its volumes.
//   2D        `paintHand2d`: the flat hand of `solveHand` (`../puppet`): one outline round the palm and the fingers,
//             a crease, the curled fingers over the palm, the clefts.
//   GPU       `makeHand` builds a hand of cel-shaded meshes (a sculpted palm, one swept tube for each finger, an
//             inverted ink hull), `poseHand` places it again. `HandMeshes` keeps the built hands of one figure
//             instance by their shape, for the figure layer (`flatten`).
//   part      `handPart`: the hands as a part of a character (`figure/part`).
// Space: figure space (`figure/proportions`). Hand space: wrist at the origin, +y along the fingers, +x toward the
// thumb (before the mirror of a side), +z out of the palm. Hand units times `HandDef.scale` are figure units.
import * as THREE from 'three';
import {
  add3, capsule, clockwise, cross3, dot3, handPose, ik2, lerp3, limbFrame, mul3, norm3 as unitOrZero, solveHand, sub3, Xf,
  type HandPose, type HandPreset, type V3,
} from '../puppet';
import { debugColor, rigDebug } from '../rig';
import { clamp01, smooth } from '../util';
import type { BodyArm, BodyLeg, Bones, FigurePose, Limb } from './body';
import { flatten, glf, tintPiece } from './gpu';
import { lw, type Ink } from './ink';
import { line, type Q } from './paint2d';
import { ARM_HAND, armPush, type FigureSolve, type Part, type PartTag } from './part';
import type { FigureStyle, RGB } from './style';
import { ALL, ARMS, bodyDist, capVol, deepest, DRAPE, HEAD, LEGS, TRUNK, type Hit, type Vol } from './volumes';

// Not the engine norm3 (`unitOrZero`): that one gives [0, 0, 0] for a length up to 1e-12. This one scales any
// non-zero vector.
const norm3 = (a: V3): V3 => {
  const l = Math.sqrt(a[0] * a[0] + a[1] * a[1] + a[2] * a[2]) || 1;
  return [a[0] / l, a[1] / l, a[2] / l];
};

const TAU = Math.PI * 2;

// ---------- the definition ----------

/** A finger chain (hand space): its root inside the palm's knuckle ridge, the lengths of its three bones, its radius
 *  at the root, the two middle joints and the tip. */
export interface FingerDef {
  base: V3;
  l1: number;
  l2: number;
  l3: number;
  r: readonly [number, number, number, number];
  thumb?: boolean;
}

/** The look of the GPU hand: linear colours for the final picture of a cel-shaded board (`sheetMat` turns them into
 *  sheet bytes), the light (view space), the two steps of the shading (`n · L` over `steps[0]` lit, over `steps[1]`
 *  shade, else deep: skin, or a glove in other colours), and the ink of the hull. */
export interface HandLook {
  light: V3;
  lit: RGB;
  shade: RGB;
  deep: RGB;
  steps: readonly [number, number];
  ink: RGB;
}

/** The numbers of one hand. */
export interface HandDef {
  /** Hand units to figure units (the GPU hand and the solve). */
  scale: number;
  /** The five finger chains, the thumb first. */
  fingers: readonly FingerDef[];
  /** The palm: its width (x) and its length (y) as parts of the engine's palm (a heel 13 units wide, knuckles 18
   *  units from the wrist). */
  palm: { width: number; length: number };
  /** The forearm as spheres from the elbow (0) to the wrist (1): t and the radius of the sleeve (figure units). The
   *  solve keeps them off the body. */
  fore: readonly (readonly [number, number])[];
  /** The other arm as volumes (its sleeve) that a hand keeps clear of: the radii at the shoulder and the elbow, at
   *  the elbow and the wrist, and their pad (figure units). */
  sleeve: { upper: readonly [number, number]; fore: readonly [number, number]; pad: number };
  /** The outline: the width of the 2D ink line round the hand and of the GPU hull (units, times the ink factor). */
  line: number;
  /** The Canvas2D hand (`solveHand` of `../puppet`, its own flat skeleton): its scale, and how much it grows as the
   *  forearm points at the camera (the camera is orthographic). */
  flat: { scale: number; boost: number };
  look: HandLook;
}

// ---------- the skeleton ----------

/** A point of a smooth C1 rounded spline through the 4 finger joints `[p0, p1, p2, p3]` at t (0..1), and its radius. */
export function sampleFingerChain(pts: readonly [V3, V3, V3, V3], r: readonly [number, number, number, number], t: number): { p: V3; rad: number } {
  const seg = Math.min(2, Math.floor(t * 3));
  const u = t * 3 - seg;
  const p0 = pts[0], p1 = pts[1], p2 = pts[2], p3 = pts[3];
  const lerpV = (a: V3, b: V3, w: number): V3 => [a[0] + (b[0] - a[0]) * w, a[1] + (b[1] - a[1]) * w, a[2] + (b[2] - a[2]) * w];
  const rad = r[seg]! + (r[seg + 1]! - r[seg]!) * u;
  const quad = (a: V3, c: V3, b: V3, w: number): V3 => {
    const c0 = (1 - w) * (1 - w), c1 = 2 * (1 - w) * w, c2 = w * w;
    return [c0 * a[0] + c1 * c[0] + c2 * b[0], c0 * a[1] + c1 * c[1] + c2 * b[1], c0 * a[2] + c1 * c[2] + c2 * b[2]];
  };
  const f = 0.26;
  if (seg === 0) {
    if (u < 1 - f) return { p: lerpV(p0, p1, u), rad };
    return { p: quad(lerpV(p0, p1, 1 - f), p1, lerpV(p1, p2, f), (u - (1 - f)) / (2 * f)), rad };
  }
  if (seg === 1) {
    if (u < f) return { p: quad(lerpV(p0, p1, 1 - f), p1, lerpV(p1, p2, f), (u + f) / (2 * f)), rad };
    if (u > 1 - f) return { p: quad(lerpV(p1, p2, 1 - f), p2, lerpV(p2, p3, f), (u - (1 - f)) / (2 * f)), rad };
    return { p: lerpV(p1, p2, u), rad };
  }
  if (u < f) return { p: quad(lerpV(p1, p2, 1 - f), p2, lerpV(p2, p3, f), (u + f) / (2 * f)), rad };
  return { p: lerpV(p2, p3, u), rad };
}

/** The 4 joints `[base, PIP, DIP, tip]` of finger `i` of `def` with curl `curl` (default: the pose's own) and its
 *  spread. */
export function fingerJoints(def: HandDef, i: number, pose: HandPose, curlIn?: number): [V3, V3, V3, V3] {
  const fm = def.fingers[i]!;
  const curl = clamp01(curlIn ?? pose.curl[i] ?? 0);
  const sp = pose.spread[i] ?? 0;
  const p0 = fm.base;

  if (fm.thumb) {
    // Open thumb: smoothly abducts outward (+x, +y, gentle +z).
    // Curled thumb (fist/point/peace): CMC rises forward along side of index knuckle, then proximal & distal
    // wrap horizontally across (-x) snugly over the front of the curled fingers (never poking out in +z!).
    const openAb = 0.46 + sp * 0.34;
    const d1Open = norm3([Math.sin(openAb), Math.cos(openAb), 0.22]);
    const d2Open = norm3([Math.sin(openAb - 0.12), Math.cos(openAb - 0.12), 0.18]);
    const d3Open = norm3([Math.sin(openAb - 0.18), Math.cos(openAb - 0.18), 0.10]);

    const d1Fist = norm3([0.36, 0.52, 0.77]); // CMC rises forward to clear curled index
    const d2Fist = norm3([-0.82, 0.20, 0.54]); // proximal wraps cleanly over front of index/middle
    const d3Fist = norm3([-0.96, -0.08, -0.22]); // distal tucks snugly across curled middle finger

    const mixDir = (a: V3, b: V3, w: number): V3 => norm3([a[0] + (b[0] - a[0]) * w, a[1] + (b[1] - a[1]) * w, a[2] + (b[2] - a[2]) * w]);
    const w = curl * curl * (3 - 2 * curl);
    const p1 = add3(p0, mul3(mixDir(d1Open, d1Fist, w), fm.l1));
    const p2 = add3(p1, mul3(mixDir(d2Open, d2Fist, w), fm.l2));
    const p3 = add3(p2, mul3(mixDir(d3Open, d3Fist, w), fm.l3));
    return [p0, p1, p2, p3];
  }

  const sa = sp * 0.34 * (1 - curl * 0.7);
  // a curled index, ring and little finger lean toward the middle one
  const conv = (i === 1 ? -0.04 : i === 3 ? 0.04 : i === 4 ? 0.09 : 0) * curl;
  // seat the MCP knuckle slightly deeper into the palm as it curls so the back of the hand flows into the knuckles
  const k0: V3 = [p0[0], p0[1] - 0.9 * curl, p0[2] - 0.35 * curl];
  const c1 = curl * 1.48;
  const c2 = c1 + curl * 1.48;
  const c3 = c2 + curl * 0.72;
  const dir = (a: number, sAng: number): V3 => norm3([Math.sin(sAng) * Math.cos(a), Math.cos(sAng) * Math.cos(a), Math.sin(a)]);
  const p1 = add3(k0, mul3(dir(c1, sa), fm.l1));
  const p2 = add3(p1, mul3(dir(c2, sa * 0.45 + conv), fm.l2));
  const p3 = add3(p2, mul3(dir(c3, sa * 0.2 + conv), fm.l3));
  return [k0, p1, p2, p3];
}

/** The palm spheres of the engine's palm (hand space, x before the mirror, y): they fill the palm block from its heel
 *  to the knuckles. */
const PALM_BALLS: readonly (readonly [number, number])[] = [
  [-4.6, 2.5], [0, 2.5], [4.6, 2.5], [-4.6, 9.5], [0, 9.5], [4.6, 9.5], [-4.6, 15.5], [0, 15.5], [4.6, 15.5],
];
const PALM_Z = -0.4, PALM_R = 4.6;
/** Places along a finger chain that carry a sphere (the root lies inside the palm), and the fingertip after them. */
const FINGER_T = [0.4, 0.7, 1] as const;
/** Spheres per finger. */
const PER_FINGER = FINGER_T.length + 1;
/** The middle of the palm's face (hand space): the point that lies on a surface the palm touches. */
const PALM_FACE: V3 = [0, 9, 3.8];
/** The palm's face at its heel and at its knuckles: they set the plane of a palm on a curved surface. */
const PALM_SPAN: readonly V3[] = [[0, 1, 3.8], [0, 9, 3.8], [0, 17, 3.8]];

/** The spheres of a hand of `def`: the palm, then each finger (thumb first). */
export const ballCount = (def: HandDef) => PALM_BALLS.length + def.fingers.length * PER_FINGER;

/** A point of the engine's palm (hand space) on the palm of `def`. */
const palmAt = (def: HandDef, q: V3): V3 => [q[0] * def.palm.width, q[1] * def.palm.length, q[2]];

/** The spheres of finger i at curl `curl` into `out` (x, y, z, r each; hand space, mirrored by `mx`) at sphere `at`. */
function fingerBalls(def: HandDef, i: number, pose: HandPose, curl: number, mx: number, out: Float64Array, at: number) {
  const fm = def.fingers[i]!, j = fingerJoints(def, i, pose, curl);
  let o = at * 4;
  for (const t of FINGER_T) {
    const s = sampleFingerChain(j, fm.r, t);
    out[o++] = mx * s.p[0]; out[o++] = s.p[1]; out[o++] = s.p[2]; out[o++] = s.rad;
  }
  // the fingertip dome past the last joint
  const d = norm3([j[3][0] - j[2][0], j[3][1] - j[2][1], j[3][2] - j[2][2]]), r3 = fm.r[3];
  out[o++] = mx * (j[3][0] + d[0] * r3 * 0.6); out[o++] = j[3][1] + d[1] * r3 * 0.6; out[o++] = j[3][2] + d[2] * r3 * 0.6; out[o++] = r3;
}

/**
 * The spheres that fill a hand of `pose` on side `s` (hand space; x, y, z, r each, `ballCount` of them). The mesh of
 * `makeHand` mirrors x by s (a figure's right hand has its thumb on -x), so these do too.
 */
export function handBalls(def: HandDef, pose: HandPose, s: -1 | 1, out: Float64Array = new Float64Array(ballCount(def) * 4)): Float64Array {
  let o = 0;
  const pw = def.palm.width, pl = def.palm.length;
  for (const [x, y] of PALM_BALLS) { out[o++] = s * (x * pw); out[o++] = y * pl; out[o++] = PALM_Z; out[o++] = PALM_R; }
  for (let i = 0; i < def.fingers.length; i++) fingerBalls(def, i, pose, pose.curl[i] ?? 0, s, out, PALM_BALLS.length + i * PER_FINGER);
  return out;
}

/** Spheres `from..to` of `loc` (hand space) through frame F at scale k into `out` (figure space). */
export function placeBalls(F: Xf, k: number, loc: Float64Array, out: Float64Array, from = 0, to = loc.length / 4) {
  const m = F.m, t = F.t;
  for (let i = from; i < to; i++) {
    const o = i * 4, x = loc[o]! * k, y = loc[o + 1]! * k, z = loc[o + 2]! * k;
    out[o] = m[0]! * x + m[1]! * y + m[2]! * z + t[0];
    out[o + 1] = m[3]! * x + m[4]! * y + m[5]! * z + t[1];
    out[o + 2] = m[6]! * x + m[7]! * y + m[8]! * z + t[2];
    out[o + 3] = loc[o + 3]! * k;
  }
}

/**
 * The wrist turn of a pose as a matrix (row-major): the turn `poseHand` gives the hand's wrist group (three.js
 * Euler order YXZ: pitch about x, roll about y and yaw about z, the last two mirrored by the model's side `side`).
 */
export function wristTurn(pose: HandPose, side: number): number[] {
  const a = pose.pitch ?? 0, b = (pose.roll ?? 0) * side, c = (pose.yaw ?? 0) * side;
  const ca = Math.cos(a), sa = Math.sin(a), cb = Math.cos(b), sb = Math.sin(b), cc = Math.cos(c), sc = Math.sin(c);
  // Ry(b) Rx(a) Rz(c)
  return [
    cb * cc + sb * sa * sc, -cb * sc + sb * sa * cc, sb * ca,
    ca * sc, ca * cc, -sa,
    -sb * cc + cb * sa * sc, sb * sc + cb * sa * cc, cb * ca,
  ];
}

// ---------- the solve ----------

/** A contact the pose asks for: the volumes the palm lies on, its weight 0..1, the point (figure space) whose nearest
 *  surface point the middle of the palm goes to, and the way the fingers point (laid onto the surface). Both come
 *  from the pose, not from the arm: a solved arm solves to itself. `near` (an IK target that comes near the body):
 *  the weight fades out as that point leaves the surface (`REACH_NEAR`). */
export interface HandTouch { mask: number; w: number; at: V3; u: V3; near?: boolean }

/** An arm to solve: the shoulder, elbow and wrist of its pose, its side, the bone lengths, the hand's pose (its wrist
 *  turn in `pitch`, `roll`, `yaw`), the front hint of a free hand (`limbFrame`), the bend axis of the arm the pose gives
 *  (`bend`: the normal of its shoulder-elbow-wrist plane, wrist × elbow from the shoulder; every IK of the solve keeps
 *  the elbow on that side), a contact the pose asks for, and a grip: the frame of a hand that holds a prop (figure
 *  space, the wrist at its origin; the hand takes it, the arm reaches its wrist). */
export interface ArmIn {
  S: V3; E: V3; W: V3; s: -1 | 1; l1: number; l2: number; pose: HandPose; hint: V3; bend: V3;
  touch?: HandTouch;
  grip?: Xf;
}

/** The bend axis of an arm S-E-W (`ArmIn.bend`): the normal of its plane, (W - S) × (E - S). */
export function bendAxis(S: V3, E: V3, W: V3): V3 {
  return norm3(cross3([W[0] - S[0], W[1] - S[1], W[2] - S[2]], [E[0] - S[0], E[1] - S[1], E[2] - S[2]]));
}

/** A solved hand: the arm to it, the hand's frame (figure space, the wrist turn in it), its pose without a wrist turn
 *  (the fingers curled to the surface), how much it touches (0..1), whether the wrist left the arm's own place, and
 *  whether it holds a prop (`ArmIn.grip`). */
export interface HandOut { E: V3; W: V3; frame: Xf; pose: HandPose; touch: number; moved: boolean; gripped: boolean }

/** The space between a palm and a surface it lies on, and the margin of a hand from the body (units). */
const PALM_GAP = 1.2, MARGIN = 1.5;
/** The depth (units) under which a hand counts as clear of the body: the push-out stops there. */
const CLEAR = 0.25;
/** A wrist that an IK target brings this near a surface (units) puts its palm on it, fully at `REACH_NEAR - 30`: a
 *  hand reached to a knee lies on the knee (the palm is a hand's thickness and half its length from the wrist). */
const REACH_NEAR = 80;
/** The most a finger curls past its pose to rest on a surface. */
const CURL_MAX = 0.85;

/** The scratch arrays of the solve of a hand definition (the hand in hand space and in figure space, the forearm). */
const SCRATCH = new WeakMap<HandDef, { loc: Float64Array; wld: Float64Array; fw: Float64Array }>();
const scratchOf = (def: HandDef) => {
  let s = SCRATCH.get(def);
  if (!s) {
    const n = ballCount(def) * 4;
    SCRATCH.set(def, (s = { loc: new Float64Array(n), wld: new Float64Array(n), fw: new Float64Array(def.fore.length * 4) }));
  }
  return s;
};
const H1: Hit = { d: 0, n: [0, 0, 0], vol: -1 }, H2: Hit = { d: 0, n: [0, 0, 0], vol: -1 };
/** The sum of the normals of the spheres inside, each times its depth (`deepest` adds to it; `depth` clears it). */
const PUSH: V3 = [0, 0, 0];

const frameOf = (ex: V3, ey: V3, ez: V3, t: V3) => new Xf([ex[0], ey[0], ez[0], ex[1], ey[1], ez[1], ex[2], ey[2], ez[2]], t);
const col = (F: Xf, i: number): V3 => [F.m[i]!, F.m[3 + i]!, F.m[6 + i]!];

/** The frame of a hand that lies on a surface of normal N: the palm (+z) against it, the fingers (+y) along `u` laid
 *  onto the surface, at origin t. */
function onSurface(N: V3, u: V3, t: V3): Xf {
  let ey: V3 = [u[0] - N[0] * dot3(u, N), u[1] - N[1] * dot3(u, N), u[2] - N[2] * dot3(u, N)];
  if (Math.hypot(ey[0], ey[1], ey[2]) < 1e-6) ey = Math.abs(N[1]) < 0.9 ? [0, 1, 0] : [0, 0, 1];
  ey = norm3(ey);
  const ez: V3 = [-N[0], -N[1], -N[2]], ex = norm3(cross3(ey, ez));
  return frameOf(ex, ey, ez, t);
}

/** Frame F moved so that its hand-space point q (scaled by k) lands on figure point P. */
function moveTo(F: Xf, k: number, q: V3, P: V3): Xf {
  const at = F.apply(mul3(q, k));
  return new Xf(F.m, [F.t[0] + P[0] - at[0], F.t[1] + P[1] - at[1], F.t[2] + P[2] - at[2]]);
}

/** The arm to wrist target T: 2-bone IK from the shoulder, the elbow turning about the bend axis of the arm the pose
 *  gave (`hinge`, the normal of its shoulder-elbow-wrist plane): the arm keeps its plane as the wrist moves, and an
 *  arm solved again keeps it too. */
function reach(a: ArmIn, T: V3, hinge: V3): { E: V3; W: V3 } {
  const r = ik2({ root: a.S, target: T, l1: a.l1, l2: a.l2, hinge, soft: 0.03 });
  return { E: r.mid, W: r.end };
}

/**
 * Put a hand of `def` on the body or keep it off. A contact (`touch`): the palm's plane is the mean of the surface
 * normals under its heel, middle and knuckles; the fingers point along `touch.u` (or the hand's own way) laid onto
 * that plane; the palm lies `PALM_GAP` off the surface; each finger curls (up to `CURL_MAX`) until its tip rests on
 * the surface. Then every hand keeps `MARGIN` off all the volumes (`deepest`, up to 8 rounds); the forearm of a hand
 * on a surface may lie on that surface as much as the hand touches it. The arm reaches each new wrist by 2-bone IK;
 * a free hand follows its forearm. A grip (`grip`, over a contact): the hand takes the grip's frame and its pose's
 * curls, the arm reaches its wrist; the margin moves it as a hand on a surface (it keeps its turn).
 */
export function solveHandRig(def: HandDef, a: ArmIn, vols: readonly Vol[]): HandOut {
  const k = def.scale, s = a.s, Rw = new Xf(wristTurn(a.pose, -s)), nb = ballCount(def), np = PALM_BALLS.length;
  const { loc: LOC, wld: WLD, fw: FW } = scratchOf(def);
  const face = palmAt(def, PALM_FACE), span = PALM_SPAN.map((q) => palmAt(def, q));
  const free = (E: V3, W: V3) => limbFrame(E, W, a.hint).mul(Rw);
  let E = a.E, W = a.W, F = free(E, W), moved = false;
  const curl = a.pose.curl.slice() as HandPose['curl'];
  const hinge = a.bend;

  // ---- the contact
  let w = 0, mask = 0;
  if (a.touch && a.touch.w > 0) {
    mask = a.touch.mask;
    w = clamp01(a.touch.w);
    if (a.touch.near) {
      const at = a.touch.at, d = bodyDist(vols, mask, at[0], at[1], at[2], H1);
      w *= smooth((REACH_NEAR - d) / 30);
      // a thigh under the skirt is out of the hand's reach: the skirt is in the way
      if (w > 0 && vols[H1.vol]!.mask === LEGS && bodyDist(vols, DRAPE, at[0], at[1], at[2], H2) < 0) w = 0;
    }
  }
  if (w > 0.001) {
    // the palm on the surface under the point the pose names, from there alone: the arm it came on does not change
    // where it lies, so a solved pose solves to itself
    const at = a.touch!.at, u = a.touch!.u;
    const d = bodyDist(vols, mask, at[0], at[1], at[2], H1);
    const foot: V3 = [at[0] - H1.n[0] * d, at[1] - H1.n[1] * d, at[2] - H1.n[2] * d];
    let Nn: V3 = [H1.n[0], H1.n[1], H1.n[2]];
    let G = moveTo(onSurface(Nn, u, [0, 0, 0]), k, face, [foot[0] + Nn[0] * PALM_GAP, foot[1] + Nn[1] * PALM_GAP, foot[2] + Nn[2] * PALM_GAP]);
    // the palm's plane: the mean of the normals under its heel, middle and knuckles, a few rounds
    for (let it = 0; it < 4; it++) {
      const N: V3 = [0, 0, 0];
      for (const q of span) {
        const P = G.apply(mul3(q, k));
        bodyDist(vols, mask, P[0], P[1], P[2], H1);
        N[0] += H1.n[0]; N[1] += H1.n[1]; N[2] += H1.n[2];
      }
      Nn = norm3(N);
      G = moveTo(onSurface(Nn, u, G.t), k, face, [foot[0] + Nn[0] * PALM_GAP, foot[1] + Nn[1] * PALM_GAP, foot[2] + Nn[2] * PALM_GAP]);
    }
    // the palm's own spheres out of the surface it lies on (a curved surface under a flat palm)
    handBalls(def, a.pose, s, LOC);
    placeBalls(G, k, LOC, WLD, 0, np);
    const dp = deepest(vols, mask, WLD, 0, np, PALM_GAP, H1, H2, PUSH);
    if (dp > 0) G = new Xf(G.m, [G.t[0] + H2.n[0] * dp, G.t[1] + H2.n[1] * dp, G.t[2] + H2.n[2] * dp]);
    // the fingers rest on the surface: each curls until its spheres touch it (the thumb keeps its pose)
    for (let i = 1; i < def.fingers.length; i++) {
      const c0 = a.pose.curl[i] ?? 0, at = np + i * PER_FINGER;
      const clear = (c: number) => {
        fingerBalls(def, i, a.pose, c, s, LOC, at);
        placeBalls(G, k, LOC, WLD, at, at + PER_FINGER);
        return -deepest(vols, mask, WLD, at, at + PER_FINGER, PALM_GAP, H1, H2, PUSH);
      };
      let c = c0;
      if (clear(c0) > 0 && c0 < CURL_MAX) {
        let lo = c0, hi = CURL_MAX;
        if (clear(hi) > 0) lo = hi;
        else for (let j = 0; j < 7; j++) { const mid = (lo + hi) / 2; if (clear(mid) > 0) lo = mid; else hi = mid; }
        // on the 0.05 grid of the hand meshes (`handKey`), never past the touch
        c = Math.max(c0, Math.floor(lo * 20) / 20);
      }
      curl[i] = c0 + (c - c0) * w;
    }
    // blend from the free hand: the place and the axes (made orthonormal again)
    if (w < 1) {
      const ly = (i: number) => { const f = col(F, i), g = col(G, i); return [f[0] + (g[0] - f[0]) * w, f[1] + (g[1] - f[1]) * w, f[2] + (g[2] - f[2]) * w] as V3; };
      const ey = norm3(ly(1)), ex = norm3(cross3(ey, ly(2))), ez = cross3(ex, ey);
      G = frameOf(ex, ey, ez, [F.t[0] + (G.t[0] - F.t[0]) * w, F.t[1] + (G.t[1] - F.t[1]) * w, F.t[2] + (G.t[2] - F.t[2]) * w]);
    }
    const r = reach(a, G.t, hinge);
    E = r.E; W = r.W; moved = true;
    F = new Xf(G.m, W);
  }

  // ---- the grip: the hand as the prop holds it, the arm to its wrist
  if (a.grip) {
    const r = reach(a, a.grip.t, hinge);
    E = r.E; W = r.W; moved = true;
    F = new Xf(a.grip.m, W);
  }
  const held = w > 0.001 || !!a.grip;

  // ---- the margin: the hand and the forearm stay off every volume. Each round moves the wrist out along the mean
  // normal of all the spheres inside (two volumes that hold the hand between them push it out between them), by the
  // least distance that clears them (bisection), so a hand that only grazes the cloth stays close to it. A free hand
  // turns with its forearm, a hand on a surface keeps its turn. A clear hand does not move: a solved pose solves to
  // itself
  const pose: HandPose = { ...a.pose, curl, pitch: 0, roll: 0, yaw: 0 };
  handBalls(def, pose, s, LOC);
  const fm = ALL & ~ARMS & ~HEAD & ~mask, FORE = def.fore;
  // the depth of the hand and the forearm at arm E, W and hand frame G (`PUSH` holds their normals)
  const depth = (E: V3, W: V3, G: Xf) => {
    PUSH[0] = 0; PUSH[1] = 0; PUSH[2] = 0;
    placeBalls(G, k, LOC, WLD, 0, nb);
    let d = deepest(vols, ALL, WLD, 0, nb, MARGIN, H1, H2, PUSH);
    FORE.forEach(([t, r], i) => {
      FW[i * 4] = E[0] + (W[0] - E[0]) * t; FW[i * 4 + 1] = E[1] + (W[1] - E[1]) * t; FW[i * 4 + 2] = E[2] + (W[2] - E[2]) * t; FW[i * 4 + 3] = r;
    });
    // the forearm keeps off the body and the clothes; next to the head it may pass through the soft hair, and it may
    // lie on the surface its hand lies on as much as the hand touches it
    d = Math.max(d, deepest(vols, fm, FW, 0, FORE.length, MARGIN, H1, H2, PUSH));
    if (mask & ~HEAD) d = Math.max(d, deepest(vols, mask & ~HEAD, FW, 0, FORE.length, MARGIN, H1, H2, PUSH, 1 - w));
    return d;
  };
  let d = depth(E, W, F);
  for (let it = 0; it < 8 && d > CLEAR; it++) {
    // across the forearm only: a push along it slides the arm through the shoulder's reach and clears nothing
    const fd = norm3([W[0] - E[0], W[1] - E[1], W[2] - E[2]]), pf = dot3(PUSH, fd);
    const pp: V3 = [PUSH[0] - fd[0] * pf, PUSH[1] - fd[1] * pf, PUSH[2] - fd[2] * pf];
    const n = Math.hypot(pp[0], pp[1], pp[2]) > 1e-6 ? norm3(pp) : norm3(PUSH), W0 = W, F0 = F;
    const at = (m: number) => {
      const r = reach(a, [W0[0] + n[0] * m, W0[1] + n[1] * m, W0[2] + n[2] * m], hinge);
      const G = held ? new Xf(F0.m, r.W) : free(r.E, r.W);
      return { E: r.E, W: r.W, F: G, d: depth(r.E, r.W, G) };
    };
    // the step that clears: grown from the depth until it clears (or 4 times the depth), then the least by bisection
    let lo = 0, hi = d + CLEAR, best = at(hi);
    for (let j = 0; j < 3 && best.d > CLEAR; j++) { lo = hi; hi *= 1.6; best = at(hi); }
    if (best.d <= CLEAR) {
      for (let j = 0; j < 7; j++) {
        const mid = (lo + hi) / 2, q = at(mid);
        if (q.d <= CLEAR) { hi = mid; best = q; } else lo = mid;
      }
    }
    E = best.E; W = best.W; F = best.F; moved = true;
    d = depth(E, W, F);
  }
  return { E, W, frame: F, pose, touch: w, moved, gripped: !!a.grip };
}

// ---------- the hands on the body (the `hands` hook of `figure/body`) ----------

/** A hand shape: a preset of `../puppet` or a pose of its own. */
export type HandShape = HandPreset | HandPose;

/** The pose fields of the hands. */
export interface HandParams {
  /** Closed hands (shorthand for handR/handL = 'fist'). */
  fistR?: boolean; fistL?: boolean;
  /** The hand shapes: a preset (open, fist, spread, point, peace, grab, pinch, wave, flat) or a pose. */
  handR?: HandShape; handL?: HandShape;
  /** The way the palm of a free hand faces (chest space), over the hand's own. */
  handHintR?: V3; handHintL?: V3;
  /** The wrist flex (rad, + curls inward, - bends back for pushing or waving). */
  wristR?: number; wristL?: number;
}

/** The hand data of an arm of a rig (`BodyOpts.arm`): the shape, the wrist flex, and the hand `settleHands` solved. */
export interface HandArm { handKind: HandShape; wrist: number; hand: HandOut | null }

/** The `arm` hook of `figure/body`: the hand fields of a pose for side s. */
export function handArm(s: -1 | 1, p: HandParams): HandArm {
  const fist = (s < 0 ? p.fistR : p.fistL) ?? false;
  return { handKind: (s < 0 ? p.handR : p.handL) ?? (fist ? 'fist' : 'open'), wrist: (s < 0 ? p.wristR : p.wristL) ?? 0, hand: null };
}

/** A place where a palm lies on the body: its bone, the point (bone space) whose nearest surface point the middle of
 *  the palm goes to, and the way the fingers point (bone space), each for the right hand and the left hand. */
export interface HandContact {
  bone: 'head' | 'chest' | 'pelvis';
  at: readonly [V3, V3];
  u: readonly [V3, V3];
}

/** A hand on the hip (akimbo): it settles fully within `near - span` units of the trunk and not at all past `near`,
 *  and only while the forearm points in toward the middle (the cosine over `inward[0]`, fully at `inward[0] +
 *  inward[1]`). A swinging arm moves in front and behind, not in: it never settles. */
export interface HipContact extends HandContact {
  near: number;
  span: number;
  inward: readonly [number, number];
}

/** Where the palms of a character lie: over the ears and on the face (`handsTo` of the pose), on the hip. */
export interface HandContacts { ears?: HandContact; face?: HandContact; hip?: HipContact }

/**
 * The contact of an arm (`solveHandRig`): a hand held to the head (`handsTo`) lies on its contact (`ears`, `face`);
 * a hand at its IK target with `touchR`/`touchL` lies on the trunk or the legs under its wrist; a hand on the hip
 * presses its palm on the hip contact as much as the arm folds in to it (`HipContact`). `l` is the arm of the pose,
 * `inward` the way to the middle (figure space).
 */
export function handContact(b: Bones, p: FigurePose, l: Limb, s: -1 | 1, inward: V3, vols: readonly Vol[], C: HandContacts): { touch?: HandTouch } {
  const i = s < 0 ? 0 : 1;
  const on = (c: HandContact, mask: number, w: number): { touch: HandTouch } => ({ touch: { mask, w, at: b[c.bone].apply(c.at[i]!), u: b[c.bone].dir(c.u[i]!) } });
  if (p.handsTo === 'ears' && C.ears) return on(C.ears, HEAD, p.handsW ?? 1);
  if (p.handsTo === 'face' && C.face) return on(C.face, HEAD, p.handsW ?? 1);
  const target = s < 0 ? p.reachR : p.reachL;
  if (target) {
    // the IK target of the pose, the fingers on along the reach from the shoulder
    const at = b.root.apply(target);
    return { touch: { mask: TRUNK | LEGS, w: (s < 0 ? p.touchR : p.touchL) ?? 0, at, u: unitOrZero(sub3(at, l.a)), near: true } };
  }
  const h = C.hip;
  if (!h) return {};
  const W = l.c, fd = unitOrZero(sub3(W, l.b));
  const w = smooth((h.near - bodyDist(vols, TRUNK, W[0], W[1], W[2])) / h.span) * smooth((fd[0] * inward[0] + fd[1] * inward[1] + fd[2] * inward[2] - h.inward[0]) / h.inward[1]);
  return w > 0 ? on(h, TRUNK, w) : {};
}

/** What `settleHands` needs of a character. */
export interface HandsSpec<P extends FigurePose & HandParams> {
  def: HandDef;
  /** The upper arm and the forearm (`Proportions.arm`). */
  arm: { upper: number; fore: number };
  contacts: HandContacts;
  /** The volumes of the body and its clothes for a pose (the other arm's sleeve is added). */
  vols(b: Bones, legs: readonly BodyLeg[]): Vol[];
  /** The front hint of a free hand of the character (figure space), when the pose gives no `handHint`; none: the
   *  palm faces down and in, the relaxed turn of a forearm. */
  hint?(b: Bones, p: P, s: -1 | 1): V3 | undefined;
  /** The frame of a hand of side s that holds a prop (figure space, the wrist at its origin; `ArmIn.grip`); none: the
   *  hand is not held. */
  grip?(b: Bones, p: P, s: -1 | 1): Xf | undefined;
}

/**
 * The `hands` hook of `figure/body`: each hand on the body (`solveHandRig`, `handContact`). The arms the pose gives
 * (`raw`, before the hands meet the body) give the bend axis, the contact and the other arm's sleeve, never the arms
 * passed in, so solved arms solve to themselves. A free hand faces its palm down and in toward the middle, the
 * relaxed turn of a forearm (or as the pose or the character's `hint` says); the wrist flex of the pose bends it
 * from there. A held hand (the character's `grip`) takes the grip's frame.
 */
export function settleHands<P extends FigurePose & HandParams>(h: HandsSpec<P>) {
  const { def, contacts } = h, sl = def.sleeve;
  return (b: Bones, p: P, arms: (BodyArm & HandArm)[], legs: readonly BodyLeg[]) => {
    const vols = h.vols(b, legs);
    const rawOf = (s: -1 | 1) => arms.find((a) => a.s === s)!.raw;
    for (const a of arms) {
      const s = a.s, q = rawOf(s), o = rawOf(-s as -1 | 1);
      const inward = b.chest.dir([-s, 0, 0]), base = handPose(a.handKind);
      const own = s < 0 ? p.handHintR : p.handHintL;
      const hint: V3 = own ? b.chest.dir(own) : h.hint?.(b, p, s) ?? [inward[0] * 0.6, 1 + inward[1] * 0.6, inward[2] * 0.6];
      const grip = h.grip?.(b, p, s);
      const r = solveHandRig(def, {
        S: a.l.a, E: a.l.b, W: a.l.c, s, l1: h.arm.upper, l2: h.arm.fore,
        pose: { ...base, pitch: (base.pitch ?? 0) + a.wrist },
        hint,
        bend: bendAxis(q.a, q.b, q.c),
        ...handContact(b, p, q, s, inward, vols, contacts),
        ...(grip ? { grip } : {}),
      }, [...vols, capVol('upperArm', ARMS, o.a, o.b, sl.upper[0], sl.upper[1], sl.pad), capVol('foreArm', ARMS, o.b, o.c, sl.fore[0], sl.fore[1], sl.pad)]);
      a.hand = r;
      if (r.moved) a.l = { a: a.l.a, b: r.E, c: r.W, target: r.W };
    }
  };
}

// ---------- Canvas2D ----------

/**
 * The flat hand of `def` at wrist `W` (forearm `E -> W`), side `s`, shape `kind`, wrist flex `wrist`: one outline round
 * the palm and all the fingers (no seam across the knuckles), a crease on the palm or the back, the curled fingers in
 * front of the palm with their own outline, the clefts between straight fingers. The inks are the style's.
 */
export function paintHand2d(c: CanvasRenderingContext2D, k: Ink, def: HandDef, s: -1 | 1, E: V3, W: V3, frontHint: V3, kind: HandShape, wrist = 0) {
  const st = k.style;
  const base = handPose(kind);
  const pose: HandPose = { ...base, pitch: (base.pitch ?? 0) + wrist };
  const frame = limbFrame(E, W, frontHint);
  // a hand that reaches toward the camera grows a little: the orthographic camera would make it a stub
  const u2 = unitOrZero([W[0] - E[0], W[1] - E[1], W[2] - E[2]]);
  const handScale = def.flat.scale * (1 + def.flat.boost * Math.max(0, u2[2]));
  const sh = solveHand(frame, s, pose, handScale);

  // the palm as a solid (`outline`): seen edge-on it keeps the thickness of a hand, not a blade
  const palm2: Q[] = clockwise(sh.outline.map((p): Q => [p[0], p[1], 1]));
  const palmZ = sh.center[2];
  const sorted = sh.fingers.slice().sort((a, b) => a.z - b.z);
  const front = sh.palmFacing > 0.15;

  // 1. one outline round the palm and all the fingers
  c.beginPath();
  c.moveTo(palm2[0]![0], palm2[0]![1]);
  for (const q of palm2.slice(1)) c.lineTo(q[0], q[1]);
  c.closePath();
  for (const fg of sorted) {
    capsule(c, fg.pts[0], fg.pts[1], fg.r[0], fg.r[1]);
    capsule(c, fg.pts[1], fg.pts[2], fg.r[1], fg.r[2]);
  }
  c.lineWidth = lw(k, def.line) * 2;
  c.strokeStyle = st.ink;
  c.lineJoin = 'round';
  c.stroke();
  c.fillStyle = st.paper;
  c.fill();

  // the back of the hand or the palm crease
  if (!front) {
    const k0 = lerp3(sh.palm[0]!, sh.palm[5]!, 0.5), k1 = lerp3(sh.palm[2]!, sh.palm[3]!, 0.5);
    line(c, k, [[k0[0], k0[1]], [k1[0], k1[1]]], 0.9, st.tone(0.7));
  } else {
    const a = lerp3(sh.palm[1]!, sh.palm[4]!, 0.25), b = lerp3(sh.palm[1]!, sh.palm[4]!, 0.78);
    line(c, k, [[a[0], a[1]], [sh.center[0], sh.center[1] + 1.5], [b[0], b[1]]], 0.85, st.tone(0.42));
  }

  // 2. an outline of their own only for the curled fingers in front of the palm (a fist, the curled fingers of point
  // and peace, an opposing thumb): straight fingers flow out of the palm with no knuckle seam
  const indexed = sh.fingers.map((fg, idx) => ({ fg, curl: pose.curl[idx] ?? 0 })).sort((a, b) => a.fg.z - b.fg.z);
  const frontF = indexed.filter((x) => x.fg.z > palmZ + 1.4 && (x.curl > 0.35 || (x.fg.isThumb && x.curl > 0.25)));
  if (frontF.length && k.px >= 0.45) {
    for (const { fg } of frontF) {
      c.beginPath();
      capsule(c, fg.pts[0], fg.pts[1], fg.r[0], fg.r[1]);
      capsule(c, fg.pts[1], fg.pts[2], fg.r[1], fg.r[2]);
      c.lineWidth = lw(k, 1.0) * 2;
      c.strokeStyle = st.ink;
      c.stroke();
      c.fillStyle = st.paper;
      c.fill();
    }
  }
  // the clefts between neighbouring straight fingers (index, middle, ring, little)
  if (k.px >= 0.55) {
    for (let i = 1; i <= 3; i++) {
      const a = sh.fingers[i]!, b = sh.fingers[i + 1]!;
      if ((pose.curl[i] ?? 0) <= 0.35 && (pose.curl[i + 1] ?? 0) <= 0.35) {
        const m0 = lerp3(a.pts[0], b.pts[0], 0.5), m1 = lerp3(a.pts[1], b.pts[1], 0.5);
        line(c, k, [[m0[0], m0[1]], [m1[0], m1[1]]], 0.9);
      }
    }
  }
}

// ---------- GPU ----------

const vec3 = (v: readonly number[]) => `vec3(${v.map(glf).join(', ')})`;

/** The cel shader of a hand (skin or glove): view-space light, three steps, linear colours for the final picture. */
function handMat(look: HandLook): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    side: THREE.DoubleSide,
    vertexShader: `
      varying vec3 vN;
      void main() {
        vN = normalize(normalMatrix * normal);
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: `
      varying vec3 vN;
      void main() {
        vec3 n = gl_FrontFacing ? normalize(vN) : -normalize(vN);
        vec3 L = normalize(${vec3(look.light)});
        float ndl = dot(n, L);
        vec3 lit = ${vec3(look.lit)};
        vec3 shd = ${vec3(look.shade)};
        vec3 deep = ${vec3(look.deep)};
        vec3 col = ndl > ${glf(look.steps[0])} ? lit : (ndl > ${glf(look.steps[1])} ? shd : deep);
        gl_FragColor = vec4(col, 1.0);
      }
    `,
  });
}

/**
 * The inverted-hull ink outline of a hand (pushed out along the smooth vertex normal by `uThick`, hand units).
 * `flipCull`: the hand sits inside a parent with a negative determinant (a `scale(1, -1, 1)` rig).
 */
function inkHullMat(look: HandLook, thickness = 0.42, flipCull = false): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    side: flipCull ? THREE.FrontSide : THREE.BackSide,
    uniforms: { uThick: { value: thickness } },
    vertexShader: `
      uniform float uThick;
      void main() {
        vec3 p = position + normalize(normal) * uThick;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0);
      }
    `,
    fragmentShader: `
      void main() {
        gl_FragColor = vec4(${look.ink.map(glf).join(', ')}, 1.0);
      }
    `,
  });
}

/** A geometry with its x mirrored when `mx < 0` and its triangles turned, so that the normals still point out. */
function finalizeGeo(pos: number[], idx: number[], mx: number): THREE.BufferGeometry {
  if (mx < 0) {
    for (let i = 0; i < pos.length; i += 3) pos[i] = -pos[i]!;
    for (let i = 0; i < idx.length; i += 3) {
      const tmp = idx[i + 1]!;
      idx[i + 1] = idx[i + 2]!;
      idx[i + 2] = tmp;
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

/**
 * The sculpted palm of `def` (hand space): a block with a back arch, a cupped palm, the pads of the thumb and the
 * little finger, and an arched knuckle ridge; the wrist at y = -2.5, the knuckles at y = 17..19.5 (times the palm's
 * length); +x toward the thumb (before the `mx` mirror), +z out of the palm.
 */
function buildPalmGeo(def: HandDef, mx: number): THREE.BufferGeometry {
  const botRings = 4;
  const rows = 14;
  const totalRows = botRings + rows;
  const cols = 28;
  const pos: number[] = [];
  const idx: number[] = [];
  const pw = def.palm.width, pl = def.palm.length;
  const yBase = -0.8;
  const domeH = 2.6;

  // rounded wrist/heel dome below yBase so a sharp wrist bend never exposes a flat-capped slab
  for (let b = 0; b < botRings; b++) {
    const a = ((botRings - b) / (botRings + 1)) * (Math.PI * 0.5);
    const s = Math.cos(a);
    const y = yBase - domeH * Math.sin(a);
    for (let k = 0; k <= cols; k++) {
      const ang = (k / cols) * TAU;
      const ca = Math.cos(ang), sa = Math.sin(ang);
      const rz = sa >= 0 ? 3.8 : 4.2;
      pos.push(ca * 6.6 * s * pw, y * pl, sa * rz * s);
    }
  }

  for (let j = 0; j < rows; j++) {
    const v = j / (rows - 1);
    for (let k = 0; k <= cols; k++) {
      const ang = (k / cols) * TAU;
      const ca = Math.cos(ang); // +1 thumb side (+x), -1 pinky side (-x)
      const sa = Math.sin(ang); // +1 palm (+z), -1 back (-z)

      // the palm is a broad block (anime hands read chunky): wide across the middle, tapering cleanly to match the
      // outer edges of the index (+7.4) and pinky (-7.2) at the knuckles so no step or seam shows in side/fist views.
      let rx: number;
      if (v < 0.24) {
        const u = v / 0.24;
        rx = 6.6 + 1.8 * Math.sin(u * Math.PI * 0.5);
      } else if (v < 0.65) {
        const u = (v - 0.24) / 0.41;
        rx = 8.4 + 0.35 * Math.sin(u * Math.PI);
      } else {
        const u = (v - 0.65) / 0.35;
        rx = 8.4 - 0.95 * u * u;
      }
      if (ca < 0) {
        const pinkySide = -ca;
        const uTrim = Math.sin(Math.min(1, v / 0.85) * Math.PI * 0.5);
        rx -= (0.95 - 0.55 * v) * pinkySide * pinkySide * uTrim;
      }

      const thenar = Math.max(0, ca) * Math.max(0, sa) * Math.exp(-Math.pow((v - 0.35) / 0.24, 2));
      const hypo = Math.max(0, -ca) * Math.max(0, sa) * Math.exp(-Math.pow((v - 0.34) / 0.25, 2));

      // taper the back of the palm smoothly down to finger thickness (~2.3) at the knuckles so side views have no step
      const rzBack = 4.2 - 1.55 * v - 0.55 * v * v;
      const rzPalm = 3.8 - 1.0 * v;
      let rz = sa >= 0 ? rzPalm : rzBack;
      const centerCup = sa > 0 ? (1 - ca * ca) * Math.sin(v * Math.PI) * 0.55 : 0;
      rz = Math.max(1.8, rz - centerCup + thenar * 1.85 + hypo * 0.85);

      const capScale = v > 0.86 ? Math.cos(((v - 0.86) / 0.14) * Math.PI * 0.44) : 1.0;

      // the knuckle row keeps most of its width: the fingers' roots lie inside it
      const x = ca * (rx + thenar * 0.95) * (0.68 + 0.32 * capScale);
      const yTop = 17.1 + 0.65 * Math.exp(-Math.pow((ca - 0.2) / 0.55, 2)) - 1.8 * Math.max(0, -ca) * Math.max(0, -ca);
      const y = yBase + v * (yTop - yBase);
      const archZ = -0.35 * (1 - ca * ca) * v;
      const z = sa * rz * capScale + archZ;
      pos.push(x * pw, y * pl, z);
    }
  }

  const stride = cols + 1;
  for (let j = 0; j + 1 < totalRows; j++) {
    for (let k = 0; k < cols; k++) {
      const a = j * stride + k, b = a + 1;
      const c = (j + 1) * stride + k + 1, d = (j + 1) * stride + k;
      idx.push(a, d, c, a, c, b);
    }
  }
  const botC = pos.length / 3;
  pos.push(0, (yBase - domeH) * pl, 0);
  for (let k = 0; k < cols; k++) idx.push(botC, k, k + 1);
  const topC = pos.length / 3;
  pos.push(0.4 * pw, 17.1 * pl, 0);
  const topRow = (totalRows - 1) * stride;
  for (let k = 0; k < cols; k++) idx.push(topC, topRow + k + 1, topRow + k);

  return finalizeGeo(pos, idx, mx);
}

/** One finger of `def` as a swept tube (a rounded knuckle base of 3 rings, 16 rings along the chain, a rounded tip of 4 more), mirrored by `mx`. */
function buildFingerGeo(def: HandDef, i: number, pose: HandPose, mx: number): THREE.BufferGeometry {
  const fm = def.fingers[i]!;
  const joints = fingerJoints(def, i, pose);
  const baseRings = 3;
  const tubeRings = 16;
  const tipRings = 4;
  const rings = baseRings + tubeRings + tipRings;
  const cols = 14;

  const tubePts: V3[] = [];
  const tubeRads: number[] = [];
  for (let j = 0; j < tubeRings; j++) {
    const t = j / (tubeRings - 1);
    const s = sampleFingerChain(joints, fm.r, t);
    tubePts.push(s.p);
    tubeRads.push(s.rad);
  }
  const baseDir = unitOrZero(sub3(tubePts[1]!, tubePts[0]!));
  const baseP = tubePts[0]!;
  const baseR = tubeRads[0]!;
  const pts: V3[] = [];
  const rads: number[] = [];
  for (let j = baseRings; j >= 1; j--) {
    const a = (j / baseRings) * Math.PI * 0.5;
    pts.push(add3(baseP, mul3(baseDir, -baseR * Math.sin(a) * 0.75)));
    rads.push(Math.max(0.15, baseR * Math.cos(a)));
  }
  for (let j = 0; j < tubeRings; j++) {
    pts.push(tubePts[j]!);
    rads.push(tubeRads[j]!);
  }
  const tipDir = unitOrZero(sub3(tubePts[tubeRings - 1]!, tubePts[tubeRings - 2]!));
  const tipP = tubePts[tubeRings - 1]!;
  const tipR = tubeRads[tubeRings - 1]!;
  for (let j = 1; j <= tipRings; j++) {
    const a = (j / tipRings) * Math.PI * 0.5;
    pts.push(add3(tipP, mul3(tipDir, tipR * Math.sin(a) * 1.1)));
    rads.push(Math.max(0.15, tipR * Math.cos(a)));
  }

  const tangents: V3[] = [];
  for (let j = 0; j < rings; j++) {
    const a = pts[Math.max(0, j - 1)]!;
    const b = pts[Math.min(rings - 1, j + 1)]!;
    tangents.push(unitOrZero(sub3(b, a)));
  }

  const t0 = tangents[0]!;
  let ref: V3 = [0, 0, 1];
  if (Math.abs(dot3(ref, t0)) > 0.9) ref = [1, 0, 0];
  let N = unitOrZero(sub3(ref, mul3(t0, dot3(ref, t0))));
  let B = unitOrZero(cross3(t0, N));

  const pos: number[] = [];
  const idx: number[] = [];
  for (let j = 0; j < rings; j++) {
    const T = tangents[j]!;
    if (j > 0) {
      N = unitOrZero(sub3(N, mul3(T, dot3(N, T))));
      B = unitOrZero(cross3(T, N));
    }
    const r = rads[j]!;
    const p = pts[j]!;
    for (let k = 0; k <= cols; k++) {
      const ang = (k / cols) * TAU;
      const ca = Math.cos(ang), sa = Math.sin(ang);
      pos.push(
        p[0] + (N[0] * ca * 0.92 + B[0] * sa * 1.06) * r,
        p[1] + (N[1] * ca * 0.92 + B[1] * sa * 1.06) * r,
        p[2] + (N[2] * ca * 0.92 + B[2] * sa * 1.06) * r,
      );
    }
  }
  const stride = cols + 1;
  for (let j = 0; j + 1 < rings; j++) {
    for (let k = 0; k < cols; k++) {
      const a = j * stride + k, b = a + 1;
      const c = (j + 1) * stride + k + 1, d = (j + 1) * stride + k;
      // outward winding for (T, N, B = T x N): the normals point out, for the cel shade and the ink hull
      idx.push(a, b, c, a, c, d);
    }
  }

  return finalizeGeo(pos, idx, mx);
}

/** The palm geometries of a hand definition (mirror +1, mirror -1), built on first use. */
const PALMS = new WeakMap<HandDef, readonly [THREE.BufferGeometry, THREE.BufferGeometry]>();
const palmOf = (def: HandDef, mx: number) => {
  let g = PALMS.get(def);
  if (!g) PALMS.set(def, (g = [buildPalmGeo(def, 1), buildPalmGeo(def, -1)]));
  return mx > 0 ? g[0] : g[1];
};

/**
 * One hand of `def` (`side` -1 the model's right, +1 its left) as cel-shaded meshes with an ink hull, in wrist space
 * (hand space). `scale` sizes it (default the definition's), `frame` (from `limbFrame`) places it in figure space,
 * `flipCull` when it is mounted under a parent with a negative determinant (`scale(1, -1, 1)`). Groups: root > wrist
 * (the wrist turn of the pose) > inner (the scale) > the meshes.
 */
export function makeHand(def: HandDef, side: -1 | 1, poseIn: HandPreset | HandPose = 'open', scale = def.scale, frame?: Xf, flipCull = false): THREE.Group {
  const pose = handPose(poseIn);
  const mx = -side;
  const root = new THREE.Group();
  root.name = side < 0 ? 'handR' : 'handL';

  const mat = handMat(def.look);
  const hull = inkHullMat(def.look, 0.42, flipCull);
  const inner = new THREE.Group();
  inner.scale.set(scale, scale, scale);

  const palmGeo = palmOf(def, mx);
  inner.add(new THREE.Mesh(palmGeo, mat));
  inner.add(new THREE.Mesh(palmGeo, hull));
  for (let i = 0; i < def.fingers.length; i++) {
    const fg = buildFingerGeo(def, i, pose, mx);
    inner.add(new THREE.Mesh(fg, mat));
    inner.add(new THREE.Mesh(fg, hull));
  }

  const wrist = new THREE.Group();
  wrist.rotation.order = 'YXZ';
  wrist.rotation.set(pose.pitch ?? 0, (pose.roll ?? 0) * side, (pose.yaw ?? 0) * side);
  wrist.add(inner);
  root.add(wrist);

  if (frame) {
    const m = frame.m, t = frame.t;
    const mat4 = new THREE.Matrix4().set(
      m[0], m[1], m[2], t[0],
      m[3], m[4], m[5], t[1],
      m[6], m[7], m[8], t[2],
      0, 0, 0, 1,
    );
    root.applyMatrix4(mat4);
  }
  return root;
}

/**
 * Place a hand of `makeHand` again without a new build: its wrist turn (`pose.pitch`, `roll`, `yaw`), its scale, its
 * frame (figure space) and the width of its ink outline (`ink`, figure units). Only the curl of the fingers needs a
 * new `makeHand`. The root takes `frame` as its matrix (`matrixAutoUpdate` off).
 */
export function poseHand(root: THREE.Group, side: -1 | 1, pose: HandPose, scale: number, frame: Xf, ink?: number) {
  const wrist = root.children[0]!, inner = wrist.children[0]!;
  wrist.rotation.set(pose.pitch ?? 0, (pose.roll ?? 0) * side, (pose.yaw ?? 0) * side);
  inner.scale.set(scale, scale, scale);
  const m = frame.m, t = frame.t;
  root.matrixAutoUpdate = false;
  root.matrix.set(m[0], m[1], m[2], t[0], m[3], m[4], m[5], t[1], m[6], m[7], m[8], t[2], 0, 0, 0, 1);
  root.matrixWorldNeedsUpdate = true;
  if (ink !== undefined) {
    inner.traverse((o) => {
      const u = ((o as THREE.Mesh).material as THREE.ShaderMaterial | undefined)?.uniforms?.uThick;
      if (u) u.value = ink / scale;
    });
  }
}

/** A hand's shape on side s, rounded to steps of 0.05 (a blend of shapes takes few builds): the key of its build. */
export const handKey = (s: number, h: HandPose) => `${s}|${[...h.curl, ...h.spread].map((v) => Math.round(v * 20) / 20).join(',')}`;

/**
 * The GPU hands of one figure instance on the figure layer: each shape (`handKey`) built once (`makeHand`, its meshes
 * merged by `flatten` into the style's sheet materials) and kept, the latest last, up to `max`; a draw places a built
 * hand again (`poseHand`). Figure space is y-down: in it the model's right hand (`makeHand(-1)`, thumb on +x, palm on
 * +z) is a left hand, so a figure's hand of side s takes the model of side -s, and its thumb lies on its outer side.
 */
export class HandMeshes {
  private hands = new Map<string, THREE.Group>();

  constructor(readonly def: HandDef, readonly style: FigureStyle, readonly group: THREE.Group, readonly max = 16) {}

  /** Hide every hand (a draw shows the ones it places). */
  hide() {
    for (const h of this.hands.values()) h.visible = false;
  }

  /** The hand of side s in shape `pose` at `frame` (the wrist turn in it), its outline `ink` units wide; `tint`: its
   *  debug colour (`pve rig --debug`), none for its own. */
  place(s: -1 | 1, pose: HandPose, frame: Xf, ink: number, tint: RGB | null = null): THREE.Group {
    const side = -s as -1 | 1, key = handKey(s, pose);
    let hand = this.hands.get(key);
    if (hand) this.hands.delete(key);
    else {
      hand = makeHand(this.def, side, { curl: pose.curl, spread: pose.spread }, 1);
      flatten(hand.children[0]!.children[0]!, this.style);
      this.group.add(hand);
    }
    this.hands.set(key, hand);
    if (this.hands.size > this.max) {
      const [k0, old] = this.hands.entries().next().value!;
      this.hands.delete(k0);
      old.removeFromParent();
      old.traverse((o) => (o as THREE.Mesh).geometry?.dispose());
    }
    poseHand(hand, side, pose, this.def.scale, frame, ink);
    hand.visible = true;
    tintPiece(hand, tint);
    return hand;
  }
}

// ---------- the part ----------

/** A hand of a solved pose: its side, its forearm (elbow, wrist), the free hand's hint and the front of the 2D hand,
 *  the shape, the wrist flex, the frame and the pose of the GPU hand, the draw layer and the index of its arm, how it
 *  draws with its sleeve (`ARM_HAND`), and the point the 2D hand points from (`aim`: the elbow; a hand that holds a
 *  prop: back along its frame's fingers, so that the flat hand lies as the held hand). */
export interface HandState {
  s: -1 | 1; E: V3; W: V3; hint: V3; flat: V3; kind: HandShape; wrist: number; frame: Xf; pose: HandPose; layer: number; i: number;
  aim: V3;
  sleeve?: { front: boolean; k: number };
}

/** The options of `handPart`: when the pose wears the hands (default always), the 2D draw order of the hand of an
 *  arm on draw layer l (default the arm layers of `figure/body`: 0 behind all, else over the trunk of that layer), the
 *  front of the 2D hand (`chest`: the chest's forward; default the free hand's hint), and `push`: on the GPU a hand on
 *  the top layer comes forward with its arm (`armPush` of `figure/part`). With the sleeves' order (`ARM_HAND`), each
 *  hand draws under or over its sleeve, arm by arm, scaled about its wrist by the sleeve's depth scale. */
export interface HandPartOpts<P> {
  when?: (p: P) => boolean;
  order?: (layer: number) => number;
  flatHint?: 'chest';
  push?: boolean;
}

/**
 * The hands of `def` as a part (`figure/part`), on the arms of the rig. A hand that the `hands` hook solved
 * (`settleHands`: its arm's `hand`) takes that frame and pose; a free hand faces its palm down and in, turned by the
 * wrist flex of the pose. Canvas2D: `paintHand2d`; GPU: `HandMeshes`. Its debug tag: part `hand`, the arm's side and
 * layer.
 */
export function handPart<P extends FigurePose & HandParams>(def: HandDef, o: HandPartOpts<P> = {}): Part<P, HandState[]> {
  const order = o.order ?? ((l: number) => (l === 0 ? 0 : l + 0.5));
  const tagOf = (h: HandState): PartTag => ({ part: 'hand', side: h.s, layer: h.layer });
  return {
    name: 'hand',
    solve: (f: FigureSolve<P>) => {
      if (o.when && !o.when(f.p)) return [];
      const sleeve = f.ch.get(ARM_HAND);
      return f.R.arms.map((a, i) => {
        // the hand data of the body's `arm` hook (`handArm`), else of the pose
        const ha: HandArm = 'handKind' in a ? (a as unknown as HandArm) : handArm(a.s, f.p);
        const inward = f.R.b.chest.dir([-a.s, 0, 0]), hp = a.s < 0 ? f.p.handHintR : f.p.handHintL;
        const hint: V3 = hp ? f.R.b.chest.dir(hp) : [inward[0] * 0.6, 1 + inward[1] * 0.6, inward[2] * 0.6];
        const base = handPose(ha.handKind);
        const turned: HandPose = { ...base, pitch: (base.pitch ?? 0) + ha.wrist };
        const frame = ha.hand ? ha.hand.frame : limbFrame(a.l.b, a.l.c, hint).mul(new Xf(wristTurn(turned, -a.s)));
        const pose: HandPose = ha.hand ? ha.hand.pose : { ...turned, pitch: 0, roll: 0, yaw: 0 };
        const sl = sleeve?.[i], held = ha.hand?.gripped ?? false, W = a.l.c, fy = frame.dir([0, 1, 0]);
        return {
          s: a.s, E: a.l.b, W, hint, flat: held ? frame.dir([0, 0, 1]) : o.flatHint === 'chest' ? f.R.chestFwd : hint, kind: ha.handKind, wrist: ha.wrist,
          frame, pose, layer: a.layer, i, aim: held ? [W[0] - fy[0] * 100, W[1] - fy[1] * 100, W[2] - fy[2] * 100] : a.l.b, ...(sl ? { sleeve: sl } : {}),
        };
      });
    },
    pieces: (st) => st.map((h, i) => ({ order: order(h.layer), ...(h.sleeve ? { sub: 3 * h.i + (h.sleeve.front ? 2 : 0) } : {}), tag: tagOf(h), i })),
    paint2d: (c, k, st, piece) => {
      const h = st[piece.i]!, sl = h.sleeve, W = h.W;
      if (!sl) {
        paintHand2d(c, k, def, h.s, h.aim, W, h.flat, h.kind, h.wrist);
        return;
      }
      c.save();
      c.translate(W[0], W[1]);
      c.scale(sl.k, sl.k);
      c.translate(-W[0], -W[1]);
      paintHand2d(c, k, def, h.s, h.aim, W, h.flat, h.kind, h.wrist);
      c.restore();
    },
    gpu: {
      build: ({ style, group }) => new HandMeshes(def, style, group),
      update: (h, st, f) => {
        const m = h as HandMeshes, mode = rigDebug();
        m.hide();
        for (const s of st) {
          const lift = o.push ? armPush(f, s.layer, s.E, s.W) : 0, F = s.frame;
          m.place(s.s, s.pose, lift ? new Xf(F.m, [F.t[0], F.t[1], F.t[2] + lift]) : F, def.line * f.G, mode ? debugColor(tagOf(s), mode) : null);
        }
      },
    },
  };
}

// ---------- the plain hand ----------

/** The mannequin's hand (and any figure's that has none of its own): the engine's palm with five plain fingers, at
 *  `scale` hand units to figure units, in a glove of the look `look`. */
export function plainHand(scale: number, look: HandLook, fore: readonly (readonly [number, number])[], line = 1.55): HandDef {
  const r = (a: number) => [a, a * 0.85, a * 0.72, a * 0.55] as const;
  return {
    scale,
    fingers: [
      { base: [5.4, 4.6, 1.4], l1: 6.5, l2: 6.5, l3: 5.5, r: r(3.1), thumb: true },
      { base: [5.3, 17.2, 0], l1: 9.5, l2: 6.5, l3: 5, r: r(2.1) },
      { base: [1.7, 18, 0], l1: 10.5, l2: 7, l3: 5.5, r: r(2.1) },
      { base: [-2, 17.4, 0], l1: 9.5, l2: 6.5, l3: 5, r: r(2) },
      { base: [-5.4, 15.8, 0], l1: 7.5, l2: 5, l3: 4, r: r(1.8) },
    ],
    palm: { width: 1, length: 1 },
    fore,
    sleeve: { upper: [fore[0]![1], fore[0]![1]], fore: [fore[0]![1], fore[fore.length - 1]![1]], pad: 1 },
    line,
    flat: { scale: scale * 0.63, boost: 0.14 },
    look,
  };
}
