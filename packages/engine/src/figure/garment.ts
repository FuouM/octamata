// The garments of a figure: cloth that hangs on the body (skirts, a coat tail, an underskirt), straps and loops hung on
// pins, solved together with the engine cloth (`cloth.ts`) and drawn with a design given as data.
//   garments  `Garment`: a list from the inside out. A `cloth` garment is a lathe rest shape meshed by `latheMesh`; an
//             `offset` garment is a solved garment moved along its normals (an underskirt inside a skirt); a `mesh`
//             garment is a cloth layer that another part draws (a jacket's peplum); a `strap` is a ribbon (`ribbonMesh`);
//             a `loop` is a sheet hung between two pins (`loopSheet`) with a band along its sides and its bottom
//             (`loopBand`). The list order is the layer order: each layer collides with the solved layers inside it.
//             A strap or a loop can instead ride on a garment inside it (`GarmentOn`, `rideOn`): no solve of its own.
//   solve     `solveGarments`: the rest of each garment for one pose (`GarmentRest`: its lathe, pins, sheet or the
//             surface it rides on) and the colliders over time (`legSweep`: the legs from hanging to their pose) give
//             the meshes (`GarmentSolve`). `pinGarments` is the cheap way for a crowd figure: no solve, the rest
//             garments turn with the thighs and are pushed out of the colliders.
//   design    `ClothDesign`: fills by angle (`panels`) and by height (a top band, the hem band), pleat or column lines,
//             stitch lines, the outlines, the lining (the back face). `StrapDesign`, `LoopDesign`: the leather fill,
//             the outline and a card (a keeper, a metal tip) drawn by a Canvas2D painter.
//   2D        `paintGarments`: the cells of the solved meshes in one depth order with the limbs they cover (`paintCloth`).
//   GPU       `GarmentGL`: each cloth garment's design baked once per line weight (`Bake`) on its solved mesh
//             (`garmentFrag`), the straps and loops with their rims and stitches in the shader (`STRAP_FRAG`,
//             `LOOP_FRAG`). A host (`GarmentHost`) gives the meshes and cards of one figure instance.
//   part      `garmentPart`: the garments as a part of a character (`figure/part`).
// Space: the bone space of the frame the garments hang on (`GarmentSolve.X`, a pelvis), figure space after X.
import * as THREE from 'three';
import { ClothLathe, clearOf, latheMesh, offsetCloth, ribbonMesh, solveLayers, type ClothMesh, type LatheMeshOpts, type SolveOpts } from '../cloth';
import { paintCloth, refineGrid, type PaintGrid, type PaintLimb, type Stroke } from '../clothpaint';
import type { Capsule } from '../drape';
import { lerp3, sub3, trace, type Lathe, type V3, type Xf } from '../puppet';
import { TAU } from '../util';
import { rectUV, Bake } from './bake';
import type { BodyLeg, FigurePose } from './body';
import { CARD_FRAG, gridHull, gridIndex, inkFrag, inkSteps, Picture, rank, shader, stripIndex, Surf } from './gpu';
import { inkAt, lw, type Ink } from './ink';
import { CLOTH, TOP_OUTLINE, type FigureSolve, type Part, type PartTag } from './part';
import type { FigureStyle, RGB } from './style';
import { DRAPE, latheVol, type Vol } from './volumes';

// ---------------------------------------------------------------- data

/** An ink of a design: an ink of the style, or a grey (`style.tone(v)`, `style.grey(v)` on the GPU). */
export type GarmentInk = 'ink' | 'paper' | 'accent' | number;

/** A panel of a cloth design: the angles it covers (rest phi, from -pi to pi), its fill, and its line colour (pleat or
 *  column lines on it). `dots`: the fill takes the halftone (the GPU prints it; Canvas2D paints the flat grey `dots`).
 *  `top`: a band of `fill` from the waist down to `to` (a part of the garment's height: a shade under a jacket). */
export interface GarmentPanel {
  phi: readonly [number, number];
  fill: GarmentInk;
  dots?: number;
  line?: GarmentInk;
  top?: { to: number; fill: GarmentInk };
}

/**
 * The design of a cloth garment. The panels cover -pi..pi in order, each from the end of the one before. Heights are
 * parts of the garment (0 at the waist, 1 at the hem).
 *   hem      a band of `fill` from `from` down, with a thin ink line on its top edge.
 *   lines    lines down the columns of the mesh: `pleats` (the inner creases of the knife pleats), or `inner` (every
 *            column but the side ones); `w` units wide, in the colour of the panel they lie on; `to` the hem (they
 *            stop at the hem band and go under it) or the bottom (over the hem band).
 *   stitches dashed lines round the garment at heights `v` (the style's stitch).
 *   seams    the GPU design: an ink line `seams` units wide round each panel (0: none).
 *   edge     the GPU design: the ink line at the bottom of a closed garment, or round the open sides and the bottom of
 *            one cut on `span` (units).
 *   cut      the angles where the 2D painter leaves the outside out: a garment over it there (the 2D painter sorts
 *            cells by their middles, and the outside of a layer a few units inside another would sort through it).
 *   back     the lining (the back face): `plain` the flat `lining`; `design` the design with its ink turned to
 *            `lining` (on Canvas2D the flat lining); `split` `lining` under a dark fill and `light` under a light one.
 *   refine   the painted grid of Canvas2D: each solver cell split into [across, down] cells (`refineGrid`).
 */
export interface ClothDesign {
  panels: readonly GarmentPanel[];
  hem?: { from: number; fill: GarmentInk };
  lines?: { at: 'pleats' | 'inner'; w: number; to: 'hem' | 'bottom' };
  stitches?: readonly { v: number; col: GarmentInk }[];
  seams?: number;
  edge: number;
  cut?: readonly [number, number];
  back: { mode: 'plain' | 'design' | 'split'; lining: GarmentInk; light?: number };
  refine?: readonly [number, number];
}

/** A card on a strap or a loop: a Canvas2D drawing in its own frame (+y along the leather), `box` its rect there, drawn
 *  for leather `w` units wide; `at` the place down a loop's front side (a part of its rows). */
export interface GarmentCard {
  name: string;
  box: readonly [number, number, number, number];
  w: number;
  at?: number;
  art(c: CanvasRenderingContext2D, k: Ink): void;
}

/** The look of a strap or a loop: the leather fill, the 2D outline width (units), the painted grid, a card (a metal tip
 *  at the end of a strap, a keeper on a loop). */
export interface StrapDesign {
  fill: GarmentInk;
  outline: number;
  refine?: readonly [number, number];
  card?: GarmentCard;
}

/** A garment of a list (see the header). `rank`: the draw order of its GPU material among the figure's materials at an
 *  equal depth (default 16 + its place in the list). */
export type Garment =
  | { kind: 'cloth'; name: string; span?: readonly [number, number]; design?: ClothDesign; rank?: number }
  | { kind: 'offset'; name: string; of: string; by: number; dropRows: number; design?: ClothDesign; rank?: number }
  | { kind: 'mesh'; name: string }
  | { kind: 'strap'; name: string; w: number; design?: StrapDesign }
  | { kind: 'loop'; name: string; w: number; design?: StrapDesign };

/** The rest of a garment for one pose: a `cloth` garment's lathe and grid (`span` sets the angles of an open one), an
 *  `offset` garment's lathe, a strap's pins (its middle line), a loop's or a mesh garment's rest sheet; `per` the
 *  solve options of this layer over the shared ones; `on` a strap or a loop that rides on a garment (`GarmentOn`)
 *  instead of its pins or its sheet. */
export interface GarmentRest {
  lathe?: Lathe;
  grid?: LatheMeshOpts;
  pts?: readonly V3[];
  mesh?: ClothMesh;
  per?: SolveOpts;
  on?: GarmentOn;
}

/**
 * A strap or a loop that rides on the solved surface of a cloth garment before it in the list (`on`: a skirt) and
 * has no solve of its own: each frame it is placed on that garment's mesh, so it moves with it and does not go
 * through it. `pts`: its points in the surface's coordinates, each [phi (rest angle), y (rest height), lift (units
 * out along the surface's normal: half the leather's thickness and the gap)]: a strap's middle line (from its pin
 * down), or a loop's sheet (`cols` points a row, row-major, as `loopSheet`). A pleated surface is read over the
 * crests of its pleats (the leather lies across the folds). Points above the surface's first row or below its last
 * run on along its end rows. `pins`: the places of the first row this frame (bone space: a belt on a jacket that
 * moves against the frame); their shift from the surface fades out down to `hold` units of y below the first row.
 */
export interface GarmentOn {
  on: string;
  pts: readonly V3[];
  cols?: number;
  pins?: readonly V3[];
  hold?: number;
}

