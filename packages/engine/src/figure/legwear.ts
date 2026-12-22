// What a figure wears on its legs: stockings, socks, bands and the bare skin, as data (`LegwearDef`: the leg's shape
// and the look of each leg) and the code that is the same for every leg:
//   2D    `paintLeg2d` paints a leg (thigh, knee and shin in one outline) and its legwear, clipped to it
//         (`paintLegwear2d`): a cover from a height down to the ankle (a thigh-high, a sock), a band at its top with an
//         ink line at each edge, stripes along the leg (a shine, a halftone edge of the skin) and a knee line.
//   GPU   `legwearFrag` generates the capsule parts of the legs (`capsuleFrag` of `figure/gpu`) from the same data:
//         ids 1 and 2 the right thigh and shin, 3 and 4 the left (`LEGWEAR_PART`). `legwearCaps` puts a leg's capsules
//         (thigh, shin, knee) and its knee line through a host (the figure's capsule impostors).
//   part  `legwearPart`: the legs and what they wear as a part of a character (`figure/part`).
// Heights along a leg (`from`, `to`): 0 the hip, 1 the knee, 2 the ankle (the part of the thigh, then of the shin).
// Offsets across a leg: units along the leg's normal in the picture ([-dy, dx] of the bone's direction).
import { capsule, dir2, offset2, type V3 } from '../puppet';
import { bootFrame, type FigurePose } from './body';
import { garmentBytes, garmentCss, type GarmentInk } from './garment';
import { glf } from './gpu';
import { lw, type Ink } from './ink';
import { dots, line } from './paint2d';
import { sortCaps, type FigureSolve, type Part, type PartTag } from './part';
import type { FigureStyle, RGB } from './style';

/** The shape of a leg: the radii of the thigh (hip, knee) and the shin (knee, ankle); a knee cap from the knee `at`
 *  of the way down the shin (radii at the knee and its end). `gpu`: the shin of the GPU (its end radius: a shin that
 *  goes on into a boot). */
export interface LegShape {
  thigh: readonly [number, number];
  shin: readonly [number, number];
  knee?: { at: number; r: readonly [number, number] };
  gpu?: { shin: readonly [number, number] };
}

/** An ink of legwear: the style's inks, a grey, or the halftone. */
export type LegInk = GarmentInk | 'dots';

/** The look of one leg. */
export interface LegLook {
  /** A cover from `from` down to the ankle (and past it, under the boot): its fill, and a band from `from` to
   *  `band.to` with an ink line (`band.line` wide) at each edge. */
  cover?: { from: number; fill: GarmentInk; band?: { to: number; fill: GarmentInk; line: number } };
  /** Stripes along the leg, `w` wide: offsets at the hip and at the knee (`thigh`: on a leg with a cover on the
   *  thigh, the stripe ends at the cover's top), at the knee and the ankle (`shin`). A stripe on both runs as one
   *  line from the hip over the knee to the ankle. */
  stripes?: readonly { thigh?: readonly [number, number]; shin?: readonly [number, number]; w: number; fill: LegInk }[];
  /** A line at the knee through points K + n a + d b (n across, d down the shin), `w` wide, `lift` units toward the
   *  camera on the GPU. */
  knee?: { pts: readonly (readonly [number, number])[]; w: number; lift: number };
}

export interface LegwearDef {
  shape: LegShape;
  /** The fill of the legs (the skin under the legwear). */
  fill: GarmentInk;
  /** The right leg, the left leg. */
  legs: readonly [LegLook, LegLook];
}

/** The capsule part ids of the legs: [right, left]. */
export const LEGWEAR_PART = { thigh: [1, 3], shin: [2, 4] } as const;

/** The clip of the cover is this wide across a leg (units), and runs on past the knee and the ankle. */
const ACROSS = 60, PAST_KNEE = 24, PAST_ANKLE = 40, BAND_LINE = 40;

// ---------- Canvas2D ----------

/** The point at height u (0..2) of the leg H, K, A (z 0), and the normal there. */
const along = (H: V3, K: V3, A: V3, u: number): V3 =>
  u <= 1 ? [H[0] + (K[0] - H[0]) * u, H[1] + (K[1] - H[1]) * u, 0] : [K[0] + (A[0] - K[0]) * (u - 1), K[1] + (A[1] - K[1]) * (u - 1), 0];

/** The outline of a leg: one path of the thigh, the shin and the knee cap. */
function legPath(c: CanvasRenderingContext2D, sh: LegShape, H: V3, K: V3, A: V3) {
  c.beginPath();
  capsule(c, H, K, sh.thigh[0], sh.thigh[1]);
  capsule(c, K, A, sh.shin[0], sh.shin[1]);
  if (sh.knee) {
    const m: V3 = [K[0] + (A[0] - K[0]) * sh.knee.at, K[1] + (A[1] - K[1]) * sh.knee.at, 0];
    capsule(c, K, m, sh.knee.r[0], sh.knee.r[1]);
  }
}

