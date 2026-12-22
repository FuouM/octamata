// The volumes of a figure body and its clothes (`Vol`): lathes in a bone frame (a jacket, a skirt), polar hulls
// measured from a mesh (a head with its hair) and tapered capsules (the thighs, an arm). `bodyDist` gives the signed
// distance of a point to the smooth union of the volumes of a mask and the outward normal there. A hand solve keeps a
// hand on a surface or clear of the body with it. `SkinnedLathe`: a trunk lathe skinned to two bones (the chest and the
// pelvis of `Body.trunkOf`). Space: figure space (`figure/proportions.ts`).
import { Lathe, Xf, lerp3, type V3 } from '../puppet';
import { clamp01, smooth } from '../util';

/** Volume groups (masks): the trunk (the torso and what is fixed on it: a jacket, a belt), the head (with its hair),
 *  the legs, the drapes (cloth that hangs over the legs: skirts, coat tails), the arms. */
export const TRUNK = 1, HEAD = 2, LEGS = 4, DRAPE = 8, ARMS = 16, ALL = 31;

/** A body volume: a lathe in the bone frame X (`phi`: only the part between these angles), a polar hull in a bone
 *  frame (`polarHull`), or a tapered capsule. `pad` grows it (units). */
export interface Vol {
  name: string;
  mask: number;
  pad: number;
  lathe?: { L: Lathe; X: Xf; Xi: Xf; phi?: readonly [number, number]; y1?: number };
  polar?: { H: PolarHull; X: Xf; Xi: Xf };
  cap?: { a: V3; b: V3; ra: number; rb: number };
}

/**
 * A star-shaped body measured from its mesh (a head with its hair): in bands of height `dy` from `y0` down, the
 * largest distance of its points from the axis (x = 0, z = `zc`) in `ns` sectors of angle (0 faces +z, + toward
 * +x). `R[band * ns + sector]`; 0 where a band has no points in a sector (it takes its neighbours' value).
 */
export interface PolarHull { y0: number; dy: number; nb: number; ns: number; zc: number; R: Float32Array }

/** The polar hull of points `pts` (x, y, z in the bone frame, flat): bands of `dy`, `ns` sectors about z = zc. Each
 *  cell takes the largest of itself and its two angle neighbours (a point between two sector centres counts in both). */
export function polarHull(pts: Float32Array | readonly number[], zc: number, dy = 10, ns = 24): PolarHull {
  let ya = Infinity, yb = -Infinity;
  for (let i = 1; i < pts.length; i += 3) { ya = Math.min(ya, pts[i]!); yb = Math.max(yb, pts[i]!); }
  const nb = Math.max(2, Math.ceil((yb - ya) / dy) + 1), raw = new Float32Array(nb * ns);
  for (let i = 0; i < pts.length; i += 3) {
    const x = pts[i]!, z = pts[i + 2]! - zc, b = Math.round((pts[i + 1]! - ya) / dy);
    const s = (((Math.round((Math.atan2(x, z) / (2 * Math.PI)) * ns) % ns) + ns) % ns), o = b * ns + s;
    raw[o] = Math.max(raw[o]!, Math.hypot(x, z));
  }
  const R = new Float32Array(nb * ns);
  for (let b = 0; b < nb; b++) for (let s = 0; s < ns; s++) {
    R[b * ns + s] = Math.max(raw[b * ns + s]!, raw[b * ns + ((s + 1) % ns)]!, raw[b * ns + ((s + ns - 1) % ns)]!);
  }
  return { y0: ya, dy, nb, ns, zc, R };
}

/** A polar hull volume of `H` in bone frame X. */
export function polarVol(name: string, mask: number, H: PolarHull, X: Xf, pad = 0): Vol {
  return { name, mask, pad, polar: { H, X, Xi: X.inv() } };
}