/** The solved garments: the frame they hang on (bone space to figure space), the mesh of each by name, the lathe of
 *  each cloth and offset garment (its rest lathe over its solved mesh), and the colliders at the pose. */
export interface GarmentSolve {
  X: Xf;
  meshes: Record<string, ClothMesh>;
  lathes: Record<string, ClothLathe>;
  caps: Capsule[];
}

const isCloth = (g: Garment) => g.kind === 'cloth' || g.kind === 'offset' || g.kind === 'mesh';
const need = <T>(v: T | undefined, what: string): T => {
  if (v === undefined) throw new Error(`garment: ${what} is missing`);
  return v;
};

// ---------------------------------------------------------------- solve

/** The rest meshes of the layers that solve (not the offsets, not a strap or a loop that rides on a garment), in list
 *  order, with their names and their own solve options. */
function restLayers(list: readonly Garment[], rests: Readonly<Record<string, GarmentRest>>) {
  const layers: ClothMesh[] = [], per: (SolveOpts | undefined)[] = [], names: string[] = [];
  for (const g of list) {
    if (g.kind === 'offset') continue;
    const r = need(rests[g.name], `the rest of ${g.name}`);
    if (r.on && (g.kind === 'strap' || g.kind === 'loop')) continue;
    names.push(g.name);
    per.push(r.per);
    if (g.kind === 'cloth') {
      const span = g.span ? { phi0: g.span[0], phi1: g.span[1] } : {};
      layers.push(latheMesh(need(r.lathe, `the lathe of ${g.name}`), { ...r.grid, ...span }));
    } else if (g.kind === 'strap') layers.push(ribbonMesh(need(r.pts, `the pins of ${g.name}`), g.w, false));
    else layers.push(need(r.mesh, `the sheet of ${g.name}`));
  }
  return { layers, per, names };
}

/** The garments from the meshes of the layers `names` (solved or pinned): the offset garments on their garments, the
 *  lathes, and the straps and loops placed on the garment they ride on (`margin` out of the colliders `caps`). */
function finishGarments(list: readonly Garment[], X: Xf, rests: Readonly<Record<string, GarmentRest>>, names: readonly string[], solved: readonly ClothMesh[], caps: Capsule[], margin: number): GarmentSolve {
  const meshes: Record<string, ClothMesh> = {}, lathes: Record<string, ClothLathe> = {};
  names.forEach((n, i) => (meshes[n] = solved[i]!));
  for (const g of list) {
    if (g.kind === 'offset') meshes[g.name] = offsetCloth(need(meshes[g.of], `the garment ${g.of} under ${g.name}`), g.by, g.dropRows);
    if (g.kind === 'cloth' || g.kind === 'offset') lathes[g.name] = new ClothLathe(need(rests[g.name]?.lathe, `the lathe of ${g.name}`), meshes[g.name]!);
    const on = rests[g.name]?.on;
    if (on && (g.kind === 'strap' || g.kind === 'loop')) meshes[g.name] = rideOn(need(lathes[on.on], `the garment ${on.on} under ${g.name}`), on, g.kind === 'strap' ? g.w : 0, caps, margin);
  }
  return { X, meshes, lathes, caps };
}

/**
 * Solve a garment list for one pose: X the frame they hang on, `rests` the rest of each garment by name, `motion` the
 * colliders over the replay (bone space of X), `opts` the shared solve options (`solveLayers`). The layers that are
 * not offsets solve from the inside out; an offset garment then follows its garment's solved mesh, and a strap or a
 * loop that rides on a garment (`GarmentOn`) is placed on its solved mesh (`rideOn`).
 */
export function solveGarments(list: readonly Garment[], X: Xf, rests: Readonly<Record<string, GarmentRest>>, motion: (u: number) => Capsule[], opts: SolveOpts): GarmentSolve {
  const { layers, per, names } = restLayers(list, rests);
  return finishGarments(list, X, rests, names, solveLayers(layers, motion, opts, per), motion(1), opts.margin ?? 4);
}

/**
 * The garments of `solveGarments` without a solve, for a crowd figure: each layer keeps its rest shape, swept by the
 * thighs as they turn about the hip joints from hanging to their pose (`pinMesh`), pushed out of the colliders at the
 * pose, then out of the layers before it in the list (`clearOf`, `layerGap` units: a coat tail and a skirt that the
 * thighs sweep apart do not cut each other). A strap is not a layer that others clear. No sway, no folds over a knee, a
 * fraction of the cost. The thighs are the capsules `thighR` and `thighL` of `motion` (`legSweep`): hanging at u = 0,
 * posed at u = 1.
 */
export function pinGarments(list: readonly Garment[], X: Xf, rests: Readonly<Record<string, GarmentRest>>, motion: (u: number) => Capsule[], opts: SolveOpts): GarmentSolve {
  const margin = opts.margin ?? 6, gap = opts.layerGap ?? 3.2, { layers, names } = restLayers(list, rests), caps = motion(1), swings = thighSwings(motion(0), caps, margin);
  const inner: ClothMesh[] = [];
  const pinned = layers.map((l) => {
    const m = pinMesh(l, swings, caps, margin);
    if (inner.length) clearOf(inner, m, gap);
    if (m.cols > 2) inner.push(m);
    return m;
  });
  return finishGarments(list, X, rests, names, pinned, caps, opts.margin ?? 4);
}

/** A thigh's turn about its hip joint from hanging to its pose: the joint H, the unit axis k of the turn, the hanging
 *  direction a, the way t the turn starts to go (k x a), the angle `th` and the radius R the cloth keeps off the thigh
 *  axis (its radius and the margin). */
interface Swing { H: V3; k: V3; a: V3; t: V3; th: number; R: number }

/** The swings of the thighs of a `legSweep` (`rest` its colliders at u = 0, `pose` at u = 1). A thigh that does not
 *  move has none. */
function thighSwings(rest: readonly Capsule[], pose: readonly Capsule[], margin: number): Swing[] {
  const out: Swing[] = [];
  for (const c0 of rest) {
    if (!c0.name?.startsWith('thigh')) continue;
    const c1 = pose.find((c) => c.name === c0.name);
    if (!c1) continue;
    // a hanging thigh's capsule starts a fifth of the way from the hip joint to the knee (`legSweep`)
    const H: V3 = [c0.a[0] - (c0.b[0] - c0.a[0]) * 0.25, c0.a[1] - (c0.b[1] - c0.a[1]) * 0.25, c0.a[2] - (c0.b[2] - c0.a[2]) * 0.25];
    const d0 = sub3(c0.b, H), d1 = sub3(c1.b, H), l0 = Math.hypot(...d0) || 1, l1 = Math.hypot(...d1) || 1;
    const a: V3 = [d0[0] / l0, d0[1] / l0, d0[2] / l0], b: V3 = [d1[0] / l1, d1[1] / l1, d1[2] / l1];
    const kx = a[1] * b[2] - a[2] * b[1], ky = a[2] * b[0] - a[0] * b[2], kz = a[0] * b[1] - a[1] * b[0], sn = Math.hypot(kx, ky, kz);
    if (sn < 1e-4) continue;
    const k: V3 = [kx / sn, ky / sn, kz / sn], t: V3 = [k[1] * a[2] - k[2] * a[1], k[2] * a[0] - k[0] * a[2], k[0] * a[1] - k[1] * a[0]];
    out.push({ H, k, a, t, th: Math.atan2(sn, a[0] * b[0] + a[1] * b[1] + a[2] * b[2]), R: Math.max(c1.r, c1.rb ?? c1.r) + margin });
  }
  return out;
}

/**
 * A rest mesh swept by the thighs: each thigh turns about its hip joint from hanging to its pose, and a point that it
 * passes on the way (ahead of the hanging thigh, behind the posed one, in the thigh's path) turns with it to lie on the
 * thigh's top at its own distance from the joint. A point out to the side along the axis of the turn turns less: all
 * of the way within half the thigh's radius R, none past 1.2 R (a panel that hangs beside the thigh stays). The waist
 * rows lie above the joint: the thigh does not pass them. Then every point goes `margin` out of the colliders.
 */
