// The part contract of a figure: what a part (a garment, the hair, the face, the boots, the hands, or the plain body
// pieces of the mannequin) gives so that a character can be put together from a list of parts (`figure/character`).
// A part never names another part. It reads the solved body (`FigureSolve`: the rig, the pose, the lag of the
// springs and the volumes of the parts before it) and gives:
//   params    the pose fields it adds, documented as `pve rig` settings
//   solve     its state for one pose (a cloth solve, the hair cards, the face shapes): pure, no module state
//   colliders the volumes that the parts after it must stay out of (a jacket that a strap lies on)
//   pieces    its draw pieces in the 2D draw order (`order`), each with a debug tag (part, side, layer); a piece can
//             join a depth-sorted pass that another part's piece hosts (`join`, `host`)
//   paint2d   one piece on Canvas2D, through the ink context (`figure/ink`)
//   gpu       `build` its meshes once per figure instance, `update` them for one state (`figure/character`
//             `GpuFrame` gives the capsule impostors, the lathe grids and the debug tint)
//   probe     its additions to the `RigProbe` of `pve rig` (bodies, ends, joints, cloth)
// Channels: a part gives a value that the parts after it read, under a typed name (`Channel`), and never names the
// part that gives or reads it. There are four sets of channels: one per solve (`FigureSolve.ch`), one per Canvas2D
// paint (`Paint2D.ch`), one per GPU figure instance (`GpuBuild.ch`) and one per GPU draw (`GpuFrame.ch`). The names
// that the engine's parts use are below (`FACE_OUTLINE` .. `HAIR_DEPTH`).
// Space: figure space (`figure/proportions`).
import type * as THREE from 'three';
import type { ClothMesh } from '../cloth';
import type { PaintLimb } from '../clothpaint';
import type { SortPiece } from '../depthsort';
import { lerp3, type Lathe, type V3, type Xf } from '../puppet';
import type { RigParam, RigProbe } from '../rig';
import type { Body, FigurePose, Lag, Rig } from './body';
import type { Surf } from './gpu';
import type { Ink } from './ink';
import type { FigureStyle, RGB } from './style';
import type { Pts } from './paint2d';
import type { Vol } from './volumes';

/** The debug tag of a draw piece: the part, the side (-1 the figure's right, 0 the middle, 1 its left) and the draw
 *  layer (0 behind the body .. 3 over the head, as the arms of `figure/body`). `pve rig --debug side|layer|part`
 *  tints each piece by one of the three. */
export interface PartTag {
  part: string;
  side: -1 | 0 | 1;
  layer: number;
}

// ---------- channels ----------

/** The typed name of a value that one part gives and other parts read (see the header). */
export interface Channel<T> {
  readonly name: string;
  /** The type of the value (never set). */
  readonly type?: T;
}

/** A channel of values of type T. */
export const channel = <T>(name: string): Channel<T> => ({ name });

/** The values of one set of channels. */
export class Channels {
  private m = new Map<string, unknown>();
  put<T>(k: Channel<T>, v: T) {
    this.m.set(k.name, v);
  }
  /** The value, or undefined when no part gave it. */
  get<T>(k: Channel<T>): T | undefined {
    return this.m.get(k.name) as T | undefined;
  }
}

/** Paint: the outline of the face on Canvas2D (the head gives it; the hair clips a lock that turns away out of it). */
export const FACE_OUTLINE = channel<readonly Pts[]>('faceOutline');
/** Paint: the outline of the top on Canvas2D (a top with `TopFlat.outline` gives it; the front pass of the garments
 *  is clipped to it). */
export const TOP_OUTLINE = channel<readonly Pts[]>('topOutline');
/** Solve: the solved cloth (the garments give it; a top that drapes its hem as a `mesh` garment reads its mesh). */
export const CLOTH = channel<{ X: Xf; meshes: Readonly<Record<string, ClothMesh>> }>('cloth');
/** Solve: how each arm's hand draws with its sleeve (the sleeves give it, the hands read it): over the sleeve or under
 *  it (`front`) and the depth scale `k` of the 2D hand, by the arm's index in the rig. */
export const ARM_HAND = channel<readonly { front: boolean; k: number }[]>('armHand');
/** GPU instance: the head's group in head space, its skin material and its ink (the head gives it; the face and the
 *  hair add their meshes to it with `add`: the sheet material, no culling, the ink hulls of the head). */
