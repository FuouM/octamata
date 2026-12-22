// Puppet: 2.5D cut-out character rigs for Canvas2D, in the manner of Live2D. A rig is a tree of 3D bones that an
// orthographic camera looks at; the art stays 2D and the rig places it.
//
//   bones      `Skeleton`: rest pivots in model space, each posed by yaw/pitch/roll, scale (squash) and a move. Art is
//              written in rest model space; `Xf.apply` puts a rest point where its bone is now.
//   bodies     `Lathe`: a body of ellipse rings (a torso, a head, a skirt). A drawing made for the front view maps onto
//              its surface (`phiOf`), so the same drawing turns from front to 3/4 to side to back with no popping.
//              `patch` fills a surface region clipped to the half that faces the camera; `frame` gives the canvas
//              transform of a small drawing on the surface (an eye, a badge); `curve` projects a line on it (a seam).
//   limbs      `ik2`: 2-bone IK in 3D with a pole and a soft reach (no snap at full stretch). Blend FK and IK by
//              blending the end target (`lerp3`), then solve once: the joint never kinks.
//   motion     `springs`: stateless spring-dampers. The follower is replayed from rest on a fixed absolute time grid over
//              a window, so a frame gives the same value in any render order (scrubbing, shuffled renders).
//   deformers  `bend` (curved warp of an axis), `squash` (volume-keeping scale), `Lattice` (bilinear warp),
//              `morph` (keyforms of a shape on one parameter).
//   params     `blend`: mix named parameter sets and presets (numbers, number arrays, nested objects).
//   drawing    `trace` (smooth outline with corner points), `capsule` (tapered limb segment), `paint` (depth sort),
//              `inkScale` (line widths that stay readable at every zoom).
//
// Axes: x right, y down, z toward the camera. Angles in radians. yaw + turns the front (+z) toward +x; pitch + turns
// the front down; roll + turns like Canvas2D `rotate` (clockwise on screen).
import { syllables, type Lyrics } from './lyrics';

export type V2 = [number, number];
export type V3 = [number, number, number];
/** A point of an outline; a third value 1 makes it a sharp corner (for `trace`). */
export type Q = readonly [number, number] | readonly [number, number, 1];

// ---------- vectors ----------

export const add3 = (a: V3, b: V3): V3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
export const sub3 = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
export const mul3 = (a: V3, k: number): V3 => [a[0] * k, a[1] * k, a[2] * k];
export const dot3 = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const len3 = (a: V3) => Math.hypot(a[0], a[1], a[2]);
export const lerp3 = (a: V3, b: V3, u: number): V3 => [a[0] + (b[0] - a[0]) * u, a[1] + (b[1] - a[1]) * u, a[2] + (b[2] - a[2]) * u];
export const norm3 = (a: V3): V3 => {
  const l = len3(a);
  return l > 1e-12 ? [a[0] / l, a[1] / l, a[2] / l] : [0, 0, 0];
};
export const cross3 = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
/** The point of segment a..b nearest to p, as the part of the way from a to b (0..1). */
export const segParam = (p: Readonly<V3>, a: Readonly<V3>, b: Readonly<V3>): number => {
  const bx = b[0] - a[0], by = b[1] - a[1], bz = b[2] - a[2], L2 = bx * bx + by * by + bz * bz;
  return L2 > 0 ? Math.max(0, Math.min(1, ((p[0] - a[0]) * bx + (p[1] - a[1]) * by + (p[2] - a[2]) * bz) / L2)) : 0;
};
/** The distance from p to segment a..b. */
export const segDist = (p: Readonly<V3>, a: Readonly<V3>, b: Readonly<V3>): number => {
  const u = segParam(p, a, b);
  return Math.hypot(p[0] - a[0] - (b[0] - a[0]) * u, p[1] - a[1] - (b[1] - a[1]) * u, p[2] - a[2] - (b[2] - a[2]) * u);
};
/** `segParam` on the screen: x and y only. */
export const segParam2 = (p: Readonly<V2> | V3, a: Readonly<V2> | V3, b: Readonly<V2> | V3): number => {
  const dx = b[0] - a[0], dy = b[1] - a[1], L2 = dx * dx + dy * dy;
  return L2 > 0 ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / L2)) : 0;
};

// ---------- outlines on the screen ----------

/** The unit direction from a to b on the screen (x and y; (0, 0) when they meet). */
export const dir2 = (a: Readonly<V2> | V3, b: Readonly<V2> | V3): V2 => {
  const dx = b[0] - a[0], dy = b[1] - a[1], l = Math.hypot(dx, dy) || 1;
  return [dx / l, dy / l];
};
/** p moved k along the screen direction n. */
export const offset2 = (p: Readonly<V2> | V3, n: Readonly<V2>, k: number): V2 => [p[0] + n[0] * k, p[1] + n[1] * k];
/** A polygon wound like Canvas2D arcs (clockwise on the screen, y down), so it joins a path of arcs and capsules
 *  under the nonzero rule. The same array when it already is, else a reversed copy. */
export function clockwise<T extends Q>(pts: T[]): T[] {
  let s = 0;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i]!, b = pts[(i + 1) % pts.length]!;
    s += a[0] * b[1] - b[0] * a[1];
  }
  return s >= 0 ? pts : pts.slice().reverse();
}

// ---------- periodic curves ----------

/**
 * The lowest smooth curve over a periodic table `need` (one cycle, M samples) that never falls faster than `slope` a
 * cycle: a cone of that slope over every sample within `reach` samples, a max over +-`blur` samples, then a triangle
 * blur of the same width. A hip height over the drop that a stride needs, so the hip sinks in time for a long reach
 * and rises again without a pop. Read it with `periodicAt`.
 */
export function periodicEnvelope(need: readonly number[], slope: number, reach: number, blur: number): number[] {
  const M = need.length;
  const at = (a: readonly number[], i: number) => a[((i % M) + M) % M]!;
  const cone = need.map((_, i) => {
    let y = need[i]!;
    for (let d = 1; d <= reach; d++) y = Math.max(y, at(need, i + d) - (slope * d) / M, at(need, i - d) - (slope * d) / M);
    return y;
  });
  const dil = cone.map((_, i) => {
    let y = -Infinity;
    for (let d = -blur; d <= blur; d++) y = Math.max(y, at(cone, i + d));
    return y;
  });
  return dil.map((_, i) => {
    let acc = 0, ws = 0;
    for (let d = -blur; d <= blur; d++) { const w = blur + 1 - Math.abs(d); acc += w * at(dil, i + d); ws += w; }
    return acc / ws;
  });
}
/** A periodic table at phase u (one cycle per unit), linear between its samples. */
export function periodicAt(table: readonly number[], u: number): number {
  const M = table.length, uu = ((u % 1) + 1) % 1 * M, i0 = Math.floor(uu), fr = uu - i0;
  return table[i0 % M]! * (1 - fr) + table[(i0 + 1) % M]! * fr;
}

// ---------- transforms ----------

/** Rotation matrix (row-major 3x3) of yaw, then pitch, then roll: R = Ry(yaw) Rx(pitch) Rz(roll). */
export function euler(yaw = 0, pitch = 0, roll = 0): number[] {
  const cy = Math.cos(yaw), sy = Math.sin(yaw), cp = Math.cos(pitch), sp = Math.sin(pitch), cr = Math.cos(roll), sr = Math.sin(roll);
  const Ry = [cy, 0, sy, 0, 1, 0, -sy, 0, cy];
  const Rx = [1, 0, 0, 0, cp, sp, 0, -sp, cp];
  const Rz = [cr, -sr, 0, sr, cr, 0, 0, 0, 1];
  return mat3(mat3(Ry, Rx), Rz);
}

function mat3(a: readonly number[], b: readonly number[]): number[] {
  const o = new Array<number>(9);
  for (let r = 0; r < 3; r++) {
    for (let c = 0; c < 3; c++) o[r * 3 + c] = a[r * 3]! * b[c]! + a[r * 3 + 1]! * b[3 + c]! + a[r * 3 + 2]! * b[6 + c]!;
  }
  return o;
}

/** An affine 3D transform: p' = M p + t (M row-major 3x3). The camera is orthographic: screen = (x, y), depth = z. */
export class Xf {
  constructor(readonly m: readonly number[] = [1, 0, 0, 0, 1, 0, 0, 0, 1], readonly t: V3 = [0, 0, 0]) {}

  static readonly I = new Xf();

  /** Translation by v. */
  static at(v: V3) {
    return new Xf(undefined, v);
  }

  apply(p: readonly number[]): V3 {
    const m = this.m, x = p[0]!, y = p[1]!, z = p[2] ?? 0;
    return [m[0]! * x + m[1]! * y + m[2]! * z + this.t[0], m[3]! * x + m[4]! * y + m[5]! * z + this.t[1], m[6]! * x + m[7]! * y + m[8]! * z + this.t[2]];
  }