function pinMesh(m: ClothMesh, swings: readonly Swing[], caps: readonly Capsule[], margin: number): ClothMesh {
  const pos = Float32Array.from(m.pos), n = m.cols * m.rows;
  for (const s of swings) {
    for (let i = 0; i < n; i++) {
      const px = pos[i * 3]! - s.H[0], py = pos[i * 3 + 1]! - s.H[1], pz = pos[i * 3 + 2]! - s.H[2];
      const ax = px * s.k[0] + py * s.k[1] + pz * s.k[2], qx = px - s.k[0] * ax, qy = py - s.k[1] * ax, qz = pz - s.k[2] * ax;
      const ql = Math.hypot(qx, qy, qz);
      if (ql < 1e-3) continue;
      // the angle of the point from the hanging thigh, the way the thigh turns; the angle the thigh's body takes
      const phi = Math.atan2(qx * s.t[0] + qy * s.t[1] + qz * s.t[2], qx * s.a[0] + qy * s.a[1] + qz * s.a[2]);
      const lim = s.th + Math.asin(Math.min(1, s.R / ql));
      if (phi <= 0 || phi >= lim) continue;
      const e = Math.max(0, Math.min(1, (Math.abs(ax) - 0.5 * s.R) / (0.7 * s.R))), turn = (lim - phi) * (1 - e * e * (3 - 2 * e));
      if (turn <= 0) continue;
      const c = Math.cos(turn), sn = Math.sin(turn);
      // q turned about k: q cos + (k x q) sin
      const cx = s.k[1] * qz - s.k[2] * qy, cy = s.k[2] * qx - s.k[0] * qz, cz = s.k[0] * qy - s.k[1] * qx;
      pos[i * 3] = s.H[0] + s.k[0] * ax + qx * c + cx * sn;
      pos[i * 3 + 1] = s.H[1] + s.k[1] * ax + qy * c + cy * sn;
      pos[i * 3 + 2] = s.H[2] + s.k[2] * ax + qz * c + cz * sn;
    }
  }
  pushOut(pos, n, caps, margin);
  return { ...m, pos };
}

/** Push n points (xyz in `pos`) `margin` out of the capsules, each along its shortest way out. */
function pushOut(pos: Float32Array, n: number, caps: readonly Capsule[], margin: number) {
  for (let i = 0; i < n; i++) {
    for (const c of caps) {
      const ax = c.b[0] - c.a[0], ay = c.b[1] - c.a[1], az = c.b[2] - c.a[2];
      const px = pos[i * 3]! - c.a[0], py = pos[i * 3 + 1]! - c.a[1], pz = pos[i * 3 + 2]! - c.a[2];
      const t = Math.max(0, Math.min(1, (px * ax + py * ay + pz * az) / (ax * ax + ay * ay + az * az || 1)));
      const dx = px - ax * t, dy = py - ay * t, dz = pz - az * t, dl = Math.hypot(dx, dy, dz) || 1;
      const R = c.r + ((c.rb ?? c.r) - c.r) * t + margin;
      if (dl >= R) continue;
      pos[i * 3] = pos[i * 3]! + (dx / dl) * (R - dl), pos[i * 3 + 1] = pos[i * 3 + 1]! + (dy / dl) * (R - dl), pos[i * 3 + 2] = pos[i * 3 + 2]! + (dz / dl) * (R - dl);
    }
  }
}

/**
 * The mesh of a strap or a loop that rides on a solved garment `L` (`GarmentOn`): a strap (`w` its width) is a ribbon
 * flat on the surface, its edges `w / 2` along the surface's rings either side of its middle line; a loop (`w` 0) is
 * its sheet as given. Its points stay `margin` out of the colliders at the pose (`caps`): a strap that runs on below a
 * hem over a raised thigh.
 */
export function rideOn(L: ClothLathe, o: GarmentOn, w: number, caps: readonly Capsule[] = [], margin = 0): ClothMesh {
  const at = crestSurface(L), K = o.cols ?? 1, J = o.pts.length / K, N = K * J;
  const mid = new Float32Array(N * 3), tan = new Float32Array(N * 3);
  const p: V3 = [0, 0, 0], a: V3 = [0, 0, 0], b: V3 = [0, 0, 0], c: V3 = [0, 0, 0], d: V3 = [0, 0, 0];
  for (let i = 0; i < N; i++) {
    const [ph, y, lift] = o.pts[i]!;
    at(ph, y, p);
    // the normal: the ring tangent (+phi) across the meridian tangent (down): outward
    at(ph - 0.02, y, a), at(ph + 0.02, y, b), at(ph, y - 4, c), at(ph, y + 4, d);
    const tx = b[0] - a[0], ty = b[1] - a[1], tz = b[2] - a[2], mx = d[0] - c[0], my = d[1] - c[1], mz = d[2] - c[2];
    const nx = ty * mz - tz * my, ny = tz * mx - tx * mz, nz = tx * my - ty * mx;
    const nl = Math.hypot(nx, ny, nz) || 1, tl = Math.hypot(tx, ty, tz) || 1;
    mid[i * 3] = p[0] + (nx / nl) * lift;
    mid[i * 3 + 1] = p[1] + (ny / nl) * lift;
    mid[i * 3 + 2] = p[2] + (nz / nl) * lift;
    tan[i * 3] = tx / tl, tan[i * 3 + 1] = ty / tl, tan[i * 3 + 2] = tz / tl;
  }
  if (o.pins) {
    // the shift of the first row to its pins, faded out down to `hold` below it (smoothstep)
    const hold = o.hold ?? 60;
    for (let k = 0; k < K; k++) {
      const pin = o.pins[k]!, sx = pin[0] - mid[k * 3]!, sy = pin[1] - mid[k * 3 + 1]!, sz = pin[2] - mid[k * 3 + 2]!, y0 = o.pts[k]![1];
      for (let j = 0; j < J; j++) {
        const i = (j * K + k) * 3, e = Math.max(0, Math.min(1, (o.pts[j * K + k]![1] - y0) / hold)), f = 1 - e * e * (3 - 2 * e);
        if (f <= 0) continue;
        mid[i] = mid[i]! + sx * f, mid[i + 1] = mid[i + 1]! + sy * f, mid[i + 2] = mid[i + 2]! + sz * f;
      }
    }
  }
  pushOut(mid, N, caps, margin);
  if (w <= 0) return { cols: K, rows: J, closed: false, pos: mid, phi: Float32Array.from({ length: K }, (_, k) => o.pts[k]![0]) };
  const pos = new Float32Array(J * 6), hw = w * 0.5;
  for (let j = 0; j < J; j++) {
    for (let e = 0; e < 3; e++) {
      pos[j * 6 + e] = mid[j * 3 + e]! - tan[j * 3 + e]! * hw;
      pos[j * 6 + 3 + e] = mid[j * 3 + e]! + tan[j * 3 + e]! * hw;
    }
  }
  return { cols: 2, rows: J, closed: false, pos };
}

/**
 * The surface of a solved garment `L` at rest angle phi and height y (`(phi, y, out)` writes the point to `out`): its
 * columns and rows interpolated as `ClothLathe.local` does, a pleated mesh over the crests of its pleats only (its
 * `pleat` +1 columns), and run on along its end rows above the first row and below the last.
 */
export function crestSurface(L: ClothLathe): (phi: number, y: number, out: V3) => V3 {
  const { cols: K, rows: J, closed, pos, pleat } = L.mesh, ph = L.mesh.phi;
  const cs: number[] = [];
  for (let k = 0; k < K; k++) if (!pleat || pleat[k]! > 0) cs.push(k);
  const angle = (k: number) => (ph ? ph[k]! : -Math.PI + (TAU * k) / (closed ? K : K - 1));
  const n = cs.length, a0 = angle(cs[0]!), dy = (L.y1 - L.y0) / (J - 1);
  return (phi, y, out) => {
    // the two crests either side of phi and the part of the way between them
    let i = 0, u: number;
    if (closed) {
      const f = ((((phi - a0) % TAU) + TAU) % TAU);
      while (i < n - 1 && angle(cs[i + 1]!) - a0 <= f) i++;
      const lo = angle(cs[i]!) - a0, hi = i < n - 1 ? angle(cs[i + 1]!) - a0 : TAU;
      u = (f - lo) / (hi - lo || 1);
    } else {
      while (i < n - 2 && angle(cs[i + 1]!) <= phi) i++;
      u = Math.max(0, Math.min(1, (phi - angle(cs[i]!)) / (angle(cs[i + 1]!) - angle(cs[i]!) || 1)));
    }
    const k0 = cs[i]!, k1 = cs[(i + 1) % n]!;
    const g = (y - L.y0) / dy, j0 = Math.max(0, Math.min(J - 2, Math.floor(g))), v = g - j0;
    for (let e = 0; e < 3; e++) {
      const r0 = pos[(j0 * K + k0) * 3 + e]! + (pos[(j0 * K + k1) * 3 + e]! - pos[(j0 * K + k0) * 3 + e]!) * u;
      const r1 = pos[((j0 + 1) * K + k0) * 3 + e]! + (pos[((j0 + 1) * K + k1) * 3 + e]! - pos[((j0 + 1) * K + k0) * 3 + e]!) * u;
      out[e] = r0 + (r1 - r0) * v;
    }
    return out;
  };
}

