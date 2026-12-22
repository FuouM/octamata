// The top of a figure: a jacket, a shirt or a bodice as a shell over the trunk of the body (`Body.trunkOf`: the trunk
// lathe of the proportions, skinned to the chest and the pelvis), with a stand collar. A definition (`TopDef`) holds
// the design as data; the code is the same for every top:
//   2D    `paintTop2d` paints the shell: the base all round, a side panel over it (the white front half of a jacket),
//         the shades of each (clipped), lines on the surface (seams, folds, dashed stitches), cards placed by their
//         front-view point on the surface (badges, tags, buttons), and bands round it (a belt, with its own shades,
//         a stitch line round it and its cards: a buckle). `paintCollar2d` paints the stand collar on the chest.
//         `topPanelUV`: the outline of one side of the shell (where a sleeve joins it, `figure/sleeve`).
//   GPU   `makeTop`: the collar and the bodice lathes rigid on the chest, the bands round them (a belt and its borders),
//         blocks of boxes (a buckle, a keeper) and the hem below the waist (`topHem`: a cloth mesh of the garment
//         solve, a `mesh` garment of `figure/garment`), all in one cel shader generated from the design
//         (`TopShader`): the looks of the two sides, a centre seam, ink edges, a hem stitch, dashed princess seams and
//         procedural marks (a tag with bars, an oval, a square button, a bracketed bar badge).
//   part  `topPart`: the top as a part of a character (`figure/part`).
// Space: chest space for the collar and the bodice, pelvis space for the hem, figure units. The right side of the
// figure is at -x.
import * as THREE from 'three';
import { latheMesh, type ClothMesh, type SolveOpts } from '../cloth';
import type { Lathe, Ring, SP, UV, V3, Xf } from '../puppet';
import { Lathe as LatheBody } from '../puppet';
import { debugColor, rigDebug } from '../rig';
import type { FigurePose } from './body';
import { garmentCss, type GarmentInk } from './garment';
import { box, celLookGlsl, flatten, glf, outline, outlineMat, placeOn, sheetMat, tintPiece, vec3, type CelLook } from './gpu';
import type { Ink } from './ink';
import { clipped, dots, fillIn, lines, onSurface, polys, ringUV, toUV, viewBand, type Q } from './paint2d';
import { CLOTH, TOP_OUTLINE, type FigureSolve, type Part, type PartTag } from './part';
import type { FigureStyle } from './style';
import type { SkinnedLathe } from './volumes';
import { latheVol, type Vol } from './volumes';

// ---------- the definition ----------

/** An ink of a top: the style's inks, a grey (`tone`), or the style's halftone. */
export type TopInk = GarmentInk | 'dots';

/** A shade inside a panel (painted clipped to it): a band by view angle (`viewBand`: y0, y1, u0, u1), a front-view
 *  outline (`xy`, put on the surface by `toUV`) or a surface outline (`uv`). */
export interface TopShade {
  view?: readonly [number, number, number, number];
  xy?: readonly Q[];
  uv?: readonly UV[];
  fill: TopInk;
}

/** A line on the surface: a front-view polyline (`xy`) or surface points (`uv`), `w` units wide, raised `lift` off
 *  the surface, optionally dashed (on, off). */
export interface TopLine {
  xy?: readonly Q[];
  uv?: readonly UV[];
  w: number;
  col: GarmentInk;
  dash?: readonly [number, number];
  lift?: number;
}

/** A card on the surface: a front-view drawing (`art`, in the ink context) at the front-view point `at`, drawn where
 *  that spot faces the camera by `min` (`onSurface`), raised `lift`. */
export interface TopMark {
  at: readonly [number, number];
  art: (c: CanvasRenderingContext2D, k: Ink) => void;
  min?: number;
  lift?: number;
}

/** A band round the shell (a belt) from y `top` to `bottom`, raised `lift`: its fill, its shades (bands of their own
 *  heights, clipped to it), a dashed line round it at y (`stitch`), and its cards. */
export interface TopBand {
  top: number;
  bottom: number;
  fill: TopInk;
  lift: number;
  shades?: readonly { top: number; bottom: number; fill: TopInk }[];
  stitch?: { y: number; w: number; col: GarmentInk; dash: readonly [number, number]; lift: number };
  marks?: readonly TopMark[];
}

/** The stand collar on Canvas2D: a lathe on the chest whose top edge dips toward the front (`top`: y + dip *
 *  ((1 + cos phi) / 2) ^ pow), down to the level `bottom`. */