/** A lathe volume of `L` in bone frame X. `y1` cuts it off below (an open hem). */
export function latheVol(name: string, mask: number, L: Lathe, X: Xf, pad = 0, phi?: readonly [number, number], y1?: number): Vol {
  return { name, mask, pad, lathe: { L, X, Xi: X.inv(), ...(phi ? { phi } : {}), ...(y1 !== undefined ? { y1 } : {}) } };
}

/** A tapered capsule volume a..b (radius ra at a, rb at b). */
export function capVol(name: string, mask: number, a: V3, b: V3, ra: number, rb = ra, pad = 0): Vol {
  return { name, mask, pad, cap: { a, b, ra, rb } };
}

/** The nearest volume of the last `bodyDist`: its signed distance, its outward normal (figure space), its index. */
export interface Hit { d: number; n: [number, number, number]; vol: number }
const HIT: Hit = { d: 0, n: [0, 0, 0], vol: -1 };
const RG = new Float64Array(4);

/** Ring of L at y (clamped to its rings) into RG: a, b, x, z. No allocation. */
function ringAt(L: Lathe, y: number) {
  const r = L.rings, n = r.length;
  if (y <= r[0]!.y) { const q = r[0]!; RG[0] = q.a; RG[1] = q.b; RG[2] = q.x; RG[3] = q.z; return; }
  for (let i = 1; i < n; i++) {
    const p = r[i - 1]!, q = r[i]!;
    if (y <= q.y) {
      const u = (y - p.y) / (q.y - p.y);
      RG[0] = p.a + (q.a - p.a) * u; RG[1] = p.b + (q.b - p.b) * u; RG[2] = p.x + (q.x - p.x) * u; RG[3] = p.z + (q.z - p.z) * u;
      return;
    }
  }
  const q = r[n - 1]!;
  RG[0] = q.a; RG[1] = q.b; RG[2] = q.x; RG[3] = q.z;
}

/** The radius of ring y in the direction (ux, uz) (a unit vector in x-z). */
function radiusAt(L: Lathe, y: number, ux: number, uz: number): number {
  ringAt(L, y);
  return 1 / Math.sqrt((ux * ux) / (RG[0]! * RG[0]!) + (uz * uz) / (RG[1]! * RG[1]!));
}

/** The angles (rad) over which a volume on some angles sinks toward its edge, and how deep it sinks there (units). */
const PHI_FADE = 0.4, PHI_SINK = 20;