/** Where a thigh leaves the hip volume, as a part of the way from the hip joint H to the knee K: 0.2 for a thigh that
 *  hangs down (the cloth covers its top), 0.38 for one raised level to the waist (its root lives inside the hips). */
export function thighRoot(H: V3, K: V3): V3 {
  const down = Math.max(0, Math.min(1, (K[1] - H[1]) / (Math.hypot(K[0] - H[0], K[1] - H[1], K[2] - H[2]) || 1)));
  return lerp3(H, K, 0.2 + 0.18 * (1 - down));
}

/** Rotate vector `d0` toward `d1` by fraction `u` along the great-circle arc (keeps the length, cuts no chord). */
function slerpDir(d0: V3, d1: V3, u: number): V3 {
  const l0 = Math.hypot(d0[0], d0[1], d0[2]) || 1, l1 = Math.hypot(d1[0], d1[1], d1[2]) || 1;
  const a0: V3 = [d0[0] / l0, d0[1] / l0, d0[2] / l0], a1: V3 = [d1[0] / l1, d1[1] / l1, d1[2] / l1];
  const dot = Math.max(-1, Math.min(1, a0[0] * a1[0] + a0[1] * a1[1] + a0[2] * a1[2]));
  const L = l0 + (l1 - l0) * u;
  if (dot > 0.9995) return [a0[0] * L, a0[1] * L, a0[2] * L];
  const om = Math.acos(dot), so = Math.sin(om);
  const w0 = Math.sin((1 - u) * om) / so, w1 = Math.sin(u * om) / so;
  return [(a0[0] * w0 + a1[0] * w1) * L, (a0[1] * w0 + a1[1] * w1) * L, (a0[2] * w0 + a1[2] * w1) * L];
}

/** The radii of the leg colliders: the thigh (at its root, at the knee) and the shin (at the knee, at the ankle). */
export interface LegRadii {
  thigh: readonly [number, number];
  shin: readonly [number, number];
}

/**
 * The colliders of a cloth replay (bone space of the frame, `Xi` its inverse): the `fixed` capsules, then each leg
 * from hanging straight down to its pose, its thigh and its shin turned along great circles over the replay (smooth at
 * both ends), the thigh from where it leaves the hips (`thighRoot`: its root lives inside the hips and must not push
 * the waist rows of the cloth up). The capsules are named `thighR`, `shinR`, `thighL`, `shinL`.
 */
export function legSweep(legs: readonly Pick<BodyLeg, 's' | 'l'>[], Xi: Xf, fixed: readonly Capsule[], r: LegRadii): (u: number) => Capsule[] {
  const legData = legs.map((l) => {
    const H = Xi.apply(l.l.a), K = Xi.apply(l.l.b), A = Xi.apply(l.l.c);
    const tLen = Math.hypot(K[0] - H[0], K[1] - H[1], K[2] - H[2]) || 1;
    const sLen = Math.hypot(A[0] - K[0], A[1] - K[1], A[2] - K[2]) || 1;
    const restThigh: V3 = [0, tLen, 0], poseThigh = sub3(K, H);
    const restShin: V3 = [0, sLen, 0], poseShin = sub3(A, K);
    const side = l.s < 0 ? 'R' : 'L';
    return { H, restThigh, poseThigh, restShin, poseShin, side };
  });
  return (u: number): Capsule[] => {
    const e = u * u * (3 - 2 * u);
    const out: Capsule[] = [...fixed];
    for (const l of legData) {
      const td = slerpDir(l.restThigh, l.poseThigh, e);
      const K: V3 = [l.H[0] + td[0], l.H[1] + td[1], l.H[2] + td[2]];
      const sd = slerpDir(l.restShin, l.poseShin, e);
      const A: V3 = [K[0] + sd[0], K[1] + sd[1], K[2] + sd[2]];
      const tl = Math.hypot(td[0], td[1], td[2]) || 1, f = 0.2 + 0.18 * (1 - Math.max(0, Math.min(1, td[1] / tl)));
      out.push({ a: [l.H[0] + td[0] * f, l.H[1] + td[1] * f, l.H[2] + td[2] * f], b: K, r: r.thigh[0], rb: r.thigh[1], name: `thigh${l.side}` });
      out.push({ a: K, b: A, r: r.shin[0], rb: r.shin[1], name: `shin${l.side}` });
    }
    return out;
  };
}

/**
 * A loop's cloth at rest: one sheet hung between two pins (`a` the front pin, `b` the back pin), not a ribbon round the
 * loop. `rest` is the loop's middle line at rest, from the front pin down and up again to the back pin (an even
 * number of points: the first half is the front arm, the second the back arm). The sheet's first column is the front
 * arm, its last the back arm, each sampled at `rows` points by length down to `reach` of the arm; the columns between
 * go round the body (angle and radius between the arms'). An arm moves with its pin, half as much at its bottom. Row
 * 0 hangs between the pins (the solver pins it).
 */
export function loopSheet(rest: readonly V3[], a: V3, b: V3, cols = 3, rows = 4, reach = 0.7): ClothMesh {
  const n = rest.length / 2;
  const arm = (pts: readonly V3[], e: V3, e2: V3): V3[] => {
    const len = [0];
    for (let i = 1; i < pts.length; i++) len.push(len[i - 1]! + Math.hypot(pts[i]![0] - pts[i - 1]![0], pts[i]![1] - pts[i - 1]![1], pts[i]![2] - pts[i - 1]![2]));
    return Array.from({ length: rows }, (_, j) => {
      const v = j / (rows - 1), L = v * len[len.length - 1]! * reach;
      let i = 0;
      while (i < pts.length - 2 && len[i + 1]! < L) i++;
      const t = (L - len[i]!) / (len[i + 1]! - len[i]! || 1), p = lerp3(pts[i]!, pts[i + 1]!, t);
      return [p[0] + e[0] * (1 - v) + e2[0] * v, p[1] + e[1] * (1 - v) + e2[1] * v, p[2] + e[2] * (1 - v) + e2[2] * v];
    });
  };
  const e0 = sub3(a, rest[0]!), e1 = sub3(b, rest[rest.length - 1]!), em = lerp3(e0, e1, 0.5);
  const front = arm(rest.slice(0, n), e0, em), back = arm(rest.slice(n).reverse(), e1, em);
  const pos = new Float32Array(cols * rows * 3), phi = new Float32Array(cols);
  for (let j = 0; j < rows; j++) {
    const F = front[j]!, B = back[j]!;
    const pF = Math.atan2(F[0], F[2]), pB = Math.atan2(B[0], B[2]), rF = Math.hypot(F[0], F[2]), rB = Math.hypot(B[0], B[2]);
    for (let k = 0; k < cols; k++) {
      const u = k / (cols - 1), ph = pF + (pB - pF) * u, r = rF + (rB - rF) * u, o = (j * cols + k) * 3;
      if (j === 0) phi[k] = ph;
      pos[o] = r * Math.sin(ph);
      pos[o + 1] = F[1] + (B[1] - F[1]) * u;
      pos[o + 2] = r * Math.cos(ph);
    }
  }
  return { cols, rows, closed: false, pos, phi };
}

/**
 * A loop's band on its sheet: for each point of a grid of the sheet (cols x rows, row-major, in one space), its
 * distances along the cloth to the front side, the back side and the bottom. A point closer than the band's width to
 * one of them is leather, the rest is the opening.
 */
export function loopBand(pts: readonly V3[], cols: number, rows: number): { front: Float32Array; back: Float32Array; bottom: Float32Array } {
  const N = cols * rows, front = new Float32Array(N), back = new Float32Array(N), bottom = new Float32Array(N);
  const d = (i: number, k: number) => Math.hypot(pts[i]![0] - pts[k]![0], pts[i]![1] - pts[k]![1], pts[i]![2] - pts[k]![2]);
  for (let j = 0; j < rows; j++) {
    for (let k = 1; k < cols; k++) front[j * cols + k] = front[j * cols + k - 1]! + d(j * cols + k, j * cols + k - 1);
    for (let k = cols - 2; k >= 0; k--) back[j * cols + k] = back[j * cols + k + 1]! + d(j * cols + k, j * cols + k + 1);
  }
  for (let j = rows - 2; j >= 0; j--) for (let k = 0; k < cols; k++) bottom[j * cols + k] = bottom[(j + 1) * cols + k]! + d(j * cols + k, (j + 1) * cols + k);
  return { front, back, bottom };
}

// ---------------------------------------------------------------- inks