export interface CollarFlat {
  lathe: readonly Ring[];
  top: { y: number; dip: number; pow: number };
  bottom: number;
  /** The whole ring (centred on the side that faces the camera at y `mid`, `n` steps). */
  base: { fill: TopInk; mid: number; n: number };
  /** A line just under the top edge (`below` units) from angle `from` over `span`, in `n` steps. */
  rim?: { from: number; span: number; n: number; below: number; w: number; col: GarmentInk; lift: number };
  /** A panel between two angles, with shades. */
  panel?: { phi: readonly [number, number]; fill: TopInk; shades?: readonly TopShade[] };
  lines?: readonly TopLine[];
  marks?: readonly TopMark[];
}

/** The top on Canvas2D: a shell over the trunk. */
export interface TopFlat {
  /** The shell all round from y `top` to `hem`. */
  base: { top: number; hem: number; fill: TopInk; shades?: readonly TopShade[] };
  /** A panel over the base on one side (`side` -1 the right, 1 the left): its front edge (front-view points down the
   *  front, the ends sharp), its hem (surface points from the front edge round to the back), closed up the back to
   *  y `top`. */
  panel?: { side: -1 | 1; edge: readonly (readonly [number, number])[]; hem: readonly UV[]; top: number; fill: TopInk; shades?: readonly TopShade[] };
  lines?: readonly TopLine[];
  marks?: readonly TopMark[];
  bands?: readonly TopBand[];
  collar?: CollarFlat;
  /** The outline that the parts in front of the top clip to (`TOP_OUTLINE` of `figure/part`): the shell's ring from y
   *  `top` to `hem` (all round). */
  outline?: { top: number; hem: number };
}

/** A colour of the top's shader: its ink, its accent, or a linear colour. */
export type TopCol = 'ink' | 'accent' | readonly number[];

/** A procedural mark of the top's shader. Coordinates: x (rest), and y (rest, `by: 'y'`) or the piece's v (`by: 'v'`,
 *  0 at the top row, 1 at the bottom row). */
export type TopShaderMark =
  /** A tag: a box of half size `half` with bars across (half width `half`, `n` a unit of v, the part `on` of each). */
  | { kind: 'tag'; side?: -1 | 1; by: 'y' | 'v'; at: readonly [number, number]; half: readonly [number, number]; fill: TopCol; bars?: { half: number; n: number; on: number; col: TopCol } }
  /** An oval of radii `r`. */
  | { kind: 'oval'; side?: -1 | 1; by: 'y' | 'v'; at: readonly [number, number]; r: readonly [number, number]; col: TopCol }
  /** A square of half size `half` (a button). */
  | { kind: 'square'; side?: -1 | 1; by: 'y' | 'v'; at: readonly [number, number]; half: number; col: TopCol }
  /** A bar badge in corner brackets: the bar (half size `bar`) with a dot across x `dot.x` (half height `dot.h`), the
   *  brackets at x ±`ticks.x` (half width `w`, half height `h`) and their feet from `span[0]` to `span[1]` at y
   *  ±`ticks.y` (half height `hw`). */
  | {
    kind: 'badge'; side?: -1 | 1; by: 'y' | 'v'; at: readonly [number, number]; bar: readonly [number, number]; col: TopCol;
    dot: { x: readonly [number, number]; h: number; col: TopCol };
    ticks: { x: number; w: number; h: number; span: readonly [number, number]; y: number; hw: number };
  };

/** The marks of one piece (`bodice` or `hem`) where the rest z is over `z` (the front), on one side or both. The
 *  marks of the hem lie over its seams, the marks of the bodice under them. */
export interface TopMarks { piece: 'bodice' | 'hem'; z: number; side?: -1 | 1; marks: readonly TopShaderMark[] }

/** The cel shader of the top (bodice, collar and hem in one, by piece). */
export interface TopShader {
  /** The light (view space), the ink and the accent (linear colours). */
  light: readonly number[];
  ink: readonly number[];
  accent: readonly number[];
  /** Ink down the centre: |x| under this. */
  centre?: number;
  /** Ink at the top and the bottom of the collar (v under `[0]`, over `[1]`). */
  collarEdge?: readonly [number, number];
  /** The hem piece: ink over v `edge`; a dashed stitch between v `stitch.v` (`n` dashes round, the part `on` of each). */
  hem?: { edge: number; stitch?: { v: readonly [number, number]; n: number; on: number } };
  /** Dashed princess seams on the bodice and the hem at |x| = x + clamp((at - y) * slope, lo, hi), `w` half wide,
   *  between y `y[0]` and `y[1]`, dashes of `dash[0]` a unit (the part `dash[1]` of each). */
  seams?: { x: number; at: number; slope: number; clamp: readonly [number, number]; w: number; y: readonly [number, number]; dash: readonly [number, number] };
  marks?: readonly TopMarks[];
  /** The looks of the right side (x < 0) and the left side. */
  looks: readonly [CelLook, CelLook];
}