  /** A direction (no translation). */
  dir(v: readonly number[]): V3 {
    const m = this.m, x = v[0]!, y = v[1]!, z = v[2] ?? 0;
    return [m[0]! * x + m[1]! * y + m[2]! * z, m[3]! * x + m[4]! * y + m[5]! * z, m[6]! * x + m[7]! * y + m[8]! * z];
  }

  /** this after o: (this ∘ o)(p) = this(o(p)). */
  mul(o: Xf): Xf {
    return new Xf(mat3(this.m, o.m), this.apply(o.t));
  }

  /** The inverse transform: inv().apply(apply(p)) = p. */
  inv(): Xf {
    const m = this.m;
    const a = m[0]!, b = m[1]!, c = m[2]!, d = m[3]!, e = m[4]!, f = m[5]!, g = m[6]!, h = m[7]!, i = m[8]!;
    const A = e * i - f * h, B = f * g - d * i, C = d * h - e * g, det = a * A + b * B + c * C;
    if (Math.abs(det) < 1e-12) throw new Error('puppet: the transform has no inverse');
    const k = 1 / det;
    const n = [A * k, (c * h - b * i) * k, (b * f - c * e) * k, B * k, (a * i - c * g) * k, (c * d - a * f) * k, C * k, (b * g - a * h) * k, (a * e - b * d) * k];
    const x = new Xf(n);
    const t = x.apply(this.t);
    return new Xf(n, [-t[0], -t[1], -t[2]]);
  }

  /** The determinant of the 3x3 part (its sign says whether the frame is mirrored). */
  det(): number {
    const m = this.m;
    return m[0]! * (m[4]! * m[8]! - m[5]! * m[7]!) - m[1]! * (m[3]! * m[8]! - m[5]! * m[6]!) + m[2]! * (m[3]! * m[7]! - m[4]! * m[6]!);
  }

  /** The Canvas2D transform (a, b, c, d, e, f) of the x-y plane of this frame, seen by the camera. */
  affine(): [number, number, number, number, number, number] {
    const m = this.m;
    return [m[0]!, m[3]!, m[1]!, m[4]!, this.t[0], this.t[1]];
  }
}

// ---------- skeleton ----------

export interface BoneDef {
  name: string;
  /** Parent bone; none for a root. */
  parent?: string;
  /** The pivot in rest model space. */
  at: V3;
}

export interface BonePose {
  /** yaw, pitch, roll (rad) about the pivot. */
  rot?: V3;
  /** Scale about the pivot, in bone axes before the rotation (see `squash`). */
  scale?: V3;
  /** Move of the pivot, in parent space. */
  move?: V3;
}

/** A bone tree. `solve` gives each bone the transform that takes its rest points to where they are now. */
export class Skeleton {
  readonly bones: readonly BoneDef[];

  constructor(defs: readonly BoneDef[]) {
    const byName = new Map(defs.map((d) => [d.name, d]));
    if (byName.size !== defs.length) throw new Error('puppet: two bones have the same name');
    const out: BoneDef[] = [], seen = new Set<string>();
    const visit = (d: BoneDef, path: string[]) => {
      if (seen.has(d.name)) return;
      if (path.includes(d.name)) throw new Error(`puppet: bone cycle ${[...path, d.name].join(' > ')}`);
      if (d.parent !== undefined) {
        const p = byName.get(d.parent);
        if (!p) throw new Error(`puppet: bone '${d.name}' has no parent '${d.parent}'`);
        visit(p, [...path, d.name]);
      }
      seen.add(d.name);
      out.push(d);
    };
    for (const d of defs) visit(d, []);
    this.bones = out;
  }

  solve(pose: Readonly<Record<string, BonePose | undefined>>, root: Xf = Xf.I): Record<string, Xf> {
    const w: Record<string, Xf> = {};
    for (const b of this.bones) {
      const p = pose[b.name] ?? {};
      const r = p.rot ?? [0, 0, 0], s = p.scale ?? [1, 1, 1], mv = p.move ?? [0, 0, 0];
      const R = euler(r[0], r[1], r[2]);
      const M = mat3(R, [s[0], 0, 0, 0, s[1], 0, 0, 0, s[2]]);
      // T(at + move) · M · T(-at)
      const at = b.at;
      const ma = new Xf(M).apply(at);
      const local = new Xf(M, [at[0] + mv[0] - ma[0], at[1] + mv[1] - ma[1], at[2] + mv[2] - ma[2]]);
      w[b.name] = (b.parent !== undefined ? w[b.parent]! : root).mul(local);
    }
    return w;
  }
}

/** The scale of a volume-keeping squash: s < 1 squashes along y and widens x and z, s > 1 stretches. */
export const squash = (s: number): V3 => {
  const k = 1 / Math.sqrt(Math.max(1e-3, s));
  return [k, s, k];
};

// ---------- IK ----------

export interface Ik2Opts {
  /** The first joint (shoulder, hip) and the target of the end (wrist, ankle). */
  root: V3;
  target: V3;
  l1: number;
  l2: number;
  /** A point the middle joint (elbow, knee) bends toward. Give this or `hinge`. */
  pole?: V3;
  /**
   * The axis the middle joint turns about, as a knee does (a direction). The middle joint goes along
   * hinge × (target - root), so the chain bends to one side only. A pole flips the bend to the other side when the
   * target passes it, a hinge never does. Wins over `pole`.
   */
  hinge?: V3;
  /** Part of the reach (0..1) over which the chain eases to full stretch instead of snapping. Default 0.06. */
  soft?: number;
}

