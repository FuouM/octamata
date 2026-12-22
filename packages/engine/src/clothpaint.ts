// clothpaint: Canvas2D drawing of solved cloth grids (garments, straps) together with the limbs they cover, in one
// order from `depthOrder` (a renderer without a depth buffer). Each cell of a grid is a quad on the screen. The art
// comes from the grid: a cell's fill (a half of a garment, a hem band, a lining), strokes along its edges (pleat folds,
// a hem line), and an outline along the boundary rows and columns and along the folds where the cloth turns from its
// outside to its inside.
//
// All points are in view space: x and y on the canvas, z toward the camera.
import type { V3 } from './puppet';
import { depthOrder, type SortCell, type SortPiece } from './depthsort';

/** A stroke: width (canvas units), colour, optional dash [on, off]. */
export interface Stroke {
  w: number;
  col: string | CanvasPattern;
  dash?: readonly [number, number];
}

/** A cloth grid to draw. Point (k, j) is pts[j * cols + k]. Row 0 is the waist (the pinned row). Column k goes round
 *  toward +x at the front, so a cell whose screen area is positive shows its outside (negative with `mirror`: a
 *  transform that mirrors the figure). */
export interface PaintGrid {
  pts: readonly V3[];
  cols: number;
  rows: number;
  closed: boolean;
  /** The layer from the inside out: the outer of two close layers sorts in front where it shows its outside. */
  layer: number;
  /** A strip that lies on the other layers (a strap): it sorts in front of them on both faces. */
  onTop?: boolean;
  mirror?: boolean;
  /** The fill of cell (k, j) (between columns k, k+1 and rows j, j+1), `outside` when its outside faces the camera.
   *  Null: no cloth there. Equal strings or the same pattern join one path. */
  fill(k: number, j: number, outside: boolean): string | CanvasPattern | null;
  /** A stroke along an edge of cell (k, j): 'col' its left edge (column k, rows j..j+1), 'row' its top edge (row j,
   *  columns k..k+1). */
  edge?(kind: 'col' | 'row', k: number, j: number, outside: boolean): Stroke | null;
  /** The outline: the last row (the hem) and the open side columns. */
  outline: Stroke | null;
  /** Whether cell (k, j) is an opening in the cloth (its fill is null there): the outline runs round it too (the
   *  opening of a loop cut out of a sheet). */
  hole?(k: number, j: number): boolean;
  /** The folds: the edges where the cloth turns from its outside to its inside on the screen (a knife pleat seen
   *  edge on, a lap over a knee). Default: the outline. */
  fold?: Stroke | null;
}

/** A limb to draw between the cells: its pieces for the order and the painter of the whole limb (clipped to the
 *  pieces it draws). */
export interface PaintLimb {
  pieces: readonly SortPiece[];
  /** Grow each piece's clip by this much (its outline stroke). */
  pad: number;
  draw(c: CanvasRenderingContext2D): void;
}

interface Cell {
  g: number;
  k: number;
  j: number;
  q: [V3, V3, V3, V3];
  out: boolean;
  fill: string | CanvasPattern;
}

const keyOf = (s: Stroke) => `${s.w}|${typeof s.col === 'string' ? s.col : 'p'}|${s.dash ? s.dash.join(',') : ''}`;

/** Draw the grids and the limbs in depth order. `gap`: the depth between two layers (the units of the points, about
 *  the clearance the solver keeps between them): the outer of two cells that sort by their middles moves this much per
 *  layer toward the camera where it shows its outside. Returns the number of cycle breaks of the order (0 is clean). */
