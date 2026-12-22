// rig: the board and the checks of a 2D figure rig for `pve rig`. A project module describes its figure in a
// `RigFigure` (named poses, number settings, a draw function and a probe that names the joints) and exports
// `rigBoard(make)` as its default scene. The CLI then:
//   show / sweep  renders tiles (second k of the board clip is tile k): the figure alone on paper, optionally with
//                 its bones, joints, body volumes and the ground drawn over it, or zoomed on some joints (`focus`),
//                 in one of the figure's renderers (`renderers`), optionally in debug colours (`rigDebugDraw`: each
//                 piece that the figure wraps in `rigPart` takes the colour of its side, layer or part)
//   matrix        the same tiles for poses x renderers x turns, each with its faults at its time ringed (`cells`)
//   regress       the tiles of the figure's regression frames (`regress`), compared by the CLI with approved PNGs
//   film          draws the figures the scenes drew (`rigCapture`) frame by frame, at their place and size on the
//                 picture, with onion bones of the frames before and their faults ringed
//   check         samples a pose over time (or the figure as the scenes of the video draw it: `rigCapture`) and lists
//                 the faults it finds: an over-stretched limb, a bone that changed length, a hand inside the body, a
//                 sole under or over the ground, a joint that jumps, a planted sole that slides, a part that flips
//                 its draw layer for a frame or two
//   cost          times the draw (JS and raster) and the parts that the figure wraps in `rigPart`
//   numbers       the joints and layers of one pose (for diff)
// The board writes its API to `globalThis[RIG_GLOBAL]`; the CLI calls it through the page.
import * as THREE from 'three';
import { COPY_FRAG, FSPass, Layer2D, makeRT } from './gl';
import { markClip } from './marks';
import { NO_FILM_POST } from './post';
import type { FigureSurface } from './figure/show';
import { segDist } from './puppet';
import { Scene, type Frame, type PostOverrides, type SceneClass, type SceneCtx } from './scene';

export type RigV3 = readonly [number, number, number];

/** What a figure reports about one pose, in figure units: origin between the feet on the ground, x right, y down,
 *  z toward the camera. */
export interface RigProbe {
  /** Named joints. */
  joints: Record<string, RigV3>;
  /** Two-bone limbs: the names of their joints, the bone lengths, and the target when IK pulled the end. */
  limbs?: { name: string; root: string; mid: string; end: string; l1: number; l2: number; target?: RigV3 }[];
  /** Volumes of the body (capsules from a to b, radius r). */
  bodies?: { name: string; a: RigV3; b: RigV3; r: number }[];
  /** End joints (hands, feet) that must stay out of the bodies, each with the bodies it may touch. */
  ends?: { joint: string; allow?: string[] }[];
  /** Joints that touch the ground (y = 0) when the figure stands: the soles. */
  soles?: string[];
  /** The height of the ground under a sole that stands on a step (figure y; none: 0). The checks measure the sole from
   *  there. */
  steps?: Record<string, number>;
  /** The joint whose place on the ground a planted sole keeps (by sole; default the sole itself): the ankle joint over
   *  a sole that rolls onto its heel or its toes. The slide check measures it while the sole is on the ground. */
  anchors?: Record<string, string>;
  /** The ground under a figure that walks in place: where the ground point that lay under the origin when it started
   *  walking is now (figure units, y 0). The slide check measures the soles against it. None: the ground holds still. */
  ground?: RigV3;
  /** The draw layer of each part that changes layer (an arm behind or in front of the body). */
  layers?: Record<string, number>;
  /** Cloth: a grid of points (`rows` of `cols`, row-major, top row first; `closed`: the last column meets the first)
   *  and the bodies it must stay out of (`hits`, names of `bodies`). */
  cloth?: { name: string; rows: number; cols: number; closed: boolean; pts: RigV3[]; hits: string[] }[];
  /** Capsules of things that are not the body (the legs of a spider mount, a prop in a hand), each with the cloth grids
   *  it must stay out of (`through`, names of `cloth`): a leg that goes through a skirt. */
  props?: { name: string; a: RigV3; b: RigV3; r: number; through: string[] }[];
  /** Pairs of parts of `layers` where the first must draw in front of the second (hair in front of the ears). */
  inFront?: [string, string][];
}

/** A setting of a figure: a number in a range, or one of named choices. */
export type RigParam = { min: number; max: number; doc: string } | { choices: readonly string[]; doc: string };

/** The value of a setting. */
export type RigValue = number | string;

export interface RigFigure<P = unknown> {
  /** Height of the figure in units (the board fits it to the frame). */
  height: number;
  /** Named poses: a pose at time t (s). A held pose ignores t; an act loops. */
  poses: Record<string, (t: number) => P>;
  /** The settings that `--set key=v` may change: a number range or the named choices, and what they do. */
  params: Record<string, RigParam>;
  /** `p` with setting `key` at `v`. */
  set(p: P, key: string, v: RigValue): P;
  /** Draw the figure with its feet at (x, y), `scale` px per unit. `at(u)` is the pose at time u (for springs). */
  draw(c: CanvasRenderingContext2D, x: number, y: number, scale: number, p: P, t: number, at: (u: number) => P): void;
  /** The joints, limbs, bodies and layers of a pose at time t. `at(u)` is the pose at time u, when known: a figure that
   *  steadies its draw layers over time reads it, as its draw does. */
  probe(p: P, t?: number, at?: (u: number) => P): RigProbe;
  /** The surface the board draws on, when the figure needs the project's own (a print sheet whose figures draw on
   *  the GPU): see `FigureSurface` (the figure pass of `figure/show` uses the same contract). The board paints the
   *  canvas with paper first. Default: a plain 2D layer. `pve rig cost` times the draw on it, with its `end`. */
  surface?: FigureSurface;
  /** The renderers that the figure offers (`pve rig --renderer`, `pve rig matrix --renderers`), each with the draw
   *  and the surface where they differ from `draw` and `surface`. The first one is the default. None: one renderer. */
  renderers?: readonly RigRenderer<P>[];
  /** The regression frames of `pve rig regress`: frames known to be hard, compared with approved PNGs. */
  regress?: readonly RigRegress[];
  /**
   * Objects of numbers that the project's scenes read (an exported constant table such as `SPIDER`), by name. `--set
   * NAME.key=v` and `pve rig sweep <pose> NAME.key=a..b` write the number into the object for the draw of that tile, so
   * a scene constant is tried from the CLI. Each tile starts from the values the objects had at init.
   */
  tunables?: Record<string, Record<string, number>>;
}

/** A named renderer of a figure (see `RigFigure.renderers`). */
export interface RigRenderer<P = unknown> {
  name: string;
  draw?: RigFigure<P>['draw'];
  surface?: FigureSurface;
}

/** A regression frame: its name (the PNG file name), a named pose at time t, the turn (`yaw` setting), the
 *  renderer (default the first), other settings, and the debug colours. */
export interface RigRegress {
  name: string;
  pose: string;
  t: number;
  yaw?: number;
  renderer?: string;
  set?: [string, RigValue][];
  debug?: RigDebug;
}

/** The debug colours of `pve rig --debug`: each draw piece tinted by its side, its draw layer or its part. */
export type RigDebug = 'side' | 'layer' | 'part';

/** The tag of a draw piece for the debug colours (`PartTag` of `figure/part`): a piece without a side or a layer is
 *  in the middle (side 0) or on layer 1. */