/** 2-bone IK: the middle joint and the end. The end falls short of a target out of reach, smoothly. */
export function ik2(o: Ik2Opts): { mid: V3; end: V3 } {
  const { root, l1, l2 } = o, L = l1 + l2;
  const v = sub3(o.target, root);
  let d = len3(v);
  const dir: V3 = d > 1e-9 ? mul3(v, 1 / d) : [0, 1, 0];
  const ds = L * (1 - (o.soft ?? 0.06));
  if (d > ds) d = ds + (L - ds) * (1 - Math.exp(-(d - ds) / Math.max(1e-9, L - ds)));
  d = Math.max(Math.abs(l1 - l2) + 1e-6, Math.min(d, L - 1e-6));
  const a = (l1 * l1 - l2 * l2 + d * d) / (2 * d), h = Math.sqrt(Math.max(0, l1 * l1 - a * a));
  let n: V3 = [0, 0, 0];
  if (o.hinge) n = cross3(o.hinge, dir);
  else if (o.pole) {
    const pv = sub3(o.pole, root);
    n = sub3(pv, mul3(dir, dot3(pv, dir)));
  }
  if (len3(n) < 1e-9) n = cross3(dir, Math.abs(dir[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0]);
  n = norm3(n);
  return { mid: add3(add3(root, mul3(dir, a)), mul3(n, h)), end: add3(root, mul3(dir, d)) };
}

/**
 * Orthonormal 3D frame at `end` with +y along `end - start`, +z facing toward `frontHint`, and optional forearm/limb
 * axial `twist` (rad around +y). Use to attach 3D hands, boots, or props cleanly to any solved limb.
 */
export function limbFrame(start: V3, end: V3, frontHint: V3, twist = 0): Xf {
  const ey = norm3(sub3(end, start));
  if (len3(ey) < 1e-9) return Xf.at(end);
  let ez = sub3(frontHint, mul3(ey, dot3(frontHint, ey)));
  if (len3(ez) < 1e-6) ez = cross3(ey, Math.abs(ey[0]) < 0.9 ? [1, 0, 0] : [0, 0, 1]);
  ez = norm3(ez);
  let ex = norm3(cross3(ey, ez));
  ez = norm3(cross3(ex, ey));
  if (Math.abs(twist) > 1e-6) {
    const cs = Math.cos(twist), sn = Math.sin(twist);
    const nx: V3 = add3(mul3(ex, cs), mul3(ez, sn));
    const nz: V3 = sub3(mul3(ez, cs), mul3(ex, sn));
    ex = nx;
    ez = nz;
  }
  return new Xf([ex[0], ey[0], ez[0], ex[1], ey[1], ez[1], ex[2], ey[2], ez[2]], end);
}

// ---------- 3D articulated hand & fingers ----------

export type HandPreset = 'open' | 'fist' | 'spread' | 'point' | 'peace' | 'grab' | 'pinch' | 'wave' | 'flat';

export interface HandPose {
  /** Per-finger curl 0 (straight) .. 1 (fist): [thumb, index, middle, ring, pinky]. */
  curl: [number, number, number, number, number];
  /** Per-finger lateral spread (-1..+1): [thumb, index, middle, ring, pinky]. */
  spread: [number, number, number, number, number];
  /** Wrist pitch (rad, + flexes palm inward, - extends palm back for pushing). */
  pitch?: number;
  /** Wrist axial roll / pronation (rad). */
  roll?: number;
  /** Wrist lateral bend (rad). */
  yaw?: number;
}

export const HAND: Record<HandPreset, HandPose> = {
  open: { curl: [0.15, 0.14, 0.18, 0.24, 0.3], spread: [0.35, 0.2, 0.04, -0.1, -0.26] },
  fist: { curl: [0.82, 0.98, 1.0, 1.0, 1.0], spread: [-0.25, 0.02, 0, -0.02, -0.05] },
  spread: { curl: [0.05, 0.04, 0.04, 0.06, 0.08], spread: [0.78, 0.45, 0.1, -0.25, -0.58] },
  point: { curl: [0.68, 0.04, 0.96, 0.98, 1.0], spread: [-0.1, 0.06, 0, -0.04, -0.08] },
  peace: { curl: [0.75, 0.04, 0.05, 0.96, 0.98], spread: [-0.15, 0.36, -0.28, -0.04, -0.08] },
  grab: { curl: [0.48, 0.56, 0.62, 0.68, 0.72], spread: [0.35, 0.18, 0.03, -0.12, -0.24] },
  pinch: { curl: [0.55, 0.62, 0.18, 0.24, 0.3], spread: [-0.15, -0.1, 0.14, 0.02, -0.14] },
  wave: { curl: [0.1, 0.08, 0.1, 0.14, 0.18], spread: [0.5, 0.28, 0.08, -0.12, -0.32] },
  flat: { curl: [0.08, 0.02, 0.02, 0.04, 0.06], spread: [0.15, 0.04, 0, -0.03, -0.06] },
};

/** Resolve a named hand preset or smoothly blend two hand poses `a -> b` by `w` (0..1). */
export function handPose(a: HandPreset | HandPose, b?: HandPreset | HandPose, w = 0): HandPose {
  const res = (h: HandPreset | HandPose): HandPose => (typeof h === 'string' ? { ...HAND[h], curl: [...HAND[h].curl], spread: [...HAND[h].spread] } : h);
  const ha = res(a);
  if (!b || w <= 0) return ha;
  return blend(ha, res(b), cl01(w), { pitch: 0, roll: 0, yaw: 0 });
}

export interface SolvedFinger {
  /** Joint positions in world/screen 3D: [base(MCP), mid(PIP), tip]. */
  pts: [V3, V3, V3];
  /** Base, mid, and tip half-widths (units). */
  r: [number, number, number];
  /** Average z depth for painter's sorting against the palm. */
  z: number;
  isThumb: boolean;
}

export interface SolvedHand {
  /** 3D palm outline points in world space (the mid-plane of the palm, a flat hexagon). */
  palm: V3[];
  /**
   * The silhouette of the palm as a solid: the convex hull, on the screen, of its palm face and its back face (the
   * back of the hand bulges more than the palm). Fill this, not `palm`: seen edge-on the palm keeps its thickness.
   */
  outline: V3[];
  /** Center of palm in world space. */
  center: V3;
  /** World-space z component of palm normal (+ faces camera = palm visible, - = back of hand). */
  palmFacing: number;
  /** All 5 articulated 3D fingers. */
  fingers: SolvedFinger[];
}

// Local hand geometry (wrist at origin, +y along fingers, +x toward thumb, +z out of palm)
// Slender, gracefully tapered anime hand proportions
const FINGER_META: readonly { base: V3; l1: number; l2: number; r: [number, number, number]; thumb?: boolean }[] = [
  { base: [6.4, 7.5, 1.4], l1: 11.2, l2: 9.2, r: [2.4, 1.9, 1.25], thumb: true },
  { base: [5.4, 19.2, 0.2], l1: 13.0, l2: 10.6, r: [1.85, 1.5, 0.95] },
  { base: [1.7, 20.6, 0.0], l1: 14.5, l2: 11.8, r: [1.85, 1.5, 0.95] },
  { base: [-2.1, 19.8, 0.0], l1: 13.2, l2: 10.6, r: [1.75, 1.4, 0.9] },
  { base: [-5.6, 18.0, 0.2], l1: 10.2, l2: 8.4, r: [1.55, 1.25, 0.82] },
];

/**
 * Solve a 3D articulated hand (palm + 5 multi-segment fingers) attached to `frame` (from `limbFrame`).
 * `side` is -1 (character's right hand) or +1 (character's left hand).
 */
export function solveHand(frame: Xf, side: -1 | 1, pose: HandPose, scale = 1): SolvedHand {
  // Apply wrist pitch/yaw/roll in local wrist space, then mirror x for character's left vs right
  const pitch = pose.pitch ?? 0, yaw = pose.yaw ?? 0, roll = pose.roll ?? 0;
  const localRot = new Xf(euler(roll * side, pitch, yaw * side));
  const mirror = new Xf([-side * scale, 0, 0, 0, scale, 0, 0, 0, scale]);
  const H = frame.mul(localRot).mul(mirror);

  const palmLocal: V3[] = [
    [-5.8, -2.0, 0], [-7.8, 9.5, 0], [-7.0, 18.4, 0], [6.8, 19.6, 0], [8.2, 9.5, 0.5], [5.8, -2.0, 0],
  ];
  const palm = palmLocal.map((p) => H.apply(p));
  // the palm as a solid, about half as thick as it is wide at the heel of the hand, thinning toward the knuckles
  // (about as thick as the fingers there); the back of the hand (-z) bulges more than the palm (+z)
  const thick = (y: number) => {
    const k = Math.min(1, Math.max(0, (y + 2) / 21.6));
    return [4.2 - 1.8 * k, 2.8 - 1.4 * k] as const;
  };
  const slab = palmLocal.flatMap((p) => {
    const [back, front] = thick(p[1]);
    return [H.apply([p[0], p[1], p[2] - back]), H.apply([p[0], p[1], p[2] + front])];
  });
  const zMid = slab.reduce((s, p) => s + p[2], 0) / slab.length;
  const outline = convexHull(slab.map((p): [number, number] => [p[0], p[1]])).map((q): V3 => [q[0], q[1], zMid]);
  const center = H.apply([0, 10, 0]);
  const palmFacing = norm3(H.dir([0, 0, 1]))[2];

  const fingers: SolvedFinger[] = FINGER_META.map((fm, i) => {
    const curl = Math.max(0, Math.min(1, pose.curl[i] ?? 0));
    const sp = pose.spread[i] ?? 0;
    const b = fm.base;
    let p1: V3, p2: V3;
    if (fm.thumb) {
      // Thumb abducts naturally outward (+x) and opposes across the palm (+z, -x) as curl increases
      const ab = 0.34 + sp * 0.38 - curl * 0.58;
      const opp = curl * 1.1;
      const d1: V3 = [Math.sin(ab) * Math.cos(opp), Math.cos(ab) * Math.cos(opp * 0.5), Math.sin(opp)];
      const n1 = norm3(d1);
      p1 = add3(b, mul3(n1, fm.l1));
      const ab2 = ab - 0.14 - curl * 0.5, opp2 = opp + curl * 0.65;
      const d2: V3 = [Math.sin(ab2) * Math.cos(opp2), Math.cos(ab2) * Math.cos(opp2 * 0.4), Math.sin(opp2)];
      p2 = add3(p1, mul3(norm3(d2), fm.l2));
    } else {
      // Fingers splay gracefully in x-y and flex into +z (toward the palm)
      const sa = sp * 0.36;
      const c1 = curl * 1.15, c2 = curl * 2.25;
      const d1: V3 = [Math.sin(sa) * Math.cos(c1), Math.cos(sa) * Math.cos(c1), Math.sin(c1)];
      p1 = add3(b, mul3(norm3(d1), fm.l1));
      const d2: V3 = [Math.sin(sa * 0.45) * Math.cos(c2), Math.cos(sa * 0.45) * Math.cos(c2), Math.sin(c2)];
      p2 = add3(p1, mul3(norm3(d2), fm.l2));
    }
    const w0 = H.apply(b), w1 = H.apply(p1), w2 = H.apply(p2);
    return {
      pts: [w0, w1, w2],
      r: [fm.r[0] * scale, fm.r[1] * scale, fm.r[2] * scale],
      z: (w0[2] + w1[2] + w2[2]) / 3,
      isThumb: Boolean(fm.thumb),
    };
  });
  return { palm, outline, center, palmFacing, fingers };
}

/** The convex hull of 2D points (counter-clockwise, monotone chain). */
export function convexHull(ps: readonly [number, number][]): [number, number][] {
  const p = ps.slice().sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const crs = (o: [number, number], a: [number, number], b: [number, number]) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lower: [number, number][] = [], upper: [number, number][] = [];
  for (const q of p) {
    while (lower.length >= 2 && crs(lower[lower.length - 2]!, lower[lower.length - 1]!, q) <= 0) lower.pop();
    lower.push(q);
  }
  for (let i = p.length - 1; i >= 0; i--) {
    const q = p[i]!;
    while (upper.length >= 2 && crs(upper[upper.length - 2]!, upper[upper.length - 1]!, q) <= 0) upper.pop();
    upper.push(q);
  }
  return [...lower.slice(0, -1), ...upper.slice(0, -1)];
}

// ---------- springs ----------

export interface SpringOpts {
  /** Natural frequency (Hz) and damping ratio (1 is critical). */
  hz: number;
  zeta: number;
  /** Replay window (s). Default: the time for the motion to decay to 1/1000. */
  window?: number;
  /** Steps per second of the replay grid. Default 60. */
  rate?: number;
}

/**
 * Followers of a signal (each channel a spring-damper pulled toward its channel), at time t. Stateless: the followers
 * start at rest on the signal at a grid point a window before t and step on the absolute grid `k / rate`, so the
 * result depends only on t. `o` is one set of options for every channel, or one per channel (one replay serves
 * them all: the longest window and the first rate). `signal` is called once per step: make it cheap and a pure
 * function of time.
 */
export function springs(signal: (t: number) => readonly number[], t: number, o: SpringOpts | readonly SpringOpts[]): number[] {
  const first = Array.isArray(o) ? o[0] : (o as SpringOpts);
  if (!first) throw new Error('puppet: springs needs options');
  const opt = (i: number): SpringOpts => {
    if (!Array.isArray(o)) return o as SpringOpts;
    const c = (o as readonly SpringOpts[])[i];
    if (!c) throw new Error(`puppet: springs has no options for channel ${i}`);
    return c;
  };
  const rate = first.rate ?? 60;
  let s = signal(t);
  const n = s.length;
  const W = new Float64Array(n), Z = new Float64Array(n);
  let win = 0;
  for (let i = 0; i < n; i++) {
    const c = opt(i);
    W[i] = 2 * Math.PI * c.hz;
    Z[i] = c.zeta;
    win = Math.max(win, c.window ?? Math.min(6, Math.log(1000) / Math.max(0.05, c.zeta * W[i]!)));
  }
  const k0 = Math.floor((t - win) * rate), k1 = Math.floor(t * rate), dt = 1 / rate;
  s = signal(k0 / rate);
  const y = s.slice(), v = new Array<number>(n).fill(0);
  // Precompute exact closed-form damped harmonic oscillator coefficients for fixed step `dt`.
  // Unconditionally stable for any natural frequency `hz` and damping ratio `zeta` (no Euler blowup or drift).
  const c00 = new Float64Array(n), c01 = new Float64Array(n), c10 = new Float64Array(n), c11 = new Float64Array(n);
  const coeffs = (w: number, z: number, h: number): [number, number, number, number] => {
    if (w < 1e-9 || h <= 0) return [1, h, 0, 1];
    if (z < 1 - 1e-6) {
      const wd = w * Math.sqrt(1 - z * z);
      const e = Math.exp(-z * w * h), cs = Math.cos(wd * h), sn = Math.sin(wd * h);
      const a = z * w / wd;
      return [e * (cs + a * sn), e * (sn / wd), -e * (w * w / wd) * sn, e * (cs - a * sn)];
    }
    if (z > 1 + 1e-6) {
      const r = w * Math.sqrt(z * z - 1), r1 = -z * w + r, r2 = -z * w - r;
      const e1 = Math.exp(r1 * h), e2 = Math.exp(r2 * h), inv = 1 / (r1 - r2);
      return [(r1 * e2 - r2 * e1) * inv, (e1 - e2) * inv, r1 * r2 * (e2 - e1) * inv, (r1 * e1 - r2 * e2) * inv];
    }
    const e = Math.exp(-w * h), wh = w * h;
    return [e * (1 + wh), e * h, -e * w * wh, e * (1 - wh)];
  };
  for (let i = 0; i < n; i++) {
    const [a00, a01, a10, a11] = coeffs(W[i]!, Z[i]!, dt);
    c00[i] = a00; c01[i] = a01; c10[i] = a10; c11[i] = a11;
  }
  for (let k = k0 + 1; k <= k1; k++) {
    s = signal(k / rate);
    for (let i = 0; i < n; i++) {
      const x = y[i]! - s[i]!, vi = v[i]!;
      y[i] = s[i]! + c00[i]! * x + c01[i]! * vi;
      v[i] = c10[i]! * x + c11[i]! * vi;
    }
  }
  const rest = t - k1 / rate;
  if (rest > 1e-9) {
    s = signal(t);
    for (let i = 0; i < n; i++) {
      const [a00, a01, a10, a11] = coeffs(W[i]!, Z[i]!, rest);
      const x = y[i]! - s[i]!, vi = v[i]!;
      y[i] = s[i]! + a00 * x + a01 * vi;
      v[i] = a10 * x + a11 * vi;
    }
  }
  return y;
}

/** One follower of a scalar signal (see `springs`). */
export const spring = (signal: (t: number) => number, t: number, o: SpringOpts) => springs((u) => [signal(u)], t, o)[0]!;

// ---------- deformers ----------

/**
 * Bend an axis: the part's axis runs from the origin along +y for `len`; it curves into an arc that turns by `angle`
 * (rad, + curls toward +x) over that length. Points keep their distance from the axis; past `len` the part goes on
 * straight.
 */
export function bend(p: readonly number[], len: number, angle: number): V2 {
  const x = p[0]!, y = p[1]!;
  if (Math.abs(angle) < 1e-6 || y <= 0) return [x, y];
  const k = angle / len, s = Math.min(y, len), th = k * s, R = 1 / k;
  const ax = R * (1 - Math.cos(th)), ay = R * Math.sin(th);
  const tx = Math.sin(th), ty = Math.cos(th), nx = Math.cos(th), ny = -Math.sin(th);
  const over = y - s;
  return [ax + nx * x + tx * over, ay + ny * x + ty * over];
}

/** A bilinear warp of a box: move the grid points (`move`), and every point inside follows. Points outside clamp to the edge cells. */
export class Lattice {
  readonly off: V2[];

  constructor(readonly x0: number, readonly y0: number, readonly x1: number, readonly y1: number, readonly nx: number, readonly ny: number) {
    if (nx < 1 || ny < 1) throw new Error('puppet: a lattice needs at least one cell');
    this.off = Array.from({ length: (nx + 1) * (ny + 1) }, (): V2 => [0, 0]);
  }

  move(i: number, j: number, dx: number, dy: number) {
    const o = this.off[j * (this.nx + 1) + i];
    if (!o) throw new Error(`puppet: lattice has no point ${i},${j}`);
    o[0] = dx;
    o[1] = dy;
  }

  apply(p: readonly number[]): V2 {
    const u = Math.max(0, Math.min(1, (p[0]! - this.x0) / (this.x1 - this.x0))) * this.nx;
    const v = Math.max(0, Math.min(1, (p[1]! - this.y0) / (this.y1 - this.y0))) * this.ny;
    const i = Math.min(this.nx - 1, Math.floor(u)), j = Math.min(this.ny - 1, Math.floor(v)), fu = u - i, fv = v - j;
    const at = (a: number, b: number) => this.off[b * (this.nx + 1) + a]!;
    const o00 = at(i, j), o10 = at(i + 1, j), o01 = at(i, j + 1), o11 = at(i + 1, j + 1);
    const dx = (o00[0] * (1 - fu) + o10[0] * fu) * (1 - fv) + (o01[0] * (1 - fu) + o11[0] * fu) * fv;
    const dy = (o00[1] * (1 - fu) + o10[1] * fu) * (1 - fv) + (o01[1] * (1 - fu) + o11[1] * fu) * fv;
    return [p[0]! + dx, p[1]! + dy];
  }
}

/**
 * Keyforms of a shape on one parameter: each key is the shape (same point count) at a value; between keys the points
 * interpolate linearly; outside they clamp. Corner flags come from the lower key.
 */
export function morph(keys: readonly { at: number; pts: readonly Q[] }[], v: number): Q[] {
  if (!keys.length) throw new Error('puppet: morph needs keys');
  const n = keys[0]!.pts.length;
  for (const k of keys) if (k.pts.length !== n) throw new Error('puppet: morph keys differ in point count');
  if (v <= keys[0]!.at) return keys[0]!.pts.slice();
  for (let i = 1; i < keys.length; i++) {
    const a = keys[i - 1]!, b = keys[i]!;
    if (v <= b.at) {
      const u = (v - a.at) / (b.at - a.at);
      return a.pts.map((p, j): Q => {
        const q = b.pts[j]!, x = p[0] + (q[0] - p[0]) * u, y = p[1] + (q[1] - p[1]) * u;
        return p[2] ? [x, y, 1] : [x, y];
      });
    }
  }
  return keys[keys.length - 1]!.pts.slice();
}

// ---------- parameters ----------

/**
 * Blend two parameter sets: numbers and number arrays interpolate, nested objects blend key by key, other values
 * (strings, functions, booleans) switch at w = 0.5. When a key is present on only one side, it blends against
 * `rest[k]` if `rest` is provided (preventing pops on omitted keys); otherwise it keeps the present side's value.
 */
export function blend<T extends object>(a: T, b: T, w: number, rest?: Partial<T>): T {
  const recA = a as Record<string, unknown>, recB = b as Record<string, unknown>;
  const recR = (rest ?? {}) as Record<string, unknown>;
  const keys = new Set([...Object.keys(recA), ...Object.keys(recB)]);
  const out: Record<string, unknown> = {};
  for (const k of keys) {
    const va = recA[k] !== undefined ? recA[k] : recR[k];
    const vb = recB[k] !== undefined ? recB[k] : recR[k];
    if (va === undefined) out[k] = vb;
    else if (vb === undefined) out[k] = va;
    else if (typeof va === 'number' && typeof vb === 'number') out[k] = va + (vb - va) * w;
    else if (Array.isArray(va) && Array.isArray(vb) && va.every((x) => typeof x === 'number') && vb.every((x) => typeof x === 'number')) {
      const n = Math.max(va.length, vb.length);
      const arr = new Array<number>(n);
      for (let i = 0; i < n; i++) {
        const ai = (va[i] as number | undefined) ?? 0, bi = (vb[i] as number | undefined) ?? 0;
        arr[i] = ai + (bi - ai) * w;
      }
      out[k] = arr;
    } else if (va && vb && typeof va === 'object' && typeof vb === 'object' && !Array.isArray(va) && !Array.isArray(vb)) {
      const rr = recR[k];
      out[k] = blend(va as object, vb as object, w, rr && typeof rr === 'object' && !Array.isArray(rr) ? (rr as object) : undefined);
    } else out[k] = w < 0.5 ? va : vb;
  }
  return out as T;
}

/** Standard animation timing curves on u in [0, 1] for keyframed puppet poses. */
export type EaseName = 'linear' | 'in' | 'out' | 'inOut' | 'snap' | 'back' | 'hold';
export type EaseFn = (u: number) => number;

const cl01 = (u: number) => Math.max(0, Math.min(1, u));

export const EASE: Record<EaseName, EaseFn> = {
  linear: (u) => cl01(u),
  /** Slow start, accelerating into an impact or anticipation. */
  in: (u) => { const x = cl01(u); return x * x * x; },
  /** Fast launch, smooth deceleration into a settle. */
  out: (u) => { const x = 1 - cl01(u); return 1 - x * x * x; },
  /** Smooth cubic ease-in-out. */
  inOut: (u) => { const x = cl01(u); return x * x * (3 - 2 * x); },
  /** Explosive anime whip/snap: rockets out of the start key and settles fast. */
  snap: (u) => { const x = 1 - cl01(u); return 1 - x * x * x * x * x; },
  /** Snappy launch with a slight overshoot before settling on the target key. */
  back: (u) => { const x = cl01(u) - 1, s = 1.70158; return 1 + x * x * ((s + 1) * x + s); },
  /** Hold the start key until the next keyframe arrives. */
  hold: (u) => (u >= 1 ? 1 : 0),
};

export interface Keyframe<T extends object> {
  at: number;
  pose: T;
  /** Timing curve from the previous keyframe into this one (default `inOut`). */
  ease?: EaseName | EaseFn;
}

/**
 * Sample a keyframed pose track at `u`. Each keyframe's `ease` governs the transition into it. When `rest` is given,
 * keys omitted on one side blend cleanly from `rest` instead of popping.
 */
export function keyed<T extends object>(u: number, keys: readonly Keyframe<T>[], rest?: Partial<T>): T {
  if (!keys.length) throw new Error('puppet: keyed needs keyframes');
  if (u <= keys[0]!.at) return keys[0]!.pose;
  for (let i = 1; i < keys.length; i++) {
    const a = keys[i - 1]!, b = keys[i]!;
    if (u <= b.at) {
      const raw = (u - a.at) / Math.max(1e-9, b.at - a.at);
      const fn = typeof b.ease === 'function' ? b.ease : EASE[b.ease ?? 'inOut'];
      return blend(a.pose, b.pose, fn(raw), rest);
    }
  }
  return keys[keys.length - 1]!.pose;
}

// ---------- lathe bodies ----------

/** A ring of a lathe body: an ellipse at height y with half-width a (x) and half-depth b (z), centred at (x, z). */
export interface Ring {
  y: number;
  a: number;
  b: number;
  x?: number;
  z?: number;
}

/** A point on a lathe surface: angle phi (0 faces +z, + toward +x) and height y; a third value 1 is a corner. */
export type UV = readonly [number, number] | readonly [number, number, 1];

/** A projected point: screen x, y, depth z, and a corner flag. */
export type SP = [number, number, number, 0 | 1];

const TAU = Math.PI * 2;

/**
 * A body of ellipse rings along y (top to bottom). Rings between the given ones interpolate linearly; above and
 * below they clamp. All methods take the transform of the body's bone.
 */
export class Lathe {
  readonly rings: readonly Required<Ring>[];

  constructor(rings: readonly Ring[]) {
    if (rings.length < 2) throw new Error('puppet: a lathe needs two rings');
    this.rings = rings.map((r) => ({ x: 0, z: 0, ...r })).sort((p, q) => p.y - q.y);
  }

  ring(y: number): Required<Ring> {
    const r = this.rings;
    if (y <= r[0]!.y) return r[0]!;
    for (let i = 1; i < r.length; i++) {
      const p = r[i - 1]!, q = r[i]!;
      if (y <= q.y) {
        const u = (y - p.y) / (q.y - p.y);
        return { y, a: p.a + (q.a - p.a) * u, b: p.b + (q.b - p.b) * u, x: p.x + (q.x - p.x) * u, z: p.z + (q.z - p.z) * u };
      }
    }
    return r[r.length - 1]!;
  }

  /** The rest point at (phi, y), raised `lift` off the surface. */
  local(phi: number, y: number, lift = 0): V3 {
    const r = this.ring(y);
    return [r.x + (r.a + lift) * Math.sin(phi), y, r.z + (r.b + lift) * Math.cos(phi)];
  }

  /** The angle of a front-view point (x, y): the front half of the ring that x falls on (clamped to the edge). */
  phiOf(x: number, y: number): number {
    const r = this.ring(y);
    return Math.asin(Math.max(-1, Math.min(1, (x - r.x) / r.a)));
  }

  /** The surface point of front-view coordinates, as a UV. */
  uv(x: number, y: number, corner = false): UV {
    const phi = this.phiOf(x, y);
    return corner ? [phi, y, 1] : [phi, y];
  }

  /**
   * The middle of the half of ring y that faces the camera (an angle). The visible half is middle ± pi/2: the normal
   * of an ellipse (sin phi / a, 0, cos phi / b) turns to the camera there.
   */
  facingMiddle(xf: Xf, y: number): number {
    const r = this.ring(y), m = xf.m;
    // world normal z = m[6] * sin/a + m[8] * cos/b = R sin(phi + d)
    const A = m[6]! / r.a, B = m[8]! / r.b;
    if (Math.abs(A) + Math.abs(B) < 1e-12) return 0;
    return Math.PI / 2 - Math.atan2(B, A);
  }

  /** How much the surface at (phi, y) faces the camera: the z of its unit normal in world space (-1..1). */
  facing(xf: Xf, phi: number, y: number): number {
    const r = this.ring(y);
    return norm3(xf.dir([Math.sin(phi) / r.a, 0, Math.cos(phi) / r.b]))[2];
  }

  /** Project a surface point. */
  at(xf: Xf, phi: number, y: number, lift = 0): V3 {
    return xf.apply(this.local(phi, y, lift));
  }

  /**
   * A surface region (a polygon in phi, y), clipped to the half that faces the camera (`back`: the half that faces
   * away, the inside of a skirt), as projected outlines. Usually one; two when the region wraps both ways round.
   * `step` is the most phi (rad) and y (units) between two sampled points.
   */
  patch(xf: Xf, uv: readonly UV[], o: { back?: boolean; step?: number; lift?: number } = {}): SP[][] {
    const step = o.step ?? 0.09, ystep = (o.step ?? 0.09) * 90;
    // densify
    const pts: [number, number, 0 | 1][] = [];
    for (let i = 0; i < uv.length; i++) {
      const p = uv[i]!, q = uv[(i + 1) % uv.length]!;
      pts.push([p[0], p[1], p[2] ? 1 : 0]);
      const n = Math.max(1, Math.ceil(Math.max(Math.abs(q[0] - p[0]) / step, Math.abs(q[1] - p[1]) / ystep)));
      for (let k = 1; k < n; k++) pts.push([p[0] + ((q[0] - p[0]) * k) / n, p[1] + ((q[1] - p[1]) * k) / n, 0]);
    }
    // in each point's own frame: u = 0 is the middle of the visible half (back: of the hidden half), unwrapped along
    // the outline
    const us: [number, number, number, 0 | 1][] = [];
    let prev = 0;
    for (let i = 0; i < pts.length; i++) {
      const [phi, y, k] = pts[i]!;
      let u = this.uOf(xf, phi, y, o.back ?? false);
      if (i === 0) u = ((u % TAU) + TAU + Math.PI) % TAU - Math.PI;
      else u = prev + ((((u - prev) % TAU) + TAU + Math.PI) % TAU - Math.PI);
      prev = u;
      us.push([u, y, 0, k]);
    }
    const lo = Math.min(...us.map((p) => p[0])), hi = Math.max(...us.map((p) => p[0]));
    const out: SP[][] = [];
    for (let s = Math.floor((lo - Math.PI / 2) / TAU) - 1; s <= Math.ceil((hi + Math.PI / 2) / TAU) + 1; s++) {
      const shift = s * TAU;
      // a copy that lies wholly past one edge of the window clips to nothing
      if (hi - shift < -Math.PI / 2 || lo - shift > Math.PI / 2) continue;
      let poly = us.map((p): [number, number, number, 0 | 1] => [p[0] - shift, p[1], p[2], p[3]]);
      poly = clipU(poly, -Math.PI / 2, 1);
      poly = clipU(poly, Math.PI / 2, -1);
      if (poly.length < 3) continue;
      // the clip edges run along the silhouette: sample them through y, so they follow the body's outline
      const dense: typeof poly = [];
      for (let i = 0; i < poly.length; i++) {
        const a = poly[i]!, b = poly[(i + 1) % poly.length]!;
        dense.push(a);
        const n = Math.max(1, Math.ceil(Math.max(Math.abs(b[0] - a[0]) / step, Math.abs(b[1] - a[1]) / ystep)));
        for (let k = 1; k < n; k++) dense.push([a[0] + ((b[0] - a[0]) * k) / n, a[1] + ((b[1] - a[1]) * k) / n, a[2] + ((b[2] - a[2]) * k) / n, 0]);
      }
      poly = dense;
      out.push(poly.map(([u, y, , k]): SP => {
        const w = xf.apply(this.local(this.phiOfU(xf, u + shift, y, o.back ?? false), y, o.lift ?? 0));
        return [w[0], w[1], w[2], k];
      }));
    }
    return out;
  }

  /**
   * The view angle of surface angle phi at height y: u in -pi/2..pi/2 is the half that faces the camera (`back`: the
   * half that faces away), u = 0 its middle. Periodic in phi with period 2 pi. A body whose visible half is not an
   * ellipse's (a draped garment) overrides this pair.
   */
  protected uOf(xf: Xf, phi: number, y: number, back: boolean): number {
    return phi - (this.facingMiddle(xf, y) + (back ? Math.PI : 0));
  }

  /** The inverse of `uOf`. */
  protected phiOfU(xf: Xf, u: number, y: number, back: boolean): number {
    return u + this.facingMiddle(xf, y) + (back ? Math.PI : 0);
  }

  /** The whole visible body between y0 and y1 (its silhouette, top and bottom caps). */
  outline(xf: Xf, y0: number, y1: number): SP[] {
    const ys = [y0, ...this.rings.map((r) => r.y).filter((y) => y > y0 && y < y1), y1];
    const ring = (y: number, from: number, to: number) => {
      const c = this.facingMiddle(xf, y), n = 12, o: SP[] = [];
      for (let k = 0; k <= n; k++) {
        const w = this.at(xf, c + from + ((to - from) * k) / n, y);
        o.push([w[0], w[1], w[2], k === 0 || k === n ? 1 : 0]);
      }
      return o;
    };
    const side = (s: number) =>
      ys.map((y): SP => {
        const w = this.at(xf, this.facingMiddle(xf, y) + (s * Math.PI) / 2, y);
        return [w[0], w[1], w[2], 0];
      });
    const right = side(1), left = side(-1).reverse();
    return [...ring(y0, -Math.PI / 2, Math.PI / 2), ...right.slice(1, -1), ...ring(y1, Math.PI / 2, -Math.PI / 2), ...left.slice(1, -1)];
  }

  /**
   * A line on the surface, projected: runs of visible points (the line breaks where it turns away). Densified like
   * `patch`.
   */
  curve(xf: Xf, uv: readonly UV[], o: { step?: number; lift?: number; back?: boolean } = {}): SP[][] {
    const step = o.step ?? 0.09, runs: SP[][] = [];
    let run: SP[] = [];
    const push = (phi: number, y: number, k: 0 | 1) => {
      const f = this.facing(xf, phi, y) * (o.back ? -1 : 1);
      if (f < 0) {
        if (run.length > 1) runs.push(run);
        run = [];
        return;
      }
      const w = this.at(xf, phi, y, o.lift ?? 0);
      run.push([w[0], w[1], w[2], k]);
    };
    for (let i = 0; i < uv.length; i++) {
      const p = uv[i]!;
      push(p[0], p[1], p[2] ? 1 : 0);
      const q = uv[i + 1];
      if (!q) break;
      const n = Math.max(1, Math.ceil(Math.max(Math.abs(q[0] - p[0]) / step, Math.abs(q[1] - p[1]) / (step * 90))));
      for (let k = 1; k < n; k++) push(p[0] + ((q[0] - p[0]) * k) / n, p[1] + ((q[1] - p[1]) * k) / n, 0);
    }
    if (run.length > 1) runs.push(run);
    return runs;
  }

  /**
   * The Canvas2D transform that draws a small front-view drawing at (x, y) onto the surface: (x, y) lands on the
   * surface point, the drawing's x axis follows the ring and its y axis the body's axis. `facing` (-1..1) says how
   * much the spot faces the camera (hide or redraw the drawing behind the body when it is below 0). The x axis keeps
   * at most `maxStretch` times its front-view length near the edge of the ring.
   */
  frame(xf: Xf, x: number, y: number, o: { lift?: number; maxStretch?: number } = {}): { m: [number, number, number, number, number, number]; facing: number; z: number } {
    const r = this.ring(y), phi = this.phiOf(x, y);
    const P = xf.apply(this.local(phi, y, o.lift ?? 0));
    // d(point)/d(front x) = (1, 0, -(b/a) tan phi), capped
    const cap = o.maxStretch ?? 2.5;
    const dz = Math.max(-cap, Math.min(cap, -(r.b / r.a) * Math.tan(phi)));
    const ex = xf.dir([1, 0, dz]), ey = xf.dir([0, 1, 0]);
    return { m: [ex[0], ex[1], ey[0], ey[1], P[0] - ex[0] * x - ey[0] * y, P[1] - ex[1] * x - ey[1] * y], facing: this.facing(xf, phi, y), z: P[2] };
  }
}

/** Clip a polygon in (u, y, ...) to u >= edge (side 1) or u <= edge (side -1). */
function clipU<T extends [number, number, number, 0 | 1]>(poly: T[], edge: number, side: 1 | -1): T[] {
  const out: T[] = [], inside = (p: T) => side * (p[0] - edge) >= 0;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i]!, b = poly[(i + 1) % poly.length]!, ia = inside(a), ib = inside(b);
    if (ia) out.push(a);
    if (ia !== ib) {
      const u = (edge - a[0]) / (b[0] - a[0]);
      out.push([edge, a[1] + (b[1] - a[1]) * u, a[2] + (b[2] - a[2]) * u, 1] as T);
    }
  }
  return out;
}

