// cloth: XPBD cloth solver for garments (skirts, coat tails) and straps. Deterministic replay over u = 0..1: no state
// across frames, so scrubbing and random render order give identical meshes.
//
// Method (Ten Minute Physics XPBD with small substeps):
//   substeps   each substep integrates gravity with damping, evaluates colliders at motion(u), projects XPBD distance
//              constraints (meridian, ring, shear, 2-hop bend) in typed arrays, and resolves one-sided capsule contact
//              with tangential friction plus one-sided collision against inner solved garment meshes.
//   mesh       one flat Float32Array (cols * rows * 3) in bone space is the single source of truth for both Canvas2D
//              and GPU renderers.
import { Lathe, type V3 } from './puppet';
import type { Capsule } from './drape';

const CAP = 8;
/** The sample points across a cell (each way) that the capsule contact keeps out of the limbs. */
const CELL_S = [0.25, 0.5, 0.75] as const;
/** The bilinear weights of the corners (4 a sample) at the samples of a cell, row by row of `CELL_S`. */
const CELL_W = Float64Array.from(CELL_S.flatMap((s) => CELL_S.flatMap((r) => [(1 - s) * (1 - r), s * (1 - r), s * r, (1 - s) * r])));
/** The pad of a cell's reach in the capsule contact (units): more than the rounding of a mean of its corners. */
const CELL_PAD = 1e-3;
const TAU = Math.PI * 2;
const SECTORS = 16;

/** Solved garment mesh in bone space: one shared truth for Canvas2D and GPU renderers. */
export interface ClothMesh {
  readonly cols: number;
  readonly rows: number;
  readonly closed: boolean;
  /** Vertex positions [x0, y0, z0, ...] in bone space, row-major (row 0 = pinned waist). Length = cols * rows * 3. */
  readonly pos: Float32Array;
  /** Optional rest angle per column (rad, increasing with k), for art splits and pleat strokes. */
  readonly phi?: Float32Array;
  /** Optional per-column pleat sign (-1 inner crease, 0 flat, +1 outer crest). */
  readonly pleat?: Int8Array;
  /** Number of bottom rows that form the hem band. */
  readonly hemRows?: number;
  /** Layer thickness / outward offset for multi-layer garments (L4). */
  readonly thick?: number;
  /** When true, both row 0 and row (rows - 1) are pinned (for two-pin loops such as a hip belt loop). */
  readonly pinEnd?: boolean;
}

export interface LatheMeshOpts {
  y0?: number;
  y1?: number;
  phi0?: number;
  phi1?: number;
  cols?: number;
  rows?: number;
  pleatDepth?: number;
  hemRows?: number;
  thick?: number;
}

/** Build a rest ClothMesh in bone space from a Lathe surface. */
export function latheMesh(base: Lathe, o: LatheMeshOpts = {}): ClothMesh {
  const y0 = o.y0 ?? base.rings[0]!.y;
  const y1 = o.y1 ?? base.rings[base.rings.length - 1]!.y;
  const closed = o.phi0 === undefined && o.phi1 === undefined;
  const phi0 = o.phi0 ?? -Math.PI;
  const phi1 = o.phi1 ?? Math.PI;
  const K = o.cols ?? 32;
  const J = o.rows ?? 10;
  const N = K * J;
  const pleatDepth = o.pleatDepth ?? 0;
  const pos = new Float32Array(N * 3);
  const phi = new Float32Array(K);
  const pleat = pleatDepth > 0 ? new Int8Array(K) : undefined;
  for (let k = 0; k < K; k++) {
    const u = closed ? k / K : k / (K - 1);
    phi[k] = phi0 + (phi1 - phi0) * u;
  }
  const dy = (y1 - y0) / (J - 1);
  for (let j = 0; j < J; j++) {
    const y = y0 + dy * j;
    const r = base.ring(y);
    const vFrac = j / (J - 1);
    for (let k = 0; k < K; k++) {
      const ph = phi[k]!;
      let lift = 0;
      if (pleat) {
        const sign = k % 2 === 0 ? 1 : -1;
        if (j === 0) pleat[k] = sign;
        lift = sign * pleatDepth * vFrac;
      }
      const dx = r.a * Math.sin(ph);
      const dz = r.b * Math.cos(ph);
      const L = Math.hypot(dx, dz) || 1;
      const idx = (j * K + k) * 3;
      pos[idx] = r.x + dx + (dx / L) * lift;
      pos[idx + 1] = y;
      pos[idx + 2] = r.z + dz + (dz / L) * lift;
    }
  }
  return { cols: K, rows: J, closed, pos, phi, pleat, hemRows: o.hemRows, thick: o.thick };
}

/** Build a 2-column ribbon ClothMesh along a rest polyline `pts` of width `w` (bone space). Set `pinEnd` for a loop. */
export function ribbonMesh(pts: readonly V3[], w: number, pinEnd = false): ClothMesh {
  const J = pts.length;
  const pos = new Float32Array(2 * J * 3);
  const hw = w * 0.5;
  for (let j = 0; j < J; j++) {
    const p = pts[j]!;
    // Outward radial direction in xz, then ribbon width tangent at right angles to outward and down.
    const rl = Math.hypot(p[0], p[2]) || 1;
    const rx = p[0] / rl, rz = p[2] / rl;
    // Tangent along the ring (+x at front phi=0): (rz, 0, -rx)
    const tx = rz * hw, tz = -rx * hw;
    const i0 = j * 6, i1 = i0 + 3;
    pos[i0] = p[0] - tx; pos[i0 + 1] = p[1]; pos[i0 + 2] = p[2] - tz;
    pos[i1] = p[0] + tx; pos[i1 + 1] = p[1]; pos[i1 + 2] = p[2] + tz;
  }
  return { cols: 2, rows: J, closed: false, pos, pinEnd };
}

/**
 * Wind on a cloth: `force` (bone space, units/s^2) goes from 0 at the waist (row 0) to all of it at the hem. Round the
 * cloth the force ripples in `waves` waves (default 3) by `ripple` of itself (default 0.5; over 1 the troughs blow back),
 * and the waves turn with `phase` (rad). The solve keeps no state: the scene steps `phase` with time, so the cloth flutters.
 */
export interface ClothWind {
  force: V3;
  ripple?: number;
  waves?: number;
  phase?: number;
}

export interface SolveOpts {
  /** Contact thickness / margin off colliders (units, default 6). */
  margin?: number;
  /** Gravity vector in bone space (units/s^2, default [0, 2800, 0]: +y down). */
  gravity?: V3;
  /** Wind in bone space (`ClothWind`): a force that the hem catches more than the waist, with ripples round the cloth. */
  wind?: ClothWind;
  /** Replay duration (s, default 0.30), steps along u (default 14), and constraint substeps per step (default 2). */
  duration?: number;
  steps?: number;
  substeps?: number;
  /** Fraction of steps used to ramp u from 0 to 1 (rest of steps settle at u = 1, default 0.72). */
  ramp?: number;
  /** Velocity damping per substep (0..1, default 0.85). */
  damping?: number;
  /** Tangential friction on collider contact (0..1, default 0.45). */
  friction?: number;
  /** XPBD compliances (0 = rigid). */
  meridianComp?: number;
  ringComp?: number;
  shearComp?: number;
  bendMerComp?: number;
  bendRingComp?: number;
  /** Soft pull toward the rest flare shape per substep (default 0.012). */
  flarePull?: number;
  /** Solved inner garment meshes to stay outside of (one-sided, with clearance `layerGap`). */
  innerMeshes?: readonly ClothMesh[];
  /** Clearance outside inner garment meshes (units, default 4). */
  layerGap?: number;
  /**
   * A layer that hangs over inner layers that can lie across it (a peplum over a skirt that a raised thigh lifts into a
   * lap): where an inner quad's normal and this layer's own normal have a dot product under `innerSteep`, the push
   * out of the inner layer goes along this layer's own normal (`MeshCollider.pushOut`). Default: none (every push
   * goes along the inner normal).
   */
  innerSteep?: number;
  /** Pin the last row (row J - 1) in addition to row 0 (overrides restMesh.pinEnd). */
  pinEnd?: boolean;
}