export function paintCloth(c: CanvasRenderingContext2D, grids: readonly PaintGrid[], limbs: readonly PaintLimb[], gap = 3): number {
  const pieces: SortPiece[] = [], owner: number[] = [];
  limbs.forEach((l, i) => {
    for (const p of l.pieces) {
      pieces.push(p);
      owner.push(i);
    }
  });
  const cells: Cell[] = [], sort: SortCell[] = [];
  // whether cell (k, j) of grid g shows its outside (for the folds of the outline)
  const outs: Int8Array[] = [];
  grids.forEach((G, g) => {
    const K = G.cols, ring = G.closed ? K : K - 1, o = new Int8Array(K * G.rows);
    outs.push(o);
    for (let j = 0; j + 1 < G.rows; j++) {
      for (let k = 0; k < ring; k++) {
        const k1 = (k + 1) % K;
        const q: [V3, V3, V3, V3] = [G.pts[j * K + k]!, G.pts[j * K + k1]!, G.pts[(j + 1) * K + k1]!, G.pts[(j + 1) * K + k]!];
        const area = (q[1][0] - q[0][0]) * (q[3][1] - q[0][1]) - (q[1][1] - q[0][1]) * (q[3][0] - q[0][0])
          + (q[3][0] - q[2][0]) * (q[1][1] - q[2][1]) - (q[3][1] - q[2][1]) * (q[1][0] - q[2][0]);
        const out = area > 0 !== !!G.mirror;
        o[j * K + k] = out ? 1 : -1;
        const fill = G.fill(k, j, out);
        if (fill === null) continue;
        const x = (q[0][0] + q[1][0] + q[2][0] + q[3][0]) / 4, y = (q[0][1] + q[1][1] + q[2][1] + q[3][1]) / 4;
        const zc = (q[0][2] + q[1][2] + q[2][2] + q[3][2]) / 4;
        let size = 0;
        for (const p of q) size = Math.max(size, Math.hypot(p[0] - x, p[1] - y));
        cells.push({ g, k, j, q, out, fill });
        sort.push({ m: [x, y, zc], z: zc + G.layer * gap * (out || G.onTop ? 1 : -1), size });
      }
    }
  });
  const { order, breaks } = depthOrder(pieces, sort), np = pieces.length;

  // runs: consecutive cells of one grid and one fill, or consecutive pieces of one limb
  let run: number[] = [];
  const flush = () => {
    if (!run.length) return;
    if (run[0]! < np) drawLimb(c, limbs[owner[run[0]!]!]!, run.map((i) => pieces[i]!));
    else drawCells(c, grids, outs, run.map((i) => cells[i - np]!));
    run = [];
  };
  for (const i of order) {
    if (run.length) {
      const a = run[0]!;
      const same = a < np
        ? i < np && owner[i] === owner[a]
        : i >= np && cells[i - np]!.g === cells[a - np]!.g && cells[i - np]!.fill === cells[a - np]!.fill;
      if (!same) flush();
    }
    run.push(i);
  }
  flush();
  return breaks;
}

/** One run of a limb: its painter clipped to the union of the pieces (each grown by the limb's pad). */
function drawLimb(c: CanvasRenderingContext2D, l: PaintLimb, ps: readonly SortPiece[]) {
  c.save();
  c.beginPath();
  for (const p of ps) capsulePath(c, p.a, p.b, p.ra + l.pad, p.rb + l.pad);
  c.clip();
  l.draw(c);
  c.restore();
}

/** A capsule outline a..b (radius ra at a, rb at b) as a closed subpath: two half circles joined by their tangents. */
function capsulePath(c: CanvasRenderingContext2D, a: V3, b: V3, ra: number, rb: number) {
  const dx = b[0] - a[0], dy = b[1] - a[1], L = Math.hypot(dx, dy);
  const ang = Math.atan2(dy, dx);
  if (L <= Math.abs(ra - rb)) {
    const [p, r] = ra >= rb ? [a, ra] : [b, rb];
    c.moveTo(p[0] + r, p[1]);
    c.arc(p[0], p[1], r, 0, Math.PI * 2);
    return;
  }
  const t = Math.asin((ra - rb) / L);
  c.moveTo(a[0] + ra * Math.cos(ang + Math.PI / 2 + t), a[1] + ra * Math.sin(ang + Math.PI / 2 + t));
  c.arc(a[0], a[1], ra, ang + Math.PI / 2 + t, ang + (3 * Math.PI) / 2 - t);
  c.arc(b[0], b[1], rb, ang - Math.PI / 2 - t, ang + Math.PI / 2 + t);
  c.closePath();
}

/** One run of cells of one grid and one fill: the fill (as one path, its edge stroked in the fill to close the seams
 *  to the next run), then the strokes along the cell edges and the outline. */