// ---------- drawing ----------

/** Add a smooth outline through points to the current path (Catmull-Rom as cubic Beziers); corner points stay sharp. */
export function trace(c: CanvasRenderingContext2D, pts: readonly (readonly number[])[], closed = true) {
  const n = pts.length;
  if (n < 2) return;
  const at = (i: number) => (closed ? pts[(i + n) % n]! : pts[Math.max(0, Math.min(n - 1, i))]!);
  const corner = (p: readonly number[]) => p.length === 3 ? p[2] === 1 : p[3] === 1;
  c.moveTo(pts[0]![0]!, pts[0]![1]!);
  const segs = closed ? n : n - 1;
  for (let i = 0; i < segs; i++) {
    const p0 = at(i - 1), p1 = at(i), p2 = at(i + 1), p3 = at(i + 2);
    const k1 = corner(p1) ? 0 : 1 / 6, k2 = corner(p2) ? 0 : 1 / 6;
    c.bezierCurveTo(
      p1[0]! + (p2[0]! - p0[0]!) * k1, p1[1]! + (p2[1]! - p0[1]!) * k1,
      p2[0]! - (p3[0]! - p1[0]!) * k2, p2[1]! - (p3[1]! - p1[1]!) * k2,
      p2[0]!, p2[1]!,
    );
  }
  if (closed) c.closePath();
}