function writeCaps(buf: Float64Array, box: Float64Array, caps: readonly Capsule[], margin: number) {
  for (let n = 0; n < caps.length; n++) {
    const c = caps[n]!, off = n * CAP, b = n * 6;
    const ra = c.r + margin, rb = (c.rb ?? c.r) + margin, R = Math.max(ra, rb);
    buf[off] = c.a[0];
    buf[off + 1] = c.a[1];
    buf[off + 2] = c.a[2];
    buf[off + 3] = c.b[0];
    buf[off + 4] = c.b[1];
    buf[off + 5] = c.b[2];
    buf[off + 6] = ra;
    buf[off + 7] = rb;
    box[b] = Math.min(c.a[0], c.b[0]) - R;
    box[b + 1] = Math.min(c.a[1], c.b[1]) - R;
    box[b + 2] = Math.min(c.a[2], c.b[2]) - R;
    box[b + 3] = Math.max(c.a[0], c.b[0]) + R;
    box[b + 4] = Math.max(c.a[1], c.b[1]) + R;
    box[b + 5] = Math.max(c.a[2], c.b[2]) + R;
  }
}

interface Topology {
  ca: Int32Array;
  cb: Int32Array;
  cRest: Float32Array;
  cComp: Float32Array;
  nStruct: number;
  nAll: number;
  key: string;
}

const topoCache = new WeakMap<Float32Array, Topology>();

function getTopology(restMesh: ClothMesh, cMer: number, cRing: number, cShear: number, cBendM: number, cBendR: number): Topology {
  const key = `${cMer},${cRing},${cShear},${cBendM},${cBendR}`;
  const hit = topoCache.get(restMesh.pos);
  if (hit && hit.key === key) return hit;
  const { cols: K, rows: J, closed, pos: rest } = restMesh;
  const N = K * J, colPairs = closed ? K : K - 1, maxC = N * 7;
  const ca = new Int32Array(maxC);
  const cb = new Int32Array(maxC);
  const cRest = new Float32Array(maxC);
  const cComp = new Float32Array(maxC);
  let nAll = 0;
  const pushC = (a: number, b: number, comp: number) => {
    const ia = a * 3, ib = b * 3;
    const d = Math.hypot(rest[ib]! - rest[ia]!, rest[ib + 1]! - rest[ia + 1]!, rest[ib + 2]! - rest[ia + 2]!);
    if (d <= 1e-6) return;
    ca[nAll] = a; cb[nAll] = b; cRest[nAll] = d; cComp[nAll] = comp;
    nAll++;
  };
  for (let j = 0; j < J; j++) {
    for (let k = 0; k < K; k++) {
      const i = j * K + k;
      if (j + 1 < J) pushC(i, i + K, cMer);
      if (j > 0 && k < colPairs) pushC(i, j * K + ((k + 1) % K), cRing);
    }
  }
  const nStruct = nAll;
  for (let j = 0; j < J; j++) {
    for (let k = 0; k < K; k++) {
      const i = j * K + k;
      if (k < colPairs && j + 1 < J) {
        const kn = (k + 1) % K;
        pushC(i, (j + 1) * K + kn, cShear);
        pushC(j * K + kn, i + K, cShear);
      }
      if (j + 2 < J) pushC(i, i + 2 * K, cBendM);
      if (j > 0 && K > 2 && (closed || k + 2 < K)) pushC(i, j * K + ((k + 2) % K), cBendR);
    }
  }
  const topo: Topology = { ca, cb, cRest, cComp, nStruct, nAll, key };
  topoCache.set(restMesh.pos, topo);
  return topo;
}

/**
 * Sector-bucketed quad collider for one or more solved inner ClothMeshes. Each quad stores its center, unit outward
 * normal, and radius so an outer garment layer or strap can project cleanly onto the outside of the inner cloth.
 */
class MeshCollider {
  /** Per sector: the quads that it and its two neighbours hold, 7 floats each (cx, cy, cz, nx, ny, nz, radius), in
   *  quad order: a push reads one run of memory. */
  private readonly sectors: Float32Array[];
  private readonly minY: number;
  private readonly maxY: number;

  constructor(meshes: readonly ClothMesh[]) {
    let total = 0;
    for (const m of meshes) total += (m.rows - 1) * (m.closed ? m.cols : m.cols - 1);
    const data = new Float32Array(total * 7);
    const sectors: number[][] = Array.from({ length: SECTORS }, () => []);
    let minY = Infinity, maxY = -Infinity, qi = 0;
    for (const m of meshes) {
      const { cols: K, rows: J, closed, pos } = m;
      const ring = closed ? K : K - 1;
      const stepK = m.pleat && K >= 6 ? 2 : 1;
      // Smooth outward vertex normals (stepK = 2 skips knife-pleat zigzags so the collision surface is smooth).
      const vn = new Float32Array(K * J * 3);
      for (let j = 0; j < J; j++) {
        const ju = Math.max(0, j - 1), jd = Math.min(J - 1, j + 1);
        for (let k = 0; k < K; k++) {
          const kl = closed ? (k - stepK + K) % K : Math.max(0, k - stepK);
          const kr = closed ? (k + stepK) % K : Math.min(K - 1, k + stepK);
          const il = (j * K + kl) * 3, ir = (j * K + kr) * 3;
          const iu = (ju * K + k) * 3, id = (jd * K + k) * 3;
          const tx = pos[ir]! - pos[il]!, ty = pos[ir + 1]! - pos[il + 1]!, tz = pos[ir + 2]! - pos[il + 2]!;
          const mx = pos[id]! - pos[iu]!, my = pos[id + 1]! - pos[iu + 1]!, mz = pos[id + 2]! - pos[iu + 2]!;
          // tPhi x tDown points outward (+z on front wall, -y up on horizontal lap).
          const nx = ty * mz - tz * my;
          const ny = tz * mx - tx * mz;
          const nz = tx * my - ty * mx;
          const nl = Math.hypot(nx, ny, nz) || 1;
          const vi = (j * K + k) * 3;
          vn[vi] = nx / nl; vn[vi + 1] = ny / nl; vn[vi + 2] = nz / nl;
        }
      }
      for (let j = 0; j + 1 < J; j++) {
        for (let k = 0; k < ring; k++) {
          const k1 = (k + 1) % K;
          const i0 = (j * K + k) * 3, i1 = (j * K + k1) * 3;
          const i2 = ((j + 1) * K + k1) * 3, i3 = ((j + 1) * K + k) * 3;
          const x0 = pos[i0]!, y0 = pos[i0 + 1]!, z0 = pos[i0 + 2]!;
          const x1 = pos[i1]!, y1 = pos[i1 + 1]!, z1 = pos[i1 + 2]!;
          const x2 = pos[i2]!, y2 = pos[i2 + 1]!, z2 = pos[i2 + 2]!;
          const x3 = pos[i3]!, y3 = pos[i3 + 1]!, z3 = pos[i3 + 2]!;
          const cx = 0.25 * (x0 + x1 + x2 + x3);
          const cy = 0.25 * (y0 + y1 + y2 + y3);
          const cz = 0.25 * (z0 + z1 + z2 + z3);
          if (cy < minY) minY = cy;
          if (cy > maxY) maxY = cy;
          let nx = vn[i0]! + vn[i1]! + vn[i2]! + vn[i3]!;
          let ny = vn[i0 + 1]! + vn[i1 + 1]! + vn[i2 + 1]! + vn[i3 + 1]!;
          let nz = vn[i0 + 2]! + vn[i1 + 2]! + vn[i2 + 2]! + vn[i3 + 2]!;
          const nl = Math.hypot(nx, ny, nz) || 1;
          nx /= nl; ny /= nl; nz /= nl;
          const r = Math.max(
            Math.hypot(x0 - cx, y0 - cy, z0 - cz),
            Math.hypot(x1 - cx, y1 - cy, z1 - cz),
            Math.hypot(x2 - cx, y2 - cy, z2 - cz),
            Math.hypot(x3 - cx, y3 - cy, z3 - cz),
          );
          const off = qi * 7;
          data[off] = cx; data[off + 1] = cy; data[off + 2] = cz;
          data[off + 3] = nx; data[off + 4] = ny; data[off + 5] = nz;
          data[off + 6] = r;
          const ph = Math.atan2(cx, cz);
          const s0 = Math.floor((((ph + Math.PI) % TAU) + TAU) % TAU / TAU * SECTORS) % SECTORS;
          sectors[s0]!.push(qi);
          sectors[(s0 + 1) % SECTORS]!.push(qi);
          sectors[(s0 + SECTORS - 1) % SECTORS]!.push(qi);
          qi++;
        }
      }
    }
    this.sectors = sectors.map((list) => {
      const d = new Float32Array(list.length * 7);
      list.forEach((q, m) => d.set(data.subarray(q * 7, q * 7 + 7), m * 7));
      return d;
    });
    this.minY = minY;
    this.maxY = maxY;
  }