/** A lathe piece of the GPU top: its rings and its grid. */
export interface TopLathe { rings: readonly Ring[]; cols: number; rows: number }

/** A box of a block: its centre, its size, its material (the top's ink, accent cel, metal cel). */
export interface TopBox { at: V3; size: V3; mat: 'ink' | 'accent' | 'metal' }

/** The top on the GPU. */
export interface TopGpu {
  collar?: TopLathe;
  bodice: TopLathe;
  /** Bands round the bodice (a belt, its ink borders), each in one material. */
  bands?: readonly (TopLathe & { mat: 'ink' | 'accent' })[];
  /** Groups of boxes (a buckle, a keeper) at `at`, turned `rotY` about y. */
  blocks?: readonly { at: V3; rotY?: number; boxes: readonly TopBox[] }[];
  /** The hem below the waist: its rest lathe (pelvis space), its grids (full, coarse) and its own solve options. */
  hem?: { rings: readonly Ring[]; grid: readonly [number, number]; coarse: readonly [number, number]; opts: SolveOpts };
  shader: TopShader;
  /** The accent and the metal cel shades (light, lit, shade, the step of n·l), the ink (sRGB hex). */
  accent: { light: readonly number[]; lit: readonly number[]; shade: readonly number[]; step: number };
  metal: { light: readonly number[]; lit: readonly number[]; shade: readonly number[]; step: number };
  ink: number;
}

/** A top: the design on Canvas2D and on the GPU, and the volumes that a hand keeps clear of (`bone`: the chest or
 *  the pelvis; `phi`: only these angles). */
export interface TopDef {
  flat: TopFlat;
  gpu: TopGpu;
  colliders?: readonly { name: string; bone: 'chest' | 'pelvis'; rings: readonly Ring[]; pad: number; phi?: readonly [number, number] }[];
}

// ---------- Canvas2D ----------

const fillOf = (c: CanvasRenderingContext2D, k: Ink, f: TopInk) => (f === 'dots' ? dots(c, k) : garmentCss(k.style, f));

/** The surface outline of a shade on lathe L. */
const shadeUV = (L: Lathe, X: Xf, s: TopShade): UV[] =>
  s.view ? viewBand(L, X, s.view[0], s.view[1], s.view[2], s.view[3]) : s.xy ? toUV(L, s.xy as Q[]) : [...s.uv!];

function paintShades(c: CanvasRenderingContext2D, k: Ink, L: Lathe, X: Xf, inside: SP[][], shades: readonly TopShade[] | undefined) {
  if (!shades?.length) return;
  clipped(c, inside, () => {
    for (const s of shades) fillIn(c, L.patch(X, shadeUV(L, X, s)), fillOf(c, k, s.fill));
  });
}

function paintLines(c: CanvasRenderingContext2D, k: Ink, L: Lathe, X: Xf, ls: readonly TopLine[] | undefined) {
  for (const l of ls ?? []) {
    const uv = l.xy ? toUV(L, l.xy as Q[]) : l.uv!;
    lines(c, k, L.curve(X, uv, l.lift === undefined ? {} : { lift: l.lift }), l.w, garmentCss(k.style, l.col), l.dash);
  }
}

function paintMarks(c: CanvasRenderingContext2D, k: Ink, L: Lathe, X: Xf, ms: readonly TopMark[] | undefined) {
  for (const m of ms ?? []) onSurface(c, L, X, m.at[0], m.at[1], () => m.art(c, k), m.min, m.lift);
}

/** The panel of a top as surface points of the shell `T` (see `TopFlat.panel`). */
export function topPanel(def: TopDef, T: Lathe): UV[] | null {
  const p = def.flat.panel;
  if (!p) return null;
  const front = p.edge.map(([x, y]): UV => [T.phiOf(x, y), y]);
  const last = front[front.length - 1]!, end = p.hem[p.hem.length - 1]!;
  return [[front[0]![0], front[0]![1], 1], ...front.slice(1, -1), [last[0], last[1], 1], ...p.hem, [end[0], p.top, 1]];
}

/** The outline of the side `s` of the top on the shell `T` (chest transform X): its panel on the panel's side, else
 *  the base all round (as `paintTop2d` fills them). */