/** A point of the knee line: K + n a + d b. */
const kneePt = (K: readonly number[], n: readonly number[], d: readonly number[], a: number, b: number): [number, number] => {
  let x = K[0]!, y = K[1]!;
  if (a) { x += n[0]! * a; y += n[1]! * a; }
  if (b) { x += d[0]! * b; y += d[1]! * b; }
  return [x, y];
};

/** The legwear of leg s (H the hip, K the knee, A the ankle) on Canvas2D, clipped to the leg's outline. */
export function paintLegwear2d(c: CanvasRenderingContext2D, k: Ink, def: LegwearDef, s: number, H: V3, K: V3, A: V3) {
  const L = def.legs[s < 0 ? 0 : 1]!, st = k.style;
  const dT = dir2(H, K), dS = dir2(K, A), nT: [number, number] = [-dT[1], dT[0]], nS: [number, number] = [-dS[1], dS[0]];
  c.save();
  legPath(c, def.shape, H, K, A);
  c.clip();
  const cv = L.cover;
  const top = cv ? along(H, K, A, cv.from) : null;
  if (cv && top) {
    // the cover from its top all the way down the bent shin, so a bent knee never shows a gap
    const W = ACROSS;
    c.beginPath();
    if (cv.from < 1) {
      c.moveTo(top[0] + nT[0] * W, top[1] + nT[1] * W);
      c.lineTo(top[0] - nT[0] * W, top[1] - nT[1] * W);
      c.lineTo(K[0] - nT[0] * W + dT[0] * PAST_KNEE, K[1] - nT[1] * W + dT[1] * PAST_KNEE);
      c.lineTo(K[0] + nT[0] * W + dT[0] * PAST_KNEE, K[1] + nT[1] * W + dT[1] * PAST_KNEE);
      c.closePath();
      c.moveTo(K[0] + nS[0] * W - dS[0] * PAST_KNEE, K[1] + nS[1] * W - dS[1] * PAST_KNEE);
      c.lineTo(K[0] - nS[0] * W - dS[0] * PAST_KNEE, K[1] - nS[1] * W - dS[1] * PAST_KNEE);
    } else {
      c.moveTo(top[0] + nS[0] * W, top[1] + nS[1] * W);
      c.lineTo(top[0] - nS[0] * W, top[1] - nS[1] * W);
    }
    c.lineTo(A[0] - nS[0] * W + dS[0] * PAST_ANKLE, A[1] - nS[1] * W + dS[1] * PAST_ANKLE);
    c.lineTo(A[0] + nS[0] * W + dS[0] * PAST_ANKLE, A[1] + nS[1] * W + dS[1] * PAST_ANKLE);
    c.closePath();
    c.fillStyle = garmentCss(st, cv.fill);
    c.fill();
    const b = cv.band;
    if (b) {
      const t1 = along(H, K, A, b.to), n = cv.from < 1 ? nT : nS;
      c.beginPath();
      c.moveTo(top[0] + n[0] * W, top[1] + n[1] * W);
      c.lineTo(top[0] - n[0] * W, top[1] - n[1] * W);
      c.lineTo(t1[0] - n[0] * W, t1[1] - n[1] * W);
      c.lineTo(t1[0] + n[0] * W, t1[1] + n[1] * W);
      c.closePath();
      c.fillStyle = garmentCss(st, b.fill);
      c.fill();
      line(c, k, [offset2(t1, n, -BAND_LINE), offset2(t1, n, BAND_LINE)], b.line);
      line(c, k, [offset2(top, n, -BAND_LINE), offset2(top, n, BAND_LINE)], b.line);
    }
  }
  for (const sp of L.stripes ?? []) {
    const col = sp.fill === 'dots' ? dots(c, k) : garmentCss(st, sp.fill);
    if (sp.thigh && sp.shin) line(c, k, [offset2(H, nT, sp.thigh[0]), offset2(K, nT, sp.thigh[1]), offset2(A, nS, sp.shin[1])], sp.w, col);
    else if (sp.thigh) line(c, k, [offset2(H, nT, sp.thigh[0]), offset2(cv && top && cv.from < 1 ? top : K, nT, sp.thigh[1])], sp.w, col);
    else if (sp.shin) line(c, k, [offset2(K, nS, sp.shin[0]), offset2(A, nS, sp.shin[1])], sp.w, col);
  }
  if (L.knee) line(c, k, L.knee.pts.map(([a, b]) => kneePt(K, nS, dS, a, b)), L.knee.w);
  c.restore();
}

