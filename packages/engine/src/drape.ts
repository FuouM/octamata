// drape: a garment (a `Lathe` of puppet.ts: a skirt, a coat tail, a dress) that hangs over the limbs of a figure,
// solved for one pose at a time. No time steps and no state: the same pose always gives the same cloth, in any
// render order. Motion (sway, lag) stays the job of the springs that move the lathe's rings.
//
// The model: a grid of cloth points (meridians from the waist down, rows round the ring) in the bone space of the
// garment, relaxed in rounds from the rest lathe (position based dynamics, as in the bone chains of KawaiiPhysics
// or VRM spring bones, with the chains joined in a ring):
//   colliders  capsules (a segment and a radius) in the figure's space that the garment wraps: thighs and shins
//              inside a skirt. Each one moves from its rest place (`from`) into the pose over the first 60% of the
//              rounds, so a thigh that lifts under the cloth carries it on top (small steps, not one big jump)
//   memory     each point is pulled toward the point above it plus its rest edge: a stiff flared cloth keeps its
//              flare and hangs on past a contact, it does not collapse onto the limb
//   meridian   each edge from a point to the point above it keeps its rest length (the top row is pinned), so a
//              cloth pushed out over a limb rides up (the hem rises)
//   ring       each edge round a ring can shorten (pleats) and can stretch only to `slack` times its rest length:
//              the cloth goes taut between the thighs
//   contact    last in each round, a point within a capsule plus `margin` moves out from the capsule's axis on the
//              side it came from (the side of the round before), so a limb never passes through the cloth
// When no rest point is within a capsule plus the margin, the cloth is the rest surface (no solve).
// Material points keep their rest coordinates (phi, y): a pattern drawn on the rest lathe (pleats, a hem band, a
// slanted tail hem) moves with the cloth.
import { Lathe, norm3, segDist, segParam, sub3, type Ring, type V3, Xf } from './puppet';

const TAU = Math.PI * 2;

/** A collider: the points within `r` of the segment a..b (figure space). With `rb` it is a tapered capsule: its radius
 *  runs from `r` at a to `rb` at b (as the tapered capsule limiters of KawaiiPhysics: the radius at the nearest point
 *  of the axis). */
export interface Capsule {
  a: V3;
  b: V3;
  r: number;
  rb?: number;
  /** A name for checks and diagrams (a thigh, a shin). */
  name?: string;
}

/** A tapered limb a..b (radius ra at a, rb at b) as `n` tapered capsules (default 1: one capsule). */
export function taper(a: V3, b: V3, ra: number, rb: number, n = 1, name?: string): Capsule[] {
  const out: Capsule[] = [];
  for (let i = 0; i < n; i++) {
    const u0 = i / n, u1 = (i + 1) / n;
    const p = (u: number): V3 => [a[0] + (b[0] - a[0]) * u, a[1] + (b[1] - a[1]) * u, a[2] + (b[2] - a[2]) * u];
    out.push({ a: p(u0), b: p(u1), r: ra + (rb - ra) * u0, rb: ra + (rb - ra) * u1, ...(name ? { name } : {}) });
  }
  return out;
}

/** Values per capsule in a capsule buffer: a (x, y, z), b (x, y, z) and the reach (radius plus margin) at a and at b. */
const CAP = 8;

/** Capsule c into buffer C at m, its radii plus `add`, its ends through `f` (default: as they are). */
function capSet(C: Float64Array, m: number, c: Capsule, add: number, scale = 1, f?: (p: V3) => V3) {
  const a = f ? f(c.a) : c.a, b = f ? f(c.b) : c.b;
  C[m] = a[0]; C[m + 1] = a[1]; C[m + 2] = a[2];
  C[m + 3] = b[0]; C[m + 4] = b[1]; C[m + 5] = b[2];
  C[m + 6] = c.r * scale + add;
  C[m + 7] = (c.rb ?? c.r) * scale + add;
}

/** The reach of capsule m in buffer C at place t (0..1) along its axis (written out in the hot loops). */
const reachAt = (C: Float64Array, m: number, t: number) => C[m + 6]! + (C[m + 7]! - C[m + 6]!) * t;
/** A drape stops its rounds when no point moved more than this in one (units), once the colliders are in the pose. */
const SETTLED = 0.05;

/** The point of the axis of capsule `o` in buffer C nearest to p, into q (q[3]: its place along the axis, 0..1).
 *  Returns the squared distance to it. */
function nearAxis(C: Float64Array, o: number, px: number, py: number, pz: number, q: Float64Array): number {
  const ax = C[o]!, ay = C[o + 1]!, az = C[o + 2]!, bx = C[o + 3]! - ax, by = C[o + 4]! - ay, bz = C[o + 5]! - az;
  const L = bx * bx + by * by + bz * bz;
  let t = L > 1e-12 ? ((px - ax) * bx + (py - ay) * by + (pz - az) * bz) / L : 0;
  t = t < 0 ? 0 : t > 1 ? 1 : t;
  q[0] = ax + bx * t;
  q[1] = ay + by * t;
  q[2] = az + bz * t;
  q[3] = t;
  const dx = px - q[0], dy = py - q[1], dz = pz - q[2];
  return dx * dx + dy * dy + dz * dz;
}

/** The distance from p to the surface of capsule c (below 0: inside, by that depth). */
export function capsuleDist(p: V3, c: Capsule): number {
  const t = segParam(p, c.a, c.b);
  return segDist(p, c.a, c.b) - (c.r + ((c.rb ?? c.r) - c.r) * t);
}

/**
 * Capsules that move from their rest place (`from`) into the pose (`pose`) over the rounds of a solve, in a capsule
 * buffer: the capsules of the round (`cur`), of the round before (`prev`), and their boxes. `out` moves a point out
 * of them. Shared by the cloth and the straps.
 */
class Limbs {
  readonly nc: number;
  cur: Float64Array;
  prev: Float64Array;
  /** Per capsule its box (lo x, y, z, hi x, y, z), then the box of all of them. */
  readonly box: Float64Array;
  /** The place out of the capsules that `out` found. */
  readonly res = new Float64Array(3);
  private readonly q = new Float64Array(4);
  private readonly qf = new Float64Array(4);

