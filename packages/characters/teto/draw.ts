// The draw of Teto on a host (`TetoHost`: a Canvas2D sheet with GPU figure layers between its cuts, as the print of
// igaku). Two parts:
//   HostGL      the GPU route of any character (`Character` of `@pve/engine/figure/character`): one painter
//               (`CharacterGL`) for each host, its instances held while a key stays (`hold`), spares made ahead for a
//               crowd (`reserve`), the draw layers of held figures solved ahead (`prebuild`), the crispness of the
//               figures (`printed`). A figure that the GPU cannot draw is not drawn: the page logs an error once for
//               each place that draws it (so a render or a gate fails on it).
//   TetoDrawer  Teto on that route: the figure kind `teto` of the figure pass, the Canvas2D Teto (`draw2d`, only
//               for boards) and the draw record (`TetoDrawn`: her drills as the last solve left them).
// The depth buffer decides what is in front; the materials' ranks and the surfaces' keys fix the order at an equal
// depth. Colours are the host's bytes (premultiplied sRGB).
import type * as THREE from 'three';
import type { FigureMotion, FigurePose, Layers } from '@pve/engine/figure/body';
import { CharacterGL, type Character, type CharacterGLOpts, type CharacterSolve, type SolveOpts } from '@pve/engine/figure/character';
import type { DrillState } from '@pve/engine/figure/drill';
import type { HairPartState } from '@pve/engine/figure/hair';
import type { HandArm } from '@pve/engine/figure/hand';
import type { GpuFigures } from '@pve/engine/figure/layer';
import { figureKind, recordFigure, type FigureKind, type FigureSurface } from '@pve/engine/figure/show';
import { COARSE_BELOW, type LagKey, type TetoCharacter, type TetoPose } from './character';

/**
 * What the GPU route needs from the place a figure is drawn on: its renderer, whether the drawing now takes GPU
 * figures (`gpu`), a cut of its sheet under GPU figures (`cut`: the figures that `figures` adds now go between what
 * the sheet holds and what it draws next; `crisp` 0..1: how much they print without the ink-edge wander; returns the
 * cut index for `GpuFigures.render`, or -1 when a clip that a GPU figure cannot follow is active), and the sheet as a
 * figure surface (`surface`) for the figure pass.
 */
export interface TetoHost {
  readonly renderer: THREE.WebGLRenderer;
  readonly gpu: boolean;
  cut(figures: GpuFigures, crisp: number): number;
  surface(gpu: boolean): FigureSurface;
}

/** The host of a context (none for a canvas that is not a host's). */
export type HostOf = (c: CanvasRenderingContext2D) => TetoHost | undefined;

/** The solve of a figure for the route: its pose, its motion and the solve options of the draw. */
type SolveOf<P extends FigurePose, A extends object, K extends string> = (p: P, motion: FigureMotion<P> | undefined, o: SolveOpts) => CharacterSolve<P, A, K>;

/** The GPU route of character `ch` on the hosts of `hostOf` (see the header). `refusal` gives the error text of a
 *  figure that the GPU cannot draw, from the reason. */
export class HostGL<P extends FigurePose, A extends object, K extends string> {
  private readonly pages = new WeakMap<TetoHost, CharacterGL<P, A, K>>();
  /** The held figures being drawn now (`hold`): their key, and how many were drawn under it so far. */
  private holding: { key: string; n: number } | null = null;
  /** Steadied draw layers solved ahead (`prebuild`), by held key and the figure's index under it. */
  private readonly prebuilt = new Map<string, Layers>();
  private prebuilding: { key: string; n: number } | null = null;
  /** Crispness of GPU figures drawn now (`1` = full crisp, `<1` = partial sheet print/boil, `printed`). */
  private crispness = 1;
  /** The refusals logged so far (reason and place). */
  private readonly told = new Set<string>();

  constructor(readonly ch: Character<P, A, K>, readonly hostOf: HostOf, private readonly o: CharacterGLOpts, private readonly refusal: (why: string) => string) {}