/** Add a tapered capsule (a limb segment: circle of radius ra at a, rb at b, and their outer tangents) to the path. */
export function capsule(c: CanvasRenderingContext2D, a: readonly number[], b: readonly number[], ra: number, rb: number) {
  const dx = b[0]! - a[0]!, dy = b[1]! - a[1]!, L = Math.hypot(dx, dy);
  if (L <= Math.abs(ra - rb) + 1e-6) {
    const [p, r] = ra >= rb ? [a, ra] : [b, rb];
    c.moveTo(p[0]! + r, p[1]!);
    c.arc(p[0]!, p[1]!, r, 0, TAU);
    return;
  }
  const ang = Math.atan2(dy, dx), side = Math.acos((ra - rb) / L);
  c.moveTo(a[0]! + Math.cos(ang + side) * ra, a[1]! + Math.sin(ang + side) * ra);
  c.arc(a[0]!, a[1]!, ra, ang + side, ang + TAU - side);
  c.arc(b[0]!, b[1]!, rb, ang - side, ang + side);
  c.closePath();
}

/**
 * Zoom-compensated ink: the factor for line widths in model units, drawn at `scale` px per unit, so that a line
 * draws as if the scale were clamped to lo..hi (lines stay visible on a tiny figure and do not blob on a close-up).
 */