  constructor(private readonly from: Float64Array, private readonly pose: Float64Array) {
    this.nc = from.length / CAP;
    this.cur = from.slice();
    this.prev = new Float64Array(from.length);
    this.box = new Float64Array(this.nc * 6 + 6);
  }

  /** The next round: the capsules at progress u from their rest place to the pose (the ones before become `prev`). */
  step(u: number) {
    const t = this.prev;
    this.prev = this.cur;
    this.cur = t;
    const { cur, box, nc, from, pose } = this, U = nc * 6;
    for (let m = 0; m < nc * CAP; m++) cur[m] = from[m]! + (pose[m]! - from[m]!) * u;
    box.fill(Infinity, U, U + 3);
    box.fill(-Infinity, U + 3);
    for (let n = 0; n < nc; n++) {
      const m = n * CAP, R = Math.max(cur[m + 6]!, cur[m + 7]!);
      for (let a = 0; a < 3; a++) {
        const lo = Math.min(cur[m + a]!, cur[m + 3 + a]!) - R, hi = Math.max(cur[m + a]!, cur[m + 3 + a]!) + R;
        box[n * 6 + a] = lo;
        box[n * 6 + 3 + a] = hi;
        box[U + a] = Math.min(box[U + a]!, lo);
        box[U + 3 + a] = Math.max(box[U + 3 + a]!, hi);
      }
    }
  }

  /** Whether p lies outside the box of all the capsules (no capsule can reach it). */
  far(px: number, py: number, pz: number): boolean {
    const b = this.box, U = this.nc * 6;
    return px < b[U]! || py < b[U + 1]! || pz < b[U + 2]! || px > b[U + 3]! || py > b[U + 4]! || pz > b[U + 5]!;
  }

  /**
   * Point p (that was at o in the round before) out of the capsules of the round, into `res`: within a capsule it
   * moves out from the axis to the reach, the nearest way (as the limiters of KawaiiPhysics and SPCRJointDynamics
   * do). Only a point that crossed the axis in the round (it was outside, now it is past the middle) goes back to the
   * side it came from. (hx, hz): a place to push a point on an axis toward. False when it does not move.
   */
  out(px: number, py: number, pz: number, ox: number, oy: number, oz: number, hx: number, hz: number): boolean {
    const { cur, prev, box, q, qf, res } = this;
    let moved = false;
    for (let n = 0; n < this.nc; n++) {
      const b = n * 6, m = n * CAP;
      if (px < box[b]! || py < box[b + 1]! || pz < box[b + 2]! || px > box[b + 3]! || py > box[b + 4]! || pz > box[b + 5]!) continue;
      const d2 = nearAxis(cur, m, px, py, pz, q), R = cur[m + 6]! + (cur[m + 7]! - cur[m + 6]!) * q[3]!;
      if (d2 >= R * R) continue;
      const f2 = nearAxis(prev, m, ox, oy, oz, qf), Rp = (prev[m + 6]! + (prev[m + 7]! - prev[m + 6]!) * qf[3]!) * 0.999;
      let nx = px - q[0]!, ny = py - q[1]!, nz = pz - q[2]!, nl = Math.sqrt(d2);
      const fx = ox - qf[0]!, fy = oy - qf[1]!, fz = oz - qf[2]!;
      const ax = cur[m + 3]! - cur[m]!, ay = cur[m + 4]! - cur[m + 1]!, az = cur[m + 5]! - cur[m + 2]!, aa = ax * ax + ay * ay + az * az || 1;
      if (f2 >= Rp * Rp && fx * nx + fy * ny + fz * nz < 0) {
        // the side it came from, at right angles to the axis where the point is beside it (not past an end)
        nx = fx;
        ny = fy;
        nz = fz;
        if (q[3]! > 0 && q[3]! < 1) {
          const s = (nx * ax + ny * ay + nz * az) / aa;
          nx -= ax * s;
          ny -= ay * s;
          nz -= az * s;
        }
        nl = Math.sqrt(nx * nx + ny * ny + nz * nz);
      }
      if (nl < 1e-9) {
        nx = hx - q[0]!;
        ny = 0;
        nz = hz - q[2]!;
        nl = Math.sqrt(nx * nx + nz * nz) || 1;
      }
      px = q[0]! + (nx * R) / nl;
      py = q[1]! + (ny * R) / nl;
      pz = q[2]! + (nz * R) / nl;
      moved = true;
    }
    res[0] = px;
    res[1] = py;
    res[2] = pz;
    return moved;
  }
}

/**
 * The cloth of one drape solve (bone space): the points of a K x J grid (row-major, row 0 pinned), their places in
 * the round before, the rest edges, and the limbs. The steps of a round are its methods.
 */
class Cloth {
  readonly X: Float64Array;
  readonly Y: Float64Array;
  readonly Z: Float64Array;
  readonly PX: Float64Array;
  readonly PY: Float64Array;
  readonly PZ: Float64Array;
  private readonly DX: Float64Array;
  private readonly DY: Float64Array;
  private readonly DZ: Float64Array;
  /** The rest edge up the meridian (vector and length) and round the ring (length to the next column). */
  private readonly EX: Float64Array;
  private readonly EY: Float64Array;
  private readonly EZ: Float64Array;
  private readonly LV: Float64Array;
  private readonly LR: Float64Array;

  constructor(
    private readonly K: number, private readonly J: number,
    private readonly RX: Float64Array, RY: Float64Array, private readonly RZ: Float64Array, readonly limbs: Limbs,
  ) {
    const N = K * J;
    this.X = RX.slice();
    this.Y = RY.slice();
    this.Z = RZ.slice();
    this.PX = new Float64Array(N);
    this.PY = new Float64Array(N);
    this.PZ = new Float64Array(N);
    this.DX = new Float64Array(N);
    this.DY = new Float64Array(N);
    this.DZ = new Float64Array(N);
    this.EX = new Float64Array(N);
    this.EY = new Float64Array(N);
    this.EZ = new Float64Array(N);
    this.LV = new Float64Array(N);
    this.LR = new Float64Array(N);
    for (let i = 0; i < N; i++) {
      const k = i % K, n = i - k + ((k + 1) % K);
      this.LR[i] = Math.hypot(RX[n]! - RX[i]!, RY[n]! - RY[i]!, RZ[n]! - RZ[i]!);
      if (i < K) continue;
      this.EX[i] = RX[i]! - RX[i - K]!;
      this.EY[i] = RY[i]! - RY[i - K]!;
      this.EZ[i] = RZ[i]! - RZ[i - K]!;
      this.LV[i] = Math.hypot(this.EX[i]!, this.EY[i]!, this.EZ[i]!);
    }
  }