  private pageOf(host: TetoHost) {
    let gl = this.pages.get(host);
    if (!gl) this.pages.set(host, (gl = new CharacterGL(this.ch, host.renderer, this.o)));
    return gl;
  }

  /** Build `n` held figures on `host`'s page ahead (`CharacterGL.reserve`): call it at load for a crowd. */
  reserve(host: TetoHost, n: number) {
    this.pageOf(host).reserve(n);
  }

  /** Make the programs of every mesh of the figures on `host`'s page at its next composite (`CharacterGL.warm`). */
  warm(host: TetoHost) {
    this.pageOf(host).warm();
  }

  /**
   * Draw the GPU figures of `fn` as held figures under `key` (a key that names everything they show: a figure on twos
   * names its slot, what it acts and its held time): while the key stays, a later frame places the figures it built
   * again instead of building them. `fn` must draw the same figures for the same key.
   */
  hold(key: string, fn: () => void) {
    const prev = this.holding, h = { key, n: 0 };
    this.holding = h;
    try {
      fn();
    } finally {
      this.holding = prev;
    }
  }

  /**
   * Solve ahead the steadied draw layers of the figures that `fn` draws under held key `key` (`hold`), so their build
   * on a later frame skips the 4 rig solves of the steady. `fn` draws as it would on the sheet, but no figure is
   * drawn: each draw only solves its layers.
   */
  prebuild(key: string, fn: () => void) {
    if (this.prebuilt.has(`${key}#0`)) return;
    this.prebuilding = { key, n: 0 };
    try {
      fn();
    } finally {
      this.prebuilding = null;
    }
  }

  /** Draw the GPU figures of `fn` with partial sheet print/boil (`crisp` in 0..1, default 0.65 so small faces stay
   *  readable while still boiling and printing with the page). */
  printed(fn: () => void, crisp = 0.65) {
    const prev = this.crispness;
    this.crispness = crisp;
    try {
      fn();
    } finally {
      this.crispness = prev;
    }
  }

  /** Log the refusal `why` once for each place that draws the figure. Always true: the figure is not drawn. */
  private refuse(why: string) {
    const at = new Error().stack?.split('\n').slice(3, 6).map((l) => l.trim()).join(' <- ') ?? '';
    if (!this.told.has(why + at)) {
      this.told.add(why + at);
      console.error(`${this.refusal(why)} At ${at}`);
    }
    return true;
  }

  /**
   * Draw a figure, feet centre at (x, y), `scale` px per unit, into the figure layers of the host of `c` (or, under
   * `prebuild`, solve its steadied draw layers only). `solve` solves it when the draw builds. Returns true when the
   * figure is done (drawn, held, or refused and logged).
   */
  draw(c: CanvasRenderingContext2D, x: number, y: number, scale: number, p: P, motion: FigureMotion<P> | undefined, solve: SolveOf<P, A, K>): boolean {
    const pre = this.prebuilding;
    if (pre) {
      if (motion) this.prebuilt.set(`${pre.key}#${pre.n}`, this.ch.body.steadyOf(p, motion.t, (u) => motion.at(u).pose));
      pre.n++;
      return true;
    }
    const host = this.hostOf(c);
    if (!host) return this.refuse('not on a print sheet');
    if (!host.gpu) return this.refuse('the plate takes no GPU figures');
    const holding = this.holding;
    const gl = this.pageOf(host);
    const layer = host.cut(gl, this.crispness);
    if (layer < 0) return this.refuse('inside a clip that is not a box');
    const layers = holding ? this.prebuilt.get(`${holding.key}#${holding.n}`) : undefined;
    const key = holding ? `${holding.key}#${holding.n++}|${x}|${y}|${scale}` : undefined;
    gl.draw(c.getTransform(), x, y, scale, (coarse) => solve(p, motion, { coarse, ...(layers ? { layers } : {}) }), layer, key);
    return true;
  }
}

/** One drill of a solve (her right one, then her left): root and tip in figure units (feet at 0, y down), with the
 *  swing of the springs (`DrillState.root`, `tip`), and the whole state (a drill drawn from its card). */