  /**
   * Push vertex `idx` in `pos` outside the inner mesh(es) by at least `gap`, damping `prev` so no velocity spikes.
   * `own`: the outward normals of the outer layer (per vertex, as `pos`) and `steep`: where an inner quad's normal
   * turns from the vertex's own normal so far that their dot product is under `steep` (a lap of an inner skirt under
   * a layer that hangs), the vertex moves along its own normal far enough to clear the quad's plane. A push along the
   * lap's normal moves the layer along itself: it folds the layer, and the fold changes from pose to pose.
   */
  pushOut(pos: Float32Array, prev: Float32Array, idx: number, gap: number, maxStep = 6, minSd = -28, own: Float32Array | null = null, steep = 0) {
    const px = pos[idx]!, py = pos[idx + 1]!, pz = pos[idx + 2]!;
    const ox = own ? own[idx]! : 0, oy = own ? own[idx + 1]! : 0, oz = own ? own[idx + 2]! : 0;
    if (py < this.minY - gap * 2 || py > this.maxY + gap * 2) return;
    const ph = Math.atan2(px, pz);
    const sec = Math.floor((((ph + Math.PI) % TAU) + TAU) % TAU / TAU * SECTORS) % SECTORS;
    const data = this.sectors[sec]!;
    let bestQ = -1, bestPush = 0, bestOwn = false;
    for (let off = 0; off < data.length; off += 7) {
      const dx = px - data[off]!, dy = py - data[off + 1]!, dz = pz - data[off + 2]!;
      const nx = data[off + 3]!, ny = data[off + 4]!, nz = data[off + 5]!;
      const r = data[off + 6]! + gap;
      const sd = dx * nx + dy * ny + dz * nz;
      if (sd >= gap || sd < minSd) continue;
      const tx = dx - nx * sd, ty = dy - ny * sd, tz = dz - nz * sd;
      const tan2 = tx * tx + ty * ty + tz * tz;
      if (tan2 > r * r) continue;
      const dot = nx * ox + ny * oy + nz * oz, along = own !== null && dot < steep;
      const need = along ? (gap - sd) / Math.max(0.25, dot) : gap - sd;
      if (need > bestPush) {
        bestPush = need;
        bestQ = off;
        bestOwn = along;
      }
    }
    if (bestQ >= 0) {
      const push = Math.min(maxStep, bestPush);
      const dx = (bestOwn ? ox : data[bestQ + 3]!) * push, dy = (bestOwn ? oy : data[bestQ + 4]!) * push, dz = (bestOwn ? oz : data[bestQ + 5]!) * push;
      pos[idx] = px + dx;
      pos[idx + 1] = py + dy;
      pos[idx + 2] = pz + dz;
      // Carry prev along so XPBD does not turn a layer separation push into a launch velocity.
      prev[idx] = prev[idx]! + dx * 0.9;
      prev[idx + 1] = prev[idx + 1]! + dy * 0.9;
      prev[idx + 2] = prev[idx + 2]! + dz * 0.9;
    }
  }

  /** Push the midpoint of two vertices (a, b) outside the inner mesh(es) so coarse outer quads never cut across an
   *  inner pleat crest. `own`, `steep`: as `pushOut`, the midpoint's own normal the mean of the two. */
  pushEdge(pos: Float32Array, prev: Float32Array, ia: number, ib: number, wa: number, wb: number, gap: number, maxStep = 6, own: Float32Array | null = null, steep = 0) {
    const px = 0.5 * (pos[ia]! + pos[ib]!), py = 0.5 * (pos[ia + 1]! + pos[ib + 1]!), pz = 0.5 * (pos[ia + 2]! + pos[ib + 2]!);
    let ox = own ? own[ia]! + own[ib]! : 0, oy = own ? own[ia + 1]! + own[ib + 1]! : 0, oz = own ? own[ia + 2]! + own[ib + 2]! : 0;
    const ol = Math.hypot(ox, oy, oz) || 1;
    ox /= ol, oy /= ol, oz /= ol;
    if (py < this.minY - gap * 2 || py > this.maxY + gap * 2) return;
    const ph = Math.atan2(px, pz);
    const sec = Math.floor((((ph + Math.PI) % TAU) + TAU) % TAU / TAU * SECTORS) % SECTORS;
    const data = this.sectors[sec]!;
    let bestQ = -1, bestPush = 0, bestOwn = false;
    for (let off = 0; off < data.length; off += 7) {
      const dx = px - data[off]!, dy = py - data[off + 1]!, dz = pz - data[off + 2]!;
      const nx = data[off + 3]!, ny = data[off + 4]!, nz = data[off + 5]!;
      const r = data[off + 6]! + gap;
      const sd = dx * nx + dy * ny + dz * nz;
      if (sd >= gap || sd < -28) continue;
      const tx = dx - nx * sd, ty = dy - ny * sd, tz = dz - nz * sd;
      if (tx * tx + ty * ty + tz * tz > r * r) continue;
      const dot = nx * ox + ny * oy + nz * oz, along = own !== null && dot < steep;
      const need = along ? (gap - sd) / Math.max(0.25, dot) : gap - sd;
      if (need > bestPush) {
        bestPush = need;
        bestQ = off;
        bestOwn = along;
      }
    }
    if (bestQ >= 0) {
      const push = Math.min(maxStep, bestPush);
      const dx = (bestOwn ? ox : data[bestQ + 3]!) * push, dy = (bestOwn ? oy : data[bestQ + 4]!) * push, dz = (bestOwn ? oz : data[bestQ + 5]!) * push;
      const wSum = wa + wb;
      if (wa > 0) {
        const s = (2 * wa) / wSum;
        pos[ia] = pos[ia]! + dx * s; pos[ia + 1] = pos[ia + 1]! + dy * s; pos[ia + 2] = pos[ia + 2]! + dz * s;
        prev[ia] = prev[ia]! + dx * s * 0.9; prev[ia + 1] = prev[ia + 1]! + dy * s * 0.9; prev[ia + 2] = prev[ia + 2]! + dz * s * 0.9;
      }
      if (wb > 0) {
        const s = (2 * wb) / wSum;
        pos[ib] = pos[ib]! + dx * s; pos[ib + 1] = pos[ib + 1]! + dy * s; pos[ib + 2] = pos[ib + 2]! + dz * s;
        prev[ib] = prev[ib]! + dx * s * 0.9; prev[ib + 1] = prev[ib + 1]! + dy * s * 0.9; prev[ib + 2] = prev[ib + 2]! + dz * s * 0.9;
      }
    }
  }
}

