import { FRAME_SKEW } from './skew';

// Small math / animation helpers shared by every scene. Everything must be a
// pure function of time (or seeded), so frames render identically on export.

export const clamp = (x: number, a = 0, b = 1) => (x < a ? a : x > b ? b : x);
export const clamp01 = (x: number) => (x < 0 ? 0 : x > 1 ? 1 : x);
/**
 * Clamps u to [a, b] with Math.max and Math.min. It is not the same as `clamp`: when a > b it gives a, and it
 * gives +0 for -0 when a is 0.
 */
export const clampMinMax = (u: number, a: number, b: number) => Math.max(a, Math.min(b, u));
export const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
export const smooth = (x: number) => {
  const t = x < 0 ? 0 : x > 1 ? 1 : x;
  return t * t * (3 - 2 * t);
};
export const smoothstep = (a: number, b: number, x: number) => {
  const t = clamp((x - a) / (b - a));
  return t * t * (3 - 2 * t);
};
/** Smootherstep of x clamped to 0..1 (Perlin's quintic): an ease in and out with no speed and no acceleration at
 *  either end. */
export const smoother = (x: number) => {
  const t = clamp01(x);
  return t * t * t * (t * (6 * t - 15) + 10);
};
export const fract = (x: number) => x - Math.floor(x);
export const mod = (x: number, m: number) => ((x % m) + m) % m;
export const TAU = Math.PI * 2;
/** Radians per degree. */
export const DEG = Math.PI / 180;

/**
 * A point in normalized device coordinates (x, y in -1..1, y up; e.g. Vector3.project) as whole pixels of the
 * rectangle [x, y, w, h] (y down): Math.round(x + (q.x * 0.5 + 0.5) * w), Math.round(y + (0.5 - q.y * 0.5) * h).
 */
export const projectToRect = (q: { x: number; y: number }, rect: readonly [number, number, number, number]): [number, number] =>
  [Math.round(rect[0] + (q.x * 0.5 + 0.5) * rect[2]), Math.round(rect[1] + (0.5 - q.y * 0.5) * rect[3])];

// ---- easing (t in 0..1) ----
export const ease = {
  linear: (t: number) => t,
  inQuad: (t: number) => t * t,
  outQuad: (t: number) => 1 - (1 - t) * (1 - t),
  inOutQuad: (t: number) => (t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2),
  inCubic: (t: number) => t * t * t,
  outCubic: (t: number) => 1 - Math.pow(1 - t, 3),
  inOutCubic: (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2),
  inQuart: (t: number) => t * t * t * t,
  outQuart: (t: number) => 1 - Math.pow(1 - t, 4),
  inOutQuart: (t: number) => (t < 0.5 ? 8 * t * t * t * t : 1 - Math.pow(-2 * t + 2, 4) / 2),
  outQuint: (t: number) => 1 - Math.pow(1 - t, 5),
  inExpo: (t: number) => (t <= 0 ? 0 : Math.pow(2, 10 * t - 10)),
  outExpo: (t: number) => (t >= 1 ? 1 : 1 - Math.pow(2, -10 * t)),
  inOutExpo: (t: number) =>
    t <= 0 ? 0 : t >= 1 ? 1 : t < 0.5 ? Math.pow(2, 20 * t - 10) / 2 : (2 - Math.pow(2, -20 * t + 10)) / 2,
  outBack: (t: number, s = 1.70158) => 1 + (s + 1) * Math.pow(t - 1, 3) + s * Math.pow(t - 1, 2),
  inBack: (t: number, s = 1.70158) => (s + 1) * t * t * t - s * t * t,
  outElastic: (t: number) =>
    t <= 0 ? 0 : t >= 1 ? 1 : Math.pow(2, -10 * t) * Math.sin((t * 10 - 0.75) * ((2 * Math.PI) / 3)) + 1,
};

/** Clamped eased progress of x through [a, b]. */
export const prog = (x: number, a: number, b: number, fn: (t: number) => number = ease.linear) =>
  fn(clamp((x - a) / (b - a)));

