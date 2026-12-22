// Canvas2D drawing helpers with no story content: paths, edged boxes, a graph grid, plain type, impact stars, a
// reticle, a fill of the frame, a zoom, and glass that cracks or breaks into shards. Each colour and each font family
// comes in as an argument. Every random thing takes a seed, so a drawing is a pure function of its arguments.
// The frame is 1920 x 1080 px (`fillAll`, `zoom`).
import { rnd } from './util';

/** A box: its top left, its width and its height (px). */
export interface Box2D {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Add a polyline through the points to the current path: a move to the first, a line to each next one. */
export function polyline(c: CanvasRenderingContext2D, pts: readonly (readonly number[])[]) {
  pts.forEach((p, i) => (i ? c.lineTo(p[0]!, p[1]!) : c.moveTo(p[0]!, p[1]!)));
}

/** Start a new path with a full circle of radius r about (x, y): fill or stroke it after. */
export function circle(c: CanvasRenderingContext2D, x: number, y: number, r: number) {
  c.beginPath();
  c.arc(x, y, r, 0, Math.PI * 2);
}

/** A closed polygon through the points: filled with `fill` (none when null), then edged `lw` px in `stroke` (no edge
 *  when lw is 0). */
export function poly(c: CanvasRenderingContext2D, pts: readonly (readonly number[])[], fill: string | null, lw: number, stroke: string) {
  c.beginPath();
  polyline(c, pts);
  c.closePath();
  if (fill) { c.fillStyle = fill; c.fill(); }
  if (lw > 0) { c.lineWidth = lw; c.strokeStyle = stroke; c.stroke(); }
}

/** A box filled with `fill`, then edged `lw` px in `edge`. */
export function inkRect(c: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, fill: string, lw: number, edge: string) {
  c.fillStyle = fill; c.fillRect(x, y, w, h);
  c.lineWidth = lw; c.strokeStyle = edge; c.strokeRect(x, y, w, h);
}

/** A graph (or ECG) grid over the box in `color`: minor lines every `step` px `width` px wide (default 1), major lines
 *  every `major` steps (default 5) 2.2 times as wide. */
export function grid(c: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, step: number, o: { color: string; major?: number; width?: number }) {
  const major = o.major ?? 5, lw = o.width ?? 1;
  c.save();
  c.strokeStyle = o.color;
  for (const heavy of [false, true]) {
    c.lineWidth = heavy ? lw * 2.2 : lw;
    c.beginPath();
    for (let i = 0; i * step <= w + 1e-6; i++) if ((i % major === 0) === heavy) { c.moveTo(x + i * step, y); c.lineTo(x + i * step, y + h); }
    for (let j = 0; j * step <= h + 1e-6; j++) if ((j % major === 0) === heavy) { c.moveTo(x, y + j * step); c.lineTo(x + w, y + j * step); }
    c.stroke();
  }
  c.restore();
}

/** The type of a `fillLabel`: the font family (CSS), the colour, the size (px, default 22), the weight (default 500),
 *  the align (default left), the baseline (default alphabetic) and a turn (rad). */
export interface LabelStyle {
  family: string;
  color: string;
  size?: number;
  weight?: number;
  align?: CanvasTextAlign;
  baseline?: CanvasTextBaseline;
  rot?: number;
}

/** Plain type at x, y. */
export function fillLabel(c: CanvasRenderingContext2D, text: string, x: number, y: number, o: LabelStyle) {
  c.save();
  c.translate(x, y);
  if (o.rot) c.rotate(o.rot);
  c.font = `${o.weight ?? 500} ${o.size ?? 22}px ${o.family}`;
  c.textAlign = o.align ?? 'left';
  c.textBaseline = o.baseline ?? 'alphabetic';
  c.fillStyle = o.color;
  c.fillText(text, 0, 0);
  c.restore();
}

/** The options of a `burst`: the number of points (default 14), the seed of the jitter (default 1), the fill, the
 *  edge (6 px, none when not given), the inner corners as a part of r (default 0.55) and a turn (rad). */
export interface BurstOpts {
  fill: string;
  edge?: string;
  n?: number;
  seed?: number;
  inner?: number;
  rot?: number;
}

/** A spiky impact star at (x, y), radius r: `n` points, the inner corners at `inner` of r, a little seeded jitter. */
export function burst(c: CanvasRenderingContext2D, x: number, y: number, r: number, o: BurstOpts) {
  const n = o.n ?? 14, rr = rnd(o.seed ?? 1);
  c.beginPath();
  for (let i = 0; i < n * 2; i++) {
    const a = (i / (n * 2)) * Math.PI * 2 + (o.rot ?? 0), k = i % 2 ? (o.inner ?? 0.55) * (0.85 + 0.3 * rr()) : 0.8 + 0.4 * rr();
    c.lineTo(x + Math.cos(a) * r * k, y + Math.sin(a) * r * k);
  }
  c.closePath();
  c.fillStyle = o.fill;
  c.fill();
  if (o.edge !== undefined) {
    c.lineWidth = 6;
    c.lineJoin = 'miter';
    c.strokeStyle = o.edge;
    c.stroke();
  }
}

/** The star of an impact `age` s after it (`burst`): it shows for `dur` s from radius r0 + r1 and shrinks to r0. */
export function flash(c: CanvasRenderingContext2D, x: number, y: number, age: number, dur: number, r0: number, r1: number, o: BurstOpts) {
  if (age >= 0 && age < dur) burst(c, x, y, r0 + r1 * (1 - age / dur), o);
}

/** The tag chip of a `reticle`: its text, the size (px), the font family and the colour of the type. */
export interface ReticleTag {
  text: string;
  size: number;
  family: string;
  color: string;
}

/** A reticle: corner brackets `lw` px wide around a box, a hairline frame, a cross at the centre with `cross`, and a
 *  tag chip on its top edge, all in `color`. */
export function reticle(c: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, o: { color: string; lw: number; cross?: boolean; tag?: ReticleTag }) {
  const col = o.color, lw = o.lw, k = Math.min(w, h) * 0.16;
  c.save();
  c.strokeStyle = col;
  c.lineCap = 'butt';
  c.lineJoin = 'miter';
  c.lineWidth = lw * 0.3;
  c.strokeRect(x, y, w, h);
  c.lineWidth = lw;
  c.beginPath();
  for (const [cx, cy, dx, dy] of [[x, y, 1, 1], [x + w, y, -1, 1], [x, y + h, 1, -1], [x + w, y + h, -1, -1]] as const) {
    c.moveTo(cx + dx * k, cy); c.lineTo(cx, cy); c.lineTo(cx, cy + dy * k);
  }
  if (o.cross) {
    const mx = x + w / 2, my = y + h / 2;
    c.moveTo(mx - k * 0.5, my); c.lineTo(mx + k * 0.5, my);
    c.moveTo(mx, my - k * 0.5); c.lineTo(mx, my + k * 0.5);
  }
  c.stroke();
  const tag = o.tag;
  if (tag) {
    const size = tag.size;
    c.font = `500 ${size}px ${tag.family}`;
    const tw = c.measureText(tag.text).width + 24;
    c.fillStyle = col;
    c.fillRect(x - lw / 2, y - size - 18, tw, size + 18);
    c.restore();
    fillLabel(c, tag.text, x - lw / 2 + 12, y - 14, { size, family: tag.family, color: tag.color });
    return;
  }
  c.restore();
}

/** Fill the whole 1920 x 1080 frame. */
export function fillAll(c: CanvasRenderingContext2D, color: string) {
  c.fillStyle = color;
  c.fillRect(0, 0, 1920, 1080);
}

/** Draw `fn` scaled by k about (cx, cy) to the centre of the 1920 x 1080 frame, turned by rot: a cut to a closer view
 *  of the same drawing. */
export function zoom(c: CanvasRenderingContext2D, cx: number, cy: number, k: number, fn: () => void, rot = 0) {
  c.save();
  c.translate(960, 540);
  c.rotate(rot);
  c.scale(k, k);
  c.translate(-cx, -cy);
  fn();
  c.restore();
}

/** Cracks in glass round `at` in `ink`: 13 jagged rays (seeded), a ring through them and a dot at the centre. */
export function crack(c: CanvasRenderingContext2D, at: readonly [number, number], seed: number, ink: string) {
  const r = rnd(seed);
  c.strokeStyle = ink; c.lineWidth = 3; c.lineJoin = 'miter';
  const ends: [number, number][] = [];
  for (let i = 0; i < 13; i++) {
    const an = (i / 13) * Math.PI * 2 + (r() - 0.5) * 0.4, len = 110 + r() * 220;
    let [x, y] = at;
    c.beginPath(); c.moveTo(x, y);
    for (let q = 1; q <= 4; q++) { x = at[0] + Math.cos(an + (r() - 0.5) * 0.25) * (len * q) / 4; y = at[1] + Math.sin(an + (r() - 0.5) * 0.25) * (len * q) / 4; c.lineTo(x, y); }
    c.stroke();
    ends.push([at[0] + Math.cos(an) * len * 0.4, at[1] + Math.sin(an) * len * 0.4]);
  }
  c.beginPath(); polyline(c, ends); c.closePath(); c.stroke();
  circle(c, at[0], at[1], 22); c.fillStyle = ink; c.fill();
}

/** The canvas that `shatter` draws its pane on once a call (reused, grown as needed). */
let paneCanvas: HTMLCanvasElement | null = null;

/**
 * A pane that a hit breaks at `at`, `age` s after the hit: for 0.07 s the pane (`draw` onto the context it gets) with
 * 9 cracks from the hit, then 12 shards that fly away from the hit and fall for 1 s. Each shard is a triangle of the
 * pane, edged in `ink`. The pane is drawn once on a canvas of its own at the context's scale, and each shard fills
 * with it: a pane with much type costs one drawing, not twelve. `box` is the pane, `seed` the seed of the cracks and
 * the shards.
 */
export function shatter(c: CanvasRenderingContext2D, box: Box2D, at: readonly [number, number], age: number, seed: number, ink: string, draw: (g: CanvasRenderingContext2D) => void) {
  if (age < 0.07) {
    draw(c);
    const r = rnd(seed);
    c.strokeStyle = ink; c.lineWidth = 3;
    for (let i = 0; i < 9; i++) {
      const an = (i / 9) * Math.PI * 2 + r(), len = 80 + r() * 200;
      c.beginPath(); c.moveTo(at[0], at[1]); c.lineTo(at[0] + Math.cos(an) * len, at[1] + Math.sin(an) * len); c.stroke();
    }
    return;
  }
  const u = age - 0.07;
  if (u > 1) return;
  // the pane at the scale of the context (device px per unit), on its own canvas
  const m = c.getTransform(), s = Math.hypot(m.a, m.b), pw = Math.ceil(box.w * s), ph = Math.ceil(box.h * s);
  paneCanvas ??= document.createElement('canvas');
  if (paneCanvas.width < pw || paneCanvas.height < ph) { paneCanvas.width = Math.max(paneCanvas.width, pw); paneCanvas.height = Math.max(paneCanvas.height, ph); }
  const g = paneCanvas.getContext('2d')!;
  g.setTransform(1, 0, 0, 1, 0, 0);
  g.clearRect(0, 0, pw, ph);
  g.setTransform(s, 0, 0, s, -box.x * s, -box.y * s);
  g.lineJoin = c.lineJoin; g.lineCap = c.lineCap;
  draw(g);
  const pane = c.createPattern(paneCanvas, 'no-repeat')!;
  pane.setTransform(new DOMMatrix([1 / s, 0, 0, 1 / s, box.x, box.y]));
  const w = box, r = rnd(seed), cols = 3, rows = 2, grid: [number, number][][] = [];
  for (let j = 0; j <= rows; j++) {
    const row: [number, number][] = [];
    for (let i = 0; i <= cols; i++) {
      const ji = i > 0 && i < cols ? (r() - 0.5) * (w.w / cols) * 0.5 : 0, jj = j > 0 && j < rows ? (r() - 0.5) * (w.h / rows) * 0.5 : 0;
      row.push([w.x + (i * w.w) / cols + ji, w.y + (j * w.h) / rows + jj]);
    }
    grid.push(row);
  }
  for (let j = 0; j < rows; j++) {
    for (let i = 0; i < cols; i++) {
      const a = grid[j]![i]!, b = grid[j]![i + 1]!, d = grid[j + 1]![i + 1]!, e = grid[j + 1]![i]!;
      for (const tri of [[a, b, d], [a, d, e]]) {
        const cx = (tri[0]![0] + tri[1]![0] + tri[2]![0]) / 3, cy = (tri[0]![1] + tri[1]![1] + tri[2]![1]) / 3;
        const dx = cx - at[0], dy = cy - at[1], dl = Math.hypot(dx, dy) || 1, v = 300 + r() * 260, spin = (r() - 0.5) * 7;
        c.save();
        c.translate(Math.round(cx + (dx / dl) * v * u), Math.round(cy + (dy / dl) * v * u - 260 * u + 2600 * u * u));
        c.rotate(spin * u);
        c.translate(-cx, -cy);
        c.beginPath(); polyline(c, tri); c.closePath();
        c.fillStyle = pane; c.fill();
        c.lineWidth = 4; c.strokeStyle = ink; c.stroke();
        c.restore();
      }
    }
  }
}