export const HEAD_MESHES = channel<HeadMeshesGL>('headMeshes');
/** GPU draw: the nearest and the farthest depth of the head's meshes (the head gives it; the hair keeps its drills
 *  and its ahoge in front of the head and behind it). */
export const HEAD_DEPTH = channel<{ near: number; far: number }>('headDepth');
/** GPU draw: the depth in front of all that draws over the head and the depth behind the body (the hair gives it: its
 *  front drills, its back drills; an arm over the head comes in front of `front`). */
export const HAIR_DEPTH = channel<{ front: number; back: number }>('hairDepth');

/** The head's meshes on the GPU (`HEAD_MESHES`). */
export interface HeadMeshesGL {
  group: THREE.Group;
  skin: THREE.ShaderMaterial;
  ink: RGB;
  /** Add the meshes added to `group` since the last call: their sheet materials, no culling, their ink hulls on the
   *  head's line width. */
  add(): void;
}

/**
 * How far an arm comes toward the camera on the GPU (the sleeves' and the hands' `push`): an arm on the top draw layer
 * (3: a hand up at the head) comes 1 unit in front of what draws over the head (`HAIR_DEPTH.front`), measured from 30
 * units in front of its nearer joint (elbow E, wrist W); else 0. The depth buffer then draws it over the head and the
 * front drills, as the 2D draws the top layer last.
 */
export function armPush(f: GpuFrame, layer: number, E: V3, W: V3): number {
  const d = f.ch.get(HAIR_DEPTH);
  return layer === 3 && d ? Math.max(0, d.front + 1 - (Math.min(E[2], W[2]) - 30)) : 0;
}

/** The capsule a..b (radius ra at a, rb at b) as `n` pieces for a depth-sorted pass (`PieceJoin.sort`). */
export function sortCaps(a: V3, b: V3, ra: number, rb: number, n: number): SortPiece[] {
  const out: SortPiece[] = [];
  for (let i = 0; i < n; i++) {
    out.push({ a: lerp3(a, b, i / n), b: lerp3(a, b, (i + 1) / n), ra: ra + ((rb - ra) * i) / n, rb: ra + ((rb - ra) * (i + 1)) / n });
  }
  return out;
}

// ---------- the part ----------

/** The solved body that a part reads: the body, its rig for the pose, the pose, the lag of the springs, the time, the
 *  volumes (`colliders`) of the parts solved before this one, whether the figure is small (`coarse`: a part may solve
 *  on coarser grids) and the channels of the solve. */
export interface FigureSolve<P extends FigurePose = FigurePose, A extends object = object, K extends string = string> {
  body: Body<P, A, K>;
  R: Rig<A>;
  p: P;
  lag: Lag<K>;
  t: number;
  vols: readonly Vol[];
  coarse: boolean;
  ch: Channels;
}

/** Where a piece draws in a depth-sorted pass of another part (see `PartPiece.join`). */
export interface PieceJoin {
  /** The pass (the `host` of a piece). */
  pass: string;
  /** The member: the pieces of one member draw as one (in the draw order of the pieces), clipped to its capsules. */
  member: string;
  /** The capsules of the piece for the depth sort (figure space). */
  sort: readonly SortPiece[];
}

/**
 * A draw piece of a part: its place in the 2D draw order (low first; the arm layers of `figure/body` are 0..3, so
 * `layer + 0.5` draws over the trunk of that layer), its debug tag, and an index the part uses to tell its pieces
 * apart. Pieces sort by `order`, then by `sub` (default 0: pieces of several parts that alternate at one order, such
 * as a hand under or over its sleeve, arm by arm), then by part, then by index.
 * `join`: the piece draws in the depth-sorted pass of the piece that hosts it (`host`), between its cells, and not
 * at its own order (with no host in the solve, it draws at its order). The host gets the members (`Paint2D.members`).
 */
export interface PartPiece {
  order: number;
  sub?: number;
  tag: PartTag;
  i: number;
  join?: PieceJoin;
  host?: string;
}

/** What a piece's painter gets from the character: the channels of the paint, and the members of a pass that a piece
 *  hosts (each a `PaintLimb` of `clothpaint`: its capsules, its pad, its painter). */
export interface Paint2D {
  ch: Channels;
  members(pass: string): readonly PaintLimb[];
}

/** What a part's GPU painter gets once per figure instance (`PartGpu.build`). */
export interface GpuBuild {
  style: FigureStyle;
  /** The group of the figure instance (figure space). Add own meshes here. */
  group: THREE.Group;
  /** The channels of the instance (the parts before this one built theirs). */
  ch: Channels;
}