/** Signed distance of figure point (x, y, z) to lathe volume v; its outward normal into n. Infinity off its angles. */
function latheDist(v: NonNullable<Vol['lathe']>, px: number, py: number, pz: number, n: number[]): number {
  const m = v.Xi.m, t = v.Xi.t;
  const x = m[0]! * px + m[1]! * py + m[2]! * pz + t[0];
  const y = m[3]! * px + m[4]! * py + m[5]! * pz + t[1];
  const z = m[6]! * px + m[7]! * py + m[8]! * pz + t[2];
  const L = v.L, y0 = L.rings[0]!.y, y1 = Math.min(v.y1 ?? Infinity, L.rings[L.rings.length - 1]!.y);
  const yc = Math.max(y0, Math.min(y1, y));
  ringAt(L, yc);
  const a = RG[0]!, b = RG[1]!, dx = x - RG[2]!, dz = z - RG[3]!, rho = Math.sqrt(dx * dx + dz * dz);
  // a volume on some angles only sinks into the volumes under it toward its edges (`PHI_FADE`, `PHI_SINK`): a hand
  // that slides past an edge moves on smoothly, it does not step. Near the axis the angle means nothing (over the
  // crown of the head): there the whole ring counts
  let sink = 0;
  if (v.phi) {
    // the angle from the range's start round (a range may pass the back, phi = ±pi)
    let phi = Math.atan2(dx, dz);
    if (phi < v.phi[0]) phi += 2 * Math.PI;
    const e = Math.min(phi - v.phi[0], v.phi[1] - phi);
    const w = 1 - smooth(rho / (0.5 * Math.min(a, b))) * (1 - smooth(e / PHI_FADE));
    if (w <= 0) return Infinity;
    sink = PHI_SINK * (1 - w);
  }
  let ux = 0, uz = 1;
  if (rho > 1e-6) { ux = dx / rho; uz = dz / rho; }
  const rs = 1 / Math.sqrt((ux * ux) / (a * a) + (uz * uz) / (b * b));
  // the slope of the surface (radius per unit of y) at this height, in this direction
  const h = 2, ya = Math.max(y0, yc - h), yb = Math.min(y1, yc + h);
  const slope = yb > ya ? (radiusAt(L, yb, ux, uz) - radiusAt(L, ya, ux, uz)) / (yb - ya) : 0;
  // the ellipse's own normal in x-z (the gradient of x²/a² + z²/b²), tipped by the slope
  let gx = (ux * rs) / (a * a), gz = (uz * rs) / (b * b);
  const gl = Math.sqrt(gx * gx + gz * gz) || 1;
  gx /= gl; gz /= gl;
  const sl = Math.sqrt(1 + slope * slope);
  let nx = gx / sl, ny = -slope / sl, nz = gz / sl;
  let d = (rho - rs) / sl;
  // the caps: above the top ring and below the bottom one
  const dy = y < y0 ? y0 - y : y > y1 ? y - y1 : 0, sy = y < y0 ? -1 : 1;
  if (dy > 0) {
    if (d > 0) {
      const l = Math.sqrt(d * d + dy * dy);
      nx = (nx * d) / l; ny = (ny * d + sy * dy) / l; nz = (nz * d) / l;
      d = l;
    } else { d = dy; nx = 0; ny = sy; nz = 0; }
  }
  // inside, a hand leaves the shortest way out to the side: the top and the bottom of a body volume meet the next
  // one (the jacket the neck and the peplum, the peplum the skirt), so an exit through them is no exit
  const X = v.X.m;
  const wx = X[0]! * nx + X[1]! * ny + X[2]! * nz, wy = X[3]! * nx + X[4]! * ny + X[5]! * nz, wz = X[6]! * nx + X[7]! * ny + X[8]! * nz;
  const wl = Math.sqrt(wx * wx + wy * wy + wz * wz) || 1;
  n[0] = wx / wl; n[1] = wy / wl; n[2] = wz / wl;
  return d + sink;
}

/** Signed distance of (x, y, z) to capsule volume v; its outward normal into n. */
function capDist(v: NonNullable<Vol['cap']>, px: number, py: number, pz: number, n: number[]): number {
  const a = v.a, b = v.b, ex = b[0] - a[0], ey = b[1] - a[1], ez = b[2] - a[2], ll = ex * ex + ey * ey + ez * ez;
  const u = ll > 1e-12 ? clamp01(((px - a[0]) * ex + (py - a[1]) * ey + (pz - a[2]) * ez) / ll) : 0;
  const dx = px - a[0] - ex * u, dy = py - a[1] - ey * u, dz = pz - a[2] - ez * u, l = Math.sqrt(dx * dx + dy * dy + dz * dz);
  if (l > 1e-9) { n[0] = dx / l; n[1] = dy / l; n[2] = dz / l; } else { n[0] = 0; n[1] = 0; n[2] = 1; }
  return l - (v.ra + (v.rb - v.ra) * u);
}

/** The radius of polar hull H at band position f (bands, clamped) and sector position g (sectors, wrapping). */
function hullR(H: PolarHull, f: number, g: number): number {
  const fb = Math.max(0, Math.min(H.nb - 1.001, f)), b = Math.floor(fb), u = fb - b, ns = H.ns;
  const gs = ((g % ns) + ns) % ns, s = Math.floor(gs), v = gs - s, s1 = (s + 1) % ns, R = H.R;
  const r0 = R[b * ns + s]! + (R[b * ns + s1]! - R[b * ns + s]!) * v, r1 = R[(b + 1) * ns + s]! + (R[(b + 1) * ns + s1]! - R[(b + 1) * ns + s]!) * v;
  return r0 + (r1 - r0) * u;
}