export interface RigTag {
  part: string;
  side?: number;
  layer?: number;
}

export type RigIssueKind = 'reach' | 'length' | 'inside' | 'sunk' | 'float' | 'jump' | 'slide' | 'flicker' | 'cloth' | 'prop' | 'order';

/** One fault: its kind, the time, the part, the measured value and the limit it broke. */
export interface RigIssue { kind: RigIssueKind; t: number; where: string; value: number; limit: number; note: string }

/** A tile of the board: a named pose at time t, settings, and whether to draw the bones over it. `focus` names joints:
 *  the tile then fills the frame with the box around them (padded by `pad` units, default 120), for a close look at a
 *  face or a hand. `film: i` draws tile i of the last `film()` call instead (the pose is not read). */
export interface RigTile {
  pose: string; t: number; set?: [string, RigValue][]; overlay?: boolean; focus?: string[]; pad?: number; film?: number;
  /** The renderer (`RigFigure.renderers`; default the first), the debug colours, and whether to ring the faults of
   *  the pose at t (`RigApi.cells`) and write them on the tile. */
  renderer?: string; debug?: RigDebug; faults?: boolean;
}

/** A pose to sample: a named pose with settings. */
export interface RigSpec { pose: string; t: number; set?: [string, RigValue][] }

/** The limits of the checks (figure units, unless noted). */
export interface RigLimits {
  /** Fraction of l1 + l2 a target may lie beyond the reach before it counts (default 0.02). */
  reach: number;
  /** Fraction a bone may change its length (default 0.02). */
  length: number;
  /** Depth an end joint may sink into a body (default 6). */
  inside: number;
  /** Sole under the ground (default 4) and over it while it should stand (only with `planted`). */
  sunk: number;
  /** A step of a joint counts as a jump when it is over `jumpK` times the median step of its neighbours and over
   *  `jumpMin` units (defaults 4 and 12). */
  jumpK: number;
  jumpMin: number;
  /** A sole within `ground` of y = 0 in two samples in a row is planted; it slides when it moves more than `slide`
   *  across (defaults 3 and 4). */
  ground: number;
  slide: number;
  /** A layer that changes and changes back within this many samples flickers (default 2). */
  flicker: number;
  /** Depth the cloth may cut into a body it must stay out of (default 3). */
  cloth: number;
  /** Depth a prop capsule may cut through a cloth grid it must stay out of (default 2). */
  prop: number;
  /** A step where this part of the joints or more jump (in two limbs or more) switches the whole pose: the motion
   *  checks skip its jumps and slides (default 1/3). */
  switch: number;
}

export const RIG_LIMITS: RigLimits = { reach: 0.02, length: 0.02, inside: 6, sunk: 4, jumpK: 4, jumpMin: 12, ground: 3, slide: 4, flicker: 2, cloth: 3, prop: 2, switch: 1 / 3 };

/** A step where the whole figure changes at once, at the time of the sample after it. `why` is `cut` (the shot cuts:
 *  the figure changes its place or size on the picture) or `pose` (the pose switches: most joints jump together). */
export interface RigSwitch { t: number; why: 'cut' | 'pose'; note: string }

/** The shot cuts between two captures of a figure: its size changes by a quarter or its feet move half its height. */
const shotCut = (a: { x: number; y: number; scale: number }, b: { x: number; y: number; scale: number }, height: number) =>
  Math.abs(Math.log(b.scale / a.scale)) > 0.22 || Math.hypot(b.x - a.x, b.y - a.y) > 0.5 * height * b.scale;

/** The global the board writes its API to (packages/cli/src/main.ts, `rig`). */
export const RIG_GLOBAL = '__pveRig';
/** The global where `rigCapture` collects the figures that the scenes draw, while the CLI records. */
export const RIG_CAPTURE = '__pveRigCapture';

/** One figure as a scene drew it: clip, the time of its pose, the frame time and its order in that frame, its place
 *  (feet, frame px), scale (frame px per unit) and pose. `ground`: how far the scene's ground has gone right in the
 *  frame (px; a ground that scrolls left under a figure that runs in place: minus the scroll). */
export interface RigCaptured { clip: string; t: number; frame: number; n: number; x: number; y: number; scale: number; pose: unknown; at?: (u: number) => unknown; ground?: number }

/**
 * Report a figure that a scene draws on `c` with its feet at (x, y), `scale` px per unit, at song time t (call it
 * where the project draws the figure). `at(u)` is its pose at time u, if the draw reads it. `ground` is how far the
 * scene's ground has gone right on `c` (px; minus the scroll of a ground that scrolls left under her), if it moves:
 * the slide check then measures the soles against it. It costs nothing unless the CLI records (`pve rig check
 * --range`): then it keeps the pose, the clip and the place in frame px for the checks. A figure drawn in a sprite
 * that is stamped later reports the sprite's place, not the frame's.
 */
export function rigCapture(c: CanvasRenderingContext2D, t: number, x: number, y: number, scale: number, pose: unknown, at?: (u: number) => unknown, ground?: number) {
  const list = Reflect.get(globalThis, RIG_CAPTURE) as RigCaptured[] | undefined;
  if (!list) return;
  const { clip, on } = markClip();
  if (!on) return;
  const m = c.getTransform(), k = Math.sqrt(Math.abs(m.a * m.d - m.b * m.c));
  // `frame` and `n` (the frame time and the figure's order in it) are set by the recorder after the frame
  list.push({ clip, t, frame: NaN, n: -1, x: m.a * x + m.c * y + m.e, y: m.b * x + m.d * y + m.f, scale: scale * k, pose, ...(at ? { at } : {}), ...(ground === undefined ? {} : { ground: m.a * ground }) });
}

let partTimes: Map<string, number> | null = null;

/** The debug colours of the board draw now: the canvas, the mode, the parts open now (innermost last), the picture
 *  so far (`acc`: none before the first part edge), an empty picture, and the colours used (for the legend). */
let debug: { c: CanvasRenderingContext2D; mode: RigDebug; open: RigTag[]; acc: ImageData | null; empty: ImageData; used: Map<string, string> } | null = null;

const SIDE_COLOR: Record<string, [number, number, number]> = { '-1': [0.16, 0.42, 0.85], '0': [0.2, 0.62, 0.3], '1': [0.88, 0.3, 0.2] };
const LAYER_COLOR: [number, number, number][] = [[0.5, 0.32, 0.78], [0.1, 0.6, 0.62], [0.95, 0.6, 0.15], [0.9, 0.35, 0.6]];
const PART_COLOR: [number, number, number][] = [
  [0.9, 0.3, 0.2], [0.16, 0.42, 0.85], [0.2, 0.62, 0.3], [0.95, 0.6, 0.15], [0.55, 0.32, 0.78], [0.1, 0.65, 0.7], [0.9, 0.35, 0.6], [0.6, 0.5, 0.2],
];
const hashOf = (s: string) => {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193);
  return h >>> 0;
};

/** The debug colour (sheet bytes 0..1) of a piece by its tag in a mode. While the board draws with debug colours,
 *  it also notes the colour for the legend of the tile. */