export const inkScale = (scale: number, lo = 0.5, hi = 1.8) => Math.max(lo, Math.min(hi, scale)) / scale;

/** Run draw calls back to front: smaller z first; equal z keeps the given order. */
export function paint(items: readonly { z: number; draw: () => void }[]) {
  items.map((it, i) => ({ it, i })).sort((p, q) => p.it.z - q.it.z || p.i - q.i).forEach(({ it }) => it.draw());
}

// ---------- face, expressions & syllable lip-sync ----------

/** Standard anime lip-sync visemes (Japanese 5 vowels + closed/bilabial, fricative/teeth, nasal). */
export type Viseme = 'closed' | 'a' | 'i' | 'u' | 'e' | 'o' | 'fv' | 'n';

/** Continuous parametric mouth shape for smooth co-articulated lip-sync. */
export interface MouthShape {
  viseme: Viseme;
  /** Jaw opening 0..1. */
  open: number;
  /** Lip stretch: -1 puckered ('u'/'o') .. +1 wide ('i'/'e'/smile). */
  wide: number;
  /** Lip rounding 0..1. */
  round: number;
  /** Corner lift: -1 frown .. +1 smile. */
  smile: number;
  /** Upper teeth visibility 0..1. */
  teeth: number;
  /** Tongue visibility 0..1. */
  tongue: number;
}