/** Signed distance of figure point (x, y, z) to polar hull volume v (along its gradient); its outward normal into n. */
function polarDist(v: NonNullable<Vol['polar']>, px: number, py: number, pz: number, n: number[]): number {
  const m = v.Xi.m, t = v.Xi.t, H = v.H;
  const x = m[0]! * px + m[1]! * py + m[2]! * pz + t[0];
  const y = m[3]! * px + m[4]! * py + m[5]! * pz + t[1];
  const z = m[6]! * px + m[7]! * py + m[8]! * pz + t[2] - H.zc;
  const rho = Math.sqrt(x * x + z * z), phi = Math.atan2(x, z), g = (phi / (2 * Math.PI)) * H.ns;
  const y1 = H.y0 + (H.nb - 1) * H.dy, yc = Math.max(H.y0, Math.min(y1, y)), f = (yc - H.y0) / H.dy;
  const R = hullR(H, f, g);
  // the slopes of the surface: radius per unit of height and per radian
  const dRy = (hullR(H, f + 0.25, g) - hullR(H, f - 0.25, g)) / (0.5 * H.dy);
  const dRp = ((hullR(H, f, g + 0.25) - hullR(H, f, g - 0.25)) / 0.5) * (H.ns / (2 * Math.PI));
  const ux = rho > 1e-6 ? x / rho : 0, uz = rho > 1e-6 ? z / rho : 1, tg = dRp / Math.max(rho, R, 1);
  let nx = ux - tg * uz, ny = -dRy, nz = uz + tg * ux;
  const gl = Math.sqrt(nx * nx + ny * ny + nz * nz) || 1;
  nx /= gl; ny /= gl; nz /= gl;
  let d = (rho - R) / gl;
  const dy = y < H.y0 ? H.y0 - y : y > y1 ? y - y1 : 0, sy = y < H.y0 ? -1 : 1;
  if (dy > 0) {
    if (d > 0) {
      const l = Math.sqrt(d * d + dy * dy);
      nx = (nx * d) / l; ny = (ny * d + sy * dy) / l; nz = (nz * d) / l;
      d = l;
    } else { d = dy; nx = 0; ny = sy; nz = 0; }
  }
  const X = v.X.m;
  const wx = X[0]! * nx + X[1]! * ny + X[2]! * nz, wy = X[3]! * nx + X[4]! * ny + X[5]! * nz, wz = X[6]! * nx + X[7]! * ny + X[8]! * nz;
  const wl = Math.sqrt(wx * wx + wy * wy + wz * wz) || 1;
  n[0] = wx / wl; n[1] = wy / wl; n[2] = wz / wl;
  return d;
}

const NV = [0, 0, 0];
/** The width (units) of the smooth union of the volumes: the creases between them (a belt over a peplum, a face in
 *  the hair) fill in, so the nearest normal turns smoothly from one volume to the next. */
const BLEND = 10;

/**
 * The signed distance (units) of figure point (x, y, z) to the volumes in `mask` (their smooth union, `BLEND`), its
 * outward normal and the index of the nearest volume in `hit`.
 */
export function bodyDist(vols: readonly Vol[], mask: number, x: number, y: number, z: number, hit: Hit = HIT): number {
  hit.d = Infinity; hit.vol = -1;
  const n = hit.n;
  for (let i = 0; i < vols.length; i++) {
    const v = vols[i]!;
    if (!(v.mask & mask)) continue;
    const d = (v.lathe ? latheDist(v.lathe, x, y, z, NV) : v.polar ? polarDist(v.polar, x, y, z, NV) : capDist(v.cap!, x, y, z, NV)) - v.pad;
    if (d === Infinity) continue;
    if (hit.d === Infinity) { hit.d = d; hit.vol = i; n[0] = NV[0]!; n[1] = NV[1]!; n[2] = NV[2]!; continue; }
    // polynomial smooth minimum (Quilez): h is the weight of the volume found so far
    const h = clamp01(0.5 + (0.5 * (d - hit.d)) / BLEND);
    hit.d = d + (hit.d - d) * h - BLEND * h * (1 - h);
    n[0] = NV[0]! + (n[0] - NV[0]!) * h; n[1] = NV[1]! + (n[1] - NV[1]!) * h; n[2] = NV[2]! + (n[2] - NV[2]!) * h;
    if (h < 0.5) hit.vol = i;
  }
  const l = Math.hypot(n[0], n[1], n[2]) || 1;
  n[0] /= l; n[1] /= l; n[2] /= l;
  return hit.d;
}