/** Damped spring response to a step at time 0 (value goes 0 -> 1 with overshoot). */
export const springStep = (t: number, freq = 4, damping = 0.35) => {
  if (t <= 0) return 0;
  const w = TAU * freq;
  return 1 - Math.exp(-damping * w * t) * Math.cos(w * Math.sqrt(1 - damping * damping) * t);
};

/**
 * Damped spring response to a knock at time 0: 0 before it, then a swing that starts at 0, peaks at about 1 and dies
 * out (`freq` swings a second, `damping` 0..1). A physical reaction to a staged event (a hit, a jolt).
 */
export const springImpulse = (t: number, freq = 4, damping = 0.35) => {
  if (t <= 0) return 0;
  const w = 2 * Math.PI * freq, wd = w * Math.sqrt(1 - damping * damping);
  return Math.exp(-damping * w * t) * Math.sin(wd * t) * 1.6;
};

/** Exponential decay pulse after an event at time `t0` (1 at t0, fades with half-life `hl`). */
export const pulse = (t: number, t0: number, hl = 0.12) => (t < t0 ? 0 : Math.pow(0.5, (t - t0) / hl));

/** How far a thrown body has fallen `u` s after its start, down positive: 0.5 * g * u * u - v0 * u (`g` the
 *  gravity, `v0` the speed up at the start). */
export const freeFall = (u: number, g: number, v0 = 0) => 0.5 * g * u * u - v0 * u;

// ---- deterministic randomness ----
export function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** A deterministic random stream from a seed: mulberry32 of the seed scaled and scrambled, so near seeds (1, 2, or
 *  1 and 1.5) give streams that differ from the first value. */
export const rnd = (seed: number): (() => number) => mulberry32(Math.floor(seed * 9973) ^ 0x9e3779b9);

/**
 * The span [lo, hi) around t where the set of timeline entries on screen does not change: the nearest entry
 * start or end at or before t, and the nearest one after it. A motion-blur sub-frame outside this span
 * would show the scene on the other side of a cut blended into the frame, so the engine clamps sub-frame
 * times into it.
 */
export function cutSpan(entries: readonly { start: number; end: number }[], t: number): [number, number] {
  let lo = -Infinity, hi = Infinity;
  for (const e of entries) {
    for (const b of [e.start, e.end]) {
      if (b <= t) { if (b > lo) lo = b; } else if (b < hi) hi = b;
    }
  }
  return [lo, hi];
}

/**
 * Index of the 60 fps output frame nearest t, for per-frame jitter/flicker. Constant over a frame's
 * whole motion-blur shutter, so each frame shows one state (Math.floor(t * 60) switches at the frame's
 * own time, blending two states in every frame).
 */
export const frameIdx = (t: number, fps = 60) => Math.round(t * fps);

/**
 * Index of the step of a layer held at `fps` (a layer at 12 fps changes 12 times a second inside the 30 fps
 * video). `t` is f.t, or f.t minus a constant. Every motion-blur sub-frame of an output frame gets the
 * same step (`skew` is FRAME_SKEW): a step that falls inside the shutter would cross-fade two states.
 * A `t` that is not f.t-derived (an already held time, or a constant such as a freeze time) must pass
 * `skew` 0: adding the skew to it would move it across a step in some sub-frames only.
 */
export function stepN(t: number, fps: number, skew = FRAME_SKEW.value): number {
  return Math.floor((t + skew) * fps + 1e-4);
}

/** Time held at a layer frame rate: the start of the step stepN gives. */
export function stepT(t: number, fps: number, skew = FRAME_SKEW.value): number {
  return stepN(t, fps, skew) / fps;
}

/** Backward search for the latest item satisfying pred; zero heap allocations, zero GC pressure. */
export function lastBefore<T, F = T>(arr: T[], pred: (item: T) => boolean, fallback?: F): T | F {
  for (let i = arr.length - 1; i >= 0; i--) if (pred(arr[i]!)) return arr[i]!;
  return fallback !== undefined ? fallback : arr[0]!;
}

