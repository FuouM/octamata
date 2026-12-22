// The style of a figure: the inks, the greys, the line widths and the halftone that its painters use, on Canvas2D and
// on the GPU. A project makes one style from its own palette (`new FigureStyle`) and passes it to the painters through
// the ink context (`figure/ink`). No painter takes a colour from a module of its own.
//
// Canvas2D side: CSS colours (`ink`, `paper`, `accent`), the grey function `tone`, the line widths `lw` (outline) and
// `lt` (inner details), the stitch dash, and the halftone pattern `dots` on a fixed device grid.
// GPU side: the same inks as sheet bytes (0..1, the values the canvas holds), the GLSL of the halftone (`glsl.dots`)
// and the output calibration of cel-shaded 3D pieces (`glsl.sheetOut`).
import { smooth } from '../util';

export type RGB = [number, number, number];

/** The halftone of a style: two dots in each cell of a device px grid, over a light shade. */
export interface Halftone {
  /** The grid step (device px): one dot at a quarter of the cell, one at three quarters. */
  cell: number;
  /** The dot radius (device px). */
  r: number;
  /** How much the light shade darkens the colour under it when the dots are gone (0..1). */
  shade: number;
  /** The level of detail: under `from` sheet px a unit the dots are gone (a flat shade), at `from + span` they are
   *  full. The step is in 8 levels, so a figure that grows or shrinks does not pop. */
  from: number;
  span: number;
}

/** The input of `figureStyle`. */
export interface StyleSpec {
  /** CSS colours: the line ink, the bare paper, the spot ink of the accents. */
  ink: string;
  paper: string;
  accent: string;
  /** A grey as a CSS colour: v is how much paper shows (0 solid ink .. 1 bare paper). */
  tone: (v: number) => string;
  /** The line widths (figure units, times the ink factor of the ink context): the outline, the inner details. */
  lw: number;
  lt: number;
  /** The dash (on, off) and the width of a stitch line (figure units, times the ink factor). */
  stitch: { dash: readonly [number, number]; w: number };
  halftone: Halftone;
  /** The output calibration of the GPU pieces: their linear ink becomes 0 and their lit paper 1 (`glsl.sheetOut`). */
  sheet: { ink: number; paper: number };
}

/** A GLSL float literal: an integer gets a `.0`. */
const glf = (x: number) => (Number.isInteger(x) ? x.toFixed(1) : String(x));

/** A CSS colour (`#rrggbb` or `rgb(r, g, b)`) as bytes 0..1. */
export function cssBytes(s: string): RGB {
  const m = /rgb\((\d+),\s*(\d+),\s*(\d+)\)/.exec(s);
  if (m) return [+m[1]! / 255, +m[2]! / 255, +m[3]! / 255];
  const h = s.replace('#', '');
  if (!/^[0-9a-fA-F]{6}$/.test(h)) throw new Error(`figure style: not a #rrggbb or rgb() colour: ${s}`);
  return [parseInt(h.slice(0, 2), 16) / 255, parseInt(h.slice(2, 4), 16) / 255, parseInt(h.slice(4, 6), 16) / 255];
}

/** A style for the figure painters. */
export class FigureStyle {
  readonly ink: string;
  readonly paper: string;
  readonly accent: string;
  readonly tone: (v: number) => string;
  readonly lw: number;
  readonly lt: number;
  readonly stitch: { readonly dash: readonly [number, number]; readonly w: number };
  readonly halftone: Readonly<Halftone>;
  /** The inks as sheet bytes (0..1): what the canvas holds, and what a GPU figure layer writes. */
  readonly bytes: { readonly ink: RGB; readonly paper: RGB; readonly accent: RGB };
  /** GLSL blocks. `dots`: `bool dotAt(vec2 px)` and `vec3 shade(vec3 c, float lv)` (lv 0..1, as `dotLevel / 8`).
   *  `sheetOut`: a `main` that calls `pieceMain` and turns its linear output into sheet bytes (see `sheetMat`). */
  readonly glsl: { readonly dots: string; readonly sheetOut: string };
  /** The halftone tiles of this style by level (0..8), made on first use. */
  private readonly tiles: (HTMLCanvasElement | undefined)[] = [];
  /** The tile of `hardDots`, made on first use. */
  private hardTile: HTMLCanvasElement | null = null;