/** The bare leg on Canvas2D: its outline (twice the line width, then the fill of the skin). */
export function paintLegShape2d(c: CanvasRenderingContext2D, k: Ink, def: LegwearDef, H: V3, K: V3, A: V3) {
  legPath(c, def.shape, H, K, A);
  c.lineWidth = lw(k, k.style.lw) * 2;
  c.strokeStyle = k.style.ink;
  c.stroke();
  c.fillStyle = garmentCss(k.style, def.fill);
  c.fill();
}

/** A leg on Canvas2D: its outline (`paintLegShape2d`) and its legwear (`paintLegwear2d`). */
export function paintLeg2d(c: CanvasRenderingContext2D, k: Ink, def: LegwearDef, s: number, H: V3, K: V3, A: V3) {
  paintLegShape2d(c, k, def, H, K, A);
  paintLegwear2d(c, k, def, s, H, K, A);
}

// ---------- GPU ----------

/** A colour of the capsule shader. */
function capCol(st: FigureStyle, f: LegInk): string {
  if (f === 'dots') return 'shade(col, uLv)';
  if (f === 'accent') return 'uAccent';
  if (typeof f === 'number') return `vec3(${(Math.round(f * 255) / 255).toFixed(4)})`;
  return `vec3(${garmentBytes(st, f).map(glf).join(', ')})`;
}

/** The GLSL of one leg segment (`seg` 0 the thigh, 1 the shin) of look L. */
function segGlsl(st: FigureStyle, L: LegLook, seg: 0 | 1): string {
  const o: string[] = [], cv = L.cover, from = cv ? cv.from - seg : 2, half = (w: number) => `${glf(w / 2)} * G`;
  const rows = (u: number) => `${glf(u)} * vAux3.x`;
  if (cv && from < 1) {
    if (from <= 0) o.push(`col = ${capCol(st, cv.fill)};`);
    else o.push(`if (v >= ${glf(from)}) col = ${capCol(st, cv.fill)};`);
    const b = cv.band, to = b ? b.to - seg : 0;
    if (b && to > 0 && from >= 0) {
      o.push(`if (v >= ${glf(from)} && v < ${glf(to)}) col = ${capCol(st, b.fill)};`);
      o.push(`if (abs(y - ${rows(from)}) < ${half(b.line)} || abs(y - ${rows(to)}) < ${half(b.line)}) col = ${capCol(st, 'ink')};`);
    }
  }
  for (const sp of L.stripes ?? []) {
    const r = seg === 0 ? sp.thigh : sp.shin;
    if (!r) continue;
    if (seg === 0 && !sp.shin && from > 0 && from < 1) {
      o.push(`if (v < ${glf(from)} && abs(x - mix(${glf(r[0])}, ${glf(r[1])}, v / ${glf(from)})) < ${half(sp.w)}) col = ${capCol(st, sp.fill)};`);
    } else o.push(`if (abs(x - mix(${glf(r[0])}, ${glf(r[1])}, v)) < ${half(sp.w)}) col = ${capCol(st, sp.fill)};`);
  }
  return o.length ? ['float v = y / vAux3.x;', ...o].join('\n      ') : '';
}

/** The capsule parts of the legs (`capsuleFrag`'s `parts`): ids `LEGWEAR_PART`. */
export function legwearFrag(st: FigureStyle, def: LegwearDef): string {
  const br: string[] = [];
  def.legs.forEach((L, i) => {
    for (const seg of [0, 1] as const) {
      const g = segGlsl(st, L, seg), id = (seg === 0 ? LEGWEAR_PART.thigh : LEGWEAR_PART.shin)[i]!;
      if (g) br.push(`if (part == ${glf(id)}) {\n      ${g}\n    }`);
    }
  });
  return br.length ? `    ${br.join(' else ')}` : '';
}

/** What `legwearCaps` draws through: a capsule impostor (part id, the normal across it, its aux3) and an ink line. */
export interface LegCapHost {
  cap(a: V3, b: V3, ra: number, rb: number, part: number, o: { n: readonly number[]; p: readonly number[] }): void;
  line(pts: readonly V3[], w: number): void;
}

/**
 * The capsules of leg s on the GPU: the thigh H..K, the shin K..A (A: the end of the GPU shin), the knee cap from K
 * toward the ankle point `ankle`, with the parts of `legwearFrag`; then the knee line.
 */