/**
 * What a part's GPU painter gets for one draw (`PartGpu.update`). The helpers keep their meshes per instance and key,
 * and show only what this draw asks for.
 */
export interface GpuFrame {
  style: FigureStyle;
  /** The ink factor (`inkScale`), the halftone level (0..1), the device px per unit and the sheet px per unit of this
   *  draw. */
  G: number;
  lv: number;
  px: number;
  scale: number;
  /** A small figure (`CharacterGL` option `coarse`): the helpers take coarser grids. */
  coarse: boolean;
  /** Where the figure is: the canvas transform `m` of the draw, the feet at (x, y), `scale`. */
  at: { m: DOMMatrix; x: number; y: number; scale: number };
  /** The channels of this draw (the parts before this one set theirs). */
  ch: Channels;
  /** The colour of a piece: `base`, or the debug colour of its tag when `pve rig --debug` is on. */
  tint(tag: PartTag, base: RGB): RGB;
  /** A capsule impostor from a to b (radii ra, rb) with the style's ink rim (`ink` units times G; default the
   *  outline width). `o`: a capsule part of the character (`PartGpu.caps`), the normal across it in the picture
   *  (default the bone's), its aux3. */
  cap(a: V3, b: V3, ra: number, rb: number, fill: RGB, ink?: number, o?: { part?: number; n?: readonly number[]; p?: readonly number[] }): void;
  /**
   * A lathe on transform X as a grid (`cols` columns round, `rows` rows from `top` to `bottom`), with an ink hull of
   * `o.hull` units times G (default the outline width). `o.back`: the colour of the faces that turn away (none: the
   * fill on both faces). A coarse figure takes every other column (both of a pair that marks a seam) and half the rows.
   */
  lathe(key: string, L: Lathe, X: Xf, cols: number, rows: number, top: number, bottom: number, fill: (phi: number, y: number) => RGB,
    o?: { hull?: number; back?: RGB }): void;
  /** A polyline `w` units wide (times G), on capsules, `lift` units toward the camera. */
  line(pts: readonly V3[], w: number, col: RGB, lift?: number): void;
  /** The mesh of the instance under `key` (made again when it needs more than `n` vertices), shown on this draw, in
   *  material `mat` (default a flat tint) with an ink hull or none. */
  surf(key: string, n: number, index: () => number[], mat?: THREE.Material, hull?: boolean): Surf;
}

/** The GPU painter of a part: `build` makes its own meshes for one figure instance (none when it uses only the
 *  helpers of `GpuFrame`), `update` sets them (and calls the helpers) for one state. `caps`: GLSL of capsule parts
 *  (`capsuleFrag` of `figure/gpu`: ids 1..8) that its capsules take (`GpuFrame.cap` with a part); the parts of one
 *  character must not share an id. */
export interface PartGpu<S, H = unknown> {
  caps?: string;
  build?(k: GpuBuild): H;
  update(h: H, s: S, f: GpuFrame): void;
}

/** A part of a character. P: the pose (the body fields and the fields of all parts), S: the part's state. */
export interface Part<P extends FigurePose = FigurePose, S = unknown, A extends object = object, K extends string = string> {
  /** The name (the debug tag `part` of its pieces, unless a piece names another). */
  readonly name: string;
  /** The pose fields that the part adds, as `pve rig` settings. */
  readonly params?: Readonly<Record<string, RigParam>>;
  /** The state of the part for one pose. Pure. */
  solve(f: FigureSolve<P, A, K>): S;
  /** The volumes that the parts after this one must stay out of. */
  colliders?(s: S, f: FigureSolve<P, A, K>): readonly Vol[];
  /** The draw pieces of the state, in any order (the character sorts all pieces, see `PartPiece`). None: the part
   *  draws only on the GPU (a prop held in a hand), and has no `paint2d`. */
  pieces?(s: S, f: FigureSolve<P, A, K>): readonly PartPiece[];
  /** Paint one piece. The context is in figure space (units, feet at 0). */
  paint2d?(c: CanvasRenderingContext2D, k: Ink, s: S, piece: PartPiece, f: FigureSolve<P, A, K>, d: Paint2D): void;
  /** The GPU painter (none: the part draws only on Canvas2D). */
  readonly gpu?: PartGpu<S>;
  /** The part's additions to the probe of `pve rig`. */
  probe?(s: S, f: FigureSolve<P, A, K>): Partial<RigProbe>;
}