function nearAxis(buf: Float64Array, off: number, px: number, py: number, pz: number, q: Float64Array): number {
  const ax = buf[off]!, ay = buf[off + 1]!, az = buf[off + 2]!;
  const bx = buf[off + 3]! - ax, by = buf[off + 4]! - ay, bz = buf[off + 5]! - az;
  const L = bx * bx + by * by + bz * bz;
  let t = L > 1e-12 ? ((px - ax) * bx + (py - ay) * by + (pz - az) * bz) / L : 0;
  t = t < 0 ? 0 : t > 1 ? 1 : t;
  q[0] = ax + bx * t;
  q[1] = ay + by * t;
  q[2] = az + bz * t;
  q[3] = t;
  const dx = px - q[0]!, dy = py - q[1]!, dz = pz - q[2]!;
  return dx * dx + dy * dy + dz * dz;
}

/**
 * Deterministic XPBD cloth solve: replays `motion(u)` from u = 0 to u = 1 in small substeps and returns the solved
 * ClothMesh at u = 1 (bone space). All colliders from `motion(u)` are expected in the same bone space as `restMesh`.
 */
export function solveCloth(
  restMesh: ClothMesh,
  motion: (u: number) => readonly Capsule[],
  o: SolveOpts = {},
): ClothMesh {
  const { cols: K, rows: J, closed, pos: rest } = restMesh;
  const N = K * J;
  const pos = rest.slice();
  const prev = rest.slice();
  const pinEnd = o.pinEnd ?? restMesh.pinEnd ?? false;
  const freeEnd = pinEnd ? N - K : N;
  const invMass = new Float32Array(N);
  for (let i = K; i < freeEnd; i++) invMass[i] = 1;

  const colPairs = closed ? K : K - 1;
  const hasPleats = Boolean(restMesh.pleat && restMesh.pleat.some((v) => v !== 0));
  const cMer = o.meridianComp ?? 0;
  const cRing = o.ringComp ?? 1e-7;
  const cShear = o.shearComp ?? 1.5e-4;
  const cBendM = o.bendMerComp ?? 4e-4;
  // Stiffer 2-hop ring bend on pleated meshes preserves knife-pleat fold chords under gravity.
  const cBendR = o.bendRingComp ?? (hasPleats ? 8e-5 : 1.5e-3);
  const { ca, cb, cRest, cComp, nStruct, nAll } = getTopology(restMesh, cMer, cRing, cShear, cBendM, cBendR);

  const margin = o.margin ?? 6;
  const steps = Math.max(1, o.steps ?? 14);
  const subPerStep = Math.max(1, o.substeps ?? 2);
  const totalSub = steps * subPerStep;
  const dt = (o.duration ?? 0.30) / totalSub;
  const dt2 = dt * dt;
  const invDt2 = 1 / dt2;
  const cAlpha = new Float32Array(nAll);
  for (let c = 0; c < nAll; c++) cAlpha[c] = cComp[c]! * invDt2;
  const damp = o.damping ?? 0.85;
  const fric = o.friction ?? 0.45;
  const flarePull = o.flarePull ?? 0.012;
  const grav = o.gravity ?? [0, 2800, 0];
  const gx = grav[0] * dt2, gy = grav[1] * dt2, gz = grav[2] * dt2;
  // the wind on each vertex, a step's push (dt^2): stronger toward the hem, rippled round the cloth
  let windStep: Float32Array | null = null;
  if (o.wind) {
    const { force: wf, ripple = 0.5, waves = 3, phase = 0 } = o.wind;
    windStep = new Float32Array(N * 3);
    for (let i = K; i < freeEnd; i++) {
      const j = Math.floor(i / K), k = i % K, down = j / Math.max(1, J - 1);
      const turn = restMesh.phi ? restMesh.phi[k]! : (TAU * k) / K;
      const f = down * (1 + ripple * Math.sin(waves * turn + phase - 1.1 * j)) * dt2;
      windStep[i * 3] = wf[0] * f; windStep[i * 3 + 1] = wf[1] * f; windStep[i * 3 + 2] = wf[2] * f;
    }
  }
  const ramp = Math.max(1, Math.ceil(totalSub * (o.ramp ?? 0.72)));

  const innerCol = o.innerMeshes && o.innerMeshes.length > 0 ? new MeshCollider(o.innerMeshes) : null;
  const layerGap = o.layerGap ?? 4;
  const isStrap = K <= 2;
  // this layer's outward normals for the pushes out of a steep inner layer (`innerSteep`), from its current shape
  const steep = o.innerSteep;
  const ownBuf = steep === undefined ? null : new Float32Array(N * 3);
  /** The outward normal of vertex (j, k) from the current shape, into `buf`: the ring tangent (+phi) across the
   *  meridian tangent (down), as `MeshCollider`. It reads the vertex's ring and meridian neighbours (itself at a
   *  clamped edge). */
  const normalAt = (buf: Float32Array, j: number, k: number) => {
    const ju = Math.max(0, j - 1), jd = Math.min(J - 1, j + 1);
    const kl = closed ? (k - 1 + K) % K : Math.max(0, k - 1), kr = closed ? (k + 1) % K : Math.min(K - 1, k + 1);
    const il = (j * K + kl) * 3, ir = (j * K + kr) * 3, iu = (ju * K + k) * 3, id = (jd * K + k) * 3;
    const tx = pos[ir]! - pos[il]!, ty = pos[ir + 1]! - pos[il + 1]!, tz = pos[ir + 2]! - pos[il + 2]!;
    const mx = pos[id]! - pos[iu]!, my = pos[id + 1]! - pos[iu + 1]!, mz = pos[id + 2]! - pos[iu + 2]!;
    const nx = ty * mz - tz * my, ny = tz * mx - tx * mz, nz = tx * my - ty * mx, nl = Math.sqrt(nx * nx + ny * ny + nz * nz) || 1;
    const vi = (j * K + k) * 3;
    buf[vi] = nx / nl; buf[vi + 1] = ny / nl; buf[vi + 2] = nz / nl;
  };
  const ownNormals = (): Float32Array | null => {
    if (!ownBuf) return null;
    for (let j = 0; j < J; j++) for (let k = 0; k < K; k++) normalAt(ownBuf, j, k);
    return ownBuf;
  };
  /** Vertex i moved: compute again the normals that read it (its own, its ring and meridian neighbours). The buffer
   *  then holds what `ownNormals` would give now, without a pass over the whole layer. */
  const ownMoved = (i: number) => {
    if (!ownBuf) return;
    const j = Math.floor(i / K), k = i % K;
    normalAt(ownBuf, j, k);
    if (closed || k > 0) normalAt(ownBuf, j, (k - 1 + K) % K);
    if (closed || k < K - 1) normalAt(ownBuf, j, (k + 1) % K);
    if (j > 0) normalAt(ownBuf, j - 1, k);
    if (j < J - 1) normalAt(ownBuf, j + 1, k);
  };
  const minSd = isStrap ? -90 : -28;

  const c0 = motion(0);
  let nc = c0.length;
  let curC = new Float64Array(nc * CAP);
  let prevC = new Float64Array(nc * CAP);
  let boxC = new Float64Array(nc * 6);
  writeCaps(curC, boxC, c0, margin);
  prevC.set(curC);
  const q = new Float64Array(4);
  const qf = new Float64Array(4);
  /** The capsules that can hold a sample of the cell at hand, in capsule order (`resolveContact`). */
  let reachC = new Int32Array(nc);
  /** The squared distance from vertex offset `i` to point (x, y, z). */
  const away = (i: number, x: number, y: number, z: number) => {
    const dx = pos[i]! - x, dy = pos[i + 1]! - y, dz = pos[i + 2]! - z;
    return dx * dx + dy * dy + dz * dz;
  };

  const projectRange = (lo: number, hi: number, rev: boolean) => {
    const start = rev ? hi - 1 : lo;
    const end = rev ? lo - 1 : hi;
    const inc = rev ? -1 : 1;
    for (let c = start; c !== end; c += inc) {
      const a = ca[c]!, b = cb[c]!;
      const wa = invMass[a]!, wb = invMass[b]!;
      const wSum = wa + wb;
      if (wSum === 0) continue;
      const ia = a * 3, ib = b * 3;
      const dx = pos[ib]! - pos[ia]!, dy2 = pos[ib + 1]! - pos[ia + 1]!, dz = pos[ib + 2]! - pos[ia + 2]!;
      const d = Math.sqrt(dx * dx + dy2 * dy2 + dz * dz);
      if (d < 1e-7) continue;
      const s = -(d - cRest[c]!) / ((wSum + cAlpha[c]!) * d);
      if (wa > 0) {
        const sa = s * wa;
        pos[ia] = pos[ia]! - dx * sa;
        pos[ia + 1] = pos[ia + 1]! - dy2 * sa;
        pos[ia + 2] = pos[ia + 2]! - dz * sa;
      }
      if (wb > 0) {
        const sb = s * wb;
        pos[ib] = pos[ib]! + dx * sb;
        pos[ib + 1] = pos[ib + 1]! + dy2 * sb;
        pos[ib + 2] = pos[ib + 2]! + dz * sb;
      }
    }
  };

  const resolveContact = (withDiags: boolean, withInner: boolean) => {
    if (nc > 0) {
      if (withDiags) {
        // Points inside each cell, not only its corners: a leg thinner than a coarse cell would pass between the
        // corners. A 3 x 3 grid of bilinear samples per cell (every row, the pinned waist row too), each pushed out of
        // a capsule by moving the cell's free corners by their bilinear weights (a PBD point constraint on the cell).
        for (let j = 0; j + 1 < J; j++) {
          for (let k = 0; k < colPairs; k++) {
            const v0 = j * K + k, v1 = j * K + ((k + 1) % K), v2 = v1 + K, v3 = v0 + K;
            const i0 = v0 * 3, i1 = v1 * 3, i2 = v2 * 3, i3 = v3 * 3;
            const m0 = invMass[v0]!, m1 = invMass[v1]!, m2 = invMass[v2]!, m3 = invMass[v3]!;
            if (m0 + m1 + m2 + m3 === 0) continue;
            // every sample is a mean of the corners: it lies within `rc` of the cell's centre. A capsule whose box
            // misses that ball, or whose axis lies farther from the centre than its larger radius plus `rc`, holds no
            // sample: the samples try only the others (`reachC`, in capsule order) until a push moves the corners. The
            // pad covers the rounding
            const cx = 0.25 * (pos[i0]! + pos[i1]! + pos[i2]! + pos[i3]!);
            const cy = 0.25 * (pos[i0 + 1]! + pos[i1 + 1]! + pos[i2 + 1]! + pos[i3 + 1]!);
            const cz = 0.25 * (pos[i0 + 2]! + pos[i1 + 2]! + pos[i2 + 2]! + pos[i3 + 2]!);
            const rc = Math.sqrt(Math.max(away(i0, cx, cy, cz), away(i1, cx, cy, cz), away(i2, cx, cy, cz), away(i3, cx, cy, cz))) + CELL_PAD;
            let nr = 0;
            for (let n = 0; n < nc; n++) {
              const bx = n * 6, off = n * CAP;
              if (cx + rc < boxC[bx]! || cy + rc < boxC[bx + 1]! || cz + rc < boxC[bx + 2]! || cx - rc > boxC[bx + 3]! || cy - rc > boxC[bx + 4]! || cz - rc > boxC[bx + 5]!) continue;
              const lim = Math.max(curC[off + 6]!, curC[off + 7]!) + rc;
              if (nearAxis(curC, off, cx, cy, cz, q) < lim * lim) reachC[nr++] = n;
            }
            if (nr === 0) continue;
            let moved = false;
            for (let si = 0; si < CELL_S.length; si++) {
              for (let ri = 0; ri < CELL_S.length; ri++) {
                const wi = (si * CELL_S.length + ri) * 4;
                const w0 = CELL_W[wi]!, w1 = CELL_W[wi + 1]!, w2 = CELL_W[wi + 2]!, w3 = CELL_W[wi + 3]!;
                const den = w0 * w0 * m0 + w1 * w1 * m1 + w2 * w2 * m2 + w3 * w3 * m3;
                if (den < 1e-9) continue;
                const mx = w0 * pos[i0]! + w1 * pos[i1]! + w2 * pos[i2]! + w3 * pos[i3]!;
                const my = w0 * pos[i0 + 1]! + w1 * pos[i1 + 1]! + w2 * pos[i2 + 1]! + w3 * pos[i3 + 1]!;
                const mz = w0 * pos[i0 + 2]! + w1 * pos[i1 + 2]! + w2 * pos[i2 + 2]! + w3 * pos[i3 + 2]!;
                const tries = moved ? nc : nr;
                for (let h = 0; h < tries; h++) {
                  const n = moved ? h : reachC[h]!;
                  const bx = n * 6;
                  if (mx < boxC[bx]! || my < boxC[bx + 1]! || mz < boxC[bx + 2]! || mx > boxC[bx + 3]! || my > boxC[bx + 4]! || mz > boxC[bx + 5]!) continue;
                  const off = n * CAP;
                  const d2 = nearAxis(curC, off, mx, my, mz, q);
                  const R = curC[off + 6]! + (curC[off + 7]! - curC[off + 6]!) * q[3]!;
                  if (d2 >= R * R) continue;
                  let nx = mx - q[0]!, ny = my - q[1]!, nz = mz - q[2]!, nl = Math.sqrt(d2);
                  // the side the sample came from (it was outside the capsule a substep ago): a capsule that moved
                  // past the sample pushes it back to that side, not through
                  const omx = w0 * prev[i0]! + w1 * prev[i1]! + w2 * prev[i2]! + w3 * prev[i3]!;
                  const omy = w0 * prev[i0 + 1]! + w1 * prev[i1 + 1]! + w2 * prev[i2 + 1]! + w3 * prev[i3 + 1]!;
                  const omz = w0 * prev[i0 + 2]! + w1 * prev[i1 + 2]! + w2 * prev[i2 + 2]! + w3 * prev[i3 + 2]!;
                  const f2 = nearAxis(prevC, off, omx, omy, omz, qf);
                  const Rp = (prevC[off + 6]! + (prevC[off + 7]! - prevC[off + 6]!) * qf[3]!) * 0.995;
                  const fx = omx - qf[0]!, fy = omy - qf[1]!, fz = omz - qf[2]!;
                  // `out`: how far the sample lies out from the axis point along the push direction
                  let out = nl;
                  if (f2 >= Rp * Rp && fx * nx + fy * ny + fz * nz < 0) {
                    const fl = Math.sqrt(fx * fx + fy * fy + fz * fz);
                    if (fl < 1e-7) continue;
                    out = (fx * nx + fy * ny + fz * nz) / fl;
                    nx = fx; ny = fy; nz = fz; nl = fl;
                  }
                  if (nl < 1e-7) continue;
                  const lam = (R - out) / (den * nl);
                  if (m0 > 0) { const t = lam * w0 * m0; pos[i0] = pos[i0]! + nx * t; pos[i0 + 1] = pos[i0 + 1]! + ny * t; pos[i0 + 2] = pos[i0 + 2]! + nz * t; }
                  if (m1 > 0) { const t = lam * w1 * m1; pos[i1] = pos[i1]! + nx * t; pos[i1 + 1] = pos[i1 + 1]! + ny * t; pos[i1 + 2] = pos[i1 + 2]! + nz * t; }
                  if (m2 > 0) { const t = lam * w2 * m2; pos[i2] = pos[i2]! + nx * t; pos[i2 + 1] = pos[i2 + 1]! + ny * t; pos[i2 + 2] = pos[i2 + 2]! + nz * t; }
                  if (m3 > 0) { const t = lam * w3 * m3; pos[i3] = pos[i3]! + nx * t; pos[i3 + 1] = pos[i3 + 1]! + ny * t; pos[i3 + 2] = pos[i3 + 2]! + nz * t; }
                  moved = true;
                  break;
                }
              }
            }
          }
        }
      }
      for (let i = K; i < freeEnd; i++) {
        const idx = i * 3;
        let px = pos[idx]!, py = pos[idx + 1]!, pz = pos[idx + 2]!;
        const ox = prev[idx]!, oy = prev[idx + 1]!, oz = prev[idx + 2]!;
        let hit = false;
        for (let n = 0; n < nc; n++) {
          const bx = n * 6;
          if (px < boxC[bx]! || py < boxC[bx + 1]! || pz < boxC[bx + 2]! || px > boxC[bx + 3]! || py > boxC[bx + 4]! || pz > boxC[bx + 5]!) continue;
          const off = n * CAP;
          const d2 = nearAxis(curC, off, px, py, pz, q);
          const R = curC[off + 6]! + (curC[off + 7]! - curC[off + 6]!) * q[3]!;
          if (d2 >= R * R) continue;
          const f2 = nearAxis(prevC, off, ox, oy, oz, qf);
          const Rp = (prevC[off + 6]! + (prevC[off + 7]! - prevC[off + 6]!) * qf[3]!) * 0.995;
          let nx = px - q[0]!, ny = py - q[1]!, nz = pz - q[2]!, nl = Math.sqrt(d2);
          const fx = ox - qf[0]!, fy = oy - qf[1]!, fz = oz - qf[2]!;
          if (f2 >= Rp * Rp && fx * nx + fy * ny + fz * nz < 0) {
            nx = fx; ny = fy; nz = fz;
            if (q[3]! > 0 && q[3]! < 1) {
              const ax = curC[off + 3]! - curC[off]!, ay = curC[off + 4]! - curC[off + 1]!, az = curC[off + 5]! - curC[off + 2]!;
              const aa = ax * ax + ay * ay + az * az || 1;
              const proj = (nx * ax + ny * ay + nz * az) / aa;
              nx -= ax * proj; ny -= ay * proj; nz -= az * proj;
            }
            nl = Math.sqrt(nx * nx + ny * ny + nz * nz);
          }
          if (nl < 1e-7) {
            nx = rest[idx]! - q[0]!; ny = 0; nz = rest[idx + 2]! - q[2]!;
            nl = Math.sqrt(nx * nx + nz * nz) || 1;
          }
          nx /= nl; ny /= nl; nz /= nl;
          px = q[0]! + nx * R; py = q[1]! + ny * R; pz = q[2]! + nz * R;
          const mx = px - ox, my = py - oy, mz = pz - oz;
          const mn = mx * nx + my * ny + mz * nz;
          px -= (mx - nx * mn) * fric;
          py -= (my - ny * mn) * fric;
          pz -= (mz - nz * mn) * fric;
          const d2b = nearAxis(curC, off, px, py, pz, q);
          const Rb = curC[off + 6]! + (curC[off + 7]! - curC[off + 6]!) * q[3]!;
          if (d2b < Rb * Rb) {
            const bx2 = px - q[0]!, by2 = py - q[1]!, bz2 = pz - q[2]!, bl = Math.sqrt(d2b) || 1;
            px = q[0]! + (bx2 / bl) * Rb;
            py = q[1]! + (by2 / bl) * Rb;
            pz = q[2]! + (bz2 / bl) * Rb;
          }
          hit = true;
        }
        if (hit) {
          pos[idx] = px; pos[idx + 1] = py; pos[idx + 2] = pz;
        }
      }
    }
    if (withInner && innerCol) {
      const maxPush = isStrap ? 14 : 6, own = ownNormals();
      for (let i = K; i < freeEnd; i++) innerCol.pushOut(pos, prev, i * 3, layerGap, maxPush, minSd, own, steep);
    }
  };

  for (let sub = 0; sub < totalSub; sub++) {
    const u = Math.min(1, (sub + 1) / ramp);
    const caps = motion(u);
    if (caps.length !== nc) {
      nc = caps.length;
      curC = new Float64Array(nc * CAP);
      prevC = new Float64Array(nc * CAP);
      boxC = new Float64Array(nc * 6);
      reachC = new Int32Array(nc);
      writeCaps(curC, boxC, caps, margin);
      prevC.set(curC);
    } else {
      prevC.set(curC);
      writeCaps(curC, boxC, caps, margin);
    }

    for (let i = K; i < freeEnd; i++) {
      const idx = i * 3;
      const x = pos[idx]!, y = pos[idx + 1]!, z = pos[idx + 2]!;
      const vx = (x - prev[idx]!) * damp;
      const vy = (y - prev[idx + 1]!) * damp;
      const vz = (z - prev[idx + 2]!) * damp;
      prev[idx] = x; prev[idx + 1] = y; prev[idx + 2] = z;
      let nx = x + vx + gx, ny = y + vy + gy, nz = z + vz + gz;
      if (windStep) {
        nx += windStep[idx]!; ny += windStep[idx + 1]!; nz += windStep[idx + 2]!;
      }
      if (flarePull > 0) {
        nx += (rest[idx]! - nx) * flarePull;
        ny += (rest[idx + 1]! - ny) * flarePull;
        nz += (rest[idx + 2]! - nz) * flarePull;
      }
      pos[idx] = nx; pos[idx + 1] = ny; pos[idx + 2] = nz;
    }

    const rev = (sub & 1) === 1;
    projectRange(0, nAll, rev);
    projectRange(0, nStruct, !rev);
    resolveContact(true, isStrap || u >= 0.75);
  }

  // a few rounds: where two limbs meet (a folded knee), a push out of one can go into the other
  for (let it = 0; it < 3; it++) resolveContact(true, true);
  if (innerCol) {
    // Gentle vertex + diagonal midpoint separation, structural clamp, then final tiny vertex push so no inner dot pokes through.
    const own = ownNormals();
    for (let j = 1; j + 1 < J; j++) {
      for (let k = 0; k < colPairs; k++) {
        const a = j * K + k, b = j * K + ((k + 1) % K);
        innerCol.pushEdge(pos, prev, a * 3, (b + K) * 3, invMass[a]!, invMass[b + K]!, layerGap, 4, own, steep);
        innerCol.pushEdge(pos, prev, b * 3, (a + K) * 3, invMass[b]!, invMass[a + K]!, layerGap, 4, own, steep);
      }
    }
    // each push reads the normals of the shape as the pushes before it left it
    const own1 = ownNormals();
    for (let i = K; i < freeEnd; i++) { innerCol.pushOut(pos, prev, i * 3, layerGap, 5, minSd, own1, steep); ownMoved(i); }
    projectRange(0, nStruct, false);
    const own2 = ownNormals();
    for (let i = K; i < freeEnd; i++) { innerCol.pushOut(pos, prev, i * 3, layerGap, 3, minSd, own2, steep); ownMoved(i); }
    resolveContact(true, false);
  }

  return {
    cols: K,
    rows: J,
    closed,
    pos,
    phi: restMesh.phi,
    pleat: restMesh.pleat,
    hemRows: restMesh.hemRows,
    thick: restMesh.thick,
    pinEnd,
  };
}