export function debugColor(tag: RigTag, mode: RigDebug): [number, number, number] {
  const side = Math.sign(tag.side ?? 0), layer = Math.max(0, Math.min(3, Math.round(tag.layer ?? 1)));
  const [label, col] = mode === 'side'
    ? [side < 0 ? 'right' : side > 0 ? 'left' : 'middle', SIDE_COLOR[String(side)]!]
    : mode === 'layer' ? [`layer ${layer}`, LAYER_COLOR[layer]!] : [tag.part, PART_COLOR[hashOf(tag.part) % PART_COLOR.length]!];
  debug?.used.set(label, `rgb(${col.map((v) => Math.round(255 * v)).join(',')})`);
  return col;
}

/** The debug mode of the board draw now (none outside it): a GPU painter tints its pieces with `debugColor`. */
export function rigDebug(): RigDebug | null {
  return debug?.mode ?? null;
}

/**
 * A part edge in the debug colours. At the first edge the canvas holds what was drawn before the figure: it becomes
 * the picture so far. From then on the canvas is emptied at each edge, so it holds only what was drawn since the edge
 * before: those pixels go to the innermost open part, take its colour (as light as they were: the ink stays dark,
 * the fill takes the colour) and go over the picture so far. A pixel drawn the same as the one under it (paper on
 * paper) still takes the colour. The canvas is emptied with `putImageData`, which no clip limits.
 */
function debugFlush() {
  const d = debug!, cv = d.c.canvas, now = d.c.getImageData(0, 0, cv.width, cv.height);
  if (!d.acc) d.acc = now;
  else {
    const tag = d.open[d.open.length - 1], col = tag ? debugColor(tag, d.mode) : null, a = now.data, b = d.acc.data;
    for (let i = 0; i < a.length; i += 4) {
      const al = a[i + 3]! / 255;
      if (al === 0) continue;
      let r = a[i]!, g = a[i + 1]!, bl = a[i + 2]!;
      if (col) {
        const lum = (0.3 * r + 0.59 * g + 0.11 * bl) / 255;
        r = 255 * col[0] * lum; g = 255 * col[1] * lum; bl = 255 * col[2] * lum;
      }
      // straight alpha over: what was drawn since the edge before, over the picture so far
      const ab = b[i + 3]! / 255, ao = al + ab * (1 - al), k = ao > 0 ? 1 / ao : 0;
      b[i] = (r * al + b[i]! * ab * (1 - al)) * k;
      b[i + 1] = (g * al + b[i + 1]! * ab * (1 - al)) * k;
      b[i + 2] = (bl * al + b[i + 2]! * ab * (1 - al)) * k;
      b[i + 3] = 255 * ao;
    }
  }
  d.c.putImageData(d.empty, 0, 0);
}

/** Draw `fn` (a figure) on `c` with the debug colours of `mode`: each pixel that a `rigPart` draws takes the colour
 *  of the innermost part open at that time (see `debugFlush`); a GPU painter reads `rigDebug`. A draw with no
 *  `rigPart` (a figure on the GPU) leaves the canvas as it is. Returns the colours used, for a legend. */
export function rigDebugDraw(c: CanvasRenderingContext2D, mode: RigDebug, fn: () => void): Map<string, string> {
  const cv = c.canvas;
  debug = { c, mode, open: [], acc: null, empty: c.createImageData(cv.width, cv.height), used: new Map() };
  try {
    fn();
    if (debug.acc) {
      debugFlush();
      c.putImageData(debug.acc, 0, 0);
    }
    return debug.used;
  } finally {
    debug = null;
  }
}

/**
 * Draw a named part of a figure. Normally it only calls `fn`. While `pve rig cost` measures, it flushes the canvas
 * before and after and adds the time (JS and raster) to the part. Parts may nest: an inner part's time also counts
 * in the outer one. While the board draws with debug colours (`rigDebugDraw`), what the part draws takes the colour
 * of its tag (`tag`: its side and draw layer; the part is `name`).
 */
export function rigPart(c: CanvasRenderingContext2D, name: string, fn: () => void, tag?: Omit<RigTag, 'part'>) {
  if (debug && debug.c === c) {
    debugFlush();
    debug.open.push({ part: name, ...tag });
    try {
      fn();
    } finally {
      debugFlush();
      debug.open.pop();
    }
    return;
  }
  if (!partTimes) return fn();
  c.getImageData(0, 0, 1, 1);
  const t0 = performance.now();
  fn();
  c.getImageData(0, 0, 1, 1);
  partTimes.set(name, (partTimes.get(name) ?? 0) + performance.now() - t0);
}

/** The start of a step that `pve rig cost` times (a solve of a part, a build on the GPU): the time now while it
 *  measures, else 0. Give it to `rigStepEnd` after the step. Outside a measure the two cost nothing. */
export function rigStepStart(): number {
  return partTimes ? performance.now() : 0;
}

/** Add the time since `t0` (`rigStepStart`) to step `name` of `pve rig cost`. */
export function rigStepEnd(name: string, t0: number) {
  if (partTimes) partTimes.set(name, (partTimes.get(name) ?? 0) + performance.now() - t0);
}

// ---------------------------------------------------------------- checks

const sub = (a: RigV3, b: RigV3) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]] as const;
const len = (v: readonly number[]) => Math.hypot(v[0]!, v[1]!, v[2]!);

/** The faults of one pose. */
export function poseIssues(pr: RigProbe, t: number, lim: RigLimits = RIG_LIMITS): RigIssue[] {
  const out: RigIssue[] = [];
  const J = (n: string) => {
    const j = pr.joints[n];
    if (!j) throw new Error(`rig: the probe names no joint '${n}'`);
    return j;
  };
  for (const l of pr.limbs ?? []) {
    const root = J(l.root), mid = J(l.mid), end = J(l.end), reach = l.l1 + l.l2;
    if (l.target) {
      const d = len(sub(l.target, root));
      if (d > reach * (1 + lim.reach)) out.push({ kind: 'reach', t, where: l.name, value: d, limit: reach, note: `target ${d.toFixed(0)} from the root, reach ${reach.toFixed(0)}: the limb is pulled straight and the end falls short by ${(d - reach).toFixed(0)}` });
    }
    for (const [a, b, L, bone] of [[root, mid, l.l1, 'upper'], [mid, end, l.l2, 'lower']] as const) {
      const d = len(sub(b, a));
      if (Math.abs(d - L) > L * lim.length) out.push({ kind: 'length', t, where: `${l.name}.${bone}`, value: d, limit: L, note: `the ${bone} bone is ${d.toFixed(1)} long, the rig says ${L}` });
    }
  }
  for (const e of pr.ends ?? []) {
    const p = J(e.joint);
    for (const b of pr.bodies ?? []) {
      if (e.allow?.includes(b.name)) continue;
      const depth = b.r - segDist(p, b.a, b.b);
      if (depth > lim.inside) out.push({ kind: 'inside', t, where: `${e.joint} in ${b.name}`, value: depth, limit: lim.inside, note: `${depth.toFixed(0)} units inside the ${b.name}` });
    }
  }
  for (const s of pr.soles ?? []) {
    const y = J(s)[1] - (pr.steps?.[s] ?? 0);
    if (y > lim.sunk) out.push({ kind: 'sunk', t, where: s, value: y, limit: lim.sunk, note: `${y.toFixed(0)} units under the ground` });
  }
  for (const cl of pr.cloth ?? []) {
    for (const body of (pr.bodies ?? []).filter((b) => cl.hits.includes(b.name))) {
      const d = clothDepth(cl, body);
      if (d.depth > lim.cloth) out.push({ kind: 'cloth', t, where: `${cl.name} in ${body.name}`, value: d.depth, limit: lim.cloth, note: `the ${cl.name} cuts ${d.depth.toFixed(0)} units into the ${body.name} (${d.n} of its points)` });
    }
  }
  for (const pp of pr.props ?? []) {
    for (const cl of (pr.cloth ?? []).filter((c) => pp.through.includes(c.name))) {
      const d = clothDepth(cl, pp);
      if (d.depth > lim.prop) out.push({ kind: 'prop', t, where: `${pp.name} through ${cl.name}`, value: d.depth, limit: lim.prop, note: `the ${pp.name} goes ${d.depth.toFixed(0)} units through the ${cl.name} (${d.n} of its points)` });
    }
  }
  for (const [front, back] of pr.inFront ?? []) {
    const f = pr.layers?.[front], b = pr.layers?.[back];
    if (f === undefined || b === undefined) throw new Error(`rig: inFront names a part without a layer (${f === undefined ? front : back})`);
    if (f <= b) out.push({ kind: 'order', t, where: `${front} over ${back}`, value: f, limit: b, note: `the ${front} (layer ${f}) draws behind the ${back} (layer ${b})` });
  }
  return out;
}

