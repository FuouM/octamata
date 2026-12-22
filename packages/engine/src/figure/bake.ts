// The baked design of a garment on a lathe: painted once into textures in the lathe's rest coordinates, so a frame of
// the GPU figure paints nothing. `col` holds the inks, `mask` the parts that the part shader shades (a free choice of
// the part: for example r the static halftone, g and b the view bands).
import * as THREE from 'three';
import type { Lathe } from '../puppet';
import { TAU } from '../util';

/** Surface coordinates (phi, y) of a lathe. */
export type UVs = readonly (readonly number[])[];

/** A rectangle in (phi, y). */
export const rectUV = (p0: number, p1: number, y0: number, y1: number): number[][] => [[p0, y0], [p1, y0], [p1, y1], [p0, y1]];

/** The turns to paint a shape at: itself, and a turn over where it comes near the back seam (phi = +-pi). */
export const offsets = (uv: UVs) => {
  let lo = Infinity, hi = -Infinity;
  for (const p of uv) {
    lo = Math.min(lo, p[0]!);
    hi = Math.max(hi, p[0]!);
  }
  return [0, ...(lo < -Math.PI + 0.4 ? [TAU] : []), ...(hi > Math.PI - 0.4 ? [-TAU] : [])];
};

/**
 * The design of a garment in its lathe's rest coordinates, painted once: canvas x = phi * a(y) (the ring's half width
 * at y, so a line keeps its width round the front), y down from `y0`. `col` holds the inks, `mask` the shade marks. A
 * shape near the back seam (phi = +-pi) is painted also a turn over, so what crosses the seam shows on both sides of
 * it. Line widths are units times the ink factor `G`.
 */
export class Bake {
  readonly col = document.createElement('canvas');
  readonly mask = document.createElement('canvas');
  readonly gc: CanvasRenderingContext2D;
  readonly gm: CanvasRenderingContext2D;
  readonly colTex: THREE.CanvasTexture;
  readonly maskTex: THREE.CanvasTexture;
  readonly res: number;
  readonly ax: number;
  private readonly at = new Float32Array(65);