export function topPanelUV(def: TopDef, T: Lathe, X: Xf, s: -1 | 1): UV[] {
  const p = def.flat.panel, b = def.flat.base;
  return p && p.side === s ? topPanel(def, T)! : ringUV(T, X, b.top, () => b.hem);
}

/**
 * Paint the top `def` on the shell `T` (`Body.trunkOf`) with the chest transform X: the base, the panel, their
 * shades, the lines, the cards, then each band with its shades, its stitch and its cards. The inks are the style's.
 */
export function paintTop2d(c: CanvasRenderingContext2D, k: Ink, def: TopDef, T: SkinnedLathe, X: Xf) {
  const F = def.flat, b = F.base;
  const base = T.patch(X, ringUV(T, X, b.top, () => b.hem));
  polys(c, k, base, fillOf(c, k, b.fill));
  paintShades(c, k, T, X, base, b.shades);
  const pv = topPanel(def, T);
  if (pv) {
    const panel = T.patch(X, pv);
    polys(c, k, panel, fillOf(c, k, F.panel!.fill));
    paintShades(c, k, T, X, panel, F.panel!.shades);
  }
  paintLines(c, k, T, X, F.lines);
  paintMarks(c, k, T, X, F.marks);
  for (const band of F.bands ?? []) {
    const bp = T.patch(X, ringUV(T, X, band.top, () => band.bottom), { lift: band.lift });
    polys(c, k, bp, fillOf(c, k, band.fill));
    const st = band.stitch;
    if (band.shades?.length || st) {
      clipped(c, bp, () => {
        for (const s of band.shades ?? []) fillIn(c, T.patch(X, ringUV(T, X, s.top, () => s.bottom), { lift: band.lift }), fillOf(c, k, s.fill));
        // the line round the band: the top row of a band of no height
        if (st) lines(c, k, T.curve(X, ringUV(T, X, st.y, () => st.y).slice(0, 33), { lift: st.lift }), st.w, garmentCss(k.style, st.col), st.dash);
      });
    }
    paintMarks(c, k, T, X, band.marks);
  }
}

const COLLARS = new WeakMap<CollarFlat, Lathe>();
/** The rest lathe of a collar (made once per definition). */
const collarLathe = (C: CollarFlat) => {
  let L = COLLARS.get(C);
  if (!L) COLLARS.set(C, (L = new LatheBody(C.lathe)));
  return L;
};

/** Paint the stand collar of `def` on the chest transform X: the ring, the rim line, the panel and its shades, the
 *  lines and the cards. */
export function paintCollar2d(c: CanvasRenderingContext2D, k: Ink, def: TopDef, X: Xf) {
  const C = def.flat.collar;
  if (!C) return;
  const L = collarLathe(C), tp = C.top;
  const topY = (phi: number) => tp.y + tp.dip * Math.pow((1 + Math.cos(phi)) / 2, tp.pow);
  // a band of the collar from angle a to b: its top edge follows `top`, its bottom is level at y1
  const band = (a: number, b: number, y1: number, n = 24): UV[] => {
    const top: UV[] = [], bot: UV[] = [];
    for (let i = 0; i <= n; i++) {
      const ph = a + ((b - a) * i) / n, cr = i === 0 || i === n;
      top.push(cr ? [ph, topY(ph), 1] : [ph, topY(ph)]);
      bot.push(cr ? [ph, y1, 1] : [ph, y1]);
    }
    return [...top, ...bot.reverse()];
  };
  const mid = L.facingMiddle(X, C.base.mid);
  polys(c, k, L.patch(X, band(mid - Math.PI, mid + Math.PI, C.bottom, C.base.n)), fillOf(c, k, C.base.fill));
  const r = C.rim;
  if (r) {
    const rim: UV[] = [];
    for (let i = 0; i <= r.n; i++) { const ph = r.from + (r.span * i) / r.n; rim.push([ph, topY(ph) + r.below]); }
    lines(c, k, L.curve(X, rim, { lift: r.lift }), r.w, garmentCss(k.style, r.col));
  }
  if (C.panel) {
    const w = L.patch(X, band(C.panel.phi[0], C.panel.phi[1], C.bottom));
    polys(c, k, w, fillOf(c, k, C.panel.fill));
    paintShades(c, k, L, X, w, C.panel.shades);
  }
  paintLines(c, k, L, X, C.lines);
  paintMarks(c, k, L, X, C.marks);
}

// ---------- GPU ----------

