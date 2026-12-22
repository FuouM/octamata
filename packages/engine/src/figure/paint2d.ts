// The Canvas2D kit of the figure painters: traced outlines filled and inked, lines with a level of detail, clips,
// stitches, the halftone, cards and drawings on lathe surfaces. Line widths are figure units times the ink factor of
// the ink context (`figure/ink`). Colours come from the caller or the style.
import { TAU } from '../util';
import { trace, type Lathe, type UV, type V3, type Xf } from '../puppet';
import { lw, type Ink } from './ink';

/** A point of a traced outline; a third value 1 makes it a sharp corner. */
export type Q = [number, number] | [number, number, 1];
/** A polyline or an outline. */
export type Pts = readonly (readonly number[])[];

/** A line under this width in sheet px is left out (fine strands on a small figure). */
const MIN_LINE_PX = 0.6;

/** Fill a traced outline and ink its edge (w units; 0 leaves the edge out). */
export function shape(c: CanvasRenderingContext2D, k: Ink, pts: Pts, fill: string | CanvasPattern, w = k.style.lw) {
  c.beginPath();
  trace(c, pts);
  c.fillStyle = fill;
  c.fill();
  if (w > 0) {
    c.lineWidth = lw(k, w);
    c.strokeStyle = k.style.ink;
    c.stroke();
  }
}

/** Fill projected outlines (one path) and ink their edge. */
export function polys(c: CanvasRenderingContext2D, k: Ink, ps: readonly Pts[], fill: string | CanvasPattern, w = k.style.lw) {
  if (!ps.length) return;
  c.beginPath();
  for (const p of ps) trace(c, p);
  c.fillStyle = fill;
  c.fill();
  if (w > 0) {
    c.lineWidth = lw(k, w);
    c.strokeStyle = k.style.ink;
    c.stroke();
  }
}

/** A stroked polyline. A line under `MIN_LINE_PX` sheet px wide is left out. */
export function line(c: CanvasRenderingContext2D, k: Ink, pts: Pts, w = k.style.lt, col: string | CanvasPattern = k.style.ink) {
  if (pts.length < 2 || lw(k, w) * k.px < MIN_LINE_PX) return;
  c.beginPath();
  trace(c, pts, false);
  c.lineWidth = lw(k, w);
  c.strokeStyle = col;
  c.stroke();
}

/** Many polylines of one width and colour, optionally dashed (on, off in units). */
export function lines(c: CanvasRenderingContext2D, k: Ink, rs: readonly Pts[], w = k.style.lt, col: string = k.style.ink, dash?: readonly [number, number]) {
  c.save();
  if (dash) c.setLineDash([lw(k, dash[0]), lw(k, dash[1])]);
  for (const r of rs) line(c, k, r, w, col);
  c.restore();
}

/** Run `fn` clipped to the union of outlines. */
export function clipped(c: CanvasRenderingContext2D, inside: readonly Pts[], fn: () => void) {
  if (!inside.length) return;
  c.save();
  c.beginPath();
  for (const p of inside) trace(c, p);
  c.clip();
  fn();
  c.restore();
}

/** Paint `fill` over `area`, kept inside the outline `inside`. */
export function within(c: CanvasRenderingContext2D, inside: Pts, area: Pts, fill: string | CanvasPattern) {
  clipped(c, [inside], () => {
    c.beginPath();
    trace(c, area);
    c.fillStyle = fill;
    c.fill();
  });
}

/** Fill outlines (one path) without an edge. */
export function fillIn(c: CanvasRenderingContext2D, ps: readonly Pts[], fill: string | CanvasPattern) {
  if (!ps.length) return;
  c.beginPath();
  for (const p of ps) trace(c, p);
  c.fillStyle = fill;
  c.fill();
}

/** A dashed stitch line in `col` (the dash and the width of the style by default). */
export function stitch(c: CanvasRenderingContext2D, k: Ink, pts: Pts, col: string, dash: readonly [number, number] = k.style.stitch.dash, w = k.style.stitch.w) {
  c.save();
  c.setLineDash([lw(k, dash[0]), lw(k, dash[1])]);
  line(c, k, pts, w, col);
  c.restore();
}

/** The four sharp corners of a rectangle. */
export const rect = (x0: number, y0: number, x1: number, y1: number): Q[] => [
  [x0, y0, 1], [x1, y0, 1], [x1, y1, 1], [x0, y1, 1],
];

/** The halftone of the style at the figure's level of detail (`FigureStyle.dots`). */
export const dots = (c: CanvasRenderingContext2D, k: Ink): CanvasPattern => k.style.dots(c, k.px);

/** An outline mirrored about x = 0. */
export const mirror = (pts: readonly Q[]): Q[] => pts.map((p) => (p[2] ? [-p[0], p[1], 1] : [-p[0], p[1]]));

/** A band all round a lathe, from y0 to a lower edge, centred on the side that faces the camera. */
export function ringUV(L: Lathe, xf: Xf, y0: number, bottom: (phi: number) => number, n = 32): UV[] {
  const mid = L.facingMiddle(xf, y0), top: UV[] = [], bot: UV[] = [];
  for (let k = 0; k <= n; k++) {
    const ph = mid - Math.PI + (TAU * k) / n, cr = k === 0 || k === n;
    top.push(cr ? [ph, y0, 1] : [ph, y0]);
    bot.push(cr ? [ph, bottom(ph), 1] : [ph, bottom(ph)]);
  }
  return [...top, ...bot.reverse()];
}

/** A band at an angle range relative to the middle of the visible side (u = -pi/2 is the screen-left edge). */
export function viewBand(L: Lathe, xf: Xf, y0: number, y1: number, u0: number, u1: number, n = 8): UV[] {
  const a: UV[] = [], b: UV[] = [];
  for (let k = 0; k <= n; k++) {
    const y = y0 + ((y1 - y0) * k) / n, m = L.facingMiddle(xf, y);
    a.push([m + u0, y]);
    b.push([m + u1, y]);
  }
  return [...a, ...b.reverse()];
}

/** A front-view outline as surface coordinates of a lathe. */
export const toUV = (L: Lathe, pts: readonly Q[]): UV[] => pts.map((p) => L.uv(p[0], p[1], p[2] === 1));

/** Draw `fn` (front-view coordinates) on a lathe surface at (x, y), if that spot faces the camera by `min`. */
export function onSurface(c: CanvasRenderingContext2D, L: Lathe, xf: Xf, x: number, y: number, fn: () => void, min = 0.02, lift = 0) {
  const f = L.frame(xf, x, y, { lift });
  if (f.facing < min) return;
  c.save();
  c.transform(...f.m);
  fn();
  c.restore();
}

/** A card drawn at a projected anchor: a front-view drawing whose point (ax, ay) lands on `at`, turned by `roll`,
 *  scaled by `sx` across. */
export function card(c: CanvasRenderingContext2D, at: V3, roll: number, ax: number, ay: number, sx: number, fn: () => void) {
  c.save();
  c.translate(at[0], at[1]);
  c.rotate(roll);
  c.scale(sx, 1);
  c.translate(-ax, -ay);
  fn();
  c.restore();
}