/** The deepest sphere `from..to` of `w` (figure space; x, y, z, r each) in the volumes of `mask`: its depth (radius
 *  + `gap` minus the distance, times `k`; > 0 is inside) and the normal there into `out`. Every sphere inside adds
 *  its normal times its depth to `push` (the caller clears it). */
export function deepest(vols: readonly Vol[], mask: number, w: Float64Array, from: number, to: number, gap: number, hit: Hit, out: Hit, push: V3, k = 1): number {
  out.d = -Infinity; out.vol = -1;
  for (let i = from; i < to; i++) {
    const o = i * 4, d = (w[o + 3]! + gap - bodyDist(vols, mask, w[o]!, w[o + 1]!, w[o + 2]!, hit)) * k;
    if (d > 0) { push[0] += hit.n[0] * d; push[1] += hit.n[1] * d; push[2] += hit.n[2] * d; }
    if (d > out.d) { out.d = d; out.vol = hit.vol; out.n[0] = hit.n[0]; out.n[1] = hit.n[1]; out.n[2] = hit.n[2]; }
  }
  return out.d;
}

/**
 * A lathe on two bones (linear blend skinning): rings above `y0` follow `upper`, rings below `y1` follow `lower`, and
 * the rings between blend smoothly. Its points are given in `upper`'s frame, so every Lathe method keeps taking the
 * upper transform. A trunk (and a top over it) is cut at the waist: the chest leans with the spine, the hips stay on
 * the pelvis, so a forward lean does not swing the hem off the hips.
 */
export class SkinnedLathe extends Lathe {
  private readonly upInv: Xf;
  private raw = false;
  /** `rel` by height: a pure function of y for this lathe, asked again and again by the painters. */
  private rels = new Map<number, Xf>();

  constructor(base: Lathe, private readonly upper: Xf, private readonly lower: Xf, private readonly y0: number, private readonly y1: number) {
    super(base.rings);
    this.upInv = upper.inv();
  }

  /** The rest frame of ring y, relative to `upper`. */
  private rel(y: number): Xf {
    const w = smooth((y - this.y0) / (this.y1 - this.y0));
    if (w === 0) return Xf.I;
    let r = this.rels.get(y);
    if (!r) {
      const a = this.upper, b = this.lower;
      const m = a.m.map((v, i) => v + (b.m[i]! - v) * w);
      const t = lerp3(a.t, b.t, w);
      r = this.upInv.mul(new Xf(m, t));
      this.rels.set(y, r);
    }
    return r;
  }

  /** A rest point of the body (on or off the surface), skinned like the ring at its height, in `upper`'s frame. */
  place(p: V3): V3 {
    return this.rel(p[1]).apply(p);
  }

  override local(phi: number, y: number, lift = 0): V3 {
    const p = super.local(phi, y, lift);
    return this.raw ? p : this.rel(y).apply(p);
  }

  override facingMiddle(xf: Xf, y: number): number {
    return super.facingMiddle(this.raw ? xf : xf.mul(this.rel(y)), y);
  }

  override facing(xf: Xf, phi: number, y: number): number {
    return super.facing(this.raw ? xf : xf.mul(this.rel(y)), phi, y);
  }

  override frame(xf: Xf, x: number, y: number, o: { lift?: number; maxStretch?: number } = {}) {
    this.raw = true;
    try {
      return super.frame(xf.mul(this.rel(y)), x, y, o);
    } finally {
      this.raw = false;
    }
  }
}
