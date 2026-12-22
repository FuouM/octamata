// Hair as a part of a figure. A hair is data (`HairDef`); the code is the same for every hair. Its pieces:
//   shell   the hair volume over the head with an opening for the face: on Canvas2D a lathe band from the crown down
//           to its hem (`Hem`), with a halftone shade, lines on it (a parting, strands, a gloss); on the GPU a crown
//           mesh down to its own hem, with an inner hem ring that closes its edge.
//   bangs   on Canvas2D a front-view outline on the shell (filled, its fringe inked, shaded, strands and a gloss on
//           it); on the GPU tufts (a lens section swept along a spline: `hairTuftsGeo`).
//   locks   side locks: on Canvas2D cards on the shell (a front-view drawing at a root on the shell, `HairLock`); on
//           the GPU tufts.
//   clip    a hair accessory: on Canvas2D a front-view drawing on the shell; on the GPU an extruded outline.
//   ahoge   a blade on a 3D spine from the crown, swung by a spring, with a screen-space width (never edge-on).
//   drills  twin-tails wound as helix ribbons on head cards (`figure/drill`).
// The rules that every hair keeps:
//   - the hair keeps the face open: the shell's hem in front stays at the hairline (`ShellFlat.opening`, or a hem whose
//     front is the hairline), a lock that turns away goes behind the face (it is clipped out of the face's outline,
//     which the face painter gives: `paintHairFront2d`), and the face painter draws between the two passes;
//   - a flat card narrows as it turns edge-on (a side lock takes the x scale of its root's facing over its facing at
//     rest);
//   - hair layers sort against the head by the head cards' front flags (`figure/body`): a lock that faces away draws
//     under the shell, a drill behind the head goes behind the body, a front drill over the head.
// The pose fields (`HairParams`): the drills, the mood, `hide` (the drills, the ahoge), `hair` (a painter of what grows
// in place of the drills: a variant), `plain` (the hair's plain variant, `HairDef.plain`: another hair definition).
// Space: figure space; the hair's own numbers are in head space (the head bone of `figure/body`).
import * as THREE from 'three';
import { Xf, type Lathe, type UV, type V3 } from '../puppet';
import { rigPart, type RigParam } from '../rig';
import { smooth, TAU } from '../util';
import type { FigurePose, Rig } from './body';
import { DRILL_CARDS, DRILL_CORE_VERTS, DRILL_MIN, DRILL_VERTS, drillCoreIndex, drillFrag, drillIndex, drillTag, paintDrillOn2d, putDrill, solveDrills, type DrillPose, type DrillsDef, type DrillState } from './drill';
import { garmentBytes, garmentCss, type GarmentInk } from './garment';
import { CARD_FRAG, inflate, merge, outline, outlineMat, Picture, placeOn, rank, shader, sheetMat, smoothLoop, Surf, tintPiece } from './gpu';
import type { Ink } from './ink';
import { card, clipped, dots, fillIn, line, lines, mirror, onSurface, polys, ringUV, shape, toUV, within, type Pts, type Q } from './paint2d';
import { FACE_OUTLINE, HAIR_DEPTH, HEAD_DEPTH, HEAD_MESHES, type FigureSolve, type Part, type PartPiece, type PartTag } from './part';
import type { RGB } from './style';
import { headRingAt, inkHull } from './head';

// ---------- the definition ----------

/** An ink of the hair: an ink of the style, a grey, or the halftone. */
export type HairInk = GarmentInk | 'dots';

/**
 * The hem of a shell: its height (y) at each angle phi round the head (0 the front). a = |phi| (wrapped), back =
 * smooth((a - back.from) / back.span), d = pi - a. The front is `front`, plus `side.drop` and `ear.drop` as the angle
 * passes their ranges (smoothly). With `back.y` the hem blends from that to `back.y` at the back; else it drops
 * `back.drop` at the back. Then the back gets a taper (`taper.w` cos(d taper.k)) and pointed tips (- `tips.depth`
 * |sin(d tips.n)|), both times back.
 */
export interface Hem {
  front: number;
  side?: { from: number; span: number; drop: number };
  ear?: { from: number; span: number; drop: number };
  back: { from: number; span: number; drop?: number; y?: number };
  taper: { w: number; k: number };
  tips: { depth: number; n: number };
}

/** The height of a hem at angle phi (see `Hem`). */
export function hemAt(h: Hem, phi: number): number {
  const a = Math.abs(Math.atan2(Math.sin(phi), Math.cos(phi)));
  const back = smooth((a - h.back.from) / h.back.span);
  const d = Math.PI - a;
  const tips = h.tips.depth * Math.abs(Math.sin(d * h.tips.n)) * back;
  const vTaper = h.taper.w * Math.cos(d * h.taper.k) * back;
  let base = h.front;
  if (h.side) base = base + h.side.drop * smooth((a - h.side.from) / h.side.span);
  if (h.ear) base = base + h.ear.drop * smooth((a - h.ear.from) / h.ear.span);
  if (h.back.y !== undefined) return base * (1 - back) + (h.back.y + vTaper - tips) * back;
  return base + (h.back.drop ?? 0) * back + vTaper - tips;
}

/** A line on a surface: points (phi, y), a width, an ink (default the style's), lifted off the surface (units). */
export interface SurfLine {
  uv: readonly UV[];
  w: number;
  ink?: GarmentInk;
  lift?: number;
}

/** The shell on Canvas2D. */
export interface ShellFlat {
  /** The surface of the shell (head space). */
  lathe: Lathe;
  /** The top of its band, its hem, and the points round it. */
  top: number;
  hem: Hem;
  n: number;
  /** The face opening: in front the hem goes up by `depth` (fully under |phi| `from`, none past `from + span`). */
  opening?: { depth: number; from: number; span: number };
  fill: GarmentInk;
  /** A shade from a height down to the hem, clipped to the shell. */
  shade?: { from: number; ink: HairInk };
  lines: readonly SurfLine[];
  /** The shell draws over the head (the head painter draws the whole head; the opening keeps the face clear), not
   *  under the face (the face painter draws only the face). */
  over?: boolean;
}

/** The bangs on Canvas2D: a front-view outline on the shell (its fringe inked from point `fringe` round to point
 *  0), its shades (front-view outlines, clipped to it), strands, a gloss (`halo`) and gloss ticks (front view). */