/**
 * Solve a stack of garment layers (inside first, e.g. underskirt -> skirt -> coat tail -> straps). Each outer layer
 * receives an increasing limb margin and collides one-sidedly against the solved inner garment meshes so layers never
 * clip through each other and straps drape cleanly over the skirt.
 */
export function solveLayers(
  layers: readonly ClothMesh[],
  motion: (u: number) => readonly Capsule[],
  o: SolveOpts = {},
  /** Options of single layers over the shared ones (a strap that holds its shape: `flarePull`, `bendMerComp`). */
  per: readonly (SolveOpts | undefined)[] = [],
): ClothMesh[] {
  const baseMargin = o.margin ?? 4;
  const gap = o.layerGap ?? 3.2;
  const solved: ClothMesh[] = [];
  const innerGarments: ClothMesh[] = [];
  let garmentIdx = 0;
  layers.forEach((layer, li) => {
    const isStrap = layer.cols <= 2;
    const margin = baseMargin + Math.min(garmentIdx, 3) * 1.5;
    const m = solveCloth(layer, motion, {
      ...o,
      margin,
      // Straps have physical leather thickness, so give them extra clearance above the skirt surface.
      layerGap: isStrap ? Math.max(gap + 2.5, 5.5) : gap,
      innerMeshes: innerGarments.length > 0 ? innerGarments : undefined,
      // Straps hang flexibly under gravity without rest-flare pull or stiff skirt bending.
      flarePull: isStrap ? 0 : o.flarePull,
      bendMerComp: isStrap ? 2e-3 : o.bendMerComp,
      shearComp: isStrap ? 5e-4 : o.shearComp,
      ...per[li],
    });
    solved.push(m);
    if (!isStrap) {
      innerGarments.push(m);
      garmentIdx++;
    }
  });
  return solved;
}