  constructor(s: StyleSpec) {
    this.ink = s.ink;
    this.paper = s.paper;
    this.accent = s.accent;
    this.tone = s.tone;
    this.lw = s.lw;
    this.lt = s.lt;
    this.stitch = s.stitch;
    this.halftone = s.halftone;
    this.bytes = { ink: cssBytes(s.ink), paper: cssBytes(s.paper), accent: cssBytes(s.accent) };
    const h = s.halftone, q = h.cell / 4, q3 = (3 * h.cell) / 4;
    this.glsl = {
      dots: /* glsl */ `
bool dotAt(vec2 px) {
  vec2 q = mod(px, ${glf(h.cell)});
  return length(q - vec2(${glf(q)})) < ${glf(h.r)} || length(q - vec2(${glf(q3)})) < ${glf(h.r)};
}
vec3 shade(vec3 c, float lv) {
  c *= 1.0 - ${glf(h.shade)} * (1.0 - lv);
  if (dotAt(gl_FragCoord.xy)) c *= 1.0 - lv;
  return c;
}`,
      sheetOut: /* glsl */ `
#ifdef PIECE_TINT
uniform vec3 uTint;
#endif
void main() {
  pieceMain();
  vec3 l = clamp((gl_FragColor.rgb - ${glf(s.sheet.ink)}) / (${glf(s.sheet.paper)} - ${glf(s.sheet.ink)}), 0.0, 1.0);
  gl_FragColor = vec4(mix(l * 12.92, 1.055 * pow(l, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, l)), 1.0);
#ifdef PIECE_TINT
  gl_FragColor.rgb = uTint * dot(gl_FragColor.rgb, vec3(0.3, 0.59, 0.11));
#endif
}`,
    };
  }

  /** A grey of `tone(v)` as sheet bytes (v quantised to a byte, as the canvas holds it). */
  grey(v: number): RGB {
    const k = Math.round(255 * v) / 255;
    return [k, k, k];
  }

  /** The halftone level (0..8) at `px` sheet px a unit: 0 a flat shade, 8 the full dots. */
  dotLevel(px: number): number {
    return Math.round(smooth((px - this.halftone.from) / this.halftone.span) * 8);
  }

  /**
   * The halftone as a pattern of `c`: ink dots on a fixed device grid over a light shade (a screen tone over a spot
   * colour: a print turns grey into a halftone only where no spot ink is, so shade on a spot ink needs real dots).
   * `px` is the sheet px per unit of the figure (`dotLevel`): on a small figure the dots give way to the flat shade.
   */
  dots(c: CanvasRenderingContext2D, px: number): CanvasPattern {
    const lv = this.dotLevel(px);
    let tile = this.tiles[lv];
    if (!tile) {
      const h = this.halftone, [r, g, b] = this.bytes.ink.map((v) => Math.round(255 * v));
      tile = this.tiles[lv] = document.createElement('canvas');
      tile.width = tile.height = h.cell;
      const d = tile.getContext('2d')!;
      d.fillStyle = `rgba(${r},${g},${b},${(h.shade * (1 - lv / 8)).toFixed(3)})`;
      d.fillRect(0, 0, h.cell, h.cell);
      d.globalAlpha = lv / 8;
      d.fillStyle = this.ink;
      d.beginPath();
      d.arc(h.cell / 4, h.cell / 4, h.r, 0, Math.PI * 2);
      d.arc((3 * h.cell) / 4, (3 * h.cell) / 4, h.r, 0, Math.PI * 2);
      d.fill();
    }
    const pat = c.createPattern(tile, 'repeat')!;
    pat.setTransform(c.getTransform().inverse());
    return pat;
  }

  /**
   * The dots of the GPU pieces (`glsl.dots`: `dotAt`) as a pattern of `c`: ink on each whole device px whose centre is
   * nearer to a dot centre than the dot radius, with no anti-aliasing and no shade under it. A Canvas2D drawing that
   * takes the place of a GPU piece paints its dots with this pattern.
   */
  hardDots(c: CanvasRenderingContext2D): CanvasPattern {
    let tile = this.hardTile;
    if (!tile) {
      const h = this.halftone, n = h.cell;
      if (!Number.isInteger(n)) throw new Error(`FigureStyle.hardDots: the halftone cell (${n}) is not a whole number of device px`);
      tile = this.hardTile = document.createElement('canvas');
      tile.width = tile.height = n;
      const d = tile.getContext('2d')!;
      d.fillStyle = this.ink;
      for (let y = 0; y < n; y++) {
        for (let x = 0; x < n; x++) {
          const near = (q: number) => Math.hypot(x + 0.5 - q, y + 0.5 - q) < h.r;
          if (near(n / 4) || near((3 * n) / 4)) d.fillRect(x, y, 1, 1);
        }
      }
    }
    const pat = c.createPattern(tile, 'repeat')!;
    pat.setTransform(c.getTransform().inverse());
    return pat;
  }
}