export interface BangsFlat {
  outline: readonly Q[];
  fringe: number;
  fill: GarmentInk;
  shade: readonly (readonly Q[])[];
  shadeInk: HairInk;
  strands: readonly (readonly Q[])[];
  strandW: number;
  halo: readonly { pts: readonly Q[]; w: number }[];
  haloInk: GarmentInk;
  ticks?: { at: readonly (readonly [number, number])[]; d: readonly [number, number]; w: number };
}

/** A front-view outline filled and inked (`w` units; default the style's outline). */
export interface HairShape { outline: readonly Q[]; w?: number }

/**
 * The side locks on Canvas2D: a card each, hung on the shell at the root (s x, y) of lock s (x: the root of the left
 * lock), its angle turned `turn` rad outward, the drawing in front view (the right lock's; mirrored for the left). A
 * lock whose root faces the camera under `far` draws under the shell, under `near` behind the face, else over the
 * bangs. Its card turns with the head and with the lag `lag.name` (times `lag.k`).
 */
export interface LockFlat {
  root: readonly [number, number];
  turn: number;
  far: number;
  near: number;
  fill: GarmentInk;
  pieces: readonly HairShape[];
  strands: readonly { pts: Pts; w: number }[];
  /** A shade on the lock of one side, inside its first piece. */
  shade?: { side: -1 | 1; box: readonly Q[]; ink: HairInk };
  lag?: { name: string; k: number };
}

/** A hair accessory on Canvas2D: a front-view drawing on the shell at (x, y), turned `rotate`, shown while that spot
 *  faces the camera by `min`, lifted `lift` units. */
export interface ClipFlat {
  at: readonly [number, number];
  min: number;
  lift: number;
  rotate: number;
  outline: readonly Q[];
  w: number;
  fill: GarmentInk;
  lines: readonly { pts: Pts; w: number; ink: GarmentInk }[];
}

/** The ahoge: a spine in head space (its first point the root), its half widths (the last 0: the tip), the swing of
 *  its spring (rad per unit of the lag `lag`, at most `clamp`). A spine that projects nearly straight (the tip less
 *  than `minDx` across) bends by `nudge` (units across, per point). */
export interface AhogeDef {
  spine: readonly V3[];
  halfW: readonly number[];
  swing: number;
  clamp: number;
  lag?: string;
  minDx: number;
  nudge: readonly number[];
  flat: { fill: GarmentInk; w: number };
  /** GPU: the points per segment of its smoothed outline and the half width of its ink line (units). */
  gpu: { sub: number; line: number };
}

/** A ring of a GPU shell (head space): its height, its half width and depth, its centre z. */
export interface ShellRing { y: number; rx: number; rz: number; z0: number }

/** A tuft (GPU): a lens section swept along a spline through `pts`: its half width and its thickness along the
 *  spline, the outward direction of its face (default: out from the head). */
export interface Tuft { pts: readonly V3[]; w: readonly number[]; th: readonly number[]; out?: V3 }

/** The look of the hair on the GPU (linear colours of a cel shade): the light, the inks, the lit, shaded and deep
 *  steps (`ndl` over `lit`: lit; under `deep`: deep), a nape shade (below y, lit under `ndl`), the dots in the shade
 *  (a colour with red under `below`), strands on the back (`strands`), a gloss arc (`halo`), the rim ink. */
export interface HairLook {
  light: readonly [number, number, number];
  ink: RGB;
  paper: RGB;
  lit: RGB;
  shade: RGB;
  deep: RGB;
  steps: { lit: number; deep: number };
  nape?: { y: number; ndl: number };
  dots: { cell: number; r: number; at: readonly [number, number]; k: number; below: number };
  /** Lines along the back below `y` and behind z: at angle steps of 1/freq (wavy), fading in over `fade`. */
  strands?: { z: number; y: number; wave: readonly [number, number, number]; freq: number; w: number; fade: readonly [number, number] };
  /** The gloss arc y = y0 + k x², `w` wide, tapering out over |x| taper, in front of z, where lit over ndl, broken
   *  at |x - b[0]| / b[1] under b[2] and |sin(x b[3])| under b[4]. */
  halo?: { y: number; k: number; w: number; taper: readonly [number, number]; z: number; ndl: number; breaks: readonly [number, number, number, number, number] };
  rim: { at: number; mix: number };
}

/** The look of an accessory on the GPU: the light, the ink, the lit and shaded colours, the rim. */
export interface ClipLook { light: readonly [number, number, number]; ink: RGB; lit: RGB; shade: RGB; step: number; rim: number }

/** The hair on the GPU. `hull`: the width of each piece's ink hull, a part of the figure's outline. */
export interface HairGpu {
  shell: {
    rings: readonly ShellRing[];
    hem: Hem;
    cols: number;
    rows: number;
    /** The rows bunch toward the hem by this power. */
    pow: number;
    /** The back hem curls in by k (over the rows from v[0] by v[1], at |phi| from phi[0] by phi[1]). */
    curl: { k: number; v: readonly [number, number]; phi: readonly [number, number] };
    /** The inner hem ring: `inset` units inside, `lift` units up. */
    inset: number;
    lift: number;
    hull: number;
  };
  bangs: { tufts: readonly Tuft[]; hull: number };
  locks?: { tufts: readonly Tuft[]; hull: number };
  clip?: {
    outline: readonly (readonly [number, number])[];
    depth: number;
    bevel: { thickness: number; size: number; segments: number };
    /** Its turns about z, then y, then x (rad), then its place (head space). */
    turn: readonly [number, number, number];
    at: V3;
    hull: number;
    look: ClipLook;
  };
  look: HairLook;
}

/** A hair. */
export interface HairDef {
  flat: { shell: ShellFlat; bangs?: BangsFlat; locks?: LockFlat; clip?: ClipFlat };
  gpu: HairGpu;
  ahoge?: AhogeDef;
  drills?: DrillsDef;
  /** The plain variant (`HairParams.plain`): another hair. */
  plain?: HairDef;
}

/** A painter of what grows in place of the drills (a variant): figure space, the head transform, the side (front:
 *  over the head; else behind the body). */
export type HairSwap = (c: CanvasRenderingContext2D, head: Xf, front: boolean) => void;