/** The CSS colour of an ink. */
export const garmentCss = (st: FigureStyle, c: GarmentInk): string => (typeof c === 'number' ? st.tone(c) : st[c]);
/** The sheet bytes of an ink. */
export const garmentBytes = (st: FigureStyle, c: GarmentInk): RGB => (typeof c === 'number' ? st.grey(c) : st.bytes[c]);
/** Whether an ink is light: its darkest channel over a half (the GPU's test of the baked design for a `split` lining). */
const light = (st: FigureStyle, c: GarmentInk) => Math.min(...garmentBytes(st, c)) > 0.5;

/** The panel of a design at rest angle phi: panel i holds phi from its start to the start of the next, the last one
 *  every phi from its start on (the panels cover -pi..pi in order). */
function panelAt(d: ClothDesign, phi: number): GarmentPanel {
  const ps = d.panels;
  for (let i = 0; i + 1 < ps.length; i++) if (phi < ps[i]!.phi[1]) return ps[i]!;
  return ps[ps.length - 1]!;
}

/** Check that the panels of a design cover -pi..pi in order, each from the end of the one before. */
function checkPanels(name: string, d: ClothDesign) {
  const ps = d.panels;
  const ok = ps.length > 0 && ps[0]!.phi[0] === -Math.PI && ps[ps.length - 1]!.phi[1] === Math.PI && ps.every((p, i) => i === 0 || p.phi[0] === ps[i - 1]!.phi[1]);
  if (!ok) throw new Error(`garment ${name}: the panels must cover -pi..pi in order`);
}

// ---------------------------------------------------------------- Canvas2D

/** The options of `paintGarments`: the limbs to sort with the cells (`paintCloth`), the depth gap of the layers, and
 *  which cells to keep (a middle point of a cell in bone space, and whether it is a strap or a loop's): a second pass
 *  over another piece takes only the cells in front of it. */
export interface GarmentPaint {
  limbs?: readonly PaintLimb[];
  gap: number;
  keep?: (q: V3, strap: boolean) => boolean;
}

/** The points of a mesh as a list. */
const meshPts = (m: ClothMesh): V3[] => {
  const N = m.cols * m.rows, raw: V3[] = new Array(N);
  for (let i = 0; i < N; i++) raw[i] = [m.pos[i * 3]!, m.pos[i * 3 + 1]!, m.pos[i * 3 + 2]!];
  return raw;
};

/**
 * Paint the solved garments of `list` that have a design, and the limbs, in one depth order on Canvas2D (figure space,
 * ink context k). The cloth garments and the mesh garments take the layers 0, 1, 2.. from the inside out; the straps
 * and the loops lie on the top layer after them. Returns the cycle breaks of the order (`paintCloth`).
 */
export function paintGarments(c: CanvasRenderingContext2D, k: Ink, list: readonly Garment[], S: GarmentSolve, o: GarmentPaint): number {
  const st = k.style, X = S.X, mirror = X.det() < 0, keep = o.keep, css = (i: GarmentInk) => garmentCss(st, i);
  // the middle of cell (K, J) of a grid: on the diagonal from its first corner
  const mid = (local: readonly V3[], cols: number, K: number, J: number) => lerp3(local[J * cols + K]!, local[(J + 1) * cols + ((K + 1) % cols)]!, 0.5);
  const cloth = (m: ClothMesh, layer: number, d: ClothDesign): PaintGrid => {
    const [SC, SR] = d.refine ?? [1, 3];
    const g = refineGrid(meshPts(m), m.cols, m.rows, m.closed, SC, SR), Rr = g.rows, local = g.pts;
    const pts = local.map((q) => X.apply(q));
    // the rest angle of fine column K (the coarse columns' angles, between them on a line)
    const phi = (K: number) => {
      const kk = Math.floor(K / SC), t = (K % SC) / SC, a = m.phi?.[kk % m.cols] ?? 0;
      const b = kk + 1 < m.cols ? m.phi?.[kk + 1] ?? a : a + TAU / m.cols;
      return a + (b - a) * t;
    };
    // down the garment, 0 at the waist and 1 at the hem
    const v = (J: number) => J / (Rr - 1);
    const hemFrom = d.hem?.from ?? Infinity, near = 0.5 / (Rr - 1);
    const lining = (K: number) => {
      const b = d.back;
      return css(b.mode === 'split' && light(st, panelAt(d, phi(K + 0.5)).fill) ? need(b.light, 'the light lining of a split back') : b.lining);
    };
    const onLine = (K: number) => d.lines!.at === 'pleats' ? K % SC === 0 && m.pleat?.[K / SC] === -1 : K % SC === 0 && K > 0 && K < g.cols - 1;
    const lineW = d.lines ? lw(k, d.lines.w) : 0, stitchW = lw(k, st.stitch.w), dash = [lw(k, st.stitch.dash[0]), lw(k, st.stitch.dash[1])] as const;
    return {
      pts, cols: g.cols, rows: Rr, closed: m.closed, layer, mirror,
      fill: (K, J, out) => {
        if (keep && !keep(mid(local, g.cols, K, J), false)) return null;
        if (!out) return lining(K);
        const ph = phi(K + 0.5);
        if (d.cut && ph > d.cut[0] && ph < d.cut[1]) return null;
        if (v(J + 0.5) > hemFrom) return css(d.hem!.fill);
        const pn = panelAt(d, ph);
        if (pn.top && v(J + 0.5) < pn.top.to) return css(pn.top.fill);
        return pn.dots !== undefined ? st.tone(pn.dots) : css(pn.fill);
      },
      edge: (kind, K, J, out): Stroke | null => {
        if (!out) return null;
        if (kind === 'row') {
          if (Math.abs(v(J) - hemFrom) < near) return { w: lw(k, st.lt), col: st.ink };
          const s = d.stitches?.find((x) => Math.abs(v(J) - x.v) < near);
          return s ? { w: stitchW, col: css(s.col), dash } : null;
        }
        if (!d.lines || !onLine(K) || (d.lines.to === 'hem' && v(J) >= hemFrom)) return null;
        return { w: lineW, col: css(panelAt(d, phi(K)).line ?? 'ink') };
      },
      outline: { w: lw(k, st.lw), col: st.ink },
      fold: { w: lw(k, st.lt), col: st.ink },
    };
  };
  const strap = (m: ClothMesh, layer: number, d: StrapDesign, band?: number): PaintGrid => {
    const [SC, SR] = d.refine ?? [1, 3];
    const g = refineGrid(meshPts(m), m.cols, m.rows, false, SC, SR), local = g.pts, pts = local.map((q) => X.apply(q));
    const fill = css(d.fill);
    let hole: ((k: number, j: number) => boolean) | undefined;
    if (band !== undefined) {
      const b = loopBand(local, g.cols, g.rows);
      const at = (a: Float32Array, kk: number, j: number) => (a[j * g.cols + kk]! + a[j * g.cols + kk + 1]! + a[(j + 1) * g.cols + kk]! + a[(j + 1) * g.cols + kk + 1]!) / 4;
      hole = (kk, j) => Math.min(at(b.front, kk, j), at(b.back, kk, j), at(b.bottom, kk, j)) > band;
    }
    return {
      pts, cols: g.cols, rows: g.rows, closed: false, layer, onTop: true, mirror, ...(hole ? { hole } : {}),
      fill: (kk, j) => {
        if (hole?.(kk, j)) return null;
        if (!keep) return fill;
        return keep(mid(local, g.cols, kk, j), true) ? fill : null;
      },
      outline: { w: lw(k, d.outline), col: st.ink },
      fold: null,
    };
  };
  const grids: PaintGrid[] = [];
  const top = list.filter(isCloth).length;
  let layer = 0;
  for (const g of list) {
    if ((g.kind === 'cloth' || g.kind === 'offset') && g.design) grids.push(cloth(need(S.meshes[g.name], g.name), layer, g.design));
    if ((g.kind === 'strap' || g.kind === 'loop') && g.design) grids.push(strap(need(S.meshes[g.name], g.name), top, g.design, g.kind === 'loop' ? g.w : undefined));
    if (isCloth(g)) layer++;
  }
  return paintCloth(c, grids, o.limbs ?? [], o.gap);
}

// ---------------------------------------------------------------- GPU

/**
 * The fragment shader of a cloth garment: its baked design (aux.xy) with the static halftone (mask r) and the view
 * bands (aux.z: the angle from the middle of the side that faces the camera; mask g: the dots band on white, mask b:
 * the tone band on black). A back face is the lining: uBack, or with uBackArt 1 the design with its ink turned to
 * uBack, or with uBackArt 2 uBack under the dark design and the grey `light` under the light design.
 */