  /** Memory, from the top down: each point moves `stiff` of the way to the point above it plus its rest edge. */
  memory(stiff: number) {
    const { X, Y, Z, EX, EY, EZ, K } = this, N = X.length;
    for (let i = K; i < N; i++) {
      X[i] = X[i]! + stiff * (X[i - K]! + EX[i]! - X[i]!);
      Y[i] = Y[i]! + stiff * (Y[i - K]! + EY[i]! - Y[i]!);
      Z[i] = Z[i]! + stiff * (Z[i - K]! + EZ[i]! - Z[i]!);
    }
  }

  /** Ring: an edge longer than `slack` times its rest length pulls its two ends together (all edges at once, so no
   *  side leads). */
  ring(slack: number) {
    const { X, Y, Z, DX, DY, DZ, LR, K } = this, N = X.length;
    DX.fill(0);
    DY.fill(0);
    DZ.fill(0);
    for (let i = K; i < N; i++) {
      const k = i % K, n = k === K - 1 ? i - k : i + 1;
      const ex = X[n]! - X[i]!, ey = Y[n]! - Y[i]!, ez = Z[n]! - Z[i]!, d = Math.sqrt(ex * ex + ey * ey + ez * ez), lim = LR[i]! * slack;
      if (d <= lim) continue;
      const f = (0.5 * (d - lim)) / d;
      DX[i] = DX[i]! + ex * f;
      DY[i] = DY[i]! + ey * f;
      DZ[i] = DZ[i]! + ez * f;
      DX[n] = DX[n]! - ex * f;
      DY[n] = DY[n]! - ey * f;
      DZ[n] = DZ[n]! - ez * f;
    }
    for (let i = K; i < N; i++) {
      X[i] = X[i]! + DX[i]!;
      Y[i] = Y[i]! + DY[i]!;
      Z[i] = Z[i]! + DZ[i]!;
    }
  }

  /** Meridians: each edge back to its rest length. A sweep up the cloth moves both ends of an edge (a contact low on
   *  the cloth pulls the cloth above it straight), then a sweep down moves only the lower end (follow the leader, as
   *  bone chains restore their lengths): each edge ends the step at its rest length, the pinned top row stays. */
  meridians() {
    const { X, Y, Z, LV, K, J } = this;
    for (let j = J - 1; j >= 2; j--) {
      for (let i = j * K; i < (j + 1) * K; i++) {
        const a = i - K, ex = X[i]! - X[a]!, ey = Y[i]! - Y[a]!, ez = Z[i]! - Z[a]!, d = Math.sqrt(ex * ex + ey * ey + ez * ez);
        if (d < 1e-9) continue;
        const f = ((d - LV[i]!) / d) * 0.5;
        X[i] = X[i]! - ex * f;
        Y[i] = Y[i]! - ey * f;
        Z[i] = Z[i]! - ez * f;
        X[a] = X[a]! + ex * f;
        Y[a] = Y[a]! + ey * f;
        Z[a] = Z[a]! + ez * f;
      }
    }
    for (let i = K; i < X.length; i++) {
      const a = i - K, ex = X[i]! - X[a]!, ey = Y[i]! - Y[a]!, ez = Z[i]! - Z[a]!, d = Math.sqrt(ex * ex + ey * ey + ez * ez);
      if (d < 1e-9) continue;
      const f = LV[i]! / d;
      X[i] = X[a]! + ex * f;
      Y[i] = Y[a]! + ey * f;
      Z[i] = Z[a]! + ez * f;
    }
  }

  /** The largest squared move of a point in the round (from its place at the start of the round). */
  moved(): number {
    const { X, Y, Z, PX, PY, PZ } = this;
    let m = 0;
    for (let i = 0; i < X.length; i++) {
      const dx = X[i]! - PX[i]!, dy = Y[i]! - PY[i]!, dz = Z[i]! - PZ[i]!, d = dx * dx + dy * dy + dz * dz;
      if (d > m) m = d;
    }
    return m;
  }

  /**
   * Contact, last in a round: no point below the pinned row ends it inside a limb. First the middle of the two
   * diagonals of each cell (a thigh can cut the cloth between its points, as the bridge colliders of KawaiiPhysics
   * stand for the space between two chains): its move moves the two ends of the diagonal (an end in the pinned row
   * stays, the other moves twice as far). Then each point. The pinned row (the waistband) never moves: it is sewn to
   * the pelvis, and the root of a thigh lives inside the hips, under it (the colliders start where the thigh leaves
   * the hips).
   */
  contact() {
    const { X, Y, Z, PX, PY, PZ, K, J, RX, RZ, limbs } = this, N = X.length, res = limbs.res;
    for (let j = 0; j + 1 < J; j++) {
      for (let k = 0; k < K; k++) {
        const a = j * K + k, b = k === K - 1 ? j * K : a + 1;
        this.diagonal(a, b + K, j === 0);
        this.diagonal(b, a + K, j === 0);
      }
    }
    for (let i = K; i < N; i++) {
      const px = X[i]!, py = Y[i]!, pz = Z[i]!;
      if (limbs.far(px, py, pz) || !limbs.out(px, py, pz, PX[i]!, PY[i]!, PZ[i]!, RX[i]!, RZ[i]!)) continue;
      X[i] = res[0]!;
      Y[i] = res[1]!;
      Z[i] = res[2]!;
    }
  }

  /** The middle of the edge from point a (above) to point c (below) out of the limbs, its ends with it (`pinned`: a
   *  stays, c moves twice as far, so the middle moves as far). */
  private diagonal(a: number, c: number, pinned: boolean) {
    const { X, Y, Z, PX, PY, PZ, limbs } = this, res = limbs.res;
    const px = (X[a]! + X[c]!) / 2, py = (Y[a]! + Y[c]!) / 2, pz = (Z[a]! + Z[c]!) / 2;
    if (limbs.far(px, py, pz)) return;
    if (!limbs.out(px, py, pz, (PX[a]! + PX[c]!) / 2, (PY[a]! + PY[c]!) / 2, (PZ[a]! + PZ[c]!) / 2, this.RX[a]!, this.RZ[a]!)) return;
    const w = pinned ? 2 : 1, dx = (res[0]! - px) * w, dy = (res[1]! - py) * w, dz = (res[2]! - pz) * w;
    if (!pinned) {
      X[a] = X[a]! + dx;
      Y[a] = Y[a]! + dy;
      Z[a] = Z[a]! + dz;
    }
    X[c] = X[c]! + dx;
    Y[c] = Y[c]! + dy;
    Z[c] = Z[c]! + dz;
  }
}