/** The pose fields of the hair. */
export interface HairParams {
  drillR?: DrillPose;
  drillL?: DrillPose;
  /** Mood of the drills: + perk up and splay (shock, anger), - droop heavy (sad, sedated). */
  drillMood?: number;
  /** Leave out the drills or the ahoge. */
  hide?: { drills?: boolean; ahoge?: boolean };
  /** With `hide.drills`: what grows in their place. */
  hair?: HairSwap;
  /** The hair's plain variant (`HairDef.plain`). */
  plain?: boolean;
}

/** The head cards of a hair's drills (`BodyOpts.cards` of `figure/body`): `drillR`, `drillL`. */
export function hairCards(def: HairDef): { name: string; at: V3 }[] {
  const D = def.drills;
  if (!D) return [];
  return [{ name: DRILL_CARDS[0], at: [-D.at[0], D.at[1], D.at[2]] }, { name: DRILL_CARDS[1], at: D.at }];
}

// ---------- the solve ----------

/** A side lock of a pose: its side, its root (figure space), how much its root faces the camera. */
export interface LockState { s: -1 | 1; at: V3; f: number }

/** The hair of a pose. */
export interface HairState {
  /** The hair drawn (the plain variant on `plain`). */
  def: HairDef;
  H: Xf;
  /** The screen angle of the head. */
  roll: number;
  lag: Readonly<Record<string, number>>;
  locks: LockState[];
  /** The ahoge's outline (figure space), or null. */
  ahoge: Q[] | null;
  /** The drills (also when hidden: their root and tip stay known). */
  drills: DrillState[];
  /** The drills are left out; `swap` paints what grows in their place. */
  hidden: boolean;
  swap?: HairSwap;
}

const lockPhi = (L: Lathe, lk: LockFlat, s: -1 | 1) => L.phiOf(s * lk.root[0], lk.root[1]) + s * lk.turn;
/** The facing of a lock's root at rest, by lock. */
const LOCK_FRONT = new WeakMap<LockFlat, number>();

/** The ahoge of head H with the lag of its spring (see `AhogeDef`): its outline in figure space. */
function ahogeOutline(A: AhogeDef, H: Xf, lag: number): Q[] {
  const sw = Math.max(-A.clamp, Math.min(A.clamp, A.swing * lag));
  const root = H.apply(A.spine[0]!), cs = Math.cos(sw), sn = Math.sin(sw);
  const spine = A.spine.map((q): [number, number] => {
    const w = H.apply(q);
    const dx = w[0] - root[0], dy = w[1] - root[1];
    return [root[0] + dx * cs - dy * sn, root[1] + dx * sn + dy * cs];
  });
  // a gentle curve even where the spine projects nearly straight (a 3/4 view)
  const last = spine.length - 1, tipDx = spine[last]![0] - spine[0]![0];
  if (Math.abs(tipDx) < A.minDx) {
    const dir = tipDx < 0 ? -1 : 1;
    for (let i = 1; i <= last; i++) spine[i]![0] += dir * A.nudge[i]!;
  }
  const left: Q[] = [], right: Q[] = [];
  for (let i = 0; i < spine.length; i++) {
    const p0 = spine[Math.max(0, i - 1)]!, p1 = spine[Math.min(last, i + 1)]!;
    const tx = p1[0] - p0[0], ty = p1[1] - p0[1], l = Math.hypot(tx, ty) || 1;
    const nx = -ty / l, ny = tx / l, w = A.halfW[i]!;
    if (i === last) {
      left.push([spine[i]![0], spine[i]![1], 1]);
    } else {
      left.push([spine[i]![0] + nx * w, spine[i]![1] + ny * w]);
      right.push([spine[i]![0] - nx * w, spine[i]![1] - ny * w]);
    }
  }
  return [...left, ...right.reverse()];
}

/** The hair of a pose on rig R (the head bone, the head cards of its drills) with the lag of the springs. */
export function solveHair(def: HairDef, R: Rig, p: HairParams, lag: Readonly<Record<string, number>>): HairState {
  const d = p.plain && def.plain ? def.plain : def, H = R.b.head;
  const ey = H.dir([0, 1, 0]), roll = Math.atan2(-ey[0], ey[1]);
  const L = d.flat.shell.lathe, lk = d.flat.locks;
  const locks = lk ? ([-1, 1] as const).map((s): LockState => {
    const phi = lockPhi(L, lk, s);
    return { s, at: H.apply(L.local(phi, lk.root[1])), f: L.facing(H, phi, lk.root[1]) };
  }) : [];
  const A = d.ahoge, ahoge = A && !p.hide?.ahoge ? ahogeOutline(A, H, A.lag ? lag[A.lag] ?? 0 : 0) : null;
  const drills = d.drills ? solveDrills(d.drills, R, p, lag) : [];
  const hidden = !!p.hide?.drills;
  return { def: d, H, roll, lag, locks, ahoge, drills, hidden, ...(hidden && p.hair ? { swap: p.hair } : {}) };
}

// ---------- Canvas2D ----------

/** The y of the 2D shell's hem at phi: its hem, with the face opening. */
export function shellHem2d(S: ShellFlat, phi: number): number {
  const y = hemAt(S.hem, phi);
  if (!S.opening) return y;
  const a = Math.abs(Math.atan2(Math.sin(phi), Math.cos(phi)));
  return y - S.opening.depth * (1 - smooth((a - S.opening.from) / S.opening.span));
}

const ink2d = (k: Ink, c: HairInk, c2: CanvasRenderingContext2D) => (c === 'dots' ? dots(c2, k) : garmentCss(k.style, c));

/** The tag of the hair's head pieces (shell, bangs) and of a lock. */
const HAIR_TAG = { side: 0, layer: 3 } as const;

function paintShell(c: CanvasRenderingContext2D, k: Ink, s: HairState) {
  const S = s.def.flat.shell, L = S.lathe, H = s.H, hem = (phi: number) => shellHem2d(S, phi);
  rigPart(c, 'hair', () => {
    const back = L.patch(H, ringUV(L, H, S.top, hem, S.n));
    polys(c, k, back, garmentCss(k.style, S.fill));
    if (S.shade) {
      const sh = S.shade;
      clipped(c, back, () => fillIn(c, L.patch(H, ringUV(L, H, sh.from, hem, S.n)), ink2d(k, sh.ink, c)));
    }
    for (const l of S.lines) lines(c, k, L.curve(H, l.uv, l.lift === undefined ? {} : { lift: l.lift }), l.w, garmentCss(k.style, l.ink ?? 'ink'));
  }, HAIR_TAG);
}