export const garmentFrag = (style: FigureStyle, light: number) => /* glsl */ `
uniform sampler2D uCol;
uniform sampler2D uMask;
uniform vec3 uBack;
uniform float uBackDots;
uniform float uBackArt;
uniform vec4 uBand;
uniform float uBandTone;
in vec4 vAux;
out vec4 fragColor;
${style.glsl.dots}
void main() {
  float lv = vAux.w;
  vec3 col = texture(uCol, vAux.xy).rgb;
  if (!gl_FrontFacing) {
    if (uBackArt > 1.5) fragColor = vec4(min(col.r, min(col.g, col.b)) > 0.5 ? vec3(${(Math.round(light * 255) / 255).toFixed(4)}) : uBack, 1.0);
    else if (uBackArt > 0.5) fragColor = vec4(max(col.r, max(col.g, col.b)) < 0.05 ? uBack : col, 1.0);
    else fragColor = vec4(uBackDots > 0.5 ? shade(uBack, lv) : uBack, 1.0);
    return;
  }
  vec4 m = texture(uMask, vAux.xy);
  float u = vAux.z;
  if (m.r > 0.5) col = shade(col, lv);
  if (m.g > 0.5 && u > uBand.x && u < uBand.y) col = shade(col, lv);
  if (m.b > 0.5 && u > uBand.z && u < uBand.w) col = vec3(uBandTone);
  fragColor = vec4(col, 1.0);
}`;
/** A strap: aux.x the length along it, aux.y across (-1..1), aux.z its half width (with the outer half of the ink),
 *  aux.w its whole length; aux2.x the half width of the stitch. Ink edges and ends, a white dashed stitch down it. */
export const STRAP_FRAG = /* glsl */ `
uniform float uG;
uniform vec3 uRed;
in vec4 vAux;
in vec4 vAux2;
out vec4 fragColor;
void main() {
  float e = (1.0 - abs(vAux.y)) * vAux.z;
  vec3 col = uRed;
  if (e < 1.8 * uG || vAux.x < 0.9 * uG || vAux.x > vAux.w - 0.9 * uG) col = vec3(0.0);
  else if (abs(vAux.y) * vAux.z < vAux2.x && mod(vAux.x, 8.0 * uG) < 3.0 * uG) col = vec3(1.0);
  fragColor = vec4(col, 1.0);
}`;
/** A loop's sheet (`loopBand`): aux.x, aux.y, aux.z the distances along the cloth to its front side, back side and
 *  bottom, aux.w the band's width; aux2.x the half width of the stitch. Leather within the band (ink on its outer edge
 *  and along the opening), the opening discarded. */
export const LOOP_FRAG = /* glsl */ `
uniform float uG;
uniform vec3 uRed;
in vec4 vAux;
in vec4 vAux2;
out vec4 fragColor;
void main() {
  float d = min(min(vAux.x, vAux.y), vAux.z), W = vAux.w;
  if (d > W + 0.9 * uG) discard;
  vec3 col = uRed;
  // along the band: down an arm, or round the bottom
  float t = vAux.z < min(vAux.x, vAux.y) ? vAux.x : vAux.z;
  if (d < 1.2 * uG || d > W - 0.9 * uG) col = vec3(0.0);
  else if (abs(d - 0.5 * W) < vAux2.x && mod(t, 8.0 * uG) < 3.0 * uG) col = vec3(1.0);
  fragColor = vec4(col, 1.0);
}`;

/** What a GPU garment painter draws into: the meshes and the picture cards of one figure instance. */
export interface GarmentHost {
  /** A surface of the instance by key (`n` vertices, its index made once), shown for this draw, with `mat` and with an
   *  ink hull or without. */
  surf(key: string, n: number, index: () => number[], mat: THREE.Material, hull: boolean): Surf;
  /** A picture card in slot `slot`: the drawing `paint` (painted once per `key`, `box` in its units at `k` px a unit),
   *  its box at `o` with local x along `ex` and y along `ey`, at depth z. */
  card(slot: string, key: string, box: readonly [number, number, number, number], k: number, paint: (g: CanvasRenderingContext2D) => void,
    o: V3, ex: readonly number[], ey: readonly number[], z: number): void;
}

/** One draw: the ink factor `G`, device px a unit, the halftone level (0..1), the width of the ink hull (units). */
export interface GarmentFrame {
  G: number;
  px: number;
  lv: number;
  hull: number;
}

/** The materials of the garments of one figure instance by garment name (their uniforms differ per draw). */
export type GarmentMats = Record<string, THREE.ShaderMaterial>;

/** The rest y of row j of a cloth mesh of `rows` rows: the garment's rows spread from y0 to y1 of its lathe. */
const rowY = (L: ClothLathe, j: number, rows: number) => L.y0 + ((L.y1 - L.y0) * j) / (rows - 1);

/**
 * The GPU painter of a garment list for one renderer: the bakes of the cloth designs (once per garment, resolution,
 * line weight and mesh grid), the materials of each figure instance (`materials`), and `draw`.
 */
export class GarmentGL {
  private bakes = new Map<string, Bake>();

  constructor(readonly style: FigureStyle, readonly list: readonly Garment[]) {
    for (const g of list) if ((g.kind === 'cloth' || g.kind === 'offset') && g.design) checkPanels(g.name, g.design);
  }

  /** The materials of one figure instance: a cloth garment's (`garmentFrag`, its lining by `back`), a strap's or a
   *  loop's (`STRAP_FRAG`, `LOOP_FRAG`: its fill), each of a garment that has a design. */
  materials(): GarmentMats {
    const st = this.style, mats: GarmentMats = {};
    this.list.forEach((g, i) => {
      if ((g.kind === 'cloth' || g.kind === 'offset') && g.design) {
        const b = g.design.back, mode = b.mode === 'plain' ? 0 : b.mode === 'design' ? 1 : 2;
        mats[g.name] = rank(shader(garmentFrag(st, b.light ?? 0), THREE.DoubleSide, {
          uCol: { value: null }, uMask: { value: null }, uBack: { value: new THREE.Color(...garmentBytes(st, b.lining)) }, uBackDots: { value: 0 },
          uBackArt: { value: mode }, uBand: { value: new THREE.Vector4(9, 9, 9, 9) }, uBandTone: { value: Math.round(0.3 * 255) / 255 },
        }), g.rank ?? 16 + i);
      } else if ((g.kind === 'strap' || g.kind === 'loop') && g.design) {
        mats[g.name] = rank(shader(g.kind === 'strap' ? STRAP_FRAG : LOOP_FRAG, THREE.DoubleSide, {
          uG: { value: 1 }, uRed: { value: new THREE.Color(...garmentBytes(st, g.design.fill)) },
        }), 13);
      }
    });
    return mats;
  }

  /** The baked design of a cloth garment for its solved lathe and mesh. */
  private bake(g: { name: string; span?: readonly [number, number]; design?: ClothDesign }, L: ClothLathe, res: number, gq: number): Bake {
    const M = L.mesh, key = `${g.name}|${res}|${gq.toFixed(3)}|${M.cols}x${M.rows}`;
    let b = this.bakes.get(key);
    if (!b) {
      b = new Bake(L, L.y0, L.y1, res, gq, M.rows);
      paintDesign(b, this.style, need(g.design, g.name), M, L.y0, L.y1, g.span);
      b.done();
      this.bakes.set(key, b);
    }
    return b;
  }

  /** Draw the solved garments (`names`: those of the list, default all that have a design) into the host. */
  draw(host: GarmentHost, mats: GarmentMats, S: GarmentSolve, f: GarmentFrame, names?: readonly string[]) {
    const st = this.style, G = f.G, { gq, sR, res, ck } = inkSteps(G, f.px), X = S.X;
    for (const g of this.list) if ((g.kind === 'strap' || g.kind === 'loop') && g.design) mats[g.name]!.uniforms.uG!.value = G;
    const PAPER = st.bytes.paper;
    for (const g of this.list) {
      if (names && !names.includes(g.name)) continue;
      if ((g.kind === 'cloth' || g.kind === 'offset') && g.design) {
        // the garment as it is solved: the mesh's own vertices on the frame, the design at the rest angle of its
        // columns and its row's rest y (`rowY`). A closed ring repeats its first column a turn on, for the texture's seam
        const L = need(S.lathes[g.name], g.name), M = L.mesh, bk = this.bake(g, L, res, gq), mat = mats[g.name]!;
        mat.uniforms.uCol!.value = bk.colTex;
        mat.uniforms.uMask!.value = bk.maskTex;
        const K = M.cols, rows = M.rows, nc = M.closed ? K + 1 : K;
        const phis = Array.from({ length: nc }, (_, i) => (M.phi?.[i % K] ?? -Math.PI + (TAU * (i % K)) / K) + (i === K ? TAU : 0));
        const s = host.surf(`${g.name}|${K}x${rows}`, nc * rows, () => gridIndex(nc, rows), mat, true);
        for (let j = 0; j < rows; j++) {
          const y = rowY(L, j, rows), v0 = bk.v(y);
          for (let i = 0; i < nc; i++) {
            const o = (j * K + (i % K)) * 3, v = j * nc + i;
            const q = X.apply([M.pos[o]!, M.pos[o + 1]!, M.pos[o + 2]!]);
            s.p(v, q[0], q[1], q[2]);
            s.c(v, PAPER);
            s.a(v, bk.u(phis[i]!, y), v0, 0, f.lv, s.aux);
          }
        }
        gridHull(s, X, phis, rows, f.hull, true);
        s.done();
      } else if (g.kind === 'strap' && g.design) this.strap(host, mats, S, g.name, g.design, G, gq, sR, ck);
      else if (g.kind === 'loop' && g.design) this.loop(host, mats, S, g.name, g.w, g.design, G, gq, sR, ck);
    }
  }