const colOf = (c: TopCol) => (c === 'ink' ? 'ink' : c === 'accent' ? 'red' : vec3(c));
/** `coord - c` as GLSL, written as an addition for a negative c. */
const off = (coord: string, c: number) => (c < 0 ? `${coord} + ${glf(-c)}` : `${coord} - ${glf(c)}`);
const hit = (col: string, pad: string) => `gl_FragColor = vec4(${col}, 1.0);\n${pad}return;`;

function markGlsl(m: TopShaderMark, p: string): string {
  const cx = off('vRest.x', m.at[0]), cy = off(m.by === 'v' ? 'vUv.y' : 'vRest.y', m.at[1]), q = `${p}  `;
  let s: string;
  switch (m.kind) {
    case 'tag': {
      const b = m.bars;
      const col = b ? `bar ? ${colOf(b.col)} : ${colOf(m.fill)}` : colOf(m.fill);
      s = `{\n${q}float tx = ${cx};\n${q}float ty = ${cy};\n${q}if (abs(tx) < ${glf(m.half[0])} && abs(ty) < ${glf(m.half[1])}) {\n`
        + (b ? `${q}  bool bar = abs(tx) < ${glf(b.half)} && mod((ty + ${glf(m.half[1])}) * ${glf(b.n)}, 1.0) < ${glf(b.on)};\n` : '')
        + `${q}  ${hit(col, `${q}  `)}\n${q}}\n${p}}`;
      break;
    }
    case 'oval':
      s = `{\n${q}float dx = (${cx}) / ${glf(m.r[0])};\n${q}float dy = (${cy}) / ${glf(m.r[1])};\n`
        + `${q}if (dx * dx + dy * dy < 1.0) {\n${q}  ${hit(colOf(m.col), `${q}  `)}\n${q}}\n${p}}`;
      break;
    case 'square':
      s = `if (abs(${cx}) < ${glf(m.half)} && abs(${cy}) < ${glf(m.half)}) {\n${q}${hit(colOf(m.col), q)}\n${p}}`;
      break;
    case 'badge': {
      const t = m.ticks, col = colOf(m.col);
      s = `{\n${q}float bx = ${cx};\n${q}float by = ${cy};\n`
        + `${q}if (abs(bx) < ${glf(m.bar[0])} && abs(by) < ${glf(m.bar[1])}) {\n`
        + `${q}  bool inDot = bx < ${glf(m.dot.x[1])} && bx > ${glf(m.dot.x[0])} && abs(by) < ${glf(m.dot.h)};\n`
        + `${q}  ${hit(`inDot ? ${colOf(m.dot.col)} : ${col}`, `${q}  `)}\n${q}}\n`
        + `${q}if (abs(abs(bx) - ${glf(t.x)}) < ${glf(t.w)} && abs(by) < ${glf(t.h)}) {\n${q}  ${hit(col, `${q}  `)}\n${q}}\n`
        + `${q}if (abs(bx) > ${glf(t.span[0])} && abs(bx) < ${glf(t.span[1])} && abs(abs(by) - ${glf(t.y)}) < ${glf(t.hw)}) {\n${q}  ${hit(col, `${q}  `)}\n${q}}\n${p}}`;
      break;
    }
  }
  return m.side ? `if (${m.side < 0 ? '' : '!'}rightSide) {\n${p}  ${s.replace(/\n/g, '\n  ')}\n${p}}` : s;
}

const marksGlsl = (g: TopMarks, cond: string, p: string) => {
  const side = g.side ? `${g.side < 0 ? '' : '!'}rightSide && ` : '';
  return `if (${side}${cond}vRest.z > ${glf(g.z)}) {\n${g.marks.map((m) => `${p}  ${markGlsl(m, `${p}  `)}`).join('\n')}\n${p}}`;
};