function paintLock(c: CanvasRenderingContext2D, k: Ink, s: HairState, l: LockState, layer: number) {
  const lk = s.def.flat.locks!, L = s.def.flat.shell.lathe, fill = garmentCss(k.style, lk.fill);
  let front = LOCK_FRONT.get(lk);
  if (front === undefined) LOCK_FRONT.set(lk, (front = L.facing(Xf.I, lockPhi(L, lk, 1), lk.root[1])));
  const lag = lk.lag ? s.lag[lk.lag.name] ?? 0 : 0, roll = lk.lag ? s.roll + lk.lag.k * lag * -1 : s.roll;
  // the card narrows as the lock turns edge-on (a lock on the far cheek goes thin behind the cheek)
  const sx = Math.min(1, Math.abs(l.f) / front);
  rigPart(c, 'lock', () => card(c, l.at, roll, l.s * lk.root[0], lk.root[1], sx, () => {
    for (const p of lk.pieces) shape(c, k, l.s < 0 ? p.outline : mirror(p.outline), fill, p.w);
    for (const st of lk.strands) line(c, k, l.s < 0 ? st.pts : mirror(st.pts as Q[]), st.w);
    if (lk.shade && l.s === lk.shade.side) {
      const o = lk.pieces[0]!.outline;
      within(c, l.s < 0 ? o : mirror(o), lk.shade.box, ink2d(k, lk.shade.ink, c) as CanvasPattern);
    }
  }), { side: l.s, layer });
}

/**
 * The hair under the face (Canvas2D, figure space): the side locks that face away (under the shell), the shell
 * (unless it draws over the head). The face painter draws next, then `paintHairFront2d`.
 */
export function paintHairBack2d(c: CanvasRenderingContext2D, k: Ink, s: HairState) {
  const F = s.def.flat;
  if (F.locks) for (const l of s.locks) if (l.f < F.locks.far) paintLock(c, k, s, l, 0);
  if (!F.shell.over) paintShell(c, k, s);
}

/**
 * The hair over the face (Canvas2D, figure space): the shell that draws over the head, the bangs, the locks that
 * turn away (behind the face: clipped out of `face`, the outline of the face that the face painter drew), the locks
 * in front, the accessory and the ahoge.
 */
export function paintHairFront2d(c: CanvasRenderingContext2D, k: Ink, s: HairState, face: readonly Pts[]) {
  const F = s.def.flat, L = F.shell.lathe, H = s.H, st = k.style;
  if (F.shell.over) paintShell(c, k, s);
  const B = F.bangs;
  if (B) {
    rigPart(c, 'hair', () => {
      // the bangs fill onto the shell without an edge; only their fringe is inked
      const bangs = L.patch(H, toUV(L, B.outline));
      polys(c, k, bangs, garmentCss(st, B.fill), 0);
      clipped(c, bangs, () => {
        for (const b of B.shade) fillIn(c, L.patch(H, toUV(L, b)), ink2d(k, B.shadeInk, c));
      });
      lines(c, k, L.curve(H, toUV(L, [...B.outline.slice(B.fringe), B.outline[0]!])), st.lw);
      for (const sd of B.strands) lines(c, k, L.curve(H, toUV(L, sd)), B.strandW);
      const halo = garmentCss(st, B.haloInk);
      for (const h of B.halo) lines(c, k, L.curve(H, toUV(L, h.pts)), h.w, halo);
      if (B.ticks) for (const [x, y] of B.ticks.at) lines(c, k, L.curve(H, toUV(L, [[x, y], [x + B.ticks.d[0], y + B.ticks.d[1]]])), B.ticks.w, halo);
    }, HAIR_TAG);
  }
  const lk = F.locks;
  if (lk) {
    // a lock that turns away goes behind the face but stays over the bangs: it hangs from under their side edge in
    // every view, so the bangs never cut off its top when the head turns a little
    const turned = s.locks.filter((l) => l.f >= lk.far && l.f < lk.near);
    if (turned.length) {
      c.save();
      c.beginPath();
      c.rect(-1e5, -1e5, 2e5, 2e5);
      for (const poly of face) {
        c.moveTo(poly[0]![0]!, poly[0]![1]!);
        for (const q of poly.slice(1)) c.lineTo(q[0]!, q[1]!);
        c.closePath();
      }
      c.clip('evenodd');
      for (const l of turned) paintLock(c, k, s, l, 3);
      c.restore();
    }
    for (const l of s.locks) if (l.f >= lk.near) paintLock(c, k, s, l, 3);
  }
  const C = F.clip;
  if (C) {
    rigPart(c, 'hairclip', () => onSurface(c, L, H, C.at[0], C.at[1], () => {
      c.save();
      c.translate(C.at[0], C.at[1]);
      c.rotate(C.rotate);
      shape(c, k, C.outline, garmentCss(st, C.fill), C.w);
      for (const l of C.lines) line(c, k, l.pts, l.w, garmentCss(st, l.ink));
      c.restore();
    }, C.min, C.lift), HAIR_TAG);
  }
  const A = s.def.ahoge;
  if (s.ahoge && A) rigPart(c, 'ahoge', () => shape(c, k, s.ahoge!, garmentCss(st, A.flat.fill), A.flat.w), HAIR_TAG);
}

/**
 * The drills of one side of the head on Canvas2D (figure space): those that draw over the head (`front`) or behind
 * the body. Hidden drills: what grows in their place (`HairState.swap`). `scale`: the sheet px a unit of the figure.
 */
export function paintDrills2d(c: CanvasRenderingContext2D, k: Ink, s: HairState, front: boolean, scale: number) {
  if (s.hidden) {
    s.swap?.(c, s.H, front);
    return;
  }
  const D = s.def.drills;
  if (!D) return;
  for (const dr of s.drills) {
    if (dr.front !== front || (dr.d.size ?? 1) <= DRILL_MIN) continue;
    rigPart(c, 'drill', () => paintDrillOn2d(c, k, D, dr, scale), drillTag(dr));
  }
}

// ---------- GPU ----------

/** The geometries of the hair, by their data (made once, shared by every figure). */
const GEOS = new WeakMap<object, THREE.BufferGeometry>();
const cached = (key: object, make: () => THREE.BufferGeometry) => {
  let g = GEOS.get(key);
  if (!g) GEOS.set(key, (g = make()));
  return g;
};