  /** A card along the leather at q (pr the point before it along the leather, h the half of the leather across). */
  private card(host: GarmentHost, c: GarmentCard, q: V3, pr: V3, h: V3, gq: number, sR: number, ck: number) {
    const dl = Math.hypot(q[0] - pr[0], q[1] - pr[1]) || 1, dy = [(q[0] - pr[0]) / dl, (q[1] - pr[1]) / dl];
    const wk = Math.hypot(h[0], h[1]) / (c.w / 2);
    host.card(c.name, `${c.name}|${gq.toFixed(3)}|${ck}`, c.box, ck * 2, (g) => c.art(g, inkAt(this.style, sR)), q, [dy[1]! * wk, -dy[0]! * wk], dy, q[2] + 1.5);
  }

  /** A strap: the two-column mesh of the solve, a row down its length. Each edge goes out by half the ink line (the 2D
   *  strokes the outline on the edge); the depth test puts a piece in front of the body or behind it. */
  private strap(host: GarmentHost, mats: GarmentMats, S: GarmentSolve, name: string, d: StrapDesign, G: number, gq: number, sR: number, ck: number) {
    const M = need(S.meshes[name], name), X = S.X;
    const mid = (j: number): V3 => {
      const o = j * 6;
      return X.apply([(M.pos[o]! + M.pos[o + 3]!) / 2, (M.pos[o + 1]! + M.pos[o + 4]!) / 2, (M.pos[o + 2]! + M.pos[o + 5]!) / 2]);
    };
    // the half of the ribbon across row j (figure space, from its middle to column 1) and its half width (units)
    const across = (j: number): [V3, number] => {
      const o = j * 6, a = X.apply([M.pos[o]!, M.pos[o + 1]!, M.pos[o + 2]!]), c = X.apply([M.pos[o + 3]!, M.pos[o + 4]!, M.pos[o + 5]!]);
      const h: V3 = [(c[0] - a[0]) / 2, (c[1] - a[1]) / 2, (c[2] - a[2]) / 2];
      return [h, Math.hypot(h[0], h[1], h[2]) || 1e-6];
    };
    const n = Math.min(M.rows, 32), sr = host.surf(name, 64, () => stripIndex(32), mats[name]!, false);
    const ms = Array.from({ length: n }, (_, j) => mid(j));
    let len = 0;
    const lens = ms.map((q, j) => (len += j ? Math.hypot(q[0] - ms[j - 1]![0], q[1] - ms[j - 1]![1], q[2] - ms[j - 1]![2]) : 0));
    for (let j = 0; j < n; j++) {
      const q = ms[j]!, [h, hl] = across(j), ext = hl + 0.9 * G, wk = Math.min(1, Math.hypot(h[0], h[1]) / hl);
      for (const [i, sg] of [[0, -1], [1, 1]] as const) {
        sr.p(2 * j + i, q[0] + (sg * h[0] * ext) / hl, q[1] + (sg * h[1] * ext) / hl, q[2] + (sg * h[2] * ext) / hl);
        sr.a(2 * j + i, lens[j]!, sg, ext, len);
        sr.a(2 * j + i, 0.45 * 0.9 * Math.max(0.3, wk) * G, 0, 0, 0, sr.aux2);
      }
    }
    sr.done((n - 1) * 6);
    // the card at the end of the strap (a metal tip), as wide as the leather there
    if (d.card) {
      const e = M.rows - 1;
      this.card(host, d.card, mid(e), mid(e - 1), across(e)[0], gq, sR, ck);
    }
  }

  /** A loop: its sheet as solved, the band along its sides and bottom in the shader (`loopBand`), and its card (a
   *  keeper) half the band in from the front side at `card.at` of its rows. */
  private loop(host: GarmentHost, mats: GarmentMats, S: GarmentSolve, name: string, W: number, d: StrapDesign, G: number, gq: number, sR: number, ck: number) {
    const LM = need(S.meshes[name], name), LX = S.X, lc = LM.cols, lr = LM.rows;
    const lLocal: V3[] = Array.from({ length: lc * lr }, (_, i) => [LM.pos[i * 3]!, LM.pos[i * 3 + 1]!, LM.pos[i * 3 + 2]!]);
    const lBand = loopBand(lLocal, lc, lr), ls = host.surf(`${name}|${lc}x${lr}`, lc * lr, () => gridIndex(lc, lr), mats[name]!, false);
    lLocal.forEach((q0, v) => {
      const q = LX.apply(q0);
      ls.p(v, q[0], q[1], q[2]);
      ls.a(v, lBand.front[v]!, lBand.back[v]!, lBand.bottom[v]!, W);
      ls.a(v, 0.45 * 0.9 * G, 0, 0, 0, ls.aux2);
    });
    ls.done();
    if (!d.card) return;
    const j = Math.round((lr - 1) * need(d.card.at, `the place of the card of ${name}`)), at = (jj: number): V3 => {
      const a = lLocal[jj * lc]!, b = lLocal[jj * lc + 1]!, w = Math.min(1, W / 2 / (Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]) || 1));
      return LX.apply([a[0] + (b[0] - a[0]) * w, a[1] + (b[1] - a[1]) * w, a[2] + (b[2] - a[2]) * w]);
    };
    const a = LX.apply(lLocal[j * lc]!), b = LX.apply(lLocal[j * lc + 1]!), bl = Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]) || 1;
    const h: V3 = [((b[0] - a[0]) / bl) * (W / 2), ((b[1] - a[1]) / bl) * (W / 2), ((b[2] - a[2]) / bl) * (W / 2)];
    this.card(host, d.card, at(j), at(j - 1), h, gq, sR, ck);
  }
}

/**
 * Paint a cloth design into its bake (the rest coordinates of mesh M: rows from y0 to y1). Each panel: its fill (and
 * its halftone mask), its top band, the lines that stop at the hem, the hem band and its line (on the garment's
 * `span`), the stitches, the lines over the hem, its seam. Then the edge: the bottom of a closed garment, the sides and
 * the bottom of an open one.
 */
function paintDesign(b: Bake, st: FigureStyle, d: ClothDesign, M: ClothMesh, y0: number, y1: number, span?: readonly [number, number]) {
  const css = (i: GarmentInk) => garmentCss(st, i), hem = d.hem ? y0 + (y1 - y0) * d.hem.from : y1;
  const [s0, s1] = span ?? [-Math.PI, Math.PI];
  const lines = (a: number, c: number, pn: GarmentPanel, to: 'hem' | 'bottom') => {
    const L = d.lines;
    if (!L || L.to !== to) return;
    const k0 = L.at === 'inner' ? 1 : 0, k1 = L.at === 'inner' ? M.cols - 1 : M.cols;
    for (let k = k0; k < k1; k++) {
      const ph = M.phi?.[k];
      if (ph === undefined || (L.at === 'pleats' && M.pleat?.[k] !== -1) || ph <= a || ph >= c) continue;
      b.line([[ph, y0], [ph, to === 'hem' ? hem : y1]], L.w, css(pn.line ?? 'ink'));
    }
  };
  for (const pn of d.panels) {
    const [a, c] = pn.phi, region = rectUV(a, c, y0, y1);
    b.fill(region, css(pn.fill), pn.dots !== undefined ? '#ff0000' : '#000');
    if (pn.top) b.fill(rectUV(a, c, y0, y0 + (y1 - y0) * pn.top.to), css(pn.top.fill), null);
    lines(a, c, pn, 'hem');
    const ha = Math.max(a, s0), hc = Math.min(c, s1);
    if (d.hem && hc > ha) {
      b.fill(rectUV(ha, hc, hem, y1 + 4), css(d.hem.fill), null);
      b.line([[ha, hem], [hc, hem]], st.lt, st.ink);
    }
    for (const s of d.stitches ?? []) {
      const y = y0 + (y1 - y0) * s.v;
      if (hc > ha) b.line([[ha, y], [hc, y]], st.stitch.w, css(s.col), st.stitch.dash);
    }
    lines(a, c, pn, 'bottom');
    if (d.seams) b.line(region, d.seams, st.ink, undefined, true);
  }
  if (span) b.line([[s0, y0], [s0, y1], [s1, y1], [s1, y0]], d.edge, st.ink);
  else b.line([[-Math.PI, y1], [Math.PI, y1]], d.edge, st.ink);
}