const KANA_VOWEL: Record<string, Viseme> = {
  あ: 'a', か: 'a', が: 'a', さ: 'a', ざ: 'a', た: 'a', だ: 'a', な: 'a', は: 'a', ば: 'a', ぱ: 'a', ま: 'a', や: 'a', ら: 'a', わ: 'a', ぁ: 'a', ゃ: 'a',
  い: 'i', き: 'i', ぎ: 'i', し: 'i', じ: 'i', ち: 'i', ぢ: 'i', に: 'i', ひ: 'i', び: 'i', ぴ: 'i', み: 'i', り: 'i', ぃ: 'i',
  う: 'u', く: 'u', ぐ: 'u', す: 'u', ず: 'u', つ: 'u', づ: 'u', ぬ: 'u', ふ: 'u', ぶ: 'u', ぷ: 'u', む: 'u', ゆ: 'u', る: 'u', ぅ: 'u', ゅ: 'u',
  え: 'e', け: 'e', げ: 'e', せ: 'e', ぜ: 'e', て: 'e', で: 'e', ね: 'e', へ: 'e', べ: 'e', ぺ: 'e', め: 'e', れ: 'e', ぇ: 'e',
  お: 'o', こ: 'o', ご: 'o', そ: 'o', ぞ: 'o', と: 'o', ど: 'o', の: 'o', ほ: 'o', ぼ: 'o', ぽ: 'o', も: 'o', よ: 'o', ろ: 'o', を: 'o', ぉ: 'o', ょ: 'o',
  ん: 'n', っ: 'closed',
};

const BILABIAL_KANA = new Set([...'まみむめもばびぶべぼぱぴぷぺぽ']);

/**
 * Parse a romaji, kana, or English syllable into its brief consonant onset viseme and main vowel viseme.
 * Ghost sync syllables like `(o)` return closed.
 */
export function syllableViseme(text: string): { onset: Viseme | null; vowel: Viseme } {
  const raw = text.trim();
  if (!raw || /^\([^)]*\)$/.test(raw)) return { onset: null, vowel: 'closed' };
  // Convert katakana to hiragana if present
  const hira = raw.replace(/[\u30a1-\u30f6]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0x60));
  const kanaChars = [...hira].filter((ch) => KANA_VOWEL[ch] !== undefined);
  if (kanaChars.length) {
    const first = kanaChars[0]!;
    const last = kanaChars[kanaChars.length - 1]!;
    const onset: Viseme | null = BILABIAL_KANA.has(first) ? 'closed' : first === 'ふ' ? 'fv' : null;
    return { onset, vowel: KANA_VOWEL[last]! };
  }
  const s = raw.toLowerCase().replace(/[^a-z]/g, '');
  if (!s) return { onset: null, vowel: 'closed' };
  const c0 = s[0]!;
  const onset: Viseme | null = c0 === 'm' || c0 === 'b' || c0 === 'p' ? 'closed' : c0 === 'f' || c0 === 'v' ? 'fv' : null;
  // Trailing or lone syllabic n / ng / m
  if (s === 'n' || s === 'nn' || s === 'm' || s === 'ng') return { onset: 'closed', vowel: 'n' };
  // Common vowel digraphs first (English & romaji)
  if (s.includes('oo') || s.includes('ou') && s.endsWith('ou')) return { onset, vowel: s.includes('oo') ? 'u' : 'o' };
  if (s.includes('ee') || s.includes('ea')) return { onset, vowel: 'i' };
  // Find primary vowel nucleus (last vowel in Japanese romaji syllables like kya/sha/tsu/cho; first strong vowel otherwise)
  const vowels = [...s].filter((ch) => 'aiueoy'.includes(ch));
  if (!vowels.length) return { onset: onset ?? 'closed', vowel: 'closed' };
  // For diphthongs like ai/ei/oi/au, emphasize the main open vowel; for glides ya/yu/yo/wa, take the vowel after y/w
  let vChar = vowels[vowels.length - 1]!;
  if (vowels.length >= 2) {
    const pair = vowels.slice(-2).join('');
    if (pair === 'ai' || pair === 'ae') vChar = 'a';
    else if (pair === 'ei') vChar = 'e';
    else if (pair === 'oi' || pair === 'ou') vChar = 'o';
    else if (pair === 'au') vChar = 'a';
  }
  const vowel: Viseme = vChar === 'a' ? 'a' : vChar === 'i' || vChar === 'y' ? 'i' : vChar === 'u' ? 'u' : vChar === 'e' ? 'e' : 'o';
  return { onset, vowel };
}

const VISEME_BASE: Record<Viseme, Omit<MouthShape, 'viseme'>> = {
  closed: { open: 0.0, wide: 0.0, round: 0.0, smile: 0.0, teeth: 0.0, tongue: 0.0 },
  a: { open: 0.92, wide: 0.25, round: 0.15, smile: 0.1, teeth: 0.65, tongue: 0.85 },
  i: { open: 0.34, wide: 0.92, round: 0.0, smile: 0.45, teeth: 0.95, tongue: 0.15 },
  u: { open: 0.36, wide: -0.78, round: 0.95, smile: -0.05, teeth: 0.0, tongue: 0.35 },
  e: { open: 0.58, wide: 0.65, round: 0.05, smile: 0.22, teeth: 0.78, tongue: 0.65 },
  o: { open: 0.78, wide: -0.45, round: 0.88, smile: 0.0, teeth: 0.18, tongue: 0.72 },
  fv: { open: 0.18, wide: 0.35, round: 0.0, smile: 0.05, teeth: 0.9, tongue: 0.0 },
  n: { open: 0.06, wide: 0.12, round: 0.0, smile: 0.05, teeth: 0.0, tongue: 0.0 },
};

/** Build a continuous `MouthShape` for a viseme, scaled by vocal energy (0..1) and emotional smile (-1..1). */
export function visemeShape(viseme: Viseme, energy = 1, smile = 0): MouthShape {
  const b = VISEME_BASE[viseme];
  const e = cl01(energy);
  return {
    viseme,
    open: b.open * e,
    wide: b.wide * (0.45 + 0.55 * e) + smile * 0.22,
    round: b.round * e,
    smile: Math.max(-1, Math.min(1, b.smile * 0.5 + smile)),
    teeth: b.teeth * e,
    tongue: b.tongue * e,
  };
}

function lerpMouth(a: MouthShape, b: MouthShape, w: number): MouthShape {
  const u = cl01(w);
  return {
    viseme: u < 0.5 ? a.viseme : b.viseme,
    open: a.open + (b.open - a.open) * u,
    wide: a.wide + (b.wide - a.wide) * u,
    round: a.round + (b.round - a.round) * u,
    smile: a.smile + (b.smile - a.smile) * u,
    teeth: a.teeth + (b.teeth - a.teeth) * u,
    tongue: a.tongue + (b.tongue - a.tongue) * u,
  };
}

/**
 * Pure syllable-accurate lip-sync at song time `t`. Reads the sung syllable from `lyrics` (if present), inserts a
 * brief consonant onset closure on bilabials (`m/b/p`) and fricatives (`f/v`), co-articulates smoothly across syllable
 * boundaries, and modulates opening with `vocal` energy (0..1). Falls back to vocal-envelope opening without lyrics.
 */