export interface DrapeOpts {
  /** The rest heights the cloth covers (bone space): the pinned top row and the lowest row (default: the lathe's
   *  first and last ring). Material below y1 continues the last row's direction. */
  y0?: number;
  y1?: number;
  /** Space between the cloth and a limb (units, default 6). An outer layer takes a larger margin than an inner one. */
  margin?: number;
  /** Ring length the cloth can give, as a part of the rest ring (default 1.15: pleats). 1 is a cloth without slack:
   *  it goes taut between the limbs as soon as one pushes it out. */
  slack?: number;
  /** Pull of each point toward its rest shape below the point above it, per round (0..1, default 0.3). 0 is a limp
   *  cloth, a larger value a stiffer one. */
  stiff?: number;
  /** Rounds of the solve (default 24). */
  iters?: number;
  /** Meridians round the ring (default 48) and rows from y0 to y1 (default: one per 8 units, at least 8). */
  cols?: number;
  rows?: number;
  /** Where each collider stands at rest, in the bone space of the garment, paired with `colliders` by index (a
   *  missing entry: the collider is in the pose from the first round). Default: all colliders in the pose. */
  from?: readonly (Capsule | undefined)[];
}

/**
 * A lathe garment draped over colliders for one pose. It is a `Lathe`: `patch`, `curve` and `at` take rest (phi, y)
 * and give the draped cloth, and the half that `patch` keeps (front or `back`) is the half of the draped surface that
 * faces the camera (or away). Build it for each frame with the bone transform of the garment and the colliders in the
 * same (figure) space; the methods must then get the same transform.
 */
export class DrapedLathe extends Lathe {
  /** The draped cloth in bone space, row-major: point (col k, row j) is grid[j * cols + k]. Column k is at rest
   *  angle k * 2pi / cols - pi. */
  readonly grid: V3[];
  readonly cols: number;
  readonly rows: number;
  readonly y0: number;
  readonly y1: number;
  /** True when no collider came within the margin of the rest cloth (the drape is the rest surface). */
  readonly rest: boolean;
  /** The farthest a point of the cloth moved from its rest place (units; 0 at rest). */
  readonly push: number;
  private view: { lo: number[]; span: number[]; ok: boolean[] } | null = null;
  private viewXf: Xf | null = null;

  constructor(base: Lathe, private readonly xf: Xf, colliders: readonly Capsule[], o: DrapeOpts = {}) {
    super(base.rings as readonly Ring[]);
    const y0 = o.y0 ?? this.rings[0]!.y, y1 = o.y1 ?? this.rings[this.rings.length - 1]!.y;
    const K = o.cols ?? 48, J = o.rows ?? Math.max(8, Math.ceil((y1 - y0) / 8) + 1);
    const margin = o.margin ?? 6, slack = o.slack ?? 1.15, stiff = o.stiff ?? 0.3, iters = Math.max(1, o.iters ?? 24);
    this.cols = K;
    this.rows = J;
    this.y0 = y0;
    this.y1 = y1;
    const dy = (y1 - y0) / (J - 1), N = K * J;
    // the rest grid in bone space
    const RX = new Float64Array(N), RY = new Float64Array(N), RZ = new Float64Array(N);
    for (let j = 0; j < J; j++) {
      const y = y0 + dy * j, r = super.ring(y);
      for (let k = 0; k < K; k++) {
        const ph = (k * TAU) / K - Math.PI, i = j * K + k;
        RX[i] = r.x + r.a * Math.sin(ph);
        RY[i] = y;
        RZ[i] = r.z + r.b * Math.cos(ph);
      }
    }
    // the colliders in bone space (a bone that scales gives its mean scale to the radii), in the pose and at rest
    const inv = xf.inv(), sc = Math.cbrt(Math.abs(inv.det())), nc = colliders.length;
    const pose = new Float64Array(nc * CAP), from = new Float64Array(nc * CAP), bone = (p: V3) => inv.apply(p);
    colliders.forEach((c, n) => {
      const f = o.from?.[n], m = n * CAP;
      capSet(pose, m, c, margin, sc, bone);
      if (f) capSet(from, m, f, margin);
      else from.set(pose.subarray(m, m + CAP), m);
    });
    // the fast path: no rest point within reach of a collider in the pose
    const q = new Float64Array(4);
    let touch = false;
    for (let i = 0; i < N && !touch; i++) {
      for (let m = 0; m < nc * CAP && !touch; m += CAP) {
        if (nearAxis(pose, m, RX[i]!, RY[i]!, RZ[i]!, q) < reachAt(pose, m, q[3]!) ** 2) touch = true;
      }
    }
    const grid: V3[] = new Array(N);
    if (!touch) {
      for (let i = 0; i < N; i++) grid[i] = [RX[i]!, RY[i]!, RZ[i]!];
      this.rest = true;
      this.push = 0;
      this.grid = grid;
      return;
    }
    const g = new Cloth(K, J, RX, RY, RZ, new Limbs(from, pose)), full = Math.max(1, Math.ceil(iters * 0.6));
    for (let it = 0; it < iters; it++) {
      const u = Math.min(1, (it + 1) / full);
      g.limbs.step(u);
      g.PX.set(g.X);
      g.PY.set(g.Y);
      g.PZ.set(g.Z);
      g.memory(stiff);
      g.ring(slack);
      g.meridians();
      g.contact();
      // the limbs are in the pose and no point moved more than `SETTLED`: more rounds change nothing
      if (u >= 1 && g.moved() < SETTLED * SETTLED) break;
    }
    // two more contact passes: in a round the points pass can push a diagonal back into a limb (and the diagonals a
    // point), so the cloth ends on contact alone
    g.contact();
    g.contact();
    let push = 0;
    const { X, Y, Z } = g;
    for (let i = 0; i < N; i++) {
      grid[i] = [X[i]!, Y[i]!, Z[i]!];
      push = Math.max(push, Math.sqrt((X[i]! - RX[i]!) ** 2 + (Y[i]! - RY[i]!) ** 2 + (Z[i]! - RZ[i]!) ** 2));
    }
    this.rest = false;
    this.push = push;
    this.grid = grid;
  }