/** Latest timestamp in a sorted list at or before t, or null if none; binary search, zero allocations. */
export function lastTime(list: number[], t: number): number | null {
  let lo = 0, hi = list.length - 1, best: number | null = null;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (list[mid]! <= t) { best = list[mid]!; lo = mid + 1; }
    else hi = mid - 1;
  }
  return best;
}

/**
 * Low-discrepancy 2D point [x, y] in [0, 1) for index i (Martin Roberts' plastic-constant R2 sequence).
 * Points space evenly across 2D with minimal clustering.
 */
export function r2(i: number): [number, number] {
  return [
    (0.5 + (i + 1) * 0.7548776662) % 1,
    (0.5 + (i + 1) * 0.569840291) % 1,
  ];
}

/** Stateless hash of integers/floats to [0,1). */
export function hash(...xs: number[]) {
  let h = 2166136261 >>> 0;
  for (const x of xs) {
    h ^= Math.floor(x * 1000003) | 0;
    h = Math.imul(h, 16777619);
    h ^= h >>> 13;
    h = Math.imul(h, 0x5bd1e995);
    h ^= h >>> 15;
  }
  return (h >>> 0) / 4294967296;
}

/** The sine hash of one or two numbers to [0, 1): fract(sin(a * 127.1 + b * 311.7) * 43758.5453). It is a different hash from `hash`. */
export const hashSin = (a: number, b = 0) => {
  const x = Math.sin(a * 127.1 + b * 311.7) * 43758.5453;
  return x - Math.floor(x);
};

// ---- value noise (1D/2D/3D), cheap & deterministic, for CPU-side motion ----
const fade = (t: number) => t * t * t * (t * (t * 6 - 15) + 10);
export function noise1(x: number, seed = 0) {
  const i = Math.floor(x);
  const f = x - i;
  return lerp(hash(i, seed) * 2 - 1, hash(i + 1, seed) * 2 - 1, fade(f));
}
export function noise2(x: number, y: number, seed = 0) {
  const ix = Math.floor(x), iy = Math.floor(y);
  const fx = fade(x - ix), fy = fade(y - iy);
  const a = hash(ix, iy, seed), b = hash(ix + 1, iy, seed);
  const c = hash(ix, iy + 1, seed), d = hash(ix + 1, iy + 1, seed);
  return lerp(lerp(a, b, fx), lerp(c, d, fx), fy) * 2 - 1;
}
export function noise3(x: number, y: number, z: number, seed = 0) {
  const iz = Math.floor(z);
  const fz = fade(z - iz);
  return lerp(noise2(x + iz * 17.13, y - iz * 31.7, seed), noise2(x + (iz + 1) * 17.13, y - (iz + 1) * 31.7, seed), fz);
}

// ---- keyframes ----
export type Key = [time: number, value: number, easeFn?: (t: number) => number];
/** Piecewise interpolation through keyframes; the ease on key i shapes the segment ending at key i. */
export function keys(t: number, ks: Key[]): number {
  if (ks.length === 0) return 0;
  if (t <= ks[0]![0]) return ks[0]![1];
  for (let i = 1; i < ks.length; i++) {
    const k = ks[i]!;
    if (t <= k[0]) {
      const p = ks[i - 1]!;
      const u = (t - p[0]) / (k[0] - p[0]);
      return lerp(p[1], k[1], (k[2] ?? ease.inOutCubic)(u));
    }
  }
  return ks[ks.length - 1]![1];
}

/** A key of a 2D path: at `time` the path is at (x, y). */
export type Key2 = [time: number, x: number, y: number];
/**
 * Where a path of 2D keys is at t: before the first key at its place, after the last at its place, and between two
 * keys eased by `easeFn` (u clamped to 0..1). A key time starts the next segment. Two keys at one place make a rest.
 */