export function lipSync(lyrics: Lyrics | null | undefined, t: number, vocal = 0, smile = 0): MouthShape {
  const rest = visemeShape('closed', 0, smile);
  if (lyrics) {
    // Check current line or an immediately adjacent line for smooth lead-in/release
    const line = lyrics.lineAt(t) ?? lyrics.lineAt(t + 0.04) ?? lyrics.lineAt(t - 0.04);
    if (line) {
      const syls = syllables(line);
      // Find active syllable (or nearest within 35 ms for co-articulation)
      let idx = -1;
      for (let i = 0; i < syls.length; i++) {
        if (t >= syls[i]!.start - 0.035 && t <= syls[i]!.end + 0.035) { idx = i; break; }
      }
      if (idx >= 0) {
        const s = syls[idx]!;
        const dur = Math.max(0.04, s.end - s.start);
        const { onset, vowel } = syllableViseme(s.text);
        const env = Math.max(0.45, Math.min(1, vocal > 0.02 ? 0.55 + 0.55 * vocal : 0.85));
        // Attack / sustain / release envelope over the syllable
        const atk = EASE.out(cl01((t - (s.start - 0.025)) / Math.min(0.055, dur * 0.35)));
        const rel = 1 - EASE.in(cl01((t - (s.end - Math.min(0.045, dur * 0.25))) / Math.min(0.07, dur * 0.35 + 0.025)));
        const next = syls[idx + 1];
        const connected = next !== undefined && next.start - s.end < 0.06;
        const amp = env * atk * (connected ? Math.max(0.65, rel) : rel);
        let target = visemeShape(vowel, amp, smile);
        // Brief consonant onset (e.g. lips press closed at start of 'ma'/'ba'/'pa')
        const onsetDur = Math.min(0.04, dur * 0.22);
        if (onset && t >= s.start - 0.02 && t < s.start + onsetDur) {
          const ow = 1 - cl01((t - s.start) / onsetDur);
          target = lerpMouth(target, visemeShape(onset, 0.7, smile), ow * 0.85);
        }
        // Co-articulate smoothly into the next connected syllable
        if (connected && next && t > s.end - 0.03) {
          const nextV = syllableViseme(next.text);
          const nextShape = visemeShape(nextV.onset ?? nextV.vowel, env * 0.8, smile);
          const blendW = cl01((t - (s.end - 0.03)) / 0.06);
          target = lerpMouth(target, nextShape, blendW * 0.5);
        }
        return target;
      }
    }
  }
  if (vocal > 0.06) {
    // Fallback without lyrics: alternate smoothly between 'a', 'e', 'o' with vocal energy
    const v: Viseme = vocal > 0.65 ? 'a' : vocal > 0.35 ? 'e' : 'o';
    return visemeShape(v, cl01((vocal - 0.06) / 0.75), smile);
  }
  return rest;
}

/** Continuous facial expression parameters (eyes, brows, smile, blush, sweat, eye shine). */
export interface FaceExpr {
  eyeOpenL: number;
  eyeOpenR: number;
  /** Lower-lid raise 0..1 (squinting, smiling cheeks, tension). */
  squint: number;
  /** Iris scale (1 normal, 0.35 shock pinprick, 1.12 bright/wide). */
  pupil: number;
  /** Brow height: -1 low/furrowed .. +1 high/surprised. */
  browLift: number;
  /** Brow tilt: -1 worried/sad .. +1 angry/determined. */
  browTilt: number;
  /** Mouth corner lift: -1 frown .. +1 smile. */
  smile: number;
  blush: number;
  sweat: number;
  /** Eye highlight intensity: 0 hollow/dead, 1 normal, 1.4 starry/bright. */
  shine: number;
}

export type ExprName = 'neutral' | 'happy' | 'smug' | 'angry' | 'sad' | 'shock' | 'wince' | 'tired' | 'blank' | 'sing';

export const EXPRESSION: Record<ExprName, FaceExpr> = {
  neutral: { eyeOpenL: 1, eyeOpenR: 1, squint: 0, pupil: 1, browLift: 0, browTilt: 0, smile: -0.1, blush: 0, sweat: 0, shine: 1 },
  happy: { eyeOpenL: 0.92, eyeOpenR: 0.92, squint: 0.45, pupil: 1.08, browLift: 0.45, browTilt: -0.15, smile: 0.95, blush: 0.65, sweat: 0, shine: 1.35 },
  smug: { eyeOpenL: 0.68, eyeOpenR: 0.78, squint: 0.38, pupil: 0.96, browLift: 0.2, browTilt: 0.35, smile: 0.72, blush: 0, sweat: 0, shine: 1.05 },
  angry: { eyeOpenL: 0.88, eyeOpenR: 0.88, squint: 0.28, pupil: 0.9, browLift: -0.55, browTilt: 1.0, smile: -0.75, blush: 0, sweat: 0, shine: 0.95 },
  sad: { eyeOpenL: 0.78, eyeOpenR: 0.78, squint: 0.2, pupil: 1.06, browLift: 0.3, browTilt: -0.9, smile: -0.68, blush: 0.15, sweat: 0, shine: 1.15 },
  shock: { eyeOpenL: 1.0, eyeOpenR: 1.0, squint: 0, pupil: 0.38, browLift: 0.95, browTilt: -0.35, smile: -0.35, blush: 0, sweat: 0.75, shine: 0.25 },
  wince: { eyeOpenL: 0.08, eyeOpenR: 0.08, squint: 0.85, pupil: 0.9, browLift: -0.35, browTilt: -0.75, smile: -0.7, blush: 0, sweat: 0.6, shine: 0.8 },
  tired: { eyeOpenL: 0.48, eyeOpenR: 0.48, squint: 0.12, pupil: 0.94, browLift: -0.25, browTilt: -0.3, smile: -0.25, blush: 0, sweat: 0.2, shine: 0.45 },
  blank: { eyeOpenL: 0.82, eyeOpenR: 0.82, squint: 0, pupil: 0.88, browLift: -0.1, browTilt: 0, smile: -0.12, blush: 0, sweat: 0, shine: 0 },
  sing: { eyeOpenL: 0.96, eyeOpenR: 0.96, squint: 0.18, pupil: 1.04, browLift: 0.25, browTilt: 0.15, smile: 0.35, blush: 0.2, sweat: 0, shine: 1.15 },
};

/** Resolve a named expression, or smoothly blend two expressions `a -> b` by `w` (0..1). */
export function expression(a: ExprName | Partial<FaceExpr>, b?: ExprName | Partial<FaceExpr>, w = 0): FaceExpr {
  const resolve = (e: ExprName | Partial<FaceExpr>): FaceExpr =>
    typeof e === 'string' ? { ...EXPRESSION[e] } : { ...EXPRESSION.neutral, ...e };
  const fa = resolve(a);
  if (!b || w <= 0) return fa;
  return blend(fa, resolve(b), cl01(w));
}

function hash1(n: number): number {
  const x = Math.sin(n * 127.1 + 311.7) * 43758.5453123;
  return x - Math.floor(x);
}

/**
 * Natural non-periodic anime eye blink (0 closed .. 1 open), pure function of `t`.
 * Fast lid close (~45 ms), slightly slower soft open (~90 ms), with occasional double-blinks.
 */
export function autoBlink(t: number, seed = 1): number {
  const slot = Math.floor(t / 2.6);
  const h = hash1(slot * 17.3 + seed * 3.1);
  const start = slot * 2.6 + 0.4 + h * 1.7;
  const dbl = hash1(slot * 31.7 + seed * 5.9) < 0.22;
  const pulseAt = (t0: number) => {
    const dt = t - t0;
    if (dt < 0 || dt > 0.145) return 1;
    if (dt < 0.045) return 1 - EASE.in(dt / 0.045);
    if (dt < 0.06) return 0;
    return EASE.out((dt - 0.06) / 0.085);
  };
  const b1 = pulseAt(start);
  return dbl ? Math.min(b1, pulseAt(start + 0.22)) : b1;
}

/** Natural anime eye micro-saccades (quick glance darts held for ~0.7-1.4 s), pure function of `t`. */
export function autoGaze(t: number, seed = 1): [number, number] {
  const step = 0.85, idx = Math.floor(t / step), local = (t - idx * step) / step;
  const at = (k: number): [number, number] => {
    const h = hash1(k * 13.7 + seed * 7.1);
    if (h > 0.58) return [0, 0];
    return [(hash1(k * 29.1 + seed) - 0.5) * 0.72, (hash1(k * 43.3 + seed) - 0.5) * 0.26];
  };
  const prev = at(idx - 1), curr = at(idx);
  const u = EASE.out(cl01(local / 0.12));
  return [prev[0] + (curr[0] - prev[0]) * u, prev[1] + (curr[1] - prev[1]) * u];
}