  /** The draped point at rest (phi, y), raised `lift` off the cloth (along its ring's outward direction). */
  override local(phi: number, y: number, lift = 0): V3 {
    if (this.rest) return super.local(phi, y, lift);
    const K = this.cols, J = this.rows;
    let f = ((((phi + Math.PI) % TAU) + TAU) % TAU) / TAU * K;
    if (f >= K) f -= K;
    const k0 = Math.floor(f), fu = f - k0, k1 = (k0 + 1) % K;
    const g = (y - this.y0) / ((this.y1 - this.y0) / (J - 1));
    const P = (j: number): V3 => lerp(this.grid[j * K + k0]!, this.grid[j * K + k1]!, fu);
    let p: V3;
    if (g <= 0) {
      // above the pinned row: the rest surface (the waist and the body above it do not move)
      const r = super.local(phi, y, 0), top = super.local(phi, this.y0, 0), q = P(0);
      p = [r[0] + q[0] - top[0], r[1], r[2] + q[2] - top[2]];
    } else if (g >= J - 1) {
      const a = P(J - 2), b = P(J - 1), u = g - (J - 1);
      p = [b[0] + (b[0] - a[0]) * u, b[1] + (b[1] - a[1]) * u, b[2] + (b[2] - a[2]) * u];
    } else {
      // between rows j0 and j0 + 1: the same lerps as `P`, without the arrays
      const j0 = Math.floor(g), u = g - j0, gr = this.grid;
      const a0 = gr[j0 * K + k0]!, a1 = gr[j0 * K + k1]!, b0 = gr[(j0 + 1) * K + k0]!, b1 = gr[(j0 + 1) * K + k1]!;
      const ax = a0[0] + (a1[0] - a0[0]) * fu, ay = a0[1] + (a1[1] - a0[1]) * fu, az = a0[2] + (a1[2] - a0[2]) * fu;
      const bx = b0[0] + (b1[0] - b0[0]) * fu, by = b0[1] + (b1[1] - b0[1]) * fu, bz = b0[2] + (b1[2] - b0[2]) * fu;
      p = [ax + (bx - ax) * u, ay + (by - ay) * u, az + (bz - az) * u];
    }
    if (lift) {
      const r = super.ring(y), dx = p[0] - r.x, dz = p[2] - r.z, L = Math.hypot(dx, dz) || 1;
      p = [p[0] + (dx / L) * lift, p[1], p[2] + (dz / L) * lift];
    }
    return p;
  }

  /** Whether the cloth at (phi, y) is on the half of its ring that faces the camera: cos of its view angle (above 0 in
   *  front), the same split as `patch`. */
  override facing(xf: Xf, phi: number, y: number): number {
    if (this.rest) return super.facing(xf, phi, y);
    return Math.cos(this.uOf(xf, phi, y, false));
  }

  override facingMiddle(xf: Xf, y: number): number {
    if (this.rest) return super.facingMiddle(xf, y);
    const v = this.spanAt(xf, y);
    return v ? v.lo + v.span / 2 : super.facingMiddle(xf, y);
  }

  protected override uOf(xf: Xf, phi: number, y: number, back: boolean): number {
    const v = this.rest ? null : this.spanAt(xf, y);
    if (!v) return super.uOf(xf, phi, y, back);
    // the visible arc lo..lo+span maps to u -pi/2..pi/2, the hidden arc to pi/2..3pi/2
    const w = ((((phi - v.lo) % TAU) + TAU) % TAU);
    const u = w < v.span ? -Math.PI / 2 + (w * Math.PI) / v.span : Math.PI / 2 + ((w - v.span) * Math.PI) / (TAU - v.span);
    return back ? u - Math.PI : u;
  }

  protected override phiOfU(xf: Xf, u: number, y: number, back: boolean): number {
    const v = this.rest ? null : this.spanAt(xf, y);
    if (!v) return super.phiOfU(xf, u, y, back);
    const uu = back ? u + Math.PI : u;
    const n = Math.floor((uu + Math.PI / 2) / TAU), w = uu - n * TAU;
    const phi = w < Math.PI / 2 ? v.lo + ((w + Math.PI / 2) * v.span) / Math.PI : v.lo + v.span + ((w - Math.PI / 2) * (TAU - v.span)) / Math.PI;
    return phi + n * TAU;
  }

  /** The draped grid in figure space (the transform the drape was built with). */
  points(): V3[] {
    return this.grid.map((p) => this.xf.apply(p));
  }

  /**
   * The cells of the draped cloth in figure space (transform `xf`): each a quad of four projected points (counter-
   * clockwise on the screen), its middle `p` (x, y on the screen, z the depth) and its radius on the screen. A figure
   * sorts them against its limbs to draw the cloth over the parts of a limb that it hides (Canvas2D has no depth buffer).
   */
  cells(xf: Xf = this.xf): { quad: [number, number][]; x: number; y: number; z: number; p: V3; size: number }[] {
    const K = this.cols, w = this.grid.map((p) => xf.apply(p)), out: ReturnType<DrapedLathe['cells']> = [];
    for (let j = 0; j + 1 < this.rows; j++) {
      for (let k = 0; k < K; k++) {
        const k1 = (k + 1) % K, p0 = w[j * K + k]!, p1 = w[j * K + k1]!, p2 = w[(j + 1) * K + k1]!, p3 = w[(j + 1) * K + k]!;
        let area = 0;
        area += p0[0] * p1[1] - p1[0] * p0[1];
        area += p1[0] * p2[1] - p2[0] * p1[1];
        area += p2[0] * p3[1] - p3[0] * p2[1];
        area += p3[0] * p0[1] - p0[0] * p3[1];
        const quad: [number, number][] = area < 0
          ? [[p3[0], p3[1]], [p2[0], p2[1]], [p1[0], p1[1]], [p0[0], p0[1]]]
          : [[p0[0], p0[1]], [p1[0], p1[1]], [p2[0], p2[1]], [p3[0], p3[1]]];
        const x = (p0[0] + p1[0] + p2[0] + p3[0]) / 4, y = (p0[1] + p1[1] + p2[1] + p3[1]) / 4;
        let size = 0;
        for (const q of quad) size = Math.max(size, Math.hypot(q[0] - x, q[1] - y));
        const z = (p0[2] + p1[2] + p2[2] + p3[2]) / 4;
        out.push({ quad, x, y, z, p: [x, y, z], size });
      }
    }
    return out;
  }