/**
 * Push the points of `m` below its first row out of the meshes `inner`, to `gap` units outside them, in one pass with
 * no solve: a layer that was placed, not solved (`pinGarments`), over the layers under it. A point deeper than `depth`
 * units under an inner quad stays (it lies at the other side of the body).
 */
export function clearOf(inner: readonly ClothMesh[], m: ClothMesh, gap: number, depth = 40) {
  const col = new MeshCollider(inner), prev = new Float32Array(m.pos.length);
  for (let i = m.cols; i < m.cols * m.rows; i++) col.pushOut(m.pos, prev, i * 3, gap, depth + gap, -depth);
}

/**
 * Derive a nested garment layer from a solved mesh by offsetting each vertex along its smooth outward surface normal
 * by `offset` units (negative for an inner underskirt). Optional `dropRows` trims bottom rows; optional `extendLen`
 * appends one row below the hem along each meridian's direction (for a longer underskirt frill peeking below pleats).
 */
export function offsetCloth(
  inner: ClothMesh,
  offset: number,
  dropRows = 0,
  extendLen = 0,
  caps?: readonly Capsule[],
  capMargin = 2,
): ClothMesh {
  const { cols: K, rows: J0, closed, pos } = inner;
  const baseJ = Math.max(2, J0 - dropRows);
  const extra = extendLen > 0 ? 1 : 0;
  const J = baseJ + extra;
  const out = new Float32Array(K * J * 3);
  const stepK = inner.pleat && K >= 6 ? 2 : 1;
  for (let j = 0; j < baseJ; j++) {
    const ju = Math.max(0, j - 1), jd = Math.min(J0 - 1, j + 1);
    for (let k = 0; k < K; k++) {
      const i = j * K + k, idx = i * 3;
      const kl = closed ? (k - stepK + K) % K : Math.max(0, k - stepK);
      const kr = closed ? (k + stepK) % K : Math.min(K - 1, k + stepK);
      const il = (j * K + kl) * 3, ir = (j * K + kr) * 3;
      const iu = (ju * K + k) * 3, id = (jd * K + k) * 3;
      const tx = pos[ir]! - pos[il]!, ty = pos[ir + 1]! - pos[il + 1]!, tz = pos[ir + 2]! - pos[il + 2]!;
      const mx = pos[id]! - pos[iu]!, my = pos[id + 1]! - pos[iu + 1]!, mz = pos[id + 2]! - pos[iu + 2]!;
      // tPhi x tDown points outward (+z on front wall, -y up on horizontal lap).
      const nx = ty * mz - tz * my;
      const ny = tz * mx - tx * mz;
      const nz = tx * my - ty * mx;
      const nl = Math.hypot(nx, ny, nz) || 1;
      out[idx] = pos[idx]! + (nx / nl) * offset;
      out[idx + 1] = pos[idx + 1]! + (ny / nl) * offset;
      out[idx + 2] = pos[idx + 2]! + (nz / nl) * offset;
    }
  }
  if (extra) {
    const j1 = baseJ - 1;
    const smoothHem = Boolean(inner.pleat && offset < 0);
    for (let k = 0; k < K; k++) {
      const i1 = (j1 * K + k) * 3, i2 = (baseJ * K + k) * 3;
      let bx = out[i1]!, by = out[i1 + 1]!, bz = out[i1 + 2]!;
      if (smoothHem) {
        const k1l = closed ? (k - 1 + K) % K : Math.max(0, k - 1);
        const k1r = closed ? (k + 1) % K : Math.min(K - 1, k + 1);
        const a = (j1 * K + k1l) * 3, b = (j1 * K + k1r) * 3;
        bx = 0.5 * bx + 0.25 * (out[a]! + out[b]!);
        by = 0.5 * by + 0.25 * (out[a + 1]! + out[b + 1]!);
        bz = 0.5 * bz + 0.25 * (out[a + 2]! + out[b + 2]!);
      }
      // Extend straight down (+y) with smoothed hem so the inner frill is clean and never projects a forward tongue.
      out[i2] = bx;
      out[i2 + 1] = by + extendLen;
      out[i2 + 2] = bz;
    }
  }
  if (extra && caps && caps.length > 0) {
    // Only clear the extrapolated hem row (j = baseJ) against capsules; upper rows already sit strictly inside `inner`.
    const buf = new Float64Array(caps.length * CAP), box = new Float64Array(caps.length * 6), q = new Float64Array(4);
    writeCaps(buf, box, caps, capMargin);
    const colPairs = closed ? K : K - 1, j = baseJ - 1;
    for (let k = 0; k < colPairs; k++) {
      const a0 = j * K + k, b0 = j * K + ((k + 1) % K);
      for (let pass = 0; pass < 2; pass++) {
        const ia = (pass === 0 ? a0 : b0) * 3, ib = (pass === 0 ? b0 + K : a0 + K) * 3;
        const mx = 0.5 * (out[ia]! + out[ib]!), my = 0.5 * (out[ia + 1]! + out[ib + 1]!), mz = 0.5 * (out[ia + 2]! + out[ib + 2]!);
        for (let n = 0; n < caps.length; n++) {
          const bx = n * 6;
          if (mx < box[bx]! || my < box[bx + 1]! || mz < box[bx + 2]! || mx > box[bx + 3]! || my > box[bx + 4]! || mz > box[bx + 5]!) continue;
          const off = n * CAP;
          const d2 = nearAxis(buf, off, mx, my, mz, q);
          const R = buf[off + 6]! + (buf[off + 7]! - buf[off + 6]!) * q[3]!;
          if (d2 >= R * R) continue;
          const nl = Math.sqrt(d2) || 1, push = (R - nl) / nl;
          // Move only the extrapolated hem vertex (ib) so row baseJ-1 stays strictly inside `inner`.
          out[ib] = out[ib]! + (mx - q[0]!) * push * 2;
          out[ib + 1] = out[ib + 1]! + (my - q[1]!) * push * 2;
          out[ib + 2] = out[ib + 2]! + (mz - q[2]!) * push * 2;
        }
      }
    }
    for (let i = baseJ * K; i < K * J; i++) {
      const idx = i * 3;
      let px = out[idx]!, py = out[idx + 1]!, pz = out[idx + 2]!;
      for (let n = 0; n < caps.length; n++) {
        const bx = n * 6;
        if (px < box[bx]! || py < box[bx + 1]! || pz < box[bx + 2]! || px > box[bx + 3]! || py > box[bx + 4]! || pz > box[bx + 5]!) continue;
        const off = n * CAP;
        const d2 = nearAxis(buf, off, px, py, pz, q);
        const R = buf[off + 6]! + (buf[off + 7]! - buf[off + 6]!) * q[3]!;
        if (d2 >= R * R) continue;
        const nx = px - q[0]!, ny = py - q[1]!, nz = pz - q[2]!, nl = Math.sqrt(d2) || 1;
        px = q[0]! + (nx / nl) * R;
        py = q[1]! + (ny / nl) * R;
        pz = q[2]! + (nz / nl) * R;
      }
      out[idx] = px; out[idx + 1] = py; out[idx + 2] = pz;
    }
  }
  return {
    cols: K,
    rows: J,
    closed,
    pos: out,
    phi: inner.phi,
    pleat: inner.pleat,
    hemRows: inner.hemRows,
    thick: inner.thick,
  };
}