/** The cloth points of a grid and the middles of its cells (a cell can cut a body between its corners). */
function clothSamples(cl: NonNullable<RigProbe['cloth']>[number]): RigV3[] {
  const out: RigV3[] = [...cl.pts], K = cl.cols;
  for (let j = 0; j + 1 < cl.rows; j++) {
    for (let k = 0; k < (cl.closed ? K : K - 1); k++) {
      const a = cl.pts[j * K + k]!, b = cl.pts[(j + 1) * K + ((k + 1) % K)]!;
      out.push([(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2]);
    }
  }
  return out;
}

/** How deep the cloth cuts into a capsule (a body or a prop), and the samples inside it. */
function clothDepth(cl: NonNullable<RigProbe['cloth']>[number], b: { a: RigV3; b: RigV3; r: number }): { depth: number; n: number; at: RigV3[] } {
  let depth = 0;
  const at: RigV3[] = [];
  for (const p of clothSamples(cl)) {
    const d = b.r - segDist(p, b.a, b.b);
    if (d > 0) at.push(p);
    depth = Math.max(depth, d);
  }
  return { depth, n: at.length, at };
}

/** The faults of a sequence of poses of one figure (sorted by t). A scene capture passes `place`: the joint in frame
 *  px, so the jumps and slides are measured on the picture, and `ground` when the scene's ground moves (frame px it has
 *  gone right). It sets `cut` on a sample when the shot cuts before it. A joint that a pose leaves out (a variant
 *  without legs) breaks its series there. A step that switches the whole figure (a cut, or a pose switch: `lim.switch`
 *  of the joints or more jump, in two limbs or more) gives no jump and no slide: it goes to `switches`. */
export function motionIssues(seq: { t: number; pr: RigProbe; place?: (j: RigV3) => RigV3; ground?: number; cut?: boolean }[], lim: RigLimits = RIG_LIMITS): { issues: RigIssue[]; switches: RigSwitch[] } {
  const out: RigIssue[] = [], switches: RigSwitch[] = [];
  if (seq.length < 3) return { issues: out, switches };
  const at = (i: number, n: string): RigV3 | null => {
    const s = seq[i]!, j = s.pr.joints[n];
    return j ? (s.place ? s.place(j) : j) : null;
  };
  // a joint's step is measured against the root joint (the first one the probe names): a move of the whole figure is
  // one jump of the root, not one of every joint
  const root = Object.keys(seq[0]!.pr.joints)[0]!;
  const names = [...new Set(seq.flatMap((s) => Object.keys(s.pr.joints)))];
  // step i goes from sample i to sample i + 1: the jumps of each step, and the joints measured in it
  const jumps: RigIssue[][] = seq.slice(1).map(() => []), measured = seq.slice(1).map(() => 0);
  for (const n of names) {
    const steps = seq.slice(1).map((_, i) => {
      const a = at(i, n), b = at(i + 1, n);
      if (!a || !b) return null;
      if (n === root) return len(sub(b, a));
      const ra = at(i, root), rb = at(i + 1, root);
      if (!ra || !rb) return null;
      return len(sub(sub(b, rb), sub(a, ra)));
    });
    for (let i = 0; i < steps.length; i++) {
      const s = steps[i];
      if (s == null) continue;
      measured[i]!++;
      const near = [steps[i - 2], steps[i - 1], steps[i + 1], steps[i + 2]].filter((v): v is number => v != null).sort((a, b) => a - b);
      const med = near.length ? near[Math.floor(near.length / 2)]! : 0;
      if (s > lim.jumpMin && s > lim.jumpK * Math.max(med, 1e-3)) jumps[i]!.push({ kind: 'jump', t: seq[i + 1]!.t, where: n, value: s, limit: Math.max(lim.jumpMin, lim.jumpK * med), note: `${n === root ? 'the figure' : `against ${root}`} moved ${s.toFixed(0)} in one step; its neighbours move ${med.toFixed(1)}` });
    }
  }
  const switched = new Set<number>();
  jumps.forEach((js, i) => {
    const t = seq[i + 1]!.t;
    if (seq[i + 1]!.cut) {
      switched.add(i);
      switches.push({ t, why: 'cut', note: 'the figure changes its place or size on the picture' });
      return;
    }
    // one limb that pops is a fault: a switch moves joints of two limbs or more (when the probe names limbs)
    const limbs = seq[i + 1]!.pr.limbs ?? [];
    const hit = new Set(js.map((j) => j.where));
    const inLimbs = limbs.filter((l) => hit.has(l.root) || hit.has(l.mid) || hit.has(l.end)).length;
    if (js.length >= Math.max(2, lim.switch * measured[i]!) && (limbs.length < 2 || inLimbs >= 2)) {
      switched.add(i);
      switches.push({ t, why: 'pose', note: `${js.length} of ${measured[i]} joints jump together` });
      return;
    }
    out.push(...js);
  });
  // a planted sole keeps its anchor (`RigProbe.anchors`) over the same ground. The ground: a figure that walks in place
  // moves it back under its planted foot (`RigProbe.ground`); a scene capture (`place`) measures on the picture, where
  // the ground is what the scene shows: still, or gone right by its `ground`
  const onGround = (i: number, s: string): RigV3 | null => {
    const q = seq[i]!, p = at(i, q.pr.anchors?.[s] ?? s);
    const g: RigV3 | undefined = q.place ? (q.ground === undefined ? undefined : [q.ground, 0, 0]) : q.pr.ground;
    return p && g ? [p[0] - g[0], p[1], p[2] - g[2]] : p;
  };
  const soles = [...new Set(seq.flatMap((s) => s.pr.soles ?? []))];
  for (const s of soles) {
    for (let i = 1; i < seq.length; i++) {
      if (switched.has(i - 1)) continue;
      const a = onGround(i - 1, s), b = onGround(i, s), ga = seq[i - 1]!.pr.joints[s], gb = seq[i]!.pr.joints[s];
      const ha = seq[i - 1]!.pr.steps?.[s] ?? 0, hb = seq[i]!.pr.steps?.[s] ?? 0;
      if (!a || !b || !ga || !gb || Math.abs(ga[1] - ha) > lim.ground || Math.abs(gb[1] - hb) > lim.ground) continue;
      const d = Math.hypot(b[0] - a[0], b[2] - a[2]);
      if (d > lim.slide) out.push({ kind: 'slide', t: seq[i]!.t, where: s, value: d, limit: lim.slide, note: `planted sole moved ${d.toFixed(1)} across` });
    }
  }
  const layers = [...new Set(seq.flatMap((s) => Object.keys(s.pr.layers ?? {})))];
  for (const k of layers) {
    const v = seq.map((s) => s.pr.layers?.[k]);
    for (let i = 1; i < v.length; i++) {
      if (v[i] === v[i - 1] || v[i] === undefined || v[i - 1] === undefined) continue;
      for (let j = i + 1; j <= Math.min(v.length - 1, i + lim.flicker); j++) {
        if (v[j] === v[i - 1]) {
          out.push({ kind: 'flicker', t: seq[i]!.t, where: k, value: j - i, limit: lim.flicker, note: `layer ${v[i - 1]} -> ${v[i]} -> back after ${j - i} sample(s)` });
          break;
        }
      }
    }
  }
  return { issues: out, switches };
}

// ---------------------------------------------------------------- the board

/** A figure followed through the captured frames: its clip, its number in the clip, and its captures in frame order. */
interface Track { clip: string; n: number; off: number; frame: number; items: RigCaptured[] }

/** Sort captures into tracks. A figure keeps the offset of its pose time from the frame time (a crowd draws each
 *  figure at its own offset); figures with the same offset keep their order in the frame. */
function tracksOf(list: readonly RigCaptured[]): Track[] {
  const byFrame = new Map<number, RigCaptured[]>();
  for (const c of list) byFrame.set(c.frame, [...(byFrame.get(c.frame) ?? []), c]);
  const tracks: Track[] = [];
  for (const f of [...byFrame.keys()].sort((a, b) => a - b)) {
    const used = new Set<number>();
    for (const c of byFrame.get(f)!) {
      const off = c.t - c.frame;
      let best = -1, bd = 0.12;
      tracks.forEach((tr, i) => {
        const d = Math.abs(tr.off - off);
        if (tr.clip === c.clip && !used.has(i) && f - tr.frame < 0.5 && d < bd) { bd = d; best = i; }
      });
      if (best < 0) {
        tracks.push({ clip: c.clip, n: tracks.filter((t) => t.clip === c.clip).length, off, frame: f, items: [] });
        best = tracks.length - 1;
      }
      const tr = tracks[best]!;
      used.add(best);
      tr.off = off;
      tr.frame = f;
      tr.items.push(c);
    }
  }
  return tracks;
}

const trackName = (tr: Track) => `${tr.clip}#${tr.n}`;

/** What the board's API answers to the CLI. */
export interface RigApi {
  list(): { height: number; poses: string[]; params: Record<string, RigParam>; renderers: string[]; regress: RigRegress[]; tunables: Record<string, Record<string, number>> };
  /** The faults of each pose at its own time t (`check` over the frames around it, the faults at t only). */
  cells(specs: RigSpec[], lim?: Partial<RigLimits>): RigIssue[][];
  numbers(s: RigSpec): RigProbe;
  check(s: RigSpec & { to: number; step: number }, lim?: Partial<RigLimits>): RigIssue[];
  /** The faults of every captured figure, and the steps where a figure switches as a whole (a cut or a pose switch):
   *  those steps give no jump and no slide. */
  captured(lim?: Partial<RigLimits>): { figures: number; frames: number; issues: (RigIssue & { clip: string; n: number })[]; switches: (RigSwitch & { clip: string; n: number })[] };
  /** Make the film tiles of one captured track (`figure` is `clip#n`, default the track with most frames): tile i
   *  shows the figure at `frames[i]`, the `onion` frames before it as bones, and its faults. Board tiles with
   *  `film: i` draw them. Returns the track, all tracks and a label per tile. */
  film(o: { frames: number[]; figure?: string; onion: number }, lim?: Partial<RigLimits>): { track: string; tracks: { name: string; frames: number }[]; labels: string[]; faults: number };
  /** The time of a draw of pose `s` at `scale` px a unit with a renderer (default the first), the mean of `n` draws
   *  (ms). On a plain 2D layer: `js` the Canvas2D calls (the same draw into a 1 px canvas), `raster` the rest. On the
   *  renderer's own surface (`RigRenderer.surface`: GPU figures): `js` the draw call (the solve and the build of the
   *  figure, or its Canvas2D calls), `raster` the canvas flush, the surface's `end` and the GPU's work. `parts`: the
   *  parts that the figure wraps in `rigPart` (a Canvas2D draw). */
  cost(s: RigSpec & { scale: number; n: number; renderer?: string }): { total: number; js: number; raster: number; parts: Record<string, number> };
}

/** A board tile of `film`: the capture (none when the figure is not in that frame), the captures before it, the
 *  first capture of the track (the place and scale the film is drawn relative to), and the faults at that frame. */
interface FilmTile { cap: RigCaptured | null; prev: RigCaptured[]; ref: RigCaptured; faults: RigIssue[] }

const INK = '#16181c', PAPER = '#f4f1ea', BONE = '#e6192e', JOINT = '#1f6fd1', ONION = '#5a8fd6', CLOTH = '#1b9e6a';
/** The board frame: the figure's feet (px) and its height as a part of the frame. */
const FEET_X = 960, FEET_Y = 1080 * 0.94, FIT = 0.86;

const clock = (t: number) => {
  const m = Math.floor(t / 60), s = t - m * 60;
  return `${String(m).padStart(2, '0')}:${s.toFixed(3).padStart(6, '0')}`;
};

/**
 * The board scene of a figure. `make(ctx)` builds the figure (it may read the audio and lyrics of the project).
 * ctx.params.tiles: the tiles (second k of the clip is tile k).
 */
export function rigBoard<P>(make: (ctx: SceneCtx) => RigFigure<P> | Promise<RigFigure<P>>): SceneClass {
  return class RigBoard extends Scene {
    private fig!: RigFigure<P>;
    private layer = new Layer2D();
    private copy = new FSPass(COPY_FRAG, { src: { value: null } });
    /** The target of `cost` on a surface (made when first asked). */
    private costRT: THREE.WebGLRenderTarget | null = null;
    private tiles: RigTile[] = [];
    private film: FilmTile[] = [];
    private poseOf!: (s: RigSpec) => (u: number) => P;
    /** The faults of a pose at its time t (`RigApi.cells`), for a tile that rings them. */
    private cellOf!: (s: RigSpec) => RigIssue[];

    override async init() {
      this.fig = await make(this.ctx);
      this.tiles = (this.ctx.params.tiles as RigTile[] | undefined) ?? [];
      const fig = this.fig;
      // the values of the tunables at init: each tile starts from them
      const tunables = fig.tunables ?? {};
      const initial = Object.fromEntries(Object.entries(tunables).map(([n, o]) => [n, { ...o }]));
      /** `NAME.key` of a tunable, or null for a setting of `params`. */
      const tunableOf = (k: string): [string, string] | null => {
        if (k in fig.params) return null;
        const i = k.indexOf('.');
        const name = i < 0 ? '' : k.slice(0, i), key = k.slice(i + 1);
        return name in tunables && typeof tunables[name]![key] === 'number' ? [name, key] : null;
      };
      const poseOf = (s: RigSpec) => {
        const fn = fig.poses[s.pose];
        if (!fn) throw new Error(`rig: no pose '${s.pose}' (poses: ${Object.keys(fig.poses).join(', ')})`);
        const tuned: [string, string, number][] = [], set: [string, RigValue][] = [];
        for (const [k, v] of s.set ?? []) {
          const tk = tunableOf(k);
          if (tk) {
            if (typeof v !== 'number') throw new Error(`rig: '${k}' takes a number (got '${v}')`);
            tuned.push([tk[0], tk[1], v]);
            continue;
          }
          const r = fig.params[k];
          const names = [...Object.keys(fig.params), ...Object.entries(tunables).flatMap(([n, o]) => Object.keys(o).filter((x) => typeof o[x] === 'number').map((x) => `${n}.${x}`))];
          if (!r) throw new Error(`rig: no setting '${k}' (settings: ${names.join(', ')})`);
          if ('choices' in r ? !r.choices.includes(String(v)) : typeof v !== 'number') {
            throw new Error(`rig: '${k}' takes ${'choices' in r ? r.choices.join(' | ') : 'a number'} (got '${v}')`);
          }
          set.push([k, v]);
        }
        return (u: number) => {
          // the tunables of this tile: the init values, then its own (the draw after the pose reads them too)
          for (const [n, o] of Object.entries(tunables)) Object.assign(o, initial[n]);
          for (const [n, k, v] of tuned) tunables[n]![k] = v;
          let p = fn(u);
          for (const [k, v] of set) p = fig.set(p, k, v);
          return p;
        };
      };
      const limits = (l?: Partial<RigLimits>): RigLimits => ({ ...RIG_LIMITS, ...l });
      /** The faults of a pose at its time t: the pose faults at t, and the motion faults at t over 2 frames (24 fps)
       *  before and after. */
      const cellOf = (s: RigSpec, lim: RigLimits): RigIssue[] => {
        const at = poseOf(s), seq = [-2, -1, 0, 1, 2].map((k) => {
          const t = s.t + k / 24;
          return { t, pr: fig.probe(at(t), t, at) };
        });
        return [...poseIssues(seq[2]!.pr, s.t, lim), ...motionIssues(seq, lim).issues.filter((x) => Math.abs(x.t - s.t) < 1e-9)];
      };
      this.cellOf = (s) => cellOf(s, RIG_LIMITS);
      const list = () => (Reflect.get(globalThis, RIG_CAPTURE) as RigCaptured[] | undefined) ?? [];
      /** The faults and the switches of a track, measured on the picture (frame px). */
      const trackIssues = (tr: Track, lim: RigLimits) => {
        // a pose held over frames (a crowd on twos) is one sample: the step comes when it moves on
        const g = tr.items.filter((c, i, a) => i === 0 || c.t !== a[i - 1]!.t);
        const seq = g.map((c, i) => {
          const pr = fig.probe(c.pose as P, c.t, c.at as ((u: number) => P) | undefined);
          const place = (j: RigV3): RigV3 => [c.x + j[0] * c.scale, c.y + j[1] * c.scale, j[2] * c.scale];
          return { t: c.frame, pr, place, ...(c.ground === undefined ? {} : { ground: c.ground }), cut: i > 0 && shotCut(g[i - 1]!, c, fig.height) };
        });
        const m = motionIssues(seq, { ...lim, jumpMin: lim.jumpMin * 0.5, slide: lim.slide * 0.5 });
        return { issues: [...seq.flatMap((q) => poseIssues(q.pr, q.t, lim)), ...m.issues], switches: m.switches };
      };
      const api: RigApi = {
        list: () => ({
          height: fig.height, poses: Object.keys(fig.poses), params: fig.params, renderers: (fig.renderers ?? []).map((r) => r.name),
          regress: [...(fig.regress ?? [])], tunables: initial,
        }),
        cells: (specs, l) => specs.map((s) => cellOf(s, limits(l))),
        numbers: (s) => fig.probe(poseOf(s)(s.t), s.t, poseOf(s)),
        check: (s, l) => {
          const lim = limits(l), at = poseOf(s), seq: { t: number; pr: RigProbe }[] = [];
          for (let t = s.t; t <= s.to + 1e-9; t += s.step) seq.push({ t, pr: fig.probe(at(t), t, at) });
          return [...seq.flatMap((q) => poseIssues(q.pr, q.t, lim)), ...motionIssues(seq, lim).issues].sort((a, b) => a.t - b.t);
        },
        captured: (l) => {
          const lim = limits(l), all = list(), tracks = tracksOf(all);
          const each = tracks.map((tr) => ({ tr, ...trackIssues(tr, lim) }));
          const issues = each.flatMap((e) => e.issues.map((i) => ({ ...i, clip: e.tr.clip, n: e.tr.n })));
          const switches = each.flatMap((e) => e.switches.map((s) => ({ ...s, clip: e.tr.clip, n: e.tr.n })));
          issues.sort((a, b) => a.t - b.t);
          switches.sort((a, b) => a.t - b.t);
          return { figures: tracks.length, frames: new Set(all.map((c) => c.frame)).size, issues, switches };
        },
        film: (o, l) => {
          const tracks = tracksOf(list());
          if (!tracks.length) throw new Error('rig film: the scenes drew no figure in the range (does the project call rigCapture?)');
          const tr = o.figure
            ? tracks.find((x) => trackName(x) === o.figure)
            : tracks.reduce((a, b) => (b.items.length > a.items.length ? b : a));
          if (!tr) throw new Error(`rig film: no figure '${o.figure}' (figures: ${tracks.map(trackName).join(', ')})`);
          const { issues, switches } = trackIssues(tr, limits(l));
          // the film is drawn relative to the first frame of each shot: a cut (`shotCut`) starts a new shot
          const refs: RigCaptured[] = [];
          tr.items.forEach((c, i) => {
            const b = tr.items[i - 1], r = refs[i - 1];
            const cut = !b || !r || shotCut(b, c, fig.height);
            refs.push(cut ? c : r);
          });
          this.film = o.frames.map((f) => {
            const i = tr.items.findIndex((c) => c.frame === f);
            const prev = i < 0 ? [] : tr.items.slice(Math.max(0, i - o.onion), i).filter((_, k, a) => refs[i - a.length + k] === refs[i]);
            return { cap: i < 0 ? null : tr.items[i]!, prev, ref: refs[Math.max(0, i)]!, faults: issues.filter((x) => x.t === f) };
          });
          const labels = this.film.map((ft, i) => {
            const worst = ft.faults.slice().sort((a, b) => b.value / b.limit - a.value / a.limit)[0];
            const sw = switches.find((x) => x.t === o.frames[i]);
            return `${clock(o.frames[i]!)}  ${trackName(tr)}${ft.cap ? '' : '  (not drawn)'}${worst ? `  ${worst.kind} ${worst.where} ${worst.value.toFixed(0)}` : ''}${sw ? `  (${sw.why} switch)` : ''}`;
          });
          return {
            track: trackName(tr), tracks: tracks.map((x) => ({ name: trackName(x), frames: x.items.length })), labels,
            faults: this.film.reduce((n, ft) => n + ft.faults.length, 0),
          };
        },
        cost: (s) => {
          const at = poseOf(s), p = at(s.t), H = 1080;
          const x = 960, y = H * 0.93;
          const r = this.rendererOf(s.renderer), draw = r?.draw ?? fig.draw, surf = r?.surface ?? fig.surface;
          const run = (ctx: CanvasRenderingContext2D) => draw(ctx, x, y, s.scale, p, s.t, at);
          if (surf) {
            // the figure draws on its own surface (GPU figures go between its layers): time the draw call, then the
            // flush of the canvas, the surface's `end` and the GPU's work (`finish`)
            const out = (this.costRT ??= makeRT()), gl = this.ctx.renderer.getContext();
            const frame = (parts: boolean) => {
              const c = surf.begin();
              c.fillStyle = PAPER;
              c.fillRect(0, 0, 1920, 1080);
              c.getImageData(0, 0, 1, 1);
              gl.finish();
              const t0 = performance.now();
              run(c);
              const t1 = performance.now();
              if (!parts) c.getImageData(0, 0, 1, 1);
              surf.end(out, s.t);
              gl.finish();
              return [t1 - t0, performance.now() - t0] as const;
            };
            frame(false);
            let total = 0, js = 0;
            for (let i = 0; i < s.n; i++) {
              const [a, b] = frame(false);
              js += a;
              total += b;
            }
            partTimes = new Map();
            for (let i = 0; i < s.n; i++) frame(true);
            const parts = Object.fromEntries([...partTimes].map(([k, v]) => [k, v / s.n]));
            partTimes = null;
            return { total: total / s.n, js: js / s.n, raster: (total - js) / s.n, parts };
          }
          const c = this.layer.ctx;
          // warm the JIT and the caches
          this.layer.clear(PAPER);
          run(c);
          const tiny = document.createElement('canvas').getContext('2d', { willReadFrequently: true })!;
          tiny.canvas.width = tiny.canvas.height = 1;
          let total = 0, js = 0;
          for (let i = 0; i < s.n; i++) {
            this.layer.clear(PAPER);
            c.getImageData(0, 0, 1, 1);
            const t0 = performance.now();
            run(c);
            c.getImageData(0, 0, 1, 1);
            total += performance.now() - t0;
            // the same calls into a 1 px canvas: everything is clipped away, the JS stays
            tiny.setTransform(1, 0, 0, 1, 0, 0);
            const t1 = performance.now();
            run(tiny);
            tiny.getImageData(0, 0, 1, 1);
            js += performance.now() - t1;
          }
          partTimes = new Map();
          for (let i = 0; i < s.n; i++) {
            this.layer.clear(PAPER);
            run(c);
          }
          const parts = Object.fromEntries([...partTimes].map(([k, v]) => [k, v / s.n]));
          partTimes = null;
          return { total: total / s.n, js: js / s.n, raster: (total - js) / s.n, parts };
        },
      };
      Reflect.set(globalThis, RIG_GLOBAL, api);
      this.poseOf = poseOf;
    }

    /** A renderer of the figure by name (default the first; none when the figure offers none). */
    private rendererOf(name?: string): RigRenderer<P> | undefined {
      const rs = this.fig.renderers ?? [];
      if (name === undefined) return rs[0];
      const r = rs.find((x) => x.name === name);
      if (!r) throw new Error(`rig: no renderer '${name}' (renderers: ${rs.map((x) => x.name).join(', ') || 'none'})`);
      return r;
    }

    render(f: Frame, out: THREE.WebGLRenderTarget): PostOverrides {
      const tile = this.tiles[Math.min(Math.floor(f.t - f.start), this.tiles.length - 1)];
      const r = tile && tile.film === undefined ? this.rendererOf(tile.renderer) : this.rendererOf();
      const s = r?.surface ?? this.fig.surface, c = s ? s.begin() : this.layer.ctx;
      if (s) {
        c.fillStyle = PAPER;
        c.fillRect(0, 0, 1920, 1080);
      } else this.layer.clear(PAPER);
      if (tile?.film !== undefined) this.drawFilm(c, this.film[tile.film], tile.overlay ?? false);
      else if (tile) this.drawTile(c, tile, r);
      if (s) s.end(out, f.t);
      else {
        this.copy.u.src!.value = this.layer.upload();
        this.copy.render(this.ctx.renderer, out);
      }
      return { ...NO_FILM_POST };
    }

    private drawTile(c: CanvasRenderingContext2D, tile: RigTile, r: RigRenderer<P> | undefined) {
      const fig = this.fig, at = this.poseOf(tile), p = at(tile.t), draw = r?.draw ?? fig.draw;
      let scale = (1080 * FIT) / fig.height, x = FEET_X, y = FEET_Y;
      const pr = fig.probe(p, tile.t, at);
      if (tile.focus?.length) {
        // fill a 1080 px square in the middle of the frame with the box around the joints
        const pad = tile.pad ?? 120, js = tile.focus.map((n) => {
          const j = pr.joints[n];
          if (!j) throw new Error(`rig: --focus '${n}' is not a joint (joints: ${Object.keys(pr.joints).join(', ')})`);
          return j;
        });
        const x0 = Math.min(...js.map((j) => j[0])) - pad, x1 = Math.max(...js.map((j) => j[0])) + pad;
        const y0 = Math.min(...js.map((j) => j[1])) - pad, y1 = Math.max(...js.map((j) => j[1])) + pad;
        scale = 1080 / Math.max(x1 - x0, y1 - y0);
        x = 960 - ((x0 + x1) / 2) * scale;
        y = 540 - ((y0 + y1) / 2) * scale;
      }
      ground(c, y);
      if (tile.debug) {
        const used = rigDebugDraw(c, tile.debug, () => draw(c, x, y, scale, p, tile.t, at));
        // the legend: a swatch and a name per colour
        c.save();
        c.font = 'bold 18px monospace';
        [...used].sort((a, b) => a[0].localeCompare(b[0])).forEach(([n, col], i) => {
          c.fillStyle = col;
          c.fillRect(1180, 60 + i * 26, 18, 18);
          c.fillStyle = INK;
          c.fillText(n, 1204, 75 + i * 26);
        });
        c.restore();
      } else draw(c, x, y, scale, p, tile.t, at);
      if (tile.overlay) overlay(c, pr, x, y, scale, tile.focus?.length ? [440, 40] : [620, 70]);
      if (tile.faults) {
        // the joint a fault names (a limb names its end joint): a red ring; the faults as text
        const faults = this.cellOf(tile);
        c.save();
        c.strokeStyle = BONE;
        c.fillStyle = BONE;
        c.lineWidth = 4;
        c.font = 'bold 18px monospace';
        for (const x0 of faults) {
          const w = x0.where.split(/[ .]/)[0]!, l = pr.limbs?.find((q) => q.name === w), j = pr.joints[w] ?? (l ? pr.joints[l.end] : undefined);
          if (!j) continue;
          c.beginPath(); c.arc(x + j[0] * scale, y + j[1] * scale, 22, 0, Math.PI * 2); c.stroke();
        }
        c.fillText(`${faults.length} fault${faults.length === 1 ? '' : 's'}`, 610, 70);
        faults.slice(0, 6).forEach((x0, i) => c.fillText(`${x0.kind} ${x0.where} ${x0.value.toFixed(0)}`, 610, 96 + i * 24));
        c.restore();
      }
    }

    private drawFilm(c: CanvasRenderingContext2D, ft: FilmTile | undefined, bones: boolean) {
      if (!ft) return;
      const fig = this.fig, k0 = (1080 * FIT) / fig.height, ref = ft.ref;
      // the place and size relative to the first frame of the track: a figure that moves or grows on the picture
      // moves or grows on the film
      const place = (cap: RigCaptured) => ({
        x: FEET_X + ((cap.x - ref.x) * k0) / ref.scale, y: FEET_Y + ((cap.y - ref.y) * k0) / ref.scale, k: (k0 * cap.scale) / ref.scale,
      });
      ground(c, FEET_Y);
      const probe = (cap: RigCaptured) => fig.probe(cap.pose as P, cap.t, cap.at as ((u: number) => P) | undefined);
      ft.prev.forEach((cap, i) => {
        const q = place(cap);
        c.globalAlpha = 0.2 + (0.4 * (i + 1)) / ft.prev.length;
        skeleton(c, probe(cap), q.x, q.y, q.k, ONION);
      });
      c.globalAlpha = 1;
      if (!ft.cap) return;
      const cap = ft.cap, q = place(cap), pr = probe(cap), at = (cap.at as ((u: number) => P) | undefined) ?? (() => cap.pose as P);
      fig.draw(c, q.x, q.y, q.k, cap.pose as P, cap.t, at);
      if (bones) overlay(c, pr, q.x, q.y, q.k, [500, 90 + 24 * ft.faults.length]);
      // the joints a fault names: a red ring; the faults as text
      c.save();
      c.strokeStyle = BONE;
      c.fillStyle = BONE;
      c.lineWidth = 4;
      c.font = 'bold 18px monospace';
      for (const x of ft.faults) {
        const j = pr.joints[x.where.split(/[ .]/)[0]!];
        if (!j) continue;
        c.beginPath(); c.arc(q.x + j[0] * q.k, q.y + j[1] * q.k, 22, 0, Math.PI * 2); c.stroke();
      }
      ft.faults.forEach((x, i) => c.fillText(`${x.kind} ${x.where} ${x.value.toFixed(0)} (limit ${x.limit.toFixed(0)})`, 500, 70 + i * 24));
      c.restore();
    }

    override dispose() {
      this.layer.dispose();
      this.copy.dispose();
    }
  };
}

function ground(c: CanvasRenderingContext2D, y: number) {
  c.strokeStyle = '#b9b4aa';
  c.lineWidth = 2;
  c.beginPath(); c.moveTo(0, y); c.lineTo(1920, y); c.stroke();
}

/** The limbs and joints of a pose as thin lines (an onion skin). */
function skeleton(c: CanvasRenderingContext2D, pr: RigProbe, x: number, y: number, k: number, col: string) {
  const P = (j: RigV3): [number, number] => [x + j[0] * k, y + j[1] * k];
  c.save();
  c.strokeStyle = col;
  c.fillStyle = col;
  c.lineWidth = 3;
  c.lineCap = 'round';
  for (const l of pr.limbs ?? []) {
    const a = P(pr.joints[l.root]!), m = P(pr.joints[l.mid]!), e = P(pr.joints[l.end]!);
    c.beginPath(); c.moveTo(...a); c.lineTo(...m); c.lineTo(...e); c.stroke();
  }
  for (const j of Object.values(pr.joints)) {
    const [px, py] = P(j);
    c.beginPath(); c.arc(px, py, 4, 0, Math.PI * 2); c.fill();
  }
  c.restore();
}

/** Bones, joints (named), body volumes and soles over the figure; the draw layers as text at `text`. */
function overlay(c: CanvasRenderingContext2D, pr: RigProbe, x: number, y: number, k: number, text: [number, number]) {
  const P = (j: RigV3): [number, number] => [x + j[0] * k, y + j[1] * k];
  c.save();
  c.lineCap = 'round';
  c.setLineDash([6, 5]);
  c.lineWidth = 1.5;
  c.strokeStyle = JOINT;
  for (const b of pr.bodies ?? []) {
    const [ax, ay] = P(b.a), [bx, by] = P(b.b), r = b.r * k, ang = Math.atan2(by - ay, bx - ax);
    c.beginPath();
    c.arc(ax, ay, r, ang + Math.PI / 2, ang + (3 * Math.PI) / 2);
    c.arc(bx, by, r, ang - Math.PI / 2, ang + Math.PI / 2);
    c.closePath();
    c.stroke();
  }
  c.setLineDash([]);
  // cloth grids: rows and meridians as thin lines, the samples inside a body they must stay out of as red dots
  for (const cl of pr.cloth ?? []) {
    const K = cl.cols, pt = (j: number, k: number) => P(cl.pts[j * K + (k % K)]!);
    // at most about 12 rows and 24 meridians, so the figure stays readable under the grid
    const sj = Math.max(1, Math.round(cl.rows / 12)), sk = Math.max(1, Math.round(K / 24));
    const rows = [...Array.from({ length: cl.rows }, (_, j) => j).filter((j) => j % sj === 0), cl.rows - 1];
    c.lineWidth = 1;
    c.strokeStyle = CLOTH;
    c.beginPath();
    for (const j of new Set(rows)) {
      for (let k = 0; k < (cl.closed ? K : K - 1); k++) {
        const a = pt(j, k), b = pt(j, k + 1);
        c.moveTo(...a); c.lineTo(...b);
      }
    }
    for (let k = 0; k < K; k += sk) {
      for (let j = 0; j + 1 < cl.rows; j++) {
        const a = pt(j, k), b = pt(j + 1, k);
        c.moveTo(...a); c.lineTo(...b);
      }
    }
    c.stroke();
    c.fillStyle = BONE;
    for (const b of (pr.bodies ?? []).filter((x) => cl.hits.includes(x.name))) {
      for (const p of clothDepth(cl, b).at) {
        const [px, py] = P(p);
        c.beginPath(); c.arc(px, py, 3.5, 0, Math.PI * 2); c.fill();
      }
    }
  }
  c.lineWidth = 4;
  c.strokeStyle = BONE;
  for (const l of pr.limbs ?? []) {
    const a = P(pr.joints[l.root]!), m = P(pr.joints[l.mid]!), e = P(pr.joints[l.end]!);
    c.beginPath(); c.moveTo(...a); c.lineTo(...m); c.lineTo(...e); c.stroke();
    if (l.target) {
      const tp = P(l.target);
      c.beginPath(); c.arc(tp[0], tp[1], 7, 0, Math.PI * 2); c.stroke();
    }
  }
  c.font = '15px monospace';
  for (const [n, j] of Object.entries(pr.joints)) {
    const [px, py] = P(j);
    c.fillStyle = JOINT;
    c.beginPath(); c.arc(px, py, 4.5, 0, Math.PI * 2); c.fill();
    c.fillStyle = INK;
    c.fillText(`${n} ${j[2].toFixed(0)}`, px + 7, py - 6);
  }
  if (pr.layers) {
    c.fillStyle = INK;
    c.font = '20px monospace';
    Object.entries(pr.layers).forEach(([n, v], i) => c.fillText(`${n}: layer ${v}`, text[0], text[1] + i * 26));
  }
  c.restore();
}