function drawCells(c: CanvasRenderingContext2D, grids: readonly PaintGrid[], outs: readonly Int8Array[], run: readonly Cell[]) {
  const G = grids[run[0]!.g]!, o = outs[run[0]!.g]!, K = G.cols, J = G.rows, fill = run[0]!.fill;
  c.beginPath();
  for (const e of run) {
    c.moveTo(e.q[0][0], e.q[0][1]);
    for (let i = 1; i < 4; i++) c.lineTo(e.q[i]![0], e.q[i]![1]);
    c.closePath();
  }
  c.fillStyle = fill;
  c.fill();
  if (typeof fill === 'string') {
    c.lineJoin = 'round';
    c.lineWidth = 0.6;
    c.strokeStyle = fill;
    c.stroke();
  }
  // the strokes, one path per style
  const paths = new Map<string, { s: Stroke; segs: [V3, V3][] }>();
  const add = (s: Stroke | null | undefined, a: V3, b: V3) => {
    if (!s) return;
    const key = keyOf(s);
    let p = paths.get(key);
    if (!p) paths.set(key, (p = { s, segs: [] }));
    p.segs.push([a, b]);
  };
  for (const e of run) {
    const { k, j, q, out } = e;
    if (G.edge) {
      add(G.edge('col', k, j, out), q[0], q[3]);
      add(G.edge('row', k, j, out), q[0], q[1]);
    }
    const fold = G.fold === undefined ? G.outline : G.fold;
    // the hem and the open sides
    if (G.outline) {
      if (j === J - 2) add(G.outline, q[3], q[2]);
      if (!G.closed && k === 0) add(G.outline, q[0], q[3]);
      if (!G.closed && k === K - 2) add(G.outline, q[1], q[2]);
      if (G.hole) {
        const ring = G.closed ? K : K - 1;
        if ((G.closed || k > 0) && G.hole((k - 1 + ring) % ring, j)) add(G.outline, q[0], q[3]);
        if ((G.closed || k < K - 2) && G.hole((k + 1) % ring, j)) add(G.outline, q[1], q[2]);
        if (j > 0 && G.hole(k, j - 1)) add(G.outline, q[0], q[1]);
        if (j < J - 2 && G.hole(k, j + 1)) add(G.outline, q[3], q[2]);
      }
    }
    if (!fold) continue;
    // the folds: the neighbour across the edge turns the other face to the camera
    const side = out ? 1 : -1;
    const left = G.closed || k > 0 ? o[j * K + ((k - 1 + K) % K)] : 0, right = G.closed || k < K - 2 ? o[j * K + ((k + 1) % K)] : 0;
    if (left && left !== side) add(fold, q[0], q[3]);
    if (right && right !== side) add(fold, q[1], q[2]);
    if (j > 0 && o[(j - 1) * K + k] !== side) add(fold, q[0], q[1]);
    if (j < J - 2 && o[(j + 1) * K + k] !== side) add(fold, q[3], q[2]);
  }
  for (const { s, segs } of paths.values()) {
    c.save();
    c.lineCap = 'round';
    c.lineWidth = s.w;
    c.strokeStyle = s.col;
    if (s.dash) c.setLineDash([s.dash[0], s.dash[1]]);
    c.beginPath();
    for (const [a, b] of segs) {
      c.moveTo(a[0], a[1]);
      c.lineTo(b[0], b[1]);
    }
    c.stroke();
    c.restore();
  }
}

/** Catmull-Rom point of p0..p3 at t (0..1 between p1 and p2). */
function cr(p0: V3, p1: V3, p2: V3, p3: V3, t: number): V3 {
  const t2 = t * t, t3 = t2 * t, o: V3 = [0, 0, 0];
  for (let i = 0; i < 3; i++) {
    o[i] = 0.5 * (2 * p1[i]! + (-p0[i]! + p2[i]!) * t + (2 * p0[i]! - 5 * p1[i]! + 4 * p2[i]! - p3[i]!) * t2 + (-p0[i]! + 3 * p1[i]! - 3 * p2[i]! + p3[i]!) * t3);
  }
  return o;
}

/**
 * A finer grid through the points of a coarse one (Catmull-Rom, round the ring when `closed`, clamped at the open
 * ends): `sc` cells for each cell along a row, `sr` down a column. Column k of the coarse grid is column k * sc of the
 * fine one, row j is row j * sr. A solver can run on a coarse cage and the picture still shows round hems and folds.
 */
export function refineGrid(pts: readonly V3[], cols: number, rows: number, closed: boolean, sc: number, sr: number): { pts: V3[]; cols: number; rows: number } {
  const C = closed ? cols * sc : (cols - 1) * sc + 1, R = (rows - 1) * sr + 1;
  const at = (k: number, j: number) => pts[j * cols + (closed ? ((k % cols) + cols) % cols : Math.max(0, Math.min(cols - 1, k)))]!;
  // along the rows first, then down the columns
  const mid: V3[] = new Array(C * rows);
  for (let j = 0; j < rows; j++) {
    for (let K = 0; K < C; K++) {
      const k = Math.floor(K / sc), t = (K % sc) / sc;
      mid[j * C + K] = t === 0 ? at(k, j) : cr(at(k - 1, j), at(k, j), at(k + 1, j), at(k + 2, j), t);
    }
  }
  const m = (K: number, j: number) => mid[Math.max(0, Math.min(rows - 1, j)) * C + K]!;
  const out: V3[] = new Array(C * R);
  for (let J = 0; J < R; J++) {
    const j = Math.floor(J / sr), t = (J % sr) / sr;
    for (let K = 0; K < C; K++) out[J * C + K] = t === 0 ? m(K, j) : cr(m(K, j - 1), m(K, j), m(K, j + 1), m(K, j + 2), t);
  }
  return { pts: out, cols: C, rows: R };
}