export function keys2(t: number, ks: readonly Key2[], easeFn: (u: number) => number = ease.inOutCubic): [number, number] {
  if (t <= ks[0]![0]) return [ks[0]![1], ks[0]![2]];
  for (let i = 1; i < ks.length; i++) {
    const [t1, x1, y1] = ks[i]!;
    if (t < t1) {
      const [t0, x0, y0] = ks[i - 1]!, e = easeFn(clamp01((t - t0) / (t1 - t0)));
      return [lerp(x0, x1, e), lerp(y0, y1, e)];
    }
  }
  const z = ks[ks.length - 1]!;
  return [z[1], z[2]];
}

export type V2 = { x: number; y: number };
export const dist = (a: V2, b: V2) => Math.hypot(a.x - b.x, a.y - b.y);

/** Polyline helpers: cumulative arc lengths & point-at-length (used for text on paths, reveals). */
export function polylineLengths(pts: V2[]) {
  const L = new Float32Array(pts.length);
  for (let i = 1; i < pts.length; i++) L[i] = L[i - 1]! + dist(pts[i - 1]!, pts[i]!);
  return L;
}
export function pointAtLength(pts: V2[], L: Float32Array, s: number): { x: number; y: number; angle: number } {
  const n = pts.length;
  if (n === 0) return { x: 0, y: 0, angle: 0 };
  if (n === 1) return { x: pts[0]!.x, y: pts[0]!.y, angle: 0 };
  s = clamp(s, 0, L[n - 1]!);
  let lo = 0, hi = n - 1;
  while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (L[mid]! < s) lo = mid; else hi = mid; }
  const a = pts[lo]!, b = pts[hi]!;
  const seg = L[hi]! - L[lo]!;

  const u = seg > 0 ? (s - L[lo]!) / seg : 0;
  return { x: lerp(a.x, b.x, u), y: lerp(a.y, b.y, u), angle: Math.atan2(b.y - a.y, b.x - a.x) };
}
/**
 * Clip a 2D convex or concave polygon against an axis-aligned rectangle [x0, y0, x1, y1]
 * using Sutherland-Hodgman clipping. Coordinates are [x, y] tuples.
 */
export function clipPolygonRect(
  pts: [number, number][],
  x0 = 0, y0 = 0, x1 = 1920, y1 = 1080,
): [number, number][] {
  const edges = [
    { inside: (p: [number, number]) => p[0] >= x0, intersect: (a: [number, number], b: [number, number]): [number, number] => [x0, a[1] + (b[1] - a[1]) * (x0 - a[0]) / (b[0] - a[0])] },
    { inside: (p: [number, number]) => p[0] <= x1, intersect: (a: [number, number], b: [number, number]): [number, number] => [x1, a[1] + (b[1] - a[1]) * (x1 - a[0]) / (b[0] - a[0])] },
    { inside: (p: [number, number]) => p[1] >= y0, intersect: (a: [number, number], b: [number, number]): [number, number] => [a[0] + (b[0] - a[0]) * (y0 - a[1]) / (b[1] - a[1]), y0] },
    { inside: (p: [number, number]) => p[1] <= y1, intersect: (a: [number, number], b: [number, number]): [number, number] => [a[0] + (b[0] - a[0]) * (y1 - a[1]) / (b[1] - a[1]), y1] },
  ];
  let output = pts;
  for (const edge of edges) {
    if (output.length === 0) break;
    const input = output;
    output = [];
    let s = input[input.length - 1]!;
    for (const e of input) {
      if (edge.inside(e)) {
        if (!edge.inside(s)) output.push(edge.intersect(s, e));
        output.push(e);
      } else if (edge.inside(s)) {
        output.push(edge.intersect(s, e));
      }
      s = e;
    }
  }
  return output;
}

/** Area of a 2D polygon (Shoelace formula). */
export function polygonArea(pts: [number, number][]): number {
  let a = 0;
  for (let i = 0; i < pts.length; i++) {
    const [x1, y1] = pts[i]!, [x2, y2] = pts[(i + 1) % pts.length]!;
    a += x1 * y2 - x2 * y1;
  }
  return Math.abs(a) / 2;
}