/** The crown mesh of a GPU shell (head space): rows from the top ring down to the hem, then an inner hem ring that
 *  closes the edge (the ink hull wraps round every tip). Attributes: position, uv, aRest (the rest position), normal. */
export function hairShellGeo(S: HairGpu['shell']): THREE.BufferGeometry {
  return cached(S, () => {
    const cols = S.cols, rows = S.rows, pos: number[] = [], uv: number[] = [], rest: number[] = [], yTop = S.rings[0]!.y;
    for (let j = 0; j < rows; j++) {
      const v = j / (rows - 1);
      const vp = Math.pow(v, S.pow);
      for (let i = 0; i <= cols; i++) {
        const u = i / cols;
        const phi = -Math.PI + TAU * u;
        const yBot = hemAt(S.hem, phi);
        const y = yTop + (yBot - yTop) * vp;
        const r = headRingAt(S.rings, y);
        // the back hem curls in a little so the back hair hugs the neck
        const curl = 1 - S.curl.k * smooth((v - S.curl.v[0]) / S.curl.v[1]) * smooth((Math.abs(phi) - S.curl.phi[0]) / S.curl.phi[1]);
        const x = r.rx * curl * Math.sin(phi);
        const z = r.z0 + r.rz * curl * Math.cos(phi);
        pos.push(x, y, z);
        uv.push(u, v);
        rest.push(x, y, z);
      }
    }
    for (let i = 0; i <= cols; i++) {
      const u = i / cols;
      const phi = -Math.PI + TAU * u;
      const yBot = hemAt(S.hem, phi);
      const r = headRingAt(S.rings, yBot);
      const curl = 1 - S.curl.k * smooth((Math.abs(phi) - S.curl.phi[0]) / S.curl.phi[1]);
      const x = Math.max(0, r.rx * curl - S.inset) * Math.sin(phi);
      const z = r.z0 + Math.max(0, r.rz * curl - S.inset) * Math.cos(phi);
      pos.push(x, yBot - S.lift, z);
      uv.push(u, 1);
      rest.push(x, yBot - S.lift, z);
    }
    const idx: number[] = [], stride = cols + 1;
    for (let j = 0; j < rows; j++) {
      for (let i = 0; i < cols; i++) {
        const a = j * stride + i, b = a + 1, c = (j + 1) * stride + i, d = c + 1;
        idx.push(a, b, c, b, d, c);
      }
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    geo.setAttribute('aRest', new THREE.Float32BufferAttribute(rest, 3));
    geo.setIndex(idx);
    geo.computeVertexNormals();
    return geo;
  });
}

/** One tuft: a hex lens section (a ridge on its outer face) swept along a Catmull-Rom spline from root to tip, `segs`
 *  segments long (a lash, a fine strand: fewer). */
export function hairTuftGeo(t: Tuft, segs = 14): THREE.BufferGeometry {
  const curve = new THREE.CatmullRomCurve3(t.pts.map((p) => new THREE.Vector3(...p)));
  const ringPts = 6, pos: number[] = [], uv: number[] = [], rest: number[] = [];
  const sampleArr = (arr: readonly number[], u: number) => {
    const f = Math.min(1, Math.max(0, u)) * (arr.length - 1);
    const i0 = Math.floor(f), i1 = Math.min(arr.length - 1, i0 + 1);
    return arr[i0]! + (arr[i1]! - arr[i0]!) * (f - i0);
  };
  for (let j = 0; j <= segs; j++) {
    const u = j / segs;
    const p = curve.getPoint(u);
    const tang = curve.getTangent(u).normalize();
    // the outward normal: from the head's middle, or the tuft's own
    const outRef = t.out ? new THREE.Vector3(...t.out).normalize() : new THREE.Vector3(p.x, (p.y + 895) * 0.25, p.z + 12).normalize();
    const right = new THREE.Vector3().crossVectors(tang, outRef);
    if (right.lengthSq() < 1e-6) right.set(1, 0, 0);
    right.normalize();
    const out = new THREE.Vector3().crossVectors(right, tang).normalize();
    const w = sampleArr(t.w, u);
    const th = sampleArr(t.th, u);
    for (let i = 0; i <= ringPts; i++) {
      const a = (i / ringPts) * TAU;
      const ca = Math.cos(a), sa = Math.sin(a);
      const ridge = sa > 0 ? 1.15 : 0.55;
      const v = p.clone().addScaledVector(right, ca * w).addScaledVector(out, sa * th * ridge);
      pos.push(v.x, v.y, v.z);
      uv.push(i / ringPts, u);
      rest.push(v.x, v.y, v.z);
    }
  }
  const idx: number[] = [], stride = ringPts + 1;
  for (let j = 0; j < segs; j++) {
    for (let i = 0; i < ringPts; i++) {
      const a = j * stride + i, b = a + 1, c = (j + 1) * stride + i, d = c + 1;
      // outward winding, so the inverted hull wraps round every tuft
      idx.push(a, c, b, b, c, d);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  geo.setAttribute('aRest', new THREE.Float32BufferAttribute(rest, 3));
  geo.setIndex(idx);
  geo.computeVertexNormals();
  return geo;
}

/** The tufts of a list (bangs, locks) as one mesh (head space). */
export function hairTuftsGeo(tufts: readonly Tuft[]): THREE.BufferGeometry {
  return cached(tufts, () => merge(tufts.map((t) => hairTuftGeo(t))));
}

/** The accessory of a GPU hair: its outline extruded and bevelled, centred, turned, placed (head space). */
export function hairClipGeo(C: NonNullable<HairGpu['clip']>): THREE.BufferGeometry {
  return cached(C, () => {
    const sh = new THREE.Shape(), o = C.outline;
    sh.moveTo(o[0]![0], o[0]![1]);
    for (const q of o.slice(1)) sh.lineTo(q[0], q[1]);
    sh.closePath();
    const geo = new THREE.ExtrudeGeometry(sh, {
      depth: C.depth, bevelEnabled: true, bevelThickness: C.bevel.thickness, bevelSize: C.bevel.size, bevelSegments: C.bevel.segments,
    });
    geo.center();
    geo.rotateZ(C.turn[0]);
    geo.rotateY(C.turn[1]);
    geo.rotateX(C.turn[2]);
    geo.translate(C.at[0], C.at[1], C.at[2]);
    geo.computeVertexNormals();
    return geo;
  });
}

const glf = (x: number) => (Number.isInteger(x) ? x.toFixed(1) : String(x));
const v3 = (v: readonly number[]) => `vec3(${v.map(glf).join(', ')})`;

/** The cel shader of the hair (a three.js material for a y-up view; `sheetMat` of `figure/gpu` puts it in a figure
 *  layer). Its geometry needs `aRest` (the strands and the gloss are in rest coordinates). */
export function hairMat(L: HairLook): THREE.ShaderMaterial {
  const s = L.strands, h = L.halo, D = L.dots;
  return new THREE.ShaderMaterial({
    side: THREE.DoubleSide,
    vertexShader: `
      attribute vec3 aRest;
      varying vec3 vN;
      varying vec3 vRest;
      varying vec2 vUv;
      void main() {
        vN = normalize(normalMatrix * normal);
        vRest = aRest;
        vUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: `
      varying vec3 vN;
      varying vec3 vRest;
      varying vec2 vUv;
      void main() {
        vec3 n = gl_FrontFacing ? normalize(vN) : -normalize(vN);
        vec3 L = normalize(${v3(L.light)});
        float ndl = dot(n, L);
        float rim = 1.0 - abs(n.z);
        vec3 ink = ${v3(L.ink)};
        vec3 paper = ${v3(L.paper)};
        vec3 lit = ${v3(L.lit)};
        vec3 shd = ${v3(L.shade)};
        vec3 deep = ${v3(L.deep)};
        vec3 col = ndl > ${glf(L.steps.lit)} ? lit : shd;
        ${L.nape ? `if (vRest.y > ${glf(L.nape.y)} && ndl < ${glf(L.nape.ndl)}) col = shd;` : ''}
        if (ndl < ${glf(L.steps.deep)}) col = deep;
        if (col.r < ${glf(D.below)}) {
          vec2 q = mod(gl_FragCoord.xy, ${glf(D.cell)});
          bool dotHit = length(q - vec2(${glf(D.at[0])})) < ${glf(D.r)} || length(q - vec2(${glf(D.at[1])})) < ${glf(D.r)};
          if (dotHit) col *= ${glf(D.k)};
        }
        ${s ? `if (vRest.z < ${glf(s.z)} && vRest.y > ${glf(s.y)}) {
          float ang = atan(vRest.x, -vRest.z);
          float curve = ang + ${glf(s.wave[0])} * sin((vRest.y + ${glf(s.wave[1])}) * ${glf(s.wave[2])}) * sign(ang);
          float strand = abs(fract(curve * ${glf(s.freq)} + 0.5) - 0.5);
          float fade = smoothstep(${glf(s.fade[0])}, ${glf(s.fade[1])}, vRest.y);
          if (strand < ${glf(s.w)} * fade) col = ink;
        }` : ''}
        ${h ? `float haloY = ${glf(h.y)} + ${glf(h.k)} * vRest.x * vRest.x;
        float dh = abs(vRest.y - haloY);
        float taper = 1.0 - smoothstep(${glf(h.taper[0])}, ${glf(h.taper[1])}, abs(vRest.x));
        float haloBreak = step(${glf(h.breaks[2])}, abs(vRest.x - ${glf(h.breaks[0])}) / ${glf(h.breaks[1])}) * step(${glf(h.breaks[4])}, abs(sin(vRest.x * ${glf(h.breaks[3])})));
        if (dh < ${glf(h.w)} * taper && vRest.z > ${glf(h.z)} && ndl > ${glf(h.ndl)} && haloBreak > 0.5) {
          col = paper;
        }` : ''}
        if (rim > ${glf(L.rim.at)}) col = mix(col, ink, ${glf(L.rim.mix)});
        gl_FragColor = vec4(col, 1.0);
      }
    `,
  });
}

/** The cel shader of an accessory (see `hairMat`). */
export function hairClipMat(L: ClipLook): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    side: THREE.DoubleSide,
    vertexShader: `
      varying vec3 vN;
      void main() {
        vN = normalize(normalMatrix * normal);
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: `
      varying vec3 vN;
      void main() {
        vec3 n = gl_FrontFacing ? normalize(vN) : -normalize(vN);
        vec3 L = normalize(${v3(L.light)});
        float ndl = dot(n, L);
        float rim = 1.0 - abs(n.z);
        vec3 ink = ${v3(L.ink)};
        vec3 lit = ${v3(L.lit)};
        vec3 shd = ${v3(L.shade)};
        vec3 col = rim > ${glf(L.rim)} ? ink : (ndl > ${glf(L.step)} ? lit : shd);
        gl_FragColor = vec4(col, 1.0);
      }
    `,
  });
}

/** The blade of an ahoge (n points, odd: one side up to the tip, the other back) smoothed with `sub` points a
 *  segment: a fill (0..n*sub-1) and its ink rim (n*sub..2n*sub-1), each a strip of quads closed by the tip's
 *  triangle and a fan over the base's curve. */
export const bladeIndex = (n: number, sub: number): number[] => {
  const idx: number[] = [], N = n * sub, M = ((n - 1) / 2) * sub, R = (j: number) => (n - 1) * sub - j;
  for (const o of [0, N]) {
    for (let j = 0; j + 2 <= M; j++) idx.push(o + j, o + j + 1, o + R(j + 1), o + j, o + R(j + 1), o + R(j));
    idx.push(o + M - 1, o + M, o + R(M - 1));
    for (let b = (n - 1) * sub; b + 1 < N; b++) idx.push(o, o + b, o + b + 1);
  }
  return idx;
};

/** The ahoge of a state on `s` (`bladeIndex(outline length, A.gpu.sub)`, a flat tint): its smoothed outline, the fill
 *  inside its line and the ink outside it, at depth z (the fill half a unit nearer). `G`: the ink factor. */
export function putAhoge(s: Surf, A: AhogeDef, outlinePts: readonly Q[], G: number, z: number, fill: RGB, ink: RGB) {
  const loop = smoothLoop(outlinePts, A.gpu.sub), n = loop.length, w2 = A.gpu.line * G;
  inflate(loop, -w2).forEach((q, i) => { s.p(i, q[0], q[1], z + 0.5); s.c(i, fill); });
  inflate(loop, w2).forEach((q, i) => { s.p(n + i, q[0], q[1], z); s.c(n + i, ink); });
  s.done();
}

// ---------- the part ----------

/** The 2D draw order of the hair's pieces: the drills behind (before the arms behind the body), the hair under the
 *  head, the hair over it (after the head part), the drills in front. */
const ORDER = { drillsBack: -0.1, back: 2.99, front: 3, drillsFront: 3.01 } as const;

/** The part state: the hair of the pose, and the depths the GPU drills keep to without a head's depth
 *  (`HEAD_DEPTH`): in front of the shell (`near`), behind it and the body (`far`), behind the body (`body`). */
export interface HairPartState { hair: HairState; near: number; far: number; body: number }

/** The handles of a figure instance's GPU hair: its meshes (in a group of its own, or in the head's group: `head`),
 *  the hull of its own group, the material of the drills, the pictures of a swap. */
interface HairGL {
  group: THREE.Group | null;
  fig: THREE.Group;
  shell: THREE.Mesh;
  bangs: THREE.Mesh;
  plainBangs: THREE.Mesh | null;
  locks: THREE.Mesh | null;
  clip: THREE.Mesh | null;
  hull: [THREE.ShaderMaterial, THREE.ShaderMaterial] | null;
  drillMat: THREE.ShaderMaterial | null;
  swap: { pic: Picture; mat: THREE.ShaderMaterial; quad: Surf }[];
  paints: number;
}

/** The box of the pictures of a swap (head space: x, y, w, h), round the head. */
const SWAP_BOX = [-420, -1300, 840, 700] as const;

/**
 * The hair of `def` as a part of a character (`figure/part`), for the poses of `when` (default all). The character's
 * body must hang the head cards of its drills (`hairCards`) and may give the spring channels that `def` names. The
 * head part draws before it (order 3): the hair under the head draws at 2.99, over it at 3 (a lock that turns away is
 * clipped out of the face's outline, `FACE_OUTLINE`), the drills behind the body at -0.1 and in front of the head at
 * 3.01. Debug tags: `hair` (shell, bangs), `lock`, `hairclip`, `ahoge`, `drill`.
 * GPU: the shell, the bangs, the locks and the clip go into the head's group with the head's ink hulls when the head
 * gives one (`HEAD_MESHES`), else into a group of their own on the head transform; the ahoge and the drills are
 * meshes of the instance (keys `ahoge`, `drill<side>`, `dcore<side>`), kept in front of the head and behind the body
 * (`HEAD_DEPTH` when the head gives it, else the shell's rings); the hair gives the depth in front of its front drills
 * and behind its back drills (`HAIR_DEPTH`). `swap`: a swap (`HairParams.hair`) paints on two pictures (default true;
 * false: another part draws it).
 */
export function hairPart<P extends FigurePose & HairParams>(def: HairDef, o: { when?: (p: P) => boolean; swap?: boolean } = {}): Part<P, HairPartState | null> {
  const tag: PartTag = { part: 'hair', side: 0, layer: 3 }, lockTag: PartTag = { part: 'lock', side: 0, layer: 3 };
  const clipTag: PartTag = { part: 'hairclip', side: 0, layer: 3 };
  const params: Record<string, RigParam> = { drillMood: { min: -1, max: 1, doc: 'mood of the drills (+ perk up, - droop)' } };
  return {
    name: 'hair',
    params,
    solve: (f: FigureSolve<P>) => {
      if (o.when && !o.when(f.p)) return null;
      const hair = solveHair(def, f.R, f.p, f.lag), H = hair.H, b = f.R.b, J = f.body.prop.joints;
      let near = -Infinity, far = Infinity, body = Infinity;
      for (const r of hair.def.gpu.shell.rings) {
        for (const q of [[r.rx, r.y, r.z0], [-r.rx, r.y, r.z0], [0, r.y, r.z0 + r.rz], [0, r.y, r.z0 - r.rz]] as V3[]) {
          const z = H.apply(q)[2];
          near = Math.max(near, z);
          far = Math.min(far, z);
        }
      }
      for (const q of [b.chest.apply([0, J.chest, -60]), b.pelvis.apply([0, J.pelvis + 40, -70])]) body = Math.min(body, q[2]);
      for (const l of [...f.R.arms, ...f.R.legs]) for (const q of [l.l.a, l.l.b, l.l.c]) body = Math.min(body, q[2] - 30);
      return { hair, near: near + 3, far: Math.min(far, body), body };
    },
    pieces: (s) => (s ? [
      { order: ORDER.drillsBack, tag: { part: 'drill', side: 0, layer: 0 }, i: 0 },
      { order: ORDER.back, tag, i: 1 },
      { order: ORDER.front, tag, i: 2 },
      { order: ORDER.drillsFront, tag: { part: 'drill', side: 0, layer: 3 }, i: 3 },
    ] : []),
    paint2d: (c, k, s, piece: PartPiece, _f, d) => {
      if (!s) return;
      if (piece.i === 1) paintHairBack2d(c, k, s.hair);
      else if (piece.i === 2) paintHairFront2d(c, k, s.hair, d.ch.get(FACE_OUTLINE) ?? []);
      else paintDrills2d(c, k, s.hair, piece.i === 3, k.px);
    },
    gpu: {
      build: ({ style, group, ch }): HairGL => {
        const head = ch.get(HEAD_MESHES), G = def.gpu, PG = def.plain?.gpu;
        const D = def.drills, drillMat = D ? rank(shader(drillFrag(style, D.gpu), THREE.DoubleSide), 4) : null;
        const base = { fig: group, drillMat, swap: [], paints: 0 };
        if (head) {
          // the head's meshes: the head's ink hulls and sheet materials (`HEAD_MESHES.add`)
          const mat = hairMat(G.look), at = head.group;
          const mesh = (geo: THREE.BufferGeometry, m: THREE.ShaderMaterial, name: string, hull: number) => {
            const x = new THREE.Mesh(geo, m);
            x.name = name;
            inkHull(x, hull, head.ink);
            at.add(x);
            return x;
          };
          const shell = mesh(hairShellGeo(G.shell), mat, 'hairCrown', G.shell.hull);
          const bangs = mesh(hairTuftsGeo(G.bangs.tufts), mat, 'bangs', G.bangs.hull);
          const plainBangs = PG && PG.bangs !== G.bangs ? mesh(hairTuftsGeo(PG.bangs.tufts), mat, 'bangsPlain', PG.bangs.hull) : null;
          if (plainBangs) plainBangs.visible = false;
          // the locks take a material of their own (the same shader), so the debug tint tells them apart
          const locks = G.locks ? mesh(hairTuftsGeo(G.locks.tufts), hairMat(G.look), 'sideLocks', G.locks.hull) : null;
          const clip = G.clip ? mesh(hairClipGeo(G.clip), hairClipMat(G.clip.look), 'crossClip', G.clip.hull) : null;
          head.add();
          return { ...base, group: null, shell, bangs, plainBangs, locks, clip, hull: null };
        }
        const g = new THREE.Group();
        g.matrixAutoUpdate = false;
        g.visible = false;
        group.add(g);
        const hull: [THREE.ShaderMaterial, THREE.ShaderMaterial] = [outlineMat(1, style), outlineMat(-1, style)];
        const mat = sheetMat(hairMat(G.look), style);
        const mesh = (geo: THREE.BufferGeometry, m: THREE.ShaderMaterial) => {
          const x = new THREE.Mesh(geo, m);
          x.frustumCulled = false;
          outline(x, hull);
          g.add(x);
          return x;
        };
        return {
          ...base, group: g, hull,
          shell: mesh(hairShellGeo(G.shell), mat),
          bangs: mesh(hairTuftsGeo(G.bangs.tufts), mat),
          plainBangs: PG && PG.bangs !== G.bangs ? mesh(hairTuftsGeo(PG.bangs.tufts), mat) : null,
          // the locks take a material of their own (the same shader), so the debug tint tells them apart
          locks: G.locks ? mesh(hairTuftsGeo(G.locks.tufts), sheetMat(hairMat(G.look), style)) : null,
          clip: G.clip ? mesh(hairClipGeo(G.clip), sheetMat(hairClipMat(G.clip.look), style)) : null,
        };
      },
      update: (hh, s, f) => {
        const h = hh as HairGL;
        for (const w of h.swap) w.quad.show(false);
        if (h.group) h.group.visible = !!s;
        else for (const m of [h.shell, h.locks]) if (m) m.visible = !!s;
        if (!s) {
          for (const m of [h.bangs, h.plainBangs, h.clip]) if (m) m.visible = false;
          return;
        }
        const hs = s.hair, d = hs.def, st = f.style, NONE: RGB = [-1, -1, -1];
        if (h.group) placeOn(h.group, hs.H);
        if (h.hull) {
          const w = st.lw * f.G;
          h.hull[0].uniforms.uW!.value = w;
          h.hull[1].uniforms.uW!.value = -w;
        }
        const tint = (m: THREE.Object3D | null, t: PartTag) => {
          if (!m) return;
          const c = f.tint(t, NONE);
          tintPiece(m, c === NONE ? null : c);
        };
        // the bangs of the hair drawn (the plain variant's own, when it has them); its accessory
        h.bangs.visible = !h.plainBangs || d.gpu.bangs === def.gpu.bangs;
        if (h.plainBangs) h.plainBangs.visible = !h.bangs.visible;
        if (h.clip) h.clip.visible = !!d.gpu.clip;
        for (const m of [h.shell, h.bangs, h.plainBangs]) tint(m, tag);
        tint(h.locks, lockTag);
        tint(h.clip, clipTag);
        // the depths: in front of the head's nearest point and behind its farthest (or the shell's) and the body
        const hd = f.ch.get(HEAD_DEPTH), ink = st.bytes.ink;
        const near = hd ? hd.near + 3 : s.near, far = hd ? Math.min(hd.far, s.body) : s.far;
        let top = near;
        if (hs.ahoge && d.ahoge) {
          const A = d.ahoge, n = hs.ahoge.length;
          const a = f.surf('ahoge', 2 * n * A.gpu.sub, () => bladeIndex(n, A.gpu.sub));
          putAhoge(a, A, hs.ahoge, f.G, hd ? hd.near + 2 : s.near - 1, f.tint({ part: 'ahoge', side: 0, layer: 3 }, garmentBytes(st, A.flat.fill)), ink);
        }
        const D = d.drills;
        if (D && !hs.hidden && h.drillMat) {
          for (const dr of hs.drills) {
            if ((dr.d.size ?? 1) <= DRILL_MIN) continue;
            const a = f.surf(`drill${dr.s}`, DRILL_VERTS, drillIndex, h.drillMat), b = f.surf(`dcore${dr.s}`, DRILL_CORE_VERTS, drillCoreIndex);
            const t = drillTag(dr);
            const z = putDrill(a, b, D, dr, f.scale, f.G, {
              fill: f.tint(t, garmentBytes(st, D.flat.fill)), hollow: f.tint(t, garmentBytes(st, D.flat.hollow)), ink,
            }, { near, far });
            if (dr.front) top = Math.max(top, z);
          }
        }
        f.ch.put(HAIR_DEPTH, { front: top, back: far });
        // what grows in place of the drills: its painter on a picture in head space, behind the body and over the head
        if (hs.swap && o.swap !== false) {
          const key = `${++h.paints}`, kc = Math.min(1.5, Math.max(0.3, f.px));
          [false, true].forEach((front, i) => {
            let w2 = h.swap[i];
            if (!w2) {
              const pic = new Picture(), mat = shader(CARD_FRAG, THREE.DoubleSide, { uPic: { value: pic.tex } });
              const quad = new Surf(4, [0, 1, 2, 0, 2, 3], mat, null, `hairSwap${i}`);
              h.fig.add(...quad.meshes);
              h.swap.push((w2 = { pic, mat, quad }));
            }
            w2.pic.paint(SWAP_BOX, kc, key, (g) => {
              g.imageSmoothingEnabled = false;
              hs.swap!(g, hs.H, front);
            });
            const B = SWAP_BOX, z = front ? top + 2 : far - 2;
            [[0, 0], [1, 0], [1, 1], [0, 1]].forEach(([u, v], j) => {
              w2!.quad.p(j, B[0] + u! * B[2], B[1] + v! * B[3], z);
              w2!.quad.a(j, u!, v!, 0, 0);
            });
            w2.quad.show(true);
            w2.quad.done();
          });
        }
      },
    },
  };
}