// ---------------------------------------------------------------- part

/** What a garment part hangs on for one pose: the frame (a pelvis), the rest of each garment, the colliders over the
 *  replay (bone space of X; `legSweep`), the shared solve options. `pin`: a crowd figure, its garments pinned to the
 *  thighs without a solve (`pinGarments`). */
export interface GarmentWear {
  X: Xf;
  rests: Readonly<Record<string, GarmentRest>>;
  motion: (u: number) => Capsule[];
  opts: SolveOpts;
  pin?: boolean;
}

/** A second pass of the garments in front of a top (`GarmentPartSpec.front`): the cells and the limb pieces ahead of
 *  the top (on the camera side and out past the ring of the body's trunk at their height), and the strap cells on the
 *  camera side above a height (they hang from the belt over the top), clipped to the top's outline (`TOP_OUTLINE`). */
export interface GarmentFront {
  order: number;
  /** The heights (rest y of the trunk) that a point's height is clamped to before its ring is read. */
  band: readonly [number, number];
  /** How far out past the ring a point must lie (a part of the ring). */
  out: number;
  /** The height (pelvis space) above which a strap cell on the camera side draws in the pass. */
  strapAbove: number;
}

/** A garment part of a character: its name, the garment list, what it hangs on for a pose (`wear`; null: not worn;
 *  the volumes of the parts before it are in `f.vols`; `f.coarse`: a small figure), its 2D draw order and the depth gap
 *  of its layers, the width of its GPU ink hull (a part of the style's outline width), and the pose fields it adds.
 *  `pass`: the depth-sorted pass that it hosts (the pieces that join it, such as legs, draw between its cells);
 *  `front`: its second pass in front of a top. */
export interface GarmentPartSpec<P extends FigurePose, A extends object, K extends string> {
  name: string;
  garments: readonly Garment[];
  wear(f: FigureSolve<P, A, K>): GarmentWear | null;
  order: number;
  gap: number;
  hull: number;
  params?: Part<P, GarmentSolve | null, A, K>['params'];
  pass?: string;
  front?: GarmentFront;
}

/** The meshes and cards of one figure instance in its group (`GarmentHost`). */
class GroupHost implements GarmentHost {
  private surfs = new Map<string, Surf>();
  private cards = new Map<string, { pic: Picture; mat: THREE.ShaderMaterial }>();
  constructor(private group: THREE.Group, private hullMat: THREE.Material) {}
  begin() {
    for (const s of this.surfs.values()) s.show(false);
  }
  surf(key: string, n: number, index: () => number[], mat: THREE.Material, hull: boolean): Surf {
    let s = this.surfs.get(key);
    if (!s || s.n < n) {
      if (s) this.group.remove(...s.meshes);
      s = new Surf(n, index(), mat, hull ? this.hullMat : null, key);
      this.surfs.set(key, s);
      this.group.add(...s.meshes);
    }
    s.mesh.material = mat;
    s.show(true);
    return s;
  }
  card(slot: string, key: string, box: readonly [number, number, number, number], k: number, paint: (g: CanvasRenderingContext2D) => void,
    o: V3, ex: readonly number[], ey: readonly number[], z: number) {
    let l = this.cards.get(key);
    if (!l) {
      const pic = new Picture();
      pic.paint(box, k, key, paint);
      l = { pic, mat: shader(CARD_FRAG, THREE.DoubleSide, { uPic: { value: pic.tex } }) };
      this.cards.set(key, l);
    }
    const q = this.surf(slot, 4, () => [0, 1, 2, 0, 2, 3], l.mat, false);
    [[0, 0], [1, 0], [1, 1], [0, 1]].forEach(([u, v], i) => {
      const lx = box[0] + u! * box[2], ly = box[1] + v! * box[3];
      q.p(i, o[0] + ex[0]! * lx + ey[0]! * ly, o[1] + ex[1]! * lx + ey[1]! * ly, z);
      q.a(i, u!, v!, 0, 0);
    });
    q.done();
  }
}

/**
 * The garments as a part of a character (`figure/part`): `solve` hangs them for the pose (`wear`, `solveGarments`)
 * and gives the solved cloth (`CLOTH`), `colliders` gives the rest lathes of the cloth garments as drape volumes for
 * the parts after it, the piece paints them on Canvas2D (`paintGarments` with the members of its `pass` as limbs; the
 * front pass in front of a top, `GarmentFront`), and the GPU painter draws them on its own meshes in the instance's
 * group (`GarmentGL`).
 */
export function garmentPart<P extends FigurePose, A extends object = object, K extends string = string>(spec: GarmentPartSpec<P, A, K>): Part<P, GarmentSolve | null, A, K> {
  const tag: PartTag = { part: spec.name, side: 0, layer: 1 }, frontTag: PartTag = { part: spec.name, side: 0, layer: 2 };
  const host = spec.pass ? { host: spec.pass } : {};
  const gls = new WeakMap<FigureStyle, GarmentGL>();
  const glOf = (st: FigureStyle) => {
    let gl = gls.get(st);
    if (!gl) gls.set(st, (gl = new GarmentGL(st, spec.garments)));
    return gl;
  };
  return {
    name: spec.name,
    ...(spec.params ? { params: spec.params } : {}),
    solve: (f) => {
      const w = spec.wear(f);
      const s = w ? (w.pin ? pinGarments : solveGarments)(spec.garments, w.X, w.rests, w.motion, w.opts) : null;
      if (s) f.ch.put(CLOTH, { X: s.X, meshes: s.meshes });
      return s;
    },
    colliders: (s) => {
      if (!s) return [];
      const out: Vol[] = [];
      for (const g of spec.garments) if (g.kind === 'cloth') out.push(latheVol(g.name, DRAPE, s.lathes[g.name]!, s.X, 0, g.span));
      return out;
    },
    pieces: (s) => (s ? [
      { order: spec.order, tag, i: 0, ...host },
      ...(spec.front ? [{ order: spec.front.order, tag: frontTag, i: 1, ...host }] : []),
    ] : []),
    paint2d: (c, k, s, piece, f, d) => {
      if (!s) return;
      const limbs = spec.pass ? d.members(spec.pass) : [];
      if (piece.i === 0) {
        paintGarments(c, k, spec.garments, s, { limbs, gap: spec.gap });
        return;
      }
      const outline = d.ch.get(TOP_OUTLINE), F = spec.front!, T = f.body.trunk;
      if (!outline || !T) return;
      const X = s.X, Xi = X.inv();
      // the camera side of a point in pelvis space: its outward direction (from the axis) turned to the figure; ahead of
      // the top: on the camera side and out past the trunk's ring at its height (the trunk below the chest follows
      // the pelvis, so its rest rings hold there)
      const facing = (q: V3) => X.dir([q[0], 0, q[2]])[2] > 0;
      const ahead = (q: V3) => {
        const r = T.ring(Math.max(F.band[0], Math.min(F.band[1], q[1])));
        return facing(q) && ((q[0] - r.x) / r.a) ** 2 + ((q[2] - r.z) / r.b) ** 2 > F.out ** 2;
      };
      const kept: PaintLimb[] = [];
      for (const l of limbs) {
        const pieces = l.pieces.filter((pc) => ahead(Xi.apply(lerp3(pc.a, pc.b, 0.5))));
        if (pieces.length) kept.push({ ...l, pieces });
      }
      c.save();
      c.beginPath();
      for (const q of outline) trace(c, q);
      c.clip();
      paintGarments(c, k, spec.garments, s, { limbs: kept, gap: spec.gap, keep: (q, strap) => (strap ? facing(q) && (q[1] < F.strapAbove || ahead(q)) : ahead(q)) });
      c.restore();
    },
    gpu: {
      build: ({ style, group }) => ({ host: new GroupHost(group, rank(shader(inkFrag(style), THREE.BackSide), 2)), mats: glOf(style).materials() }),
      update: (h, s, f) => {
        const { host, mats } = h as { host: GroupHost; mats: GarmentMats };
        host.begin();
        if (s) glOf(f.style).draw(host, mats, s, { G: f.G, px: f.px, lv: f.lv, hull: spec.hull * f.style.lw * f.G });
      },
    },
  };
}