export function legwearCaps(def: LegwearDef, s: number, H: V3, K: V3, A: V3, ankle: V3, host: LegCapHost) {
  const sh = def.shape, i = s < 0 ? 0 : 1, L = def.legs[i]!, shin = sh.gpu?.shin ?? sh.shin;
  const dT = dir2(H, K), dS = dir2(K, A), nT = [-dT[1], dT[0]], nS = [-dS[1], dS[0]];
  const LS = Math.hypot(A[0] - K[0], A[1] - K[1]), LTh = Math.hypot(K[0] - H[0], K[1] - H[1]);
  const pT = LEGWEAR_PART.thigh[i], pS = LEGWEAR_PART.shin[i];
  host.cap(H, K, sh.thigh[0], sh.thigh[1], pT, { n: nT, p: [LTh, 0, 0, 0] });
  host.cap(K, A, shin[0], shin[1], pS, { n: nS, p: [LS, 0, 0, 0] });
  if (sh.knee) {
    const u = sh.knee.at, m: V3 = [K[0] + (ankle[0] - K[0]) * u, K[1] + (ankle[1] - K[1]) * u, K[2] + (ankle[2] - K[2]) * u];
    host.cap(K, m, sh.knee.r[0], sh.knee.r[1], pS, { n: nS, p: [LS, 0, 0, 0] });
  }
  const kn = L.knee;
  if (kn) {
    const kz = K[2] + kn.lift;
    host.line(kn.pts.map(([a, b]): V3 => [...kneePt(K, nS, dS, a, b), kz]), kn.w);
  }
}

// ---------- the part ----------

/** A leg of a solved pose: its side, the hip, the knee, the ankle point, and the end of the GPU shin. */
export interface LegwearState { s: -1 | 1; H: V3; K: V3; A: V3; end: V3 }

/** The options of `legwearPart`: the poses that wear the legs (default all), the poses whose legs Canvas2D draws
 *  (default `when`), a depth-sorted pass that each 2D leg joins (`PartPiece.join`: the member `leg<side>`, the thigh
 *  and the shin each cut into `split` capsules of the leg's shape), and `into`: the GPU shin runs on into a boot,
 *  past the boot's slide down the shin (`bootDrop`) by this many units. */
export interface LegwearPartOpts<P> {
  when?: (p: P) => boolean;
  flatWhen?: (p: P) => boolean;
  join?: { pass: string; split: number };
  into?: number;
}

/**
 * The legs of `def` as a part (`figure/part`): it draws the legs (thigh, knee, shin) with what they wear, in place of
 * a body's own legs. Each leg draws at order 1 + 0.01 i (the legs of the rig, back to front), debug tag `legwear`, the
 * leg's side, layer 1. Canvas2D: `paintLeg2d`; GPU: `legwearCaps` on the capsule impostors (`PartGpu.caps`:
 * `legwearFrag`), the knee line a unit toward the camera.
 */
export function legwearPart<P extends FigurePose>(def: LegwearDef, style: FigureStyle, o: LegwearPartOpts<P> = {}): Part<P, LegwearState[]> {
  const tagOf = (l: LegwearState): PartTag => ({ part: 'legwear', side: l.s, layer: 1 });
  const sh = def.shape, J = o.join;
  return {
    name: 'legwear',
    solve: (f: FigureSolve<P>) => (o.when && !o.when(f.p) ? [] : f.R.legs.map((l) => {
      const A = l.l.c;
      if (o.into === undefined) return { s: l.s, H: l.l.a, K: l.l.b, A, end: A };
      const ey = bootFrame(l).dir([0, 1, 0]), dl = f.body.bootDrop(l) + o.into;
      return { s: l.s, H: l.l.a, K: l.l.b, A, end: [A[0] + ey[0] * dl, A[1] + ey[1] * dl, A[2] + ey[2] * dl] as V3 };
    })),
    pieces: (st, f) => (o.flatWhen && !o.flatWhen(f.p) ? [] : st.map((l, i) => ({
      order: 1 + 0.01 * i, tag: tagOf(l), i,
      ...(J ? { join: { pass: J.pass, member: `leg${l.s}`, sort: [...sortCaps(l.H, l.K, sh.thigh[0], sh.thigh[1], J.split), ...sortCaps(l.K, l.A, sh.shin[0], sh.shin[1], J.split)] } } : {}),
    }))),
    paint2d: (c, k, st, piece) => {
      const l = st[piece.i]!;
      paintLeg2d(c, k, def, l.s, l.H, l.K, l.A);
    },
    gpu: {
      caps: legwearFrag(style, def),
      update: (_h, st, f) => {
        for (const l of st) {
          const fill: RGB = f.tint(tagOf(l), garmentBytes(f.style, def.fill));
          legwearCaps(def, l.s, l.H, l.K, l.end, l.A, {
            cap: (a, b, ra, rb, part, q) => f.cap(a, b, ra, rb, fill, undefined, { part, n: q.n, p: q.p }),
            line: (pts, w) => f.line(pts, w, f.style.bytes.ink, 1),
          });
        }
      },
    },
  };
}