  /** The visible arc of the ring at height y: its start angle and length (rad), or null when it is not one arc. */
  private spanAt(xf: Xf, y: number): { lo: number; span: number } | null {
    if (this.viewXf !== xf) {
      this.view = this.solveView(xf);
      this.viewXf = xf;
    }
    const v = this.view!, J = this.rows;
    const g = Math.max(0, Math.min(J - 1, (y - this.y0) / ((this.y1 - this.y0) / (J - 1))));
    const j0 = Math.min(J - 2, Math.floor(g)), u = g - j0;
    const a = v.ok[j0]!, b = v.ok[j0 + 1]!;
    if (!a && !b) return null;
    if (!a || !b) return { lo: v.lo[a ? j0 : j0 + 1]!, span: v.span[a ? j0 : j0 + 1]! };
    // unwrap the second start next to the first
    let lo1 = v.lo[j0 + 1]!;
    lo1 += Math.round((v.lo[j0]! - lo1) / TAU) * TAU;
    return { lo: v.lo[j0]! + (lo1 - v.lo[j0]!) * u, span: v.span[j0]! + (v.span[j0 + 1]! - v.span[j0]!) * u };
  }

  /**
   * Per row: the half of the ring that faces the camera. A draped ring can lie flat over a thigh, where its normal
   * turns up and away from the camera on both faces, so the split is not by the normal: the ring is cut at its two
   * silhouette points (its least and greatest screen x), and the front half is the arc between them that lies nearer
   * to the camera.
   */
  private solveView(xf: Xf) {
    const K = this.cols, J = this.rows, lo: number[] = [], span: number[] = [], ok: boolean[] = [];
    const ph = (k: number) => (k * TAU) / K - Math.PI;
    for (let j = 0; j < J; j++) {
      const w = Array.from({ length: K }, (_, k) => xf.apply(this.grid[j * K + k]!));
      let kMin = 0, kMax = 0;
      for (let k = 1; k < K; k++) {
        if (w[k]![0] < w[kMin]![0]) kMin = k;
        if (w[k]![0] > w[kMax]![0]) kMax = k;
      }
      if (kMin === kMax) { lo.push(0); span.push(Math.PI); ok.push(false); continue; }
      // the extreme between samples: the top of the parabola through the three samples round it
      const refine = (k: number) => {
        const a = w[(k - 1 + K) % K]![0], b = w[k]![0], c = w[(k + 1) % K]![0], d = a - 2 * b + c;
        return ph(k) + (Math.abs(d) > 1e-9 ? Math.max(-0.5, Math.min(0.5, (0.5 * (a - c)) / d)) : 0) * (TAU / K);
      };
      const p0 = refine(kMin), p1 = refine(kMax);
      // the arc from p0 forward to p1 and the arc from p1 forward to p0: the one with the larger mean depth is in front
      const arc = ((((p1 - p0) % TAU) + TAU) % TAU);
      let zA = 0, nA = 0, zB = 0, nB = 0;
      for (let k = 0; k < K; k++) {
        const d = ((((ph(k) - p0) % TAU) + TAU) % TAU);
        if (d < arc) { zA += w[k]![2]; nA++; } else { zB += w[k]![2]; nB++; }
      }
      const aFront = (nA ? zA / nA : -Infinity) >= (nB ? zB / nB : -Infinity);
      lo.push(aFront ? p0 : p1);
      span.push(Math.max(0.2, Math.min(TAU - 0.2, aFront ? arc : TAU - arc)));
      ok.push(true);
    }
    // the silhouette points can jump between two near-equal extremes from row to row (where the cloth tents over a
    // knee): a cut that zigzags would tear the patches into slivers. Smooth both ends along the rows (unwrapped):
    // a median of three, then two [1 2 1] passes
    const s: number[] = [], e: number[] = [];
    for (let j = 0; j < J; j++) {
      let a = lo[j]!, b = lo[j]! + span[j]!;
      if (j) {
        a += Math.round((s[j - 1]! - a) / TAU) * TAU;
        b += Math.round((e[j - 1]! - b) / TAU) * TAU;
      }
      s.push(a);
      e.push(b);
    }
    const smooth = (v: number[]) => {
      let o = v.map((x, j) => (j === 0 || j === J - 1 ? x : [v[j - 1]!, x, v[j + 1]!].sort((p, q) => p - q)[1]!));
      for (let it = 0; it < 2; it++) o = o.map((x, j) => (o[Math.max(0, j - 1)]! + 2 * x + o[Math.min(J - 1, j + 1)]!) / 4);
      return o;
    };
    const ss = smooth(s), ee = smooth(e);
    for (let j = 0; j < J; j++) {
      if (!ok[j]) continue;
      lo[j] = ss[j]!;
      span[j] = Math.max(0.2, Math.min(TAU - 0.2, ee[j]! - ss[j]!));
    }
    return { lo, span, ok };
  }
}

const lerp = (a: V3, b: V3, u: number): V3 => [a[0] + (b[0] - a[0]) * u, a[1] + (b[1] - a[1]) * u, a[2] + (b[2] - a[2]) * u];

// ---------- straps ----------
//
// A strap (a belt strap, a ribbon, a cord) hangs from one pin, or from two as a loop, and lies on the bodies under
// it: the cloth of a skirt (surfaces) and the limbs (capsules). Solved for one pose like the drape: no time steps and
// no state. The strap starts on a guess, then each round lets it fall a little along `down` (gravity and the wind of
// the springs) and gives the pieces back their length, pulled taut from the pins (FABRIK: from the far pin back, then
// from the first pin out, so no piece stretches). Last in each round the surfaces and the limbs move its points out,
// then the limbs move its pieces out (a piece between two points outside a thigh can still cut it: the line
// collision of SPCRJointDynamics). The limbs move from their rest place into the pose over the first 60% of the
// rounds, like the limbs of a drape. A strap has thickness: `lift` keeps its middle line half of it off them.