export interface DrillTrack {
  root: [number, number];
  tip: [number, number];
  state: DrillState;
}

/** The draw record of a `TetoDrawer`: what the last solve of a figure left. A held GPU figure does not solve, so the
 *  record keeps the values of the solve before. */
export interface TetoDrawn {
  /** The drills of the last solve, written in place (`TetoDrawer.solve`). */
  readonly drills: DrillTrack[];
}

/**
 * Teto of character `ch` on the hosts of `hostOf`: on the GPU (`gl`, with the order and the coarse grid of her approved
 * pictures: `orderFrom` 0, `coarse` `COARSE_BELOW`), or on Canvas2D (`draw2d`). `drawn` is the draw record that her
 * solves write (the caller can add its own fields, which her parts write).
 */
export class TetoDrawer<P extends TetoPose, D extends TetoDrawn = TetoDrawn> {
  readonly gl: HostGL<P, HandArm, LagKey>;
  /** The index of her hair part (`TetoDrawn.drills`). */
  private readonly hair: number;
  /** Teto for the figure pass (`@pve/engine/figure/show`): a call is drawn again on the host sheet it was drawn on,
   *  with the host's GPU setting of that moment. */
  private readonly kind: FigureKind<[number, number, number, P, FigureMotion<P> | undefined]>;
  /** Whether `draw2d` draws now: `draw` then skips the GPU route. */
  private canvasDraw = false;

  constructor(readonly ch: TetoCharacter<P>, hostOf: HostOf, readonly drawn: D) {
    this.gl = new HostGL(ch, hostOf, { coarse: COARSE_BELOW, orderFrom: 0 }, (why) => `drawTeto: the GPU cannot draw this Teto (${why}); the Canvas2D Teto is off.`);
    this.hair = ch.parts.findIndex((x) => x.name === 'hair');
    this.kind = figureKind<[number, number, number, P, FigureMotion<P> | undefined]>(
      'teto',
      (c, x, y, scale, p, motion) => this.draw(c, x, y, scale, p, motion),
      (c) => {
        const host = hostOf(c);
        if (!host) throw new Error('drawTeto: the figure pass draws Teto again on her print sheet, and this canvas is not one');
        return host.surface(host.gpu);
      },
      (x, y) => [x, y],
    );
  }

  /** Solve her pose (`ch.solve`; `o`: a small figure, its draw layers solved before) and write her drills into the
   *  draw record (`drawn.drills`). */
  solve(p: P, motion?: FigureMotion<P>, o: SolveOpts = {}) {
    const S = this.ch.solve(p, 0, motion, o), hs = (S.states[this.hair] as HairPartState | null)?.hair, d = this.drawn.drills;
    d.length = 0;
    if (hs) for (const dr of hs.drills) d.push({ root: dr.root, tip: dr.tip, state: dr });
    return S;
  }

  /**
   * Draw Teto, feet centre at (x, y) in sheet px, `scale` px per unit (the figure is about 1000 units tall). With
   * `motion`, the drills, ahoge, skirt, tail and straps follow her recent motion (springs). The GPU route draws her;
   * the Canvas2D Teto draws her only under `draw2d`.
   */
  draw(c: CanvasRenderingContext2D, x: number, y: number, scale: number, p: P, motion?: FigureMotion<P>) {
    // the figure pass records the call, then the draw goes on: the draw record is written as usual
    recordFigure(this.kind, c, x, y, scale, p, motion);
    if (!this.canvasDraw && this.gl.draw(c, x, y, scale, p, motion, (q, m, o) => this.solve(q, m, o))) return;
    this.ch.paint2d(c, x, y, scale, this.solve(p, motion));
  }

  /** The Canvas2D Teto: `draw` without the GPU route, for the `2d` renderer of a rig board. A video does not draw
   *  it. */
  draw2d(c: CanvasRenderingContext2D, x: number, y: number, scale: number, p: P, motion?: FigureMotion<P>) {
    this.canvasDraw = true;
    try {
      this.draw(c, x, y, scale, p, motion);
    } finally {
      this.canvasDraw = false;
    }
  }
}
