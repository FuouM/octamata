// depthsort: the drawing order of cloth cells and limb pieces for a renderer without a depth buffer (Canvas2D).
//
// A plain sort by depth fails where cloth lies on a limb: a limb piece sorts by its axis, so a thigh that points at the
// camera draws over the skirt that lies on it. Here a cell and a limb piece that overlap on the screen get an order
// from the depths on one camera ray (as a depth buffer compares them), and the items are sorted as a graph (Kahn's
// sort). Items with no order between them keep their depth order.
//
// All points are in view space: x and y on the screen, z toward the camera.
import type { V3 } from './puppet';

/** A short limb segment a..b (radius ra at a, rb at b), in view space. */
export interface SortPiece {
  a: V3;
  b: V3;
  ra: number;
  rb: number;
}

/** A cloth cell: its middle `m` in view space, the depth `z` it sorts by (m[2] plus any layer bias) and its radius on
 *  the screen. */
export interface SortCell {
  m: V3;
  z: number;
  size: number;
}

/** The depth of the front of piece pc on the camera ray through screen point (x, y), or -Infinity when the ray misses
 *  it: the nearest of the spheres along its axis that the ray meets. */
export function pieceFront(pc: SortPiece, x: number, y: number): number {
  let front = -Infinity;
  for (let i = 0; i <= 8; i++) {
    const u = i / 8, ru = pc.ra + (pc.rb - pc.ra) * u;
    const d2 = (x - pc.a[0] - (pc.b[0] - pc.a[0]) * u) ** 2 + (y - pc.a[1] - (pc.b[1] - pc.a[1]) * u) ** 2;
    if (d2 < ru * ru) front = Math.max(front, pc.a[2] + (pc.b[2] - pc.a[2]) * u + Math.sqrt(ru * ru - d2));
  }
  return front;
}

/**
 * The order of a cloth cell (middle m, screen radius `size`) and a limb piece where they overlap on the screen: 0 when
 * they do not overlap, +1 when the cell is in front, -1 when it is behind. A cell whose middle is in the limb's outline
 * compares depths on the camera ray through its middle. A cell that only touches the outline with its edge lies against
 * the limb's side: it uses the direction from the nearest point of the axis (in 3D) to the cell. Cloth on the top or
 * the near side of a limb is in front, cloth under its far side (turned more than 30 degrees away from the camera) is
 * behind.
 */
export function pairOrder(m: V3, size: number, pc: SortPiece): number {
  const dx = pc.b[0] - pc.a[0], dy = pc.b[1] - pc.a[1], dz = pc.b[2] - pc.a[2], L2 = dx * dx + dy * dy;
  const s = L2 > 1e-9 ? Math.max(0, Math.min(1, ((m[0] - pc.a[0]) * dx + (m[1] - pc.a[1]) * dy) / L2)) : 0;
  const r = pc.ra + (pc.rb - pc.ra) * s, far = Math.hypot(m[0] - pc.a[0] - dx * s, m[1] - pc.a[1] - dy * s);
  if (far > r + size * 0.7) return 0;
  const front = far < r ? pieceFront(pc, m[0], m[1]) : -Infinity;
  if (front > -Infinity) return m[2] >= front - 1 ? 1 : -1;
  const L3 = L2 + dz * dz;
  const u = L3 > 1e-9 ? Math.max(0, Math.min(1, ((m[0] - pc.a[0]) * dx + (m[1] - pc.a[1]) * dy + (m[2] - pc.a[2]) * dz) / L3)) : 0;
  const ex = m[0] - (pc.a[0] + dx * u), ey = m[1] - (pc.a[1] + dy * u), ez = m[2] - (pc.a[2] + dz * u);
  return ez > -0.5 * Math.hypot(ex, ey, ez) ? 1 : -1;
}

/** The depth a piece sorts by: the middle of its axis. */
const pieceZ = (p: SortPiece) => (p.a[2] + p.b[2]) / 2;

/**
 * The drawing order of `pieces` and `cells`: indices 0..pieces.length-1 are the pieces, then the cells. A cell and a
 * piece that overlap get an edge from the one behind to the one in front (`pairOrder`). Among the items that are
 * ready, the one of least depth draws first. A cycle (cloth wrapped round a limb) breaks at its item of least depth:
 * `breaks` counts those.
 */
export function depthOrder(pieces: readonly SortPiece[], cells: readonly SortCell[]): { order: Int32Array; breaks: number } {
  const np = pieces.length, n = np + cells.length;
  const z = new Float64Array(n);
  for (let i = 0; i < np; i++) z[i] = pieceZ(pieces[i]!);
  for (let i = 0; i < cells.length; i++) z[np + i] = cells[i]!.z;
  // edges as a flat list per item (most cells overlap no piece)
  const head = new Int32Array(n).fill(-1), next: number[] = [], to: number[] = [], need = new Int32Array(n);
  const edge = (a: number, b: number) => {
    next.push(head[a]!);
    to.push(b);
    head[a] = to.length - 1;
    need[b]++;
  };
  for (let ci = 0; ci < cells.length; ci++) {
    const e = cells[ci]!;
    for (let pi = 0; pi < np; pi++) {
      const o = pairOrder(e.m, e.size, pieces[pi]!);
      if (o > 0) edge(pi, np + ci);
      else if (o < 0) edge(np + ci, pi);
    }
  }
  // a binary heap of the ready items by depth (index as the tie break, so the order does not depend on the heap)
  const heap: number[] = [];
  const less = (a: number, b: number) => z[a]! < z[b]! || (z[a] === z[b] && a < b);
  const push = (i: number) => {
    heap.push(i);
    for (let k = heap.length - 1; k > 0;) {
      const p = (k - 1) >> 1;
      if (!less(heap[k]!, heap[p]!)) break;
      [heap[k], heap[p]] = [heap[p]!, heap[k]!];
      k = p;
    }
  };
  const pop = (): number => {
    const top = heap[0]!, last = heap.pop()!;
    if (heap.length) {
      heap[0] = last;
      for (let k = 0; ;) {
        const l = 2 * k + 1, r = l + 1;
        let m = k;
        if (l < heap.length && less(heap[l]!, heap[m]!)) m = l;
        if (r < heap.length && less(heap[r]!, heap[m]!)) m = r;
        if (m === k) break;
        [heap[k], heap[m]] = [heap[m]!, heap[k]!];
        k = m;
      }
    }
    return top;
  };
  for (let i = 0; i < n; i++) if (need[i] === 0) push(i);
  const order = new Int32Array(n), done = new Uint8Array(n);
  // the items by depth, for the cycle breaks
  let byZ: Int32Array | null = null, scan = 0, breaks = 0;
  for (let k = 0; k < n; k++) {
    let pick = -1;
    while (heap.length) {
      const i = pop();
      if (!done[i]) { pick = i; break; }
    }
    if (pick < 0) {
      if (!byZ) byZ = Int32Array.from({ length: n }, (_, i) => i).sort((a, b) => (less(a, b) ? -1 : 1));
      while (done[byZ[scan]!]) scan++;
      pick = byZ[scan]!;
      breaks++;
    }
    done[pick] = 1;
    order[k] = pick;
    for (let e = head[pick]!; e >= 0; e = next[e]!) {
      const j = to[e]!;
      if (--need[j]! === 0 && !done[j]) push(j);
    }
  }
  return { order, breaks };
}