/** A surface a strap lies on: it moves a point out of itself (to its surface plus a lift) or returns the point. */
export type StrapBody = (p: V3) => V3;

export interface StrapOpts {
  /** The pinned end, and for a loop the other pinned end. */
  a: V3;
  b?: V3;
  /** Length of the strap (units). */
  length: number;
  /** Points along it (default 16). */
  n?: number;
  /** The way it hangs: gravity plus a sideways wind, any length (default +y, the figure's down). */
  down?: V3;
  /** Rounds of the solve (default 24). It stops early when the limbs are in the pose and the strap stops moving. */
  iters?: number;
  /**
   * Where the strap lies at rest (a polyline, any number of points), moved so its ends meet the pins: the solve
   * starts from it. Give it when a hanging guess (straight down from the pin, or a V between two pins) would start
   * inside a limb: the start decides which side of a limb the strap ends on.
   */
  start?: readonly V3[];
  /** The surfaces it lies on (`latheBody`). */
  bodies?: readonly StrapBody[];
  /** The limbs in the pose (the space of the pins). */
  limbs?: readonly Capsule[];
  /**
   * Where each limb stands at rest, paired with `limbs` by index (a missing entry: the limb is in the pose from the
   * first round). A limb that moves into the strap pushes it from the side it comes from: a thigh that lifts under a
   * hanging loop carries the loop on top of it.
   */
  from?: readonly (Capsule | undefined)[];
  /** Space between the middle line of the strap and a limb: half its thickness plus a gap (units, default 0). */
  lift?: number;
}

/** The points of a strap that hangs over the bodies and limbs (the space of the pins, first point at `a`). */
export function hangStrap(o: StrapOpts): V3[] {
  const n = Math.max(3, o.n ?? 16), seg = o.length / (n - 1);
  const dn = norm3(o.down ?? [0, 1, 0]), a = o.a, b = o.b;
  const pts: V3[] = [];
  if (o.start && o.start.length >= 2) {
    // the rest shape by arc length, its ends moved onto the pins (the shift blends along it)
    const s = o.start, cum = [0];
    for (let i = 1; i < s.length; i++) cum.push(cum[i - 1]! + Math.hypot(s[i]![0] - s[i - 1]![0], s[i]![1] - s[i - 1]![1], s[i]![2] - s[i - 1]![2]));
    const total = cum[cum.length - 1]! || 1, e0 = sub3(a, s[0]!), e1 = b ? sub3(b, s[s.length - 1]!) : e0;
    let j = 0;
    for (let i = 0; i < n; i++) {
      const u = i / (n - 1), t = u * total;
      while (j < s.length - 2 && cum[j + 1]! < t) j++;
      const L = cum[j + 1]! - cum[j]!, f = L > 1e-9 ? Math.min(1, (t - cum[j]!) / L) : 0, p = s[j]!, q = s[j + 1]!;
      pts.push([
        p[0] + (q[0] - p[0]) * f + e0[0] * (1 - u) + e1[0] * u,
        p[1] + (q[1] - p[1]) * f + e0[1] * (1 - u) + e1[1] * u,
        p[2] + (q[2] - p[2]) * f + e0[2] * (1 - u) + e1[2] * u,
      ]);
    }
  } else if (!b) {
    for (let i = 0; i < n; i++) pts.push([a[0] + dn[0] * seg * i, a[1] + dn[1] * seg * i, a[2] + dn[2] * seg * i]);
  } else {
    // a V between the pins, as deep as its length allows
    const chord = Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]), sag = Math.sqrt(Math.max(0, o.length * o.length - chord * chord)) / 2;
    for (let i = 0; i < n; i++) {
      const u = i / (n - 1), d = sag * (1 - Math.abs(2 * u - 1));
      pts.push([a[0] + (b[0] - a[0]) * u + dn[0] * d, a[1] + (b[1] - a[1]) * u + dn[1] * d, a[2] + (b[2] - a[2]) * u + dn[2] * d]);
    }
  }
  const iters = o.iters ?? 24, bodies = o.bodies ?? [], lift = o.lift ?? 0, limbsIn = o.limbs ?? [];
  const pose = new Float64Array(limbsIn.length * CAP), from = new Float64Array(limbsIn.length * CAP);
  limbsIn.forEach((c, i) => {
    capSet(pose, i * CAP, c, lift);
    capSet(from, i * CAP, o.from?.[i] ?? c, lift);
  });
  const limbs = new Limbs(from, pose), res = limbs.res, st = new Float64Array(2), q = new Float64Array(4);
  // the next point at the length of one piece from point i, toward where it is now
  const reach = (i: number, j: number) => {
    const p = pts[i]!, r = pts[j]!, d = sub3(r, p), L = Math.hypot(d[0], d[1], d[2]);
    pts[j] = L > 1e-9 ? [p[0] + (d[0] * seg) / L, p[1] + (d[1] * seg) / L, p[2] + (d[2] * seg) / L] : [p[0] + dn[0] * seg, p[1] + dn[1] * seg, p[2] + dn[2] * seg];
  };
  const last = b ? n - 1 : n, fall = seg * 0.3, full = Math.max(1, Math.ceil(iters * 0.6));
  // the moving points are this solve's own arrays (never a pin, never a body's input kept): fall and remember them
  // in place
  const prev = pts.map((p): V3 => [p[0], p[1], p[2]]);
  for (let it = 0; it < iters; it++) {
    const u = Math.min(1, (it + 1) / full);
    limbs.step(u);
    for (let i = 1; i < last; i++) {
      const p = pts[i]!;
      p[0] += dn[0] * fall;
      p[1] += dn[1] * fall;
      p[2] += dn[2] * fall;
    }
    if (b) {
      pts[n - 1] = b;
      for (let i = n - 2; i >= 0; i--) reach(i + 1, i);
    }
    pts[0] = a;
    for (let i = 1; i < n; i++) reach(i - 1, i);
    if (b) pts[n - 1] = b;
    // the points out of the surfaces and the limbs (from where they were in the round before)
    for (let i = 1; i < last; i++) {
      let p = pts[i]!;
      for (const f of bodies) p = f(p);
      const o = prev[i]!;
      if (limbs.nc && !limbs.far(p[0], p[1], p[2]) && limbs.out(p[0], p[1], p[2], o[0], o[1], o[2], o[0], o[2])) p = [res[0]!, res[1]!, res[2]!];
      pts[i] = p;
    }
    // the pieces out of the limbs: the nearest point of a piece moves out, its two ends with it by their share (only
    // the free end at a pin)
    for (let i = 0; i + 1 < n && limbs.nc; i++) {
      const p = pts[i]!, r = pts[i + 1]!, fa = i > 0, fb = i + 1 < last, B = limbs.box;
      for (let m = 0, bx = 0; m < limbs.nc * CAP; m += CAP, bx += 6) {
        if (Math.max(p[0], r[0]) < B[bx]! || Math.max(p[1], r[1]) < B[bx + 1]! || Math.max(p[2], r[2]) < B[bx + 2]!) continue;
        if (Math.min(p[0], r[0]) > B[bx + 3]! || Math.min(p[1], r[1]) > B[bx + 4]! || Math.min(p[2], r[2]) > B[bx + 5]!) continue;
        const C = limbs.cur, d2 = segAxis(p, r, C, m, st), R = reachAt(C, m, st[1]!);
        if (d2 >= R * R) continue;
        const s = st[0]!, t = st[1]!;
        const ax = C[m]! + (C[m + 3]! - C[m]!) * t, ay = C[m + 1]! + (C[m + 4]! - C[m + 1]!) * t, az = C[m + 2]! + (C[m + 5]! - C[m + 2]!) * t;
        let nx = p[0] + (r[0] - p[0]) * s - ax, ny = p[1] + (r[1] - p[1]) * s - ay, nz = p[2] + (r[2] - p[2]) * s - az, nl = Math.sqrt(d2);
        if (nl < 1e-6 * R) {
          // the piece crosses the axis: out to the side of its end nearer the pin
          nearAxis(C, m, p[0], p[1], p[2], q);
          nx = p[0] - q[0]!;
          ny = p[1] - q[1]!;
          nz = p[2] - q[2]!;
          nl = Math.sqrt(nx * nx + ny * ny + nz * nz);
          if (nl < 1e-9) continue;
        }
        // the share of each end; next to a pin the free end takes at most four times its share
        const wa = fa ? 1 - s : 0, wb = fb ? s : 0, den = Math.max(wa * wa + wb * wb, 0.25);
        const k = (R - Math.sqrt(d2)) / den / nl;
        if (fa) pts[i] = [p[0] + nx * wa * k, p[1] + ny * wa * k, p[2] + nz * wa * k];
        if (fb) pts[i + 1] = [r[0] + nx * wb * k, r[1] + ny * wb * k, r[2] + nz * wb * k];
        break;
      }
    }
    let moved = 0;
    for (let i = 0; i < n; i++) {
      const p = pts[i]!, r = prev[i]!;
      moved = Math.max(moved, (p[0] - r[0]) ** 2 + (p[1] - r[1]) ** 2 + (p[2] - r[2]) ** 2);
      r[0] = p[0];
      r[1] = p[1];
      r[2] = p[2];
    }
    // the limbs are in the pose and no point moved more than `SETTLED`: more rounds change nothing
    if (u >= 1 && moved < SETTLED * SETTLED) break;
  }
  return pts;
}