/** The fragment shader of the top (`uMode` 0 the bodice, 1 the collar, 2 the hem). */
export function topFrag(d: TopShader): string {
  const p = '        ', o: string[] = [];
  const ink = (q: string) => hit('ink', q), red = (q: string) => hit('red', q);
  if (d.centre !== undefined) o.push(`if (abs(vRest.x) < ${glf(d.centre)}) {\n${p}  ${ink(`${p}  `)}\n${p}}`);
  if (d.collarEdge) {
    o.push(`if (uMode > 0.5 && uMode < 1.5) {\n${p}  if (vUv.y < ${glf(d.collarEdge[0])} || vUv.y > ${glf(d.collarEdge[1])}) {\n${p}    ${ink(`${p}    `)}\n${p}  }\n${p}}`);
  }
  const hemMarks = (d.marks ?? []).filter((g) => g.piece === 'hem'), bodMarks = (d.marks ?? []).filter((g) => g.piece === 'bodice');
  if (d.hem || hemMarks.length) {
    const h: string[] = [];
    if (d.hem) {
      h.push(`if (vUv.y > ${glf(d.hem.edge)}) {\n${p}    ${ink(`${p}    `)}\n${p}  }`);
      const st = d.hem.stitch;
      if (st) {
        h.push(`bool hemBand = vUv.y > ${glf(st.v[0])} && vUv.y < ${glf(st.v[1])};`, `bool hemDash = mod(vUv.x * ${glf(st.n)}, 1.0) < ${glf(st.on)};`,
          `if (hemBand && hemDash) {\n${p}    ${red(`${p}    `)}\n${p}  }`);
      }
    }
    for (const g of hemMarks) h.push(marksGlsl(g, '', `${p}  `));
    o.push(`if (uMode > 1.5) {\n${h.map((l) => `${p}  ${l}`).join('\n')}\n${p}}`);
  }
  for (const g of bodMarks) o.push(marksGlsl(g, 'uMode < 0.5 && ', p));
  const s = d.seams;
  if (s) {
    o.push(`if (uMode < 0.5 || uMode > 1.5) {\n`
      + `${p}  float seamX = ${glf(s.x)} + clamp((${glf(s.at)} - vRest.y) * ${glf(s.slope)}, ${glf(s.clamp[0])}, ${glf(s.clamp[1])});\n`
      + `${p}  bool onSeam = abs(abs(vRest.x) - seamX) < ${glf(s.w)} && vRest.y > ${glf(s.y[0])} && vRest.y < ${glf(s.y[1])};\n`
      + `${p}  bool dashOn = mod(vRest.y * ${glf(s.dash[0])}, 1.0) < ${glf(s.dash[1])};\n`
      + `${p}  if (onSeam && dashOn) {\n${p}    ${red(`${p}    `)}\n${p}  }\n${p}}`);
  }
  return /* glsl */ `
      uniform float uMode;
      varying vec3 vN;
      varying vec3 vRest;
      varying vec2 vUv;
      void main() {
        vec3 n = gl_FrontFacing ? normalize(vN) : -normalize(vN);
        vec3 L = normalize(${vec3(d.light)});
        float ndl = dot(n, L);
        float rim = 1.0 - abs(n.z);
        bool rightSide = vRest.x < 0.0;
        vec3 ink = ${vec3(d.ink)};
        vec3 red = ${vec3(d.accent)};
        ${o.join(`\n${p}`)}
        if (rightSide) {
          ${celLookGlsl(d.looks[0])}
        } else {
          ${celLookGlsl(d.looks[1])}
        }
      }
    `;
}

/** The cel material of the top for a piece (0 the bodice, 1 the collar, 2 the hem). */
function topMat(d: TopShader, mode: 0 | 1 | 2): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    side: THREE.DoubleSide,
    uniforms: { uMode: { value: mode } },
    vertexShader: `
      attribute vec3 aRest;
      varying vec3 vN;
      varying vec3 vRest;
      varying vec2 vUv;
      void main() {
        vN = normalize(normalMatrix * normal);
        vRest = aRest;
        vUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: topFrag(d),
  });
}

/** A cel material of two steps (the accent cloth of a belt, the metal of a buckle). */
function celMat(c: TopGpu['accent']): THREE.ShaderMaterial {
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
        vec3 L = normalize(${vec3(c.light)});
        float ndl = dot(n, L);
        vec3 lit = ${vec3(c.lit)};
        vec3 shd = ${vec3(c.shade)};
        gl_FragColor = vec4(ndl > ${glf(c.step)} ? lit : shd, 1.0);
      }
    `,
  });
}

/**
 * A BufferGeometry of a cloth mesh with `uv` (u round the ring, v 0..1 from the top row to the hem) and `aRest` (the
 * rest positions, so the marks and the seams of a design stay on the cloth as it drapes).
 */