/** Linear-space color from hex (for GL uniforms; applies sRGB->linear). */
export function hexToLinear(hex: string): [number, number, number] {
  const n = parseInt(hex.replace('#', ''), 16);
  const c = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((v) => {
    const s = v / 255;
    return s <= 0.04045 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  });
  return c as [number, number, number];
}

/**
 * Project a 3D world coordinate to 2D logical screen coordinates (default 1920x1080),
 * given camera position ro, target ta, vertical FOV in radians, and optional roll.
 * Returns { x, y, z } where z is depth along the camera's forward axis.
 */
export function project3D(
  p: [number, number, number] | { x: number; y: number; z: number },
  ro: [number, number, number] | { x: number; y: number; z: number },
  ta: [number, number, number] | { x: number; y: number; z: number },
  fov: number,
  roll = 0,
  w = 1920,
  h = 1080
): { x: number; y: number; z: number } {
  const [px, py, pz] = Array.isArray(p) ? p : [p.x, p.y, p.z];
  const [rox, roy, roz] = Array.isArray(ro) ? ro : [ro.x, ro.y, ro.z];
  const [tax, tay, taz] = Array.isArray(ta) ? ta : [ta.x, ta.y, ta.z];

  const dx = tax - rox, dy = tay - roy, dz = taz - roz;
  const fLen = Math.hypot(dx, dy, dz) || 1e-6;
  const fwx = dx / fLen, fwy = dy / fLen, fwz = dz / fLen;

  const sr = Math.sin(roll), cr = Math.cos(roll);
  const rx = -fwz * cr;
  const ry = fwz * sr;
  const rz = fwx * cr - fwy * sr;
  const rLen = Math.hypot(rx, ry, rz) || 1e-6;
  const rtx = rx / rLen, rty = ry / rLen, rtz = rz / rLen;

  const upx = rty * fwz - rtz * fwy;
  const upy = rtz * fwx - rtx * fwz;
  const upz = rtx * fwy - rty * fwx;

  const vx = px - rox, vy = py - roy, vz = pz - roz;
  const z = vx * fwx + vy * fwy + vz * fwz;
  const f = Math.tan(fov * 0.5);
  const dotRt = vx * rtx + vy * rty + vz * rtz;
  const dotUp = vx * upx + vy * upy + vz * upz;

  const halfH = h * 0.5;
  const halfW = w * 0.5;
  return {
    x: halfW + (dotRt / (z * f)) * halfH,
    y: halfH - (dotUp / (z * f)) * halfH,
    z,
  };
}

/** Left-pad a number with leading zeros (default 2 digits). */
export const pad0 = (n: number, width = 2) => String(Math.floor(n)).padStart(width, '0');

/**
 * Format seconds to song timestamp string: m:ss or m:ss.s.
 * Precision: 0 (m:ss), 1 (m:ss.s), or 2 (m:ss.ss).
 */
export function formatTime(s: number, precision: 0 | 1 | 2 = 1): string {
  const m = Math.floor(s / 60);
  const rem = s % 60;
  if (precision === 0) {
    return `${m}:${pad0(rem, 2)}`;
  }
  const frac = rem.toFixed(precision);
  return `${m}:${frac.padStart(3 + precision, '0')}`;
}

/** A clock face of t s: whole minutes and seconds as mm:ss (`formatTime` gives m:ss). */
export function formatClock(t: number): string {
  const s = Math.floor(t);
  return `${pad0(s / 60)}:${pad0(s % 60)}`;
}

/**
 * Camera distance (or focal length in pixels) for a perspective camera with vertical FOV (in degrees)
 * to view plane z = 0 covering frame height h (default 1080).
 */
export const cameraDistance = (fovDeg: number, h = 1080) => (h / 2) / Math.tan((fovDeg * Math.PI) / 360);

/** Draw and fill a rounded rectangle on a Canvas2D context. */
export function roundRectFill(c: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number): void {
  c.beginPath();
  c.roundRect(x, y, w, h, r);
  c.fill();
}