/**
 * A lathe as a strap body (points in its bone space): a point inside its surface between heights y0 and y1 (default:
 * the first and last ring) moves out along its ring to the surface plus `lift`. `where(phi, y)` can leave out parts
 * of the ring (an open garment). A draped lathe gives its draped surface.
 */
export function latheBody(L: Lathe, lift = 0, y0 = L.rings[0]!.y, y1 = L.rings[L.rings.length - 1]!.y, where?: (phi: number, y: number) => boolean): StrapBody {
  return (p) => {
    const y = p[1];
    if (y < y0 || y > y1) return p;
    const r = L.ring(y), dx = p[0] - r.x, dz = p[2] - r.z;
    const phi = Math.atan2(dx / r.a, dz / r.b);
    if (where && !where(phi, y)) return p;
    const s = L.local(phi, y, lift), sx = s[0] - r.x, sz = s[2] - r.z, rs = Math.hypot(sx, sz), rp = Math.hypot(dx, dz);
    return rp >= rs ? p : [s[0], y, s[2]];
  };
}

/**
 * The nearest points of segment p0..p1 and the axis of capsule `m` in buffer C: their places along each (s on the
 * segment, t on the axis, 0..1) into st. Returns the squared distance between them.
 */
function segAxis(p0: V3, p1: V3, C: Float64Array, m: number, st: Float64Array): number {
  const d1x = p1[0] - p0[0], d1y = p1[1] - p0[1], d1z = p1[2] - p0[2];
  const d2x = C[m + 3]! - C[m]!, d2y = C[m + 4]! - C[m + 1]!, d2z = C[m + 5]! - C[m + 2]!;
  const rx = p0[0] - C[m]!, ry = p0[1] - C[m + 1]!, rz = p0[2] - C[m + 2]!;
  const a = d1x * d1x + d1y * d1y + d1z * d1z, e = d2x * d2x + d2y * d2y + d2z * d2z;
  const f = d2x * rx + d2y * ry + d2z * rz;
  let s = 0, t = 0;
  if (a <= 1e-12 && e > 1e-12) t = Math.max(0, Math.min(1, f / e));
  else if (a > 1e-12) {
    const c = d1x * rx + d1y * ry + d1z * rz;
    if (e <= 1e-12) s = Math.max(0, Math.min(1, -c / a));
    else {
      const bb = d1x * d2x + d1y * d2y + d1z * d2z, den = a * e - bb * bb;
      s = den > 1e-12 ? Math.max(0, Math.min(1, (bb * f - c * e) / den)) : 0;
      t = (bb * s + f) / e;
      if (t < 0) { t = 0; s = Math.max(0, Math.min(1, -c / a)); } else if (t > 1) { t = 1; s = Math.max(0, Math.min(1, (bb - c) / a)); }
    }
  }
  st[0] = s;
  st[1] = t;
  const x = rx + d1x * s - d2x * t, y = ry + d1y * s - d2y * t, z = rz + d1z * s - d2z * t;
  return x * x + y * y + z * z;
}