/**
 * A solved ClothMesh wrapped as a `Lathe` so GPU renderers that bake art in rest (phi, y) space (`L.local(phi, y,
 * lift)`, `L.ring(y)`) read the XPBD mesh directly while Canvas2D (`paintCloth`) reads `.mesh`.
 */
export class ClothLathe extends Lathe {
  readonly mesh: ClothMesh;
  readonly y0: number;
  readonly y1: number;
  private readonly phi0: number;
  private readonly phiSpan: number;

  constructor(base: Lathe, mesh: ClothMesh, y0 = base.rings[0]!.y, y1 = base.rings[base.rings.length - 1]!.y) {
    super(base.rings);
    this.mesh = mesh;
    this.y0 = y0;
    this.y1 = y1;
    this.phi0 = mesh.phi ? mesh.phi[0]! : -Math.PI;
    this.phiSpan = mesh.closed
      ? TAU
      : mesh.phi && mesh.cols > 1
        ? mesh.phi[mesh.cols - 1]! - mesh.phi[0]!
        : TAU;
  }

  override local(phi: number, y: number, lift = 0): V3 {
    const { cols: K, rows: J, closed, pos } = this.mesh;
    let k0: number, k1: number, fu: number;
    if (closed) {
      let f = ((((phi - this.phi0) % TAU) + TAU) % TAU) / TAU * K;
      if (f >= K) f -= K;
      k0 = Math.floor(f);
      fu = f - k0;
      k1 = (k0 + 1) % K;
    } else {
      const u = Math.max(0, Math.min(1, (phi - this.phi0) / (this.phiSpan || 1)));
      const f = u * (K - 1);
      k0 = Math.min(K - 2, Math.floor(f));
      fu = f - k0;
      k1 = k0 + 1;
    }
    const g = (y - this.y0) / ((this.y1 - this.y0) / (J - 1));
    const rowPt = (j: number): V3 => {
      const i0 = (j * K + k0) * 3, i1 = (j * K + k1) * 3;
      return [
        pos[i0]! + (pos[i1]! - pos[i0]!) * fu,
        pos[i0 + 1]! + (pos[i1 + 1]! - pos[i0 + 1]!) * fu,
        pos[i0 + 2]! + (pos[i1 + 2]! - pos[i0 + 2]!) * fu,
      ];
    };
    let p: V3;
    if (g <= 0) {
      const r = super.local(phi, y, 0), top = super.local(phi, this.y0, 0), q = rowPt(0);
      p = [r[0] + q[0] - top[0], r[1], r[2] + q[2] - top[2]];
    } else if (g >= J - 1) {
      const a = rowPt(J - 2), b = rowPt(J - 1), u = g - (J - 1);
      p = [b[0] + (b[0] - a[0]) * u, b[1] + (b[1] - a[1]) * u, b[2] + (b[2] - a[2]) * u];
    } else {
      const j0 = Math.floor(g), u = g - j0;
      const a = rowPt(j0), b = rowPt(j0 + 1);
      p = [a[0] + (b[0] - a[0]) * u, a[1] + (b[1] - a[1]) * u, a[2] + (b[2] - a[2]) * u];
    }
    if (lift) {
      const r = super.ring(y), dx = p[0] - r.x, dz = p[2] - r.z, L = Math.hypot(dx, dz) || 1;
      p = [p[0] + (dx / L) * lift, p[1], p[2] + (dz / L) * lift];
    }
    return p;
  }
}