  /** `rows`: the design of a cloth mesh of that many rows, spread from y0 to y1. Its ring widths then run on a line
   *  between the rows: a mesh cell maps the texture on a line between its rows, so a shape's edge (the edge of a half
   *  on the back seam) stays straight in the cell. With the lathe's own rings, a kink of the ring inside a cell put a
   *  sliver of the next turn's paint into it (a bowtie on the seam). */
  constructor(L: Lathe, readonly y0: number, readonly y1: number, res: number, readonly G: number, rows?: number) {
    let ax = 1;
    const ringA = (y: number) => {
      if (!rows) return L.ring(y).a;
      const f = Math.max(0, Math.min(rows - 1, ((y - y0) / (y1 - y0)) * (rows - 1))), j = Math.min(rows - 2, Math.floor(f));
      const a0 = L.ring(y0 + ((y1 - y0) * j) / (rows - 1)).a, a1 = L.ring(y0 + ((y1 - y0) * (j + 1)) / (rows - 1)).a;
      return a0 + (a1 - a0) * (f - j);
    };
    for (let i = 0; i <= 64; i++) {
      const a = ringA(y0 + ((y1 - y0) * i) / 64);
      this.at[i] = a;
      ax = Math.max(ax, a);
    }
    // near a pole (the crown, the neck) the ring shrinks to nothing: a line there would cover the whole ring, so the
    // map keeps at least half the widest ring (lines get thinner there, as they converge). A cloth mesh has no pole.
    if (!rows) for (let i = 0; i <= 64; i++) this.at[i] = Math.max(this.at[i]!, 0.5 * ax);
    this.ax = ax;
    this.res = Math.min(res, 4096 / (TAU * ax));
    for (const cv of [this.col, this.mask]) {
      cv.width = Math.ceil(TAU * ax * this.res);
      cv.height = Math.ceil((y1 - y0) * this.res);
    }
    this.gc = this.col.getContext('2d')!;
    this.gm = this.mask.getContext('2d')!;
    for (const g of [this.gc, this.gm]) {
      g.lineJoin = 'round';
      g.lineCap = 'round';
    }
    this.gm.fillStyle = '#000';
    this.gm.fillRect(0, 0, this.mask.width, this.mask.height);
    // no mipmaps: a mip mixes the inks (a spot ink with the black and white lines over it) into colours that a print
    // turns into a screen; the resolution follows the figure's size instead
    const tex = (cv: HTMLCanvasElement) => {
      const t = new THREE.CanvasTexture(cv);
      t.flipY = false;
      t.minFilter = THREE.LinearFilter;
      t.generateMipmaps = false;
      t.wrapS = t.wrapT = THREE.ClampToEdgeWrapping;
      return t;
    };
    this.colTex = tex(this.col);
    this.maskTex = tex(this.mask);
  }
  a(y: number) {
    const f = Math.min(1, Math.max(0, (y - this.y0) / (this.y1 - this.y0))) * 64, i = Math.min(63, Math.floor(f));
    return this.at[i]! + (this.at[i + 1]! - this.at[i]!) * (f - i);
  }
  /** The texture coordinates of a rest point. */
  u(phi: number, y: number) {
    return ((phi * this.a(y)) / (Math.PI * this.ax) + 1) / 2;
  }
  v(y: number) {
    return (y - this.y0) / (this.y1 - this.y0);
  }
  private trace(g: CanvasRenderingContext2D, uv: UVs, off: number, closed: boolean) {
    const r = this.res, cx = Math.PI * this.ax;
    const to = (phi: number, y: number, first: boolean) => {
      const X = ((phi + off) * this.a(y) + cx) * r, Y = (y - this.y0) * r;
      if (first) g.moveTo(X, Y);
      else g.lineTo(X, Y);
    };
    g.beginPath();
    const n = uv.length, last = closed ? n : n - 1;
    to(uv[0]![0]!, uv[0]![1]!, true);
    for (let i = 0; i < last; i++) {
      const p = uv[i]!, q = uv[(i + 1) % n]!;
      const k = Math.max(1, Math.ceil(Math.max(Math.abs(q[0]! - p[0]!) / 0.03, Math.abs(q[1]! - p[1]!) / 3)));
      for (let j = 1; j <= k; j++) to(p[0]! + ((q[0]! - p[0]!) * j) / k, p[1]! + ((q[1]! - p[1]!) * j) / k, false);
    }
    if (closed) g.closePath();
  }
  /** Fill a region with `col` (null: keep the inks) and set its mask (null: keep it). */
  fill(uv: UVs, col: string | null, mask: string | null) {
    for (const off of offsets(uv)) {
      if (col) {
        this.trace(this.gc, uv, off, true);
        this.gc.fillStyle = col;
        this.gc.fill();
      }
      if (mask) {
        this.trace(this.gm, uv, off, true);
        this.gm.fillStyle = mask;
        this.gm.fill();
      }
    }
  }
  /** A line `w` units wide (times G); it clears the mask under it (a line lies over the shades). */
  line(uv: UVs, w: number, col: string, dash?: readonly [number, number], closed = false) {
    const px = w * this.G * this.res;
    for (const [g, c] of [[this.gc, col], [this.gm, '#000']] as const) {
      g.setLineDash(dash ? [dash[0] * this.G * this.res, dash[1] * this.G * this.res] : []);
      g.lineWidth = px;
      g.strokeStyle = c;
      for (const off of offsets(uv)) {
        this.trace(g, uv, off, closed);
        g.stroke();
      }
      g.setLineDash([]);
    }
  }
  /** A front-view drawing at front-view (x0, y0) on lathe L, mapped round the surface there; `clear` (a front-view
   *  rect x0, y0, x1, y1) clears the mask under it. */
  art(L: Lathe, x0: number, y0: number, fn: (g: CanvasRenderingContext2D) => void, clear?: readonly [number, number, number, number]) {
    const r = L.ring(y0), phi0 = L.phiOf(x0, y0), a0 = this.a(y0), k = a0 / (r.a * Math.max(0.2, Math.cos(phi0)));
    const set = (g: CanvasRenderingContext2D) => g.setTransform(this.res * k, 0, 0, this.res, this.res * (phi0 * a0 - x0 * k + Math.PI * this.ax), -this.res * this.y0);
    this.gc.save();
    set(this.gc);
    fn(this.gc);
    this.gc.restore();
    if (clear) {
      this.gm.save();
      set(this.gm);
      this.gm.fillStyle = '#000';
      this.gm.fillRect(clear[0], clear[1], clear[2] - clear[0], clear[3] - clear[1]);
      this.gm.restore();
    }
  }
  done() {
    this.colTex.needsUpdate = true;
    this.maskTex.needsUpdate = true;
  }
}
