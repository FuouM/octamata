// The figure pass: a frame that shows the figures of the scenes alone, clean, on a transparent ground (`pve still
// --figures`). It tells whether a change of the picture is on a figure or on the scene around it.
//
// A figure renderer defines its kind once (`figureKind`) and calls `recordFigure` at the top of its draw, with the
// context it draws on and its arguments. In the normal mode (`all`) the call does nothing. In the mode `only` the
// scene runs as usual (its poses, places, sizes and motion are its own; its picture is not used), and each figure draw
// is recorded: the kind, the surface the kind gives for that context, the canvas transform and the arguments. The draw
// then goes on as usual, so every value that a scene reads after the draw is written as in a normal frame. After the
// scene, the engine draws the recorded figures again in their order on their surfaces (`renderFigures`): a run of
// calls on one surface is drawn between its `begin` and `end`, and the runs are composited over a transparent ground.
// The frame then has no post, no HUD and no film look.
import * as THREE from 'three';
import { clearRT, FSPass, H, makeRT, W } from '../gl';
import { markClip } from '../marks';

/**
 * A surface that a figure draws on, as the project gives it (a print sheet whose figures draw on the GPU). `begin`
 * clears it and gives its canvas (1920 x 1080 units). `end` writes it into `out` in linear colour with straight
 * alpha: alpha 0 where nothing was drawn. The rig board (`RigFigure.surface`) and the figure pass use it.
 */
export interface FigureSurface {
  begin(): CanvasRenderingContext2D;
  end(out: THREE.WebGLRenderTarget, t: number): void;
}

/** `all`: the normal frame. `only`: the figures alone (`renderFigures`). */
export type FigureMode = 'all' | 'only';

/** A kind of figure: how to draw a recorded call again, and the surface for the context a call drew on. */
export interface FigureKind<A extends unknown[]> {
  readonly name: string;
  /** Draw the figure on `c` (its transform is already the recorded one). It must call `recordFigure` itself. */
  draw(c: CanvasRenderingContext2D, ...args: A): void;
  /** The surface for a figure drawn on `c`. The same surface object for the same place, so the calls on it share one
   *  run. Throw when the kind cannot draw a figure of `c` again. */
  surface(c: CanvasRenderingContext2D): FigureSurface;
  /** Where the figure stands on `c` (its root, in the units of `c` before its transform), when the kind knows it. The
   *  pass reports it in frame px (`lastFigures`), so a figure drawn off the frame shows as such. */
  where?(...args: A): [number, number];
}

interface Call {
  kind: FigureKind<unknown[]>;
  surface: FigureSurface;
  m: DOMMatrix;
  args: unknown[];
}

/** A figure drawn in the last figure pass: its kind and where it stands in frame px (null when the kind has no
 *  `where`). */
export interface FigureCall { kind: string; at: [number, number] | null }

let mode: FigureMode = 'all';
let calls: Call[] = [];
let replaying = false;
let last: FigureCall[] = [];

/** Define a kind of figure (see `FigureKind`). */
export function figureKind<A extends unknown[]>(name: string, draw: (c: CanvasRenderingContext2D, ...args: A) => void, surface: (c: CanvasRenderingContext2D) => FigureSurface, where?: (...args: A) => [number, number]): FigureKind<A> {
  return where ? { name, draw, surface, where } : { name, draw, surface };
}

/** Set the figure mode of the page (the app sets it from `?figures=only`). */
export function setFigureMode(m: FigureMode) {
  mode = m;
  calls = [];
}

/** The figure mode of the page. */
export function figureMode(): FigureMode {
  return mode;
}

/**
 * Report a figure draw on `c` with its arguments. Call it at the top of the figure's draw function. It records only
 * in the mode `only`, outside the prerolls of a stateful scene, and not while `renderFigures` draws the calls again.
 */
export function recordFigure<A extends unknown[]>(kind: FigureKind<A>, c: CanvasRenderingContext2D, ...args: A) {
  if (mode !== 'only' || replaying || !markClip().on) return;
  calls.push({ kind: kind as unknown as FigureKind<unknown[]>, surface: kind.surface(c), m: c.getTransform(), args });
}

/** Engine: start the record of a frame. */
export function beginFigures() {
  calls = [];
}

let passes: { over: FSPass; encode: FSPass; run: THREE.WebGLRenderTarget; acc: THREE.WebGLRenderTarget } | null = null;

function passesOf() {
  if (passes) return passes;
  // a run's surface output (straight alpha) over the composite (premultiplied)
  const over = new FSPass(/* glsl */ `uniform sampler2D src; void main() { vec4 v = texture(src, vUv); fragColor = vec4(v.rgb * v.a, v.a); }`, { src: { value: null } }, { blending: THREE.CustomBlending, transparent: true });
  const m = over.mat;
  m.blendSrc = m.blendSrcAlpha = THREE.OneFactor;
  m.blendDst = m.blendDstAlpha = THREE.OneMinusSrcAlphaFactor;
  // the composite as sRGB bytes with straight alpha; a pixel whose alpha rounds to 0 is 0 in every channel
  const encode = new FSPass(/* glsl */ `uniform sampler2D src; void main() {
    vec4 v = texture(src, vUv);
    if (v.a < 0.5 / 255.0) { fragColor = vec4(0.0); return; }
    fragColor = vec4(toSRGB(clamp(v.rgb / v.a, 0.0, 1.0)), min(v.a, 1.0));
  }`, { src: { value: null } });
  passes = { over, encode, run: makeRT(W, H, { depthBuffer: false }), acc: makeRT(W, H, { depthBuffer: false }) };
  return passes;
}

/** The figures of the last figure pass, in draw order: none when the scenes drew no figure at that time. */
export function lastFigures(): readonly FigureCall[] {
  return last;
}

/**
 * Engine: draw the figures recorded since `beginFigures` again, in their order, each run of calls on one surface
 * between its `begin` and `end`, and write the composite into `out` (8-bit target): sRGB with straight alpha, 0 where
 * no figure shows.
 */
export function renderFigures(renderer: THREE.WebGLRenderer, t: number, out: THREE.WebGLRenderTarget) {
  const P = passesOf(), list = calls;
  calls = [];
  last = list.map(({ kind, m, args }) => {
    if (!kind.where) return { kind: kind.name, at: null };
    const [x, y] = kind.where(...args), q = m.transformPoint({ x, y });
    return { kind: kind.name, at: [q.x, q.y] };
  });
  clearRT(renderer, P.acc, [0, 0, 0], 0);
  replaying = true;
  try {
    for (let i = 0; i < list.length;) {
      const s = list[i]!.surface, c = s.begin();
      for (; i < list.length && list[i]!.surface === s; i++) {
        const k = list[i]!;
        c.save();
        c.setTransform(k.m);
        k.kind.draw(c, ...k.args);
        c.restore();
      }
      s.end(P.run, t);
      P.over.u.src!.value = P.run.texture;
      P.over.render(renderer, P.acc);
    }
  } finally {
    replaying = false;
  }
  P.encode.u.src!.value = P.acc.texture;
  P.encode.render(renderer, out);
}