export function clothGeo(m: ClothMesh, restMesh?: ClothMesh): THREE.BufferGeometry {
  const { cols: K, rows: J, closed, pos } = m;
  const ring = closed ? K : K - 1;
  const uv = new Float32Array(K * J * 2);
  for (let j = 0; j < J; j++) {
    const v = J > 1 ? j / (J - 1) : 0;
    for (let k = 0; k < K; k++) {
      const i = (j * K + k) * 2;
      uv[i] = ring > 0 ? k / ring : 0;
      uv[i + 1] = v;
    }
  }
  const idx: number[] = [];
  for (let j = 0; j + 1 < J; j++) {
    for (let k = 0; k < ring; k++) {
      const k1 = (k + 1) % K;
      const a = j * K + k, b = j * K + k1;
      const c = (j + 1) * K + k1, d = (j + 1) * K + k;
      idx.push(a, d, c, a, c, b);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos.slice(), 3));
  g.setAttribute('aRest', new THREE.BufferAttribute((restMesh ? restMesh.pos : pos).slice(), 3));
  g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

const latheGeo = (L: TopLathe): THREE.BufferGeometry => {
  const m = latheMesh(new LatheBody(L.rings), { cols: L.cols, rows: L.rows });
  return clothGeo(m, m);
};

const HEMS = new WeakMap<TopGpu, [ClothMesh, ClothMesh]>();
/** The rest mesh of the top's hem (pelvis space, pinned at its top row): the full grid, or the coarse one for a small
 *  figure. Throws for a top without a hem. */
export function topHemRest(def: TopDef, coarse = false): ClothMesh {
  let h = HEMS.get(def.gpu);
  if (!h) {
    const H = def.gpu.hem;
    if (!H) throw new Error('figure/top: this top has no hem');
    const L = new LatheBody(H.rings);
    HEMS.set(def.gpu, (h = [latheMesh(L, { cols: H.grid[0], rows: H.grid[1] }), latheMesh(L, { cols: H.coarse[0], rows: H.coarse[1] })]));
  }
  return h[coarse ? 1 : 0];
}

/** The hem of the top as a mesh of solved cloth `m` (`rest`: its rest mesh, for the marks and seams of the design). */
export function topHem(def: TopDef, m: ClothMesh, rest: ClothMesh): THREE.Mesh {
  return new THREE.Mesh(clothGeo(m, rest), topMat(def.gpu.shader, 2));
}

/**
 * The cel-shaded top of `def` in chest space (+y down, +z front): the collar, the bodice, the bands, the blocks, and
 * the hem on its rest mesh (or on the solved mesh `hem`; `null` leaves it out: a host that moves the hem in another
 * frame than the chest adds its own, `topHem`).
 */
export function makeTop(def: TopDef, hem?: ClothMesh | null): THREE.Group {
  const G = def.gpu, root = new THREE.Group();
  root.name = 'top';
  const bodiceMat = topMat(G.shader, 0), collarMat = topMat(G.shader, 1);
  const mats = { accent: celMat(G.accent), metal: celMat(G.metal), ink: new THREE.MeshBasicMaterial({ color: G.ink, side: THREE.DoubleSide }) };
  if (G.collar) root.add(new THREE.Mesh(latheGeo(G.collar), collarMat));
  root.add(new THREE.Mesh(latheGeo(G.bodice), bodiceMat));
  for (const b of G.bands ?? []) root.add(new THREE.Mesh(latheGeo(b), mats[b.mat]));
  for (const bl of G.blocks ?? []) {
    const g = new THREE.Group();
    g.position.set(bl.at[0], bl.at[1], bl.at[2]);
    if (bl.rotY) g.rotation.y = bl.rotY;
    for (const x of bl.boxes) g.add(box(x.at[0], x.at[1], x.at[2], x.size[0], x.size[1], x.size[2], mats[x.mat]));
    root.add(g);
  }
  if (hem !== null && G.hem) root.add(topHem(def, hem ?? topHemRest(def), topHemRest(def)));
  return root;
}

// ---------- the part ----------

/** The state of a top for one pose: the shell (the skinned trunk), the chest and the pelvis, and the hem's solved
 *  cloth (its mesh and frame, `TopPartOpts.hem`). */
export interface TopState { T: SkinnedLathe; chest: Xf; pelvis: Xf; hem?: { M: ClothMesh; X: Xf } }

const VOLS = new WeakMap<object, Lathe>();

/** The volumes of a top (`TopDef.colliders`) on the bones of a pose (their lathes made once per definition). */
export function topVols(def: TopDef, chest: Xf, pelvis: Xf, mask: number): Vol[] {
  return (def.colliders ?? []).map((v) => {
    let L = VOLS.get(v);
    if (!L) VOLS.set(v, (L = new LatheBody(v.rings)));
    return latheVol(v.name, mask, L, v.bone === 'chest' ? chest : pelvis, v.pad, v.phi);
  });
}

/** The options of `topPart`: the poses that wear the top (default all), its draw order (default 2.3: over the trunk
 *  and a skirt's waist), the draw order of the collar as a piece of its own (default: in the top's piece), and the
 *  name of the `mesh` garment that is its hem (the GPU draws the hem on that garment's solved mesh, `CLOTH`). */
export interface TopPartOpts<P> {
  when?: (p: P) => boolean;
  order?: number;
  collar?: number;
  hem?: string;
}

/**
 * The top `def` as a part (`figure/part`) of a body with a trunk (`Proportions.trunk`). One piece (debug tag `top`,
 * the middle, layer 2) at draw order `order`, the collar in it or at `collar`. Canvas2D: `paintTop2d` and
 * `paintCollar2d`; with `TopFlat.outline` the top gives its outline (`TOP_OUTLINE`). GPU: `makeTop` without a hem,
 * rigid on the chest, its ink hull 2 lines wide; with `hem`, the hem (`topHem`) on the solved mesh of that garment,
 * on its frame (a mesh made once per grid). Its colliders: `topVols` (TRUNK).
 */
export function topPart<P extends FigurePose>(def: TopDef, o: TopPartOpts<P> = {}): Part<P, TopState | null> {
  const tag: PartTag = { part: 'top', side: 0, layer: 2 }, collarTag: PartTag = { part: 'collar', side: 0, layer: 2 };
  return {
    name: 'top',
    solve: (f: FigureSolve<P>) => {
      if (o.when && !o.when(f.p)) return null;
      const b = f.R.b, cl = o.hem ? f.ch.get(CLOTH) : undefined, M = o.hem ? cl?.meshes[o.hem] : undefined;
      return { T: f.body.trunkOf(b.chest, b.pelvis), chest: b.chest, pelvis: b.pelvis, ...(cl && M ? { hem: { M, X: cl.X } } : {}) };
    },
    colliders: (s) => (s ? topVols(def, s.chest, s.pelvis, 1) : []),
    pieces: (s) => (s ? [{ order: o.order ?? 2.3, tag, i: 0 }, ...(o.collar === undefined ? [] : [{ order: o.collar, tag: collarTag, i: 1 }])] : []),
    paint2d: (c, k, s, piece, _f, d) => {
      if (!s) return;
      if (piece.i === 1) {
        paintCollar2d(c, k, def, s.chest);
        return;
      }
      paintTop2d(c, k, def, s.T, s.chest);
      const O = def.flat.outline;
      if (O) d.ch.put(TOP_OUTLINE, s.T.patch(s.chest, ringUV(s.T, s.chest, O.top, () => O.hem)));
      if (o.collar === undefined) paintCollar2d(c, k, def, s.chest);
    },
    gpu: {
      build: ({ style, group }) => {
        const hull: [THREE.ShaderMaterial, THREE.ShaderMaterial] = [outlineMat(1, style), outlineMat(-1, style)];
        const g = makeTop(def, null);
        for (const { mesh, cel } of flatten(g, style)) if (cel) outline(mesh, hull);
        g.matrixAutoUpdate = false;
        g.visible = false;
        group.add(g);
        return { hull, g, group, style, hems: new Map<string, THREE.Group>() };
      },
      update: (h, s, f) => {
        const { hull, g, group, style, hems } = h as { hull: [THREE.ShaderMaterial, THREE.ShaderMaterial]; g: THREE.Group; group: THREE.Group; style: FigureStyle; hems: Map<string, THREE.Group> };
        g.visible = false;
        for (const x of hems.values()) x.visible = false;
        if (!s) return;
        hull[0].uniforms.uW!.value = 2.0 * f.G;
        hull[1].uniforms.uW!.value = -2.0 * f.G;
        placeOn(g, s.chest);
        const mode = rigDebug();
        tintPiece(g, mode ? debugColor(tag, mode) : null);
        if (!s.hem) return;
        // the hem as the cloth solve hangs it, on its frame: a mesh for each grid (a coarse figure takes the coarse one)
        const M = s.hem.M, key = `${M.cols}x${M.rows}`;
        let hg = hems.get(key);
        if (!hg) {
          const mesh = topHem(def, M, topHemRest(def, M.cols !== topHemRest(def).cols));
          mesh.material = sheetMat(mesh.material as THREE.Material, style);
          outline(mesh, hull);
          hg = new THREE.Group();
          hg.add(mesh);
          hg.matrixAutoUpdate = false;
          group.add(hg);
          hems.set(key, hg);
        }
        const geo = (hg.children[0] as THREE.Mesh).geometry, pos = geo.getAttribute('position') as THREE.BufferAttribute;
        (pos.array as Float32Array).set(M.pos);
        pos.needsUpdate = true;
        geo.computeVertexNormals();
        placeOn(hg, s.hem.X);
        tintPiece(hg, mode ? debugColor(tag, mode) : null);
      },
    },
  };
}
