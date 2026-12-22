// Teto: Kasane Teto in the clinic outfit of `teto_misprint_spritesheet.jpg`, drawn in a host's inks (`tetoStyle`): ink
// outlines, paper, the red spot ink, halftone tones. Character design (c) Sen / TWINDRILL. A host that draws her follows
// the TWINDRILL character guidelines.
//
// She is a character of the engine's figure system (`tetoCharacter`: `figure` of `@pve/engine/figure/character`): her
// body (`TETO_PROPORTIONS`, her springs, her hands on her body, her drills as head cards), her style, and her parts
// with her data. Units: the figure stands with her feet at (0, 0), y down, about 1000 units to the tip of the ahoge.
// Her right side is at -x (the viewer's left) in the front view.
//   parts    her skirts, tail and belt straps (`TETO_GARMENTS`, the host of the depth-sorted pass `cloth` and its front
//            pass over the jacket), her head and neck (`TETO_HEAD`), her face (`TETO_FACE`), her hair and drills
//            (`TETO_HAIR`), a variant's genes and a scene's own drawings (`variant.ts`), her legs (`TETO_LEGWEAR`) and
//            boots (`TETO_BOOT`, both in the `cloth` pass), her sleeves (`TETO_SLEEVE`, which order her hands) and
//            hands (`TETO_HAND`), what the host puts in her hands (`TetoSlots`), her jacket and collar (`TETO_TOP`)
//   motion   a solve with motion: stateless springs replay her recent motion, so the drills, the ahoge, the skirt,
//            the tail and the belt straps lag, whip and settle (the same frame in any render order)
//
// The outfit, as on the reference sheet: a high-collared jacket, white on her right and black on her left, red dashed
// seams, a white bar badge in corner marks on the black chest, a barcode tag on the white flap; a wide red belt with a
// straight strap and a looped strap; split pleated skirt inverting the jacket (black pleats her right, white her
// left), halftone underskirt, a long black tail cut on the slant with a red hem; her right leg in a black thigh-high
// with a red band, her left leg bare; three-buckle lug-sole boots; tsurime crimson eyes, swept bangs with a red cross
// clip, a red plaster on her left cheek, a crescent ahoge, outward-tilted spiral drills.
import type { RigProbe } from '@pve/engine/rig';
import type { ClothLathe, ClothMesh } from '@pve/engine/cloth';
import { garmentBytes, garmentPart, legSweep, loopSheet, pinGarments, solveGarments, thighRoot, type Garment, type GarmentSolve, type GarmentWear } from '@pve/engine/figure/garment';
import { taper, type Capsule } from '@pve/engine/drape';
import { clamp01 } from '@pve/engine/util';
import { FigureStyle, type RGB, type StyleSpec } from '@pve/engine/figure/style';
import { inkAt, type Ink } from '@pve/engine/figure/ink';
import { rect, shape } from '@pve/engine/figure/paint2d';
import { figure, type Character } from '@pve/engine/figure/character';
import type { Part } from '@pve/engine/figure/part';
import { TETO_TOP } from './top';
import { TETO_SLEEVE } from './sleeve';
import { topHemRest, topPart, topVols } from '@pve/engine/figure/top';
import { sleevePart } from '@pve/engine/figure/sleeve';
import { legwearPart, type LegwearDef } from '@pve/engine/figure/legwear';
import { faceOutline, headHull, headPart, sculptSurface } from '@pve/engine/figure/head';
import { facePart, type FaceEyes, type FaceMouth, type FaceParams } from '@pve/engine/figure/face';
import { TETO_HAND } from './hand';
import { TETO_BOOT } from './boot';
import { handArm, handPart, settleHands, type HandArm, type HandContacts, type HandParams, type HandsSpec, type HandState } from '@pve/engine/figure/hand';
import { footwearPart } from '@pve/engine/figure/footwear';
import { makeHead } from './head';
import { TETO_FACE, TETO_HEAD } from './face';
import { hairCards, hairPart, solveHair, type HairParams } from '@pve/engine/figure/hair';
import { paintDrill2d, type DrillPose } from '@pve/engine/figure/drill';
import { TETO_HAIR } from './hair';
import { variantPart } from './variant';
import type { Body, Bones, FigureMotion, FigurePose, Lag as BodyLag, LagChannel, Layers, Limb, Rig as BodyRig } from '@pve/engine/figure/body';
import type { Proportions } from '@pve/engine/figure/proportions';
import { capVol, DRAPE, HEAD, LEGS, latheVol, polarVol, TRUNK, type Vol } from '@pve/engine/figure/volumes';
import { Lathe, lerp3, norm3, type Ring, type V3, type Xf } from '@pve/engine/puppet';
import { geneLegCaps, type GeneHair, type GeneLegs } from './genes';

/** Her eye states: every face's, and her blindfold (`TETO_FACE`'s card `eyeBand`). */
export type Eyes = FaceEyes | 'band';
/** Her mouth states: every face's, and her taped sticker (the card `tapedSticker`). */
export type Mouth = FaceMouth | 'taped';

/** A pose of Teto: the body fields (`FigurePose` of `@pve/engine/figure/body`) and the fields of her parts (the hands
 *  of `figure/hand`; the hair of `figure/hair`: her drills, their mood, `plain`, and `hair`, what grows in place of
 *  her drills in a variant; the face of `figure/face`: the expression, the eyes, the brows, the gaze, the mouth, the
 *  blush, sweat, tears). */
export interface TetoPose extends FigurePose, HandParams, HairParams, FaceParams<'band', 'taped'> {
  // ----- cloth -----
  /** Secondary motion sway for skirt hem and hanging straps (-1..1), over the springs. */
  skirtSway?: number;
  /** Drape the skirts over the legs (default true; false draws the rest skirts that the legs cut, to compare). */
  drape?: boolean;
  strapSway?: number;
  /** Wind on her cloth (figure space, units/s^2, +y down): the skirts and the tail blow with it and flutter
   *  (`ClothWind` of `@pve/engine/cloth`). `phase` (rad) turns the ripples: step it with time. */
  wind?: { v: V3; phase: number };
  /** A figure of a crowd: her cloth replays in fewer steps (a cheaper solve, a little less sway). */
  quickCloth?: boolean;
  /** A figure of a crowd: her cloth does not solve, it turns with her thighs (`pinGarments`; no sway, the cheapest). */
  pinCloth?: boolean;
  /** The cloth replay of a board that compares solver settings: its steps and substeps, and whether the skirt and the
   *  tail solve on the grids of a small figure (default: 14 steps of 1 substep on the full grids; a small figure
   *  takes 8 steps of 2 on the small grids, `quickCloth` 5 steps of 2). A video does not set it. */
  clothSolve?: { steps?: number; substeps?: number; coarse?: boolean };
  // ----- variants -----
  /** Leave out the drills (`hair` or `geneHair` draws in their place), the legs (`under` or `geneLegs`) or the ahoge.
   *  A scene's own drawing replaces the gene's: `hair` replaces `geneHair`, `under` replaces `geneLegs`. */
  hide?: { drills?: boolean; legs?: boolean; ahoge?: boolean };
  /** The genes of a variant (`express` of `_genes.ts`): what grows in place of her drills, the legs in place of hers,
   *  the 偽 stamp over her head. `variantPart` draws them (Canvas2D drawings; GPU geometry, `_variantgl.ts`). */
  geneHair?: GeneHair;
  geneLegs?: GeneLegs;
  geneStamp?: boolean;
  /** A scene's own legs in place of hers (Canvas2D, with the 3D pelvis transform; a picture on the GPU). */
  under?: (c: CanvasRenderingContext2D, xf: Xf) => void;
  /** The colliders of the legs that `under` draws (figure space, from the 3D pelvis transform): the skirts drape over
   *  them and the straps lie on them, as on her own legs. Name a thigh `thighR`/`thighL` and a shin `shinR`/`shinL` so
   *  a strap solve can start them from her standing legs. */
  underCaps?: (xf: Xf) => Capsule[];
  /** Drawn in front of the skirts and under her front arm, with the 3D pelvis transform: the near half of what
   *  `under` draws (a harness on her hips and the legs on the camera's side of it). */
  hips?: (c: CanvasRenderingContext2D, xf: Xf) => void;
  /** A scene's own drawing over her head (head space). */
  over?: (c: CanvasRenderingContext2D) => void;
}

/** Her motion over time, for the springs: where she stands and how, at any time near `t`. */
export type TetoMotion = FigureMotion<TetoPose>;

/** Her line widths (units): the primary outline and the inner details. */
export const TETO_LINES = { lw: 2.5, lt: 1.35 } as const;
const LW = TETO_LINES.lw; // primary outline width (units)
const LT = TETO_LINES.lt; // inner detail line width

/** Her style in a host's inks (`StyleSpec` of `@pve/engine/figure/style`: the ink, the paper, the spot ink, the tone
 *  and the sheet calibration of the GPU pieces): her line widths, the red stitch and the halftone. */
export function tetoStyle(inks: Pick<StyleSpec, 'ink' | 'paper' | 'accent' | 'tone' | 'sheet'>): FigureStyle {
  return new FigureStyle({
    ink: inks.ink, paper: inks.paper, accent: inks.accent, tone: inks.tone,
    lw: TETO_LINES.lw, lt: TETO_LINES.lt,
    stitch: { dash: [5, 4], w: 1.55 },
    halftone: { cell: 6, r: 1.15, shade: 0.22, from: 0.35, span: 0.25 },
    sheet: inks.sheet,
  });
}

// ---------- the bodies ----------

// Her trunk in side view (`TETO_PROPORTIONS.trunk`): the shoulder blades round out the back, the bust the front, the
// waist cinches at the belt and the hips flare (front = z + b, back = z - b). Her jacket (`TETO_TOP`) is drawn on it
const TETO_TRUNK: readonly Ring[] = [
  { y: -768, a: 15, b: 15, z: -1 }, { y: -760, a: 29, b: 25, z: -2 }, { y: -747, a: 57, b: 37, z: -2 }, { y: -734, a: 67, b: 43, z: 0 },
  { y: -712, a: 66, b: 46, z: 3 }, { y: -684, a: 60, b: 43, z: 3 }, { y: -644, a: 51, b: 35, z: 1 }, { y: -606, a: 45, b: 31, z: 0 },
  { y: -564, a: 57, b: 39, z: -1 }, { y: -524, a: 75, b: 50, z: -2 }, { y: -502, a: 80, b: 54, z: -2 },
];

// ---------- the body ----------

/** Her proportions (`@pve/engine/figure/proportions`): the body of the reference sheet, about 1010 units to the tip
 *  of the ahoge. The ankle point of the rig is the top of her boot shaft. */
export const TETO_PROPORTIONS: Proportions = {
  joints: { pelvis: -520, spine: -606, chest: -700, neck: -786, head: -800 },
  headMid: -880,
  neckMark: -790,
  spread: { pelvisPitch: 0.2, spinePitch: 0.8, neck: 0.3, head: 0.7, headX: 0.3 },
  breath: { lift: 4, width: 0.012, depth: 0.03 },
  arm: {
    upper: 132, fore: 114, shoulder: [61, -734], shrug: [3, 14], rest: 0.62, elbow: 0.06, flexFwd: 0.15,
    // the clavicle lifts up to 9 units a radian past 1.47 (0.85 of `armR` over the A pose)
    clavicle: { from: 1.47, lift: 9 },
    // the elbow goes out, down and a little back; for hands on the face it hangs down in front of her chest, so the
    // forearms rise to the face and the fingers point up over the eyes
    pole: [1, 0.7, -0.35], poleLen: 200, soft: 0.03,
    to: { ears: { at: [66, -866, 4] }, face: { at: [30, -846, 52], pole: [0.35, 1, 0.5] } },
  },
  // the thigh, and the shin to the top of the boot shaft
  leg: { thigh: 201, shin: 124, hip: [34, -500], foot: 48, knee: 0.25, kneeOut: [6, 170, 260], soft: 0.01, plant: { reach: 0.99, fade: 24 } },
  foot: {
    // the ankle joint sits low in the boot, over the heel, as a real ankle does: the heel then swings only a little
    // out of the shaft line
    ankle: 182, pivot: [0, 140, 0], boot: 174, sole: { heel: -31, toe: 91, half: 28 },
    // a bent knee slackens the calf, so a crouched ankle flexes up to ~40° (a straight knee stops near 20°, but the rig
    // bends the knee whenever the shin leans that far): the sole stays flat on the floor under bent knees. The roll
    // is about 20°: the subtalar joint's range
    dorsi: 0.7, plantar: 0.85, relax: 0.2, roll: 0.35, stand: 60, kneel: [40, 60], slide: 60, length: 70,
  },
  layers: { side: 22, over: 60, overBack: -25, card: 10 },
  // the trunk is cut at the waist: the chest leans with the spine, the hips stay on the pelvis
  trunk: { rings: TETO_TRUNK, blend: [-640, -560] },
};

// The rig of a named pose steps at 24 fps (`pose` in `_kit.ts`): its springs replay on the same grid. A finer grid
// samples the same held pose again and adds nothing but cost.
const TETO_SPRINGS = [
  // drills: head x, y, roll
  { name: 'hx', follows: 'headX', hz: 2.3, zeta: 0.3, rate: 24, clamp: 160 },
  { name: 'hy', follows: 'headY', hz: 2.3, zeta: 0.3, clamp: 160 },
  { name: 'hr', follows: 'headRoll', hz: 2.3, zeta: 0.3, clamp: 0.8 },
  // ahoge: head x
  { name: 'ax', follows: 'headX', hz: 4.5, zeta: 0.22, clamp: 120 },
  // skirt: pelvis x, y
  { name: 'px', follows: 'pelvisX', hz: 2.8, zeta: 0.35, clamp: 160 },
  { name: 'py', follows: 'pelvisY', hz: 2.8, zeta: 0.35, clamp: 160 },
  // straps and tail: pelvis x, three links
  { name: 's1', follows: 'pelvisX', hz: 3.6, zeta: 0.3, clamp: 200 },
  { name: 's2', follows: 'pelvisX', hz: 2.6, zeta: 0.28, clamp: 200 },
  { name: 's3', follows: 'pelvisX', hz: 1.8, zeta: 0.26, clamp: 200 },
  // flare: pelvis y
  { name: 'fy', follows: 'pelvisY', hz: 3.0, zeta: 0.5, clamp: 200 },
] as const satisfies readonly LagChannel[];
/** The names of her spring channels. */
export type LagKey = (typeof TETO_SPRINGS)[number]['name'];
/** The lag of her springs: head x, y (units), roll (rad); ahoge x; pelvis x, y; strap segments 1..3 (x); flare (y). */
type Lag = BodyLag<LagKey>;

/**
 * Where her palms lie (`handContact` of `@pve/engine/figure/hand`): over the ear, flat on the side of the head on its
 * ear anchor (`TETO_HEAD.anchors`), the fingers up and back along the side locks; on the cheek, the fingers up over the
 * eyes; on the hip (akimbo: the forearm folds in toward her middle and the wrist comes to the waist), the palm on the
 * side of the hip just under the belt and a little to the front, the fingers forward and down, the thumb back, the
 * elbow out. The hand on the hip settles fully within 25 units of the waist and not at all past 55 (a solved hand on
 * the hip, its wrist a palm off the hip, still counts fully), so it blends in and out.
 */
const TETO_CONTACTS: HandContacts = {
  ears: { bone: 'head', at: [TETO_HEAD.anchors.earR!, TETO_HEAD.anchors.earL!], u: [[0, -0.85, -0.5], [0, -0.85, -0.5]] },
  face: { bone: 'head', at: [[-30, -846, 52], [30, -846, 52]], u: [[0.2, -1, 0.15], [-0.2, -1, 0.15]] },
  hip: { bone: 'pelvis', at: [[-50, -566, 14], [50, -566, 14]], u: [[0, 0.55, 0.85], [0, 0.55, 0.85]], near: 55, span: 30, inward: [0.45, 0.25] },
};

type Rig = BodyRig<HandArm>;

// ---------- her legs ----------

/** Her legs' look (`@pve/engine/figure/legwear`): her right leg in a black thigh-high from 60 % down the thigh, a red
 *  band at its top, a light shine on the bare thigh over it and a grey shine down the shin; her left leg bare, a
 *  halftone along its outer edge and a knee line. The GPU shin runs on into the boot (`legwearPart`'s `into`). */
const TETO_LEGWEAR: LegwearDef = {
  shape: { thigh: [26, 18.5], shin: [18.5, 12.8], knee: { at: 0.3, r: [18.5, 18] }, gpu: { shin: [18.5, 12.2] } },
  fill: 'paper',
  legs: [
    { cover: { from: 0.6, fill: 'ink', band: { to: 0.68, fill: 'accent', line: LT } }, stripes: [{ shin: [8, 6], w: 5, fill: 0.32 }, { thigh: [18, 14], w: 9, fill: 0.86 }] },
    { stripes: [{ thigh: [-24, -17], shin: [-17, -12], w: 14, fill: 'dots' }], knee: { pts: [[-8, 0], [0, 6], [6, 0]], w: 1.2, lift: 17 } },
  ],
};

// ---------- her cloth ----------

/** Angular span of Teto's long asymmetric back-right coat tail (rad, pelvis space): from the back round her right
 *  hip to the front of her right thigh, so it covers most of the thigh in a front view. */
const TAIL_PHI: readonly [number, number] = [-2.9, -0.4];

interface Skirts { sk: ClothLathe; under: ClothLathe; tail: ClothLathe }

function skirts(sx: number, sz: number, flare: number, tx: number, tz: number) {
  const f2 = 1 + (flare - 1) * 0.5;
  // Top rings tuck cleanly inside TORSO (a=71, b=47 at y=-536; a=75, b=49 at y=-524) so the skirt emerges smoothly
  // from underneath the jacket hem at every yaw with zero protruding hip corners
  return {
    sk: new Lathe([
      { y: -536, a: 65, b: 43 },
      { y: -504, a: 74, b: 49, x: sx * 0.2, z: sz * 0.2 },
      { y: -474, a: 98 * f2, b: 69 * f2, x: sx * 0.5, z: sz * 0.5 },
      { y: -426, a: 122 * flare, b: 88 * flare, x: sx, z: sz },
    ]),
    under: new Lathe([
      { y: -532, a: 62, b: 41 },
      { y: -404, a: 114 * flare, b: 84 * flare, x: sx * 0.6, z: sz * 0.6 },
    ]),
    // the tail's pinned top ring lies well inside the pleated skirt's first cell (the skirt's ring there is about 69 x
    // 46, less where a crease turns in): pinned at 66 x 44 it poked out through the pleats at the back, a bowtie of
    // tail at the top of the skirt
    tail: new Lathe([
      { y: -522, a: 58, b: 38 },
      { y: -504, a: 67, b: 44, x: sx * 0.15, z: sz * 0.15 },
      { y: -400, a: 126 * flare, b: 92 * flare, x: sx * 0.6 + tx * 0.4, z: sz * 0.6 + tz * 0.4 },
      { y: -270, a: 148 * flare, b: 110 * flare, x: sx + tx, z: sz + tz },
    ]),
  };
}

/** Thigh and shin colliders of a leg (figure space): one tapered capsule each, the thigh from `thighRoot`. */
function legCaps(l: { s: number; l: Limb }): Capsule[] {
  const H = l.l.a, K = l.l.b, A = l.l.c, n = l.s < 0 ? 'R' : 'L';
  return [...taper(thighRoot(H, K), K, 24.5, 18.5, 1, `thigh${n}`), ...taper(K, A, 18.5, 12.8, 1, `shin${n}`)];
}

const TETO_HIPS: Capsule = { a: [-22, -508, 0], b: [22, -508, 0], r: 28, name: 'hips' };

/** Her leg colliders of the cloth replay (`legSweep`): the thigh and the shin at their two ends (units). */
const TETO_LEG_RADII = { thigh: [24.5, 18.5], shin: [18.5, 12.8] } as const;

/** How far below its top row the peplum's rest leaves the belt for the pelvis (units, smoothstep). */
const PEPLUM_HOLD = 40;

/**
 * The peplum's rest for a pose (pelvis space): its top rows where the chest puts them (the belt that it hangs from is
 * rigid on the chest), its lower rows on the pelvis, the shift faded out over `PEPLUM_HOLD` units below the top. Pinned
 * on the pelvis alone, its top went through the belt where the chest turned or bent against the pelvis (a run).
 * Chest and pelvis space are one space at rest.
 */
function peplumRest(rest: ClothMesh, Xi: Xf, chest: Xf): ClothMesh {
  const src = rest.pos, pos = new Float32Array(src.length), y0 = src[1]!;
  for (let i = 0; i < src.length; i += 3) {
    const x = src[i]!, y = src[i + 1]!, z = src[i + 2]!;
    const e = clamp01((y - y0) / PEPLUM_HOLD), f = 1 - e * e * (3 - 2 * e);
    pos[i] = x, pos[i + 1] = y, pos[i + 2] = z;
    if (f <= 0) continue;
    const p = Xi.apply(chest.apply([x, y, z]));
    pos[i] = x + (p[0] - x) * f, pos[i + 1] = y + (p[1] - y) * f, pos[i + 2] = z + (p[2] - z) * f;
  }
  return { ...rest, pos };
}

/**
 * What her garment stack (`TETO_GARMENTS`, pelvis bone space) hangs on for a pose (`GarmentWear`): the coarse pleated
 * skirt cage (`sk`), the underskirt inside it (`under`), the coat tail (`tail`), the jacket's peplum, and the belt
 * straps (`strap`, `loop`) on her full hip-to-ankle legs, which sweep smoothly from standing to the pose. Gravity
 * tilts with her spring lag for deterministic anime sway. `coarse`: the grids of a small figure.
 */
function clothWear(B: Pick<Body, 'trunkOf'>, R: Rig, p: TetoPose, lag: Lag, coarse: boolean): GarmentWear {
  const b = R.b, X = b.pelvis, Xi = X.inv(), T = B.trunkOf(b.chest, b.pelvis);
  const r0 = norm3([X.m[0]!, X.m[1]!, X.m[2]!]);
  const L = 1.0 * lag.px, Tr = 1.2 * lag.s3, sw = (p.skirtSway ?? 0) * 18;
  const flare = 1 + Math.max(0, Math.min(0.35, -0.004 * lag.fy));
  const k = skirts(sw + L * r0[0], L * r0[2], flare, Tr * r0[0], Tr * r0[2]);

  // Belt pins in pelvis space (3 units off the jacket surface): the strap's top and the loop's top row
  const pin = (x: number, y: number, back = false): V3 => {
    const f = T.phiOf(x, y);
    return Xi.apply(b.chest.apply(T.local(back ? Math.PI - f : f, y, 3)));
  };
  const loopTop = loopSheet(LOOP_REST, pin(34, -596), pin(44, -596, true)).pos;

  // a variant's own legs (`underCaps`, or the gene legs that `_variantgl.ts` draws) hang the cloth as her legs do
  const hung = p.drape !== false && p.hide?.legs;
  const underCaps = hung
    ? (p.underCaps?.(X) ?? []).map((c): Capsule => ({ ...c, a: Xi.apply(c.a), b: Xi.apply(c.b) }))
    : [];
  const geneCaps = hung && p.geneLegs && !p.under ? geneLegCaps(p.geneLegs) : [];
  const motion = legSweep(p.drape === false || p.hide?.legs ? [] : R.legs, Xi, [TETO_HIPS, ...underCaps, ...geneCaps], TETO_LEG_RADII);

  const windAng = Math.max(-0.6, Math.min(0.6, (p.skirtSway ?? 0) * 0.12 + 0.004 * lag.px));
  const gravDir = norm3(Xi.dir([Math.sin(windAng), Math.cos(windAng), 0]));
  const gravity: V3 = [gravDir[0] * 2800, gravDir[1] * 2800, gravDir[2] * 2800];
  const windLen = p.wind ? Math.hypot(...p.wind.v) : 0, windDir = p.wind && windLen > 0 ? norm3(Xi.dir(p.wind.v)) : null;
  const wind = windDir ? { force: [windDir[0] * windLen, windDir[1] * windLen, windDir[2] * windLen] as V3, ripple: 0.45, waves: 3, phase: p.wind!.phase } : undefined;

  // Stylized anime cage: crisp 24x6 pleated A-line skirt + 10x9 flared tail (bold graphic planes, fast solve). The
  // tail is long: 9 rows (a row every 31 units) let it bend over a shin or a knee that lies under it (a kneeling pose).
  // The belt strap and the hip loop ride on the pleated skirt (`GarmentOn`): no solve of their own, their tops on their
  // belt pins
  const small = p.clothSolve?.coarse ?? coarse;
  return {
    X,
    ...(p.pinCloth ? { pin: true } : {}),
    rests: {
      under: { lathe: k.under },
      tail: { lathe: k.tail, grid: { cols: small ? 7 : 10, rows: small ? 6 : 9, hemRows: 1 } },
      sk: { lathe: k.sk, grid: { cols: small ? 18 : 24, rows: small ? 5 : 6, pleatDepth: 4.5, hemRows: 2 } },
      // the jacket's peplum is stiff: the wind blew it up over the belt
      peplum: { mesh: peplumRest(topHemRest(TETO_TOP, coarse), Xi, b.chest), per: { ...TETO_TOP.gpu.hem!.opts, wind: undefined } },
      strap: { on: { on: 'sk', pts: STRAP_ON, pins: [pin(18, -594)], hold: STRAP_HOLD } },
      loop: { on: { on: 'sk', pts: LOOP_ON, cols: 3, pins: [0, 1, 2].map((k): V3 => [loopTop[k * 3]!, loopTop[k * 3 + 1]!, loopTop[k * 3 + 2]!]), hold: STRAP_HOLD } },
    },
    motion,
    opts: {
      // 14 steps of 1 substep: the colliders move in finer steps than in 10 steps of 2, so less cloth cuts a leg, for
      // 0.7 of the work (the board `cloth-lab.ts` of igaku compares the settings). A crowd figure (`quickCloth`) and a
      // small figure replay in fewer steps
      steps: p.clothSolve?.steps ?? (p.quickCloth ? 5 : coarse ? 8 : 14),
      substeps: p.clothSolve?.substeps ?? (p.quickCloth || coarse ? 2 : 1),
      margin: 6.5,
      layerGap: 3.2,
      gravity,
      wind,
      shearComp: 5e-5,
      bendMerComp: 1e-4,
      bendRingComp: 3e-5,
      flarePull: 0.028,
    },
  };
}

/** Her cloth for a pose on a rig of body B (`clothWear` solved: `solveGarments`, or pinned to her thighs:
 *  `pinGarments`). */
export function clothOf(B: Pick<Body, 'trunkOf'>, R: Rig, p: TetoPose, lag: Lag, coarse = false): GarmentSolve {
  const w = clothWear(B, R, p, lag, coarse);
  return (w.pin ? pinGarments : solveGarments)(TETO_GARMENTS, w.X, w.rests, w.motion, w.opts);
}

/** The cloth of character `ch` for a pose without motion (tools and tests). */
export function tetoClothOf(ch: TetoCharacter, p: TetoPose): GarmentSolve {
  return clothOf(ch.body, ch.body.rig(p), p, ch.body.still);
}

/** Her draped skirts and the pelvis transform they hang from, for a pose without motion (tools and tests). */
export function dressedOf(ch: TetoCharacter, p: TetoPose): { X: Xf; k: Skirts } {
  const c = tetoClothOf(ch, p);
  return { X: c.X, k: { sk: c.lathes.sk!, under: c.lathes.under!, tail: c.lathes.tail! } };
}

/** Px a unit under which a GPU figure drapes its skirts on a coarse grid (`CharacterGL` option `coarse`): a crowd
 *  figure. */
export const COARSE_BELOW = 0.45;

/**
 * The solved body of character `ch` for the pose tools: the rig (bones, arms, legs), the springs' lag, the draped
 * skirts on the pelvis, the torso skinned to the chest, her hair. A figure at under `COARSE_BELOW` px a unit (`scale`)
 * drapes its skirts on a coarse grid. `layers`: its steadied draw layers solved before.
 */
export function tetoBody(ch: TetoCharacter, p: TetoPose, motion?: TetoMotion, scale = 1, layers?: Layers) {
  const B = ch.body, lag = motion ? B.lag(motion) : B.still;
  const R = B.rig(p);
  if (layers) B.applyLayers(R, layers);
  else if (motion) B.steady(R, motion.t, (u) => motion.at(u).pose);
  return { R, lag, cloth: clothOf(B, R, p, lag, scale < COARSE_BELOW), torso: B.trunkOf(R.b.chest, R.b.pelvis), hair: solveHair(TETO_HAIR, R, p, lag) };
}

// the hip loop at rest (pelvis space): from the front of the belt down past the pleats and up again to the back; its
// top row (`loopSheet`) gives the loop's pins on the belt
const LOOP_REST: V3[] = [
  [34, -594, 24], [48, -540, 24], [64, -482, 20], [74, -424, 14], [76, -382, 4], [86, -372, -8], [94, -390, -22],
  [86, -444, -30], [64, -498, -32], [44, -594, -36],
];
/** Width of the belt strap and of the hip loop (units). */
const STRAP_W = 13, LOOP_W = 10;
// The belt strap and the hip loop on the pleated skirt (`GarmentOn`: [phi, y, lift] on `sk`): their look in her idle
// pose as the cloth solve hung them (on her left front, the strap down to 20 units under the hem; the loop on her
// left hip, 3 x 4, its arms to about -450), baked by `.scratch/figure/strap/bake.ts`. Above the skirt they lie on the
// peplum (lift 15..23).
const STRAP_ON: readonly V3[] = [
  [0.4383, -593.09, 7.65], [0.4001, -571.29, 10.43], [0.3643, -549.64, 14.88], [0.3324, -528.19, 20.36], [0.2997, -503.57, 19.44],
  [0.2729, -483.76, 12.8], [0.254, -466.37, 7.11], [0.2396, -446.46, 5.58], [0.2239, -426.76, 4.86], [0.2112, -407.57, 2.39],
];
const LOOP_ON: readonly V3[] = [
  [0.8644, -595.48, 7.8], [1.3935, -596.27, 4.14], [1.9991, -595.31, 7.92],
  [1.0412, -549.6, 17.47], [1.4527, -549, 20.82], [1.6739, -546.3, 19.81],
  [1.0668, -499.41, 21.7], [1.4793, -496.17, 23.13], [1.6727, -492.33, 18.85],
  [1.1788, -459.61, 7.22], [1.4794, -455.37, 6.74], [1.7492, -448.33, 6.43],
];
/** The units of y under the belt over which the strap and the loop go from their belt pins to the skirt's surface. */
const STRAP_HOLD = 80;

/** The keeper on the loop strap, `wk` the ribbon's width over its full width (along the ribbon: +y). */
function keeperArt(c: CanvasRenderingContext2D, ic: Ink, wk: number) {
  shape(c, ic, rect(-10 * wk, -5.5, 10 * wk, 5.5), ic.style.paper, 1.6);
  shape(c, ic, rect(-6.5 * wk, -2.5, 6.5 * wk, 2.5), ic.style.ink, 0);
}

/** The metal tip at the end of the straight strap (it runs on along +y). */
function tipArt(c: CanvasRenderingContext2D, ic: Ink, wk: number) {
  shape(c, ic, rect(-7.5 * wk, -3, 7.5 * wk, 13), ic.style.paper, 1.8);
  c.beginPath(); c.arc(0, 5, 1.8 * wk, 0, Math.PI * 2); c.fillStyle = ic.style.ink; c.fill();
}

/**
 * Her cloth from the inside out (`@pve/engine/figure/garment`; hung by `clothWear`):
 *   under   the underskirt inside the pleated skirt (3.5 units in, a row shorter: no frill below the pleats, no lining
 *           at the skirt's edge where its hem folds over a thigh): halftone outside, only its lining shows under a
 *           skirt that a leg lifts. Canvas2D leaves its outside out on the tail's span: the tail hangs outside it
 *           there, and its frill a few units inside would sort through the tail by cell middles.
 *   tail    the long black coat tail on her back right (`TAIL_PHI`), cut on the slant, a red hem band, a grey line down
 *           each inner column; its lining shows the design with the ink turned grey.
 *   sk      the pleated skirt: black on her right, white on her left (shaded under the jacket), split at phi 0.01,
 *           pleat lines grey on the black and ink on the white, a red hem band; its lining black under the black
 *           half and light grey under the white (a pleat face that turns its inside at the edge of a lap stays black).
 *   peplum  the jacket's peplum below the belt, over the skirt and the tail top (the hem of `TETO_TOP`: her top part
 *           draws it on the GPU, `topPart`'s `hem`).
 *   strap   the belt strap, its metal tip a card at its end.
 *   loop    the hip loop, its keeper a card on its front arm.
 * The GPU ranks keep the draw order of her materials at an equal depth.
 */
const TETO_GARMENTS: readonly Garment[] = [
  {
    kind: 'offset', name: 'under', of: 'sk', by: -3.5, dropRows: 1, rank: 17,
    design: { panels: [{ phi: [-Math.PI, Math.PI], fill: 'paper', dots: 0.8 }], edge: 2 * LW, cut: TAIL_PHI, back: { mode: 'plain', lining: 0.28 } },
  },
  {
    kind: 'cloth', name: 'tail', span: TAIL_PHI, rank: 18,
    design: {
      panels: [{ phi: [-Math.PI, Math.PI], fill: 'ink', line: 0.58 }], hem: { from: 0.9, fill: 'accent' },
      lines: { at: 'inner', w: 1.35, to: 'hem' }, edge: 2 * LW, back: { mode: 'design', lining: 0.28 },
    },
  },
  {
    kind: 'cloth', name: 'sk', rank: 16,
    design: {
      panels: [{ phi: [-Math.PI, 0.01], fill: 'ink', line: 0.58 }, { phi: [0.01, Math.PI], fill: 'paper', line: 'ink', top: { to: 0.2, fill: 0.84 } }],
      hem: { from: 0.8, fill: 'accent' }, lines: { at: 'pleats', w: 1.4, to: 'bottom' }, seams: LW, edge: 2 * LW,
      back: { mode: 'split', lining: 'ink', light: 0.62 },
    },
  },
  { kind: 'mesh', name: 'peplum' },
  {
    kind: 'strap', name: 'strap', w: STRAP_W,
    design: { fill: 'accent', outline: 1.8, card: { name: 'tip', box: [-10, -6, 20, 22], w: STRAP_W, art: (c, k) => tipArt(c, k, 1) } },
  },
  {
    kind: 'loop', name: 'loop', w: LOOP_W,
    design: { fill: 'accent', outline: 1.8, refine: [3, 3], card: { name: 'keeper', at: 0.45, box: [-12, -8, 24, 16], w: STRAP_W, art: (c, k) => keeperArt(c, k, 1) } },
  },
];

// ---------- the figure ----------

/** What a host adds to Teto (`tetoCharacter`): its own parts at the places of her part order that its draw order
 *  needs, and the grip of her hands on what they hold. A host that adds nothing passes the hand part as it is, no
 *  parts and a grip that holds no hand. */
export interface TetoSlots<P extends TetoPose> {
  /** Her hand part as the host shows it (a hand that holds a prop draws another shape). */
  hand: (part: Part<P, HandState[]>) => Part<P, HandState[]>;
  /** Parts after her hands and before her jacket: what her hands hold. */
  afterHands: readonly Part<P, unknown, HandArm, LagKey>[];
  /** The frame of a hand that holds a prop (`HandsSpec.grip` of `@pve/engine/figure/hand`). */
  grip: NonNullable<HandsSpec<P>['grip']>;
}

/**
 * Teto as a character of parts (see the header), with the host's `slots`. Her draw order on Canvas2D: the drills
 * behind; the arms behind the body; the skirts, the belt straps and the legs (with the boots, standing on the ankle
 * point) in one depth order (`cloth`); the arms of layer 1; the neck, the jacket, the shoulders of layer-1 sleeves
 * merged into it, the collar; the straps and a lap or a knee that come forward in front of the jacket (the front pass
 * of `cloth`, clipped to the jacket's outline: between the collar and the panel's hem, trunk rings from -560 to -508,
 * 1.12 out); the arms of layer 2; the hair under the head, the head, the face, the hair over it, the sweat, the front
 * drills, a variant's `over`; the arms of layer 3. In each arm the hand draws under its sleeve or over it, scaled with
 * the sleeve's depth. On the GPU a crowd figure (under `COARSE_BELOW` px a unit) solves its cloth on coarse grids, and
 * an arm of layer 3 comes in front of the head and the front drills.
 *
 * Her hands on her body (`settleHands`): a hand held to the head (`handsTo`) lies on it; a hand at its IK target
 * (`reachR`, `reachL`) with `touchR`, `touchL` settles on the waist or the thigh there; a hand on the hip settles on
 * the waist; every hand keeps clear of her body and clothes (`bodyVols`) and of her other sleeve, and its arm reaches
 * the new wrist. A hand that holds a prop takes the slots' `grip`.
 */
export function tetoCharacter<P extends TetoPose>(style: FigureStyle, slots: TetoSlots<P>): TetoCharacter<P> {
  const ch: TetoCharacter<P> = figure<P, HandArm, LagKey>({
    proportions: TETO_PROPORTIONS,
    style,
    springs: TETO_SPRINGS,
    // her hands on her body and her drills as head cards, hung from anchors at the sides of her head
    hooks: {
      arm: handArm,
      hands: settleHands<P>({ def: TETO_HAND, arm: TETO_PROPORTIONS.arm, contacts: TETO_CONTACTS, vols: bodyVols, grip: slots.grip }),
      cards: hairCards(TETO_HAIR),
    },
    parts: [
      garmentPart<P, HandArm, LagKey>({
        name: 'skirt', garments: TETO_GARMENTS, wear: (f) => clothWear(ch.body, f.R, f.p, f.lag, f.coarse), order: 1, hull: 0.8,
        // the layers lie a few units apart and their cells are as big: a gap of 8 units keeps each layer whole where
        // two of them overlap (cells of the far side of the body are far more apart than that)
        gap: 8,
        pass: 'cloth',
        front: { order: 2.48, band: [-560, -508], out: 1.12, strapAbove: -505 },
      }),
      headPart<P>(TETO_HEAD, { marks: TETO_FACE.gpu.skin }),
      facePart<P>(TETO_FACE, { lathe: TETO_HEAD.flat.lathe, clip: (H) => faceOutline(TETO_HEAD.flat, H), gpu: sculptSurface(TETO_HEAD.gpu), morph: TETO_HEAD.gpu.morph }),
      hairPart<P>(TETO_HAIR, { swap: false }),
      variantPart,
      // a variant that hides her legs draws its own on Canvas2D (`variantPart`); the GPU draws hers under it
      legwearPart<P>(TETO_LEGWEAR, style, { flatWhen: (p) => !p.hide?.legs, join: { pass: 'cloth', split: 3 }, into: 24 }),
      footwearPart<P>(TETO_BOOT, TETO_PROPORTIONS, { flatWhen: (p) => !p.hide?.legs, flatDrop: false, join: { pass: 'cloth', length: 120, r: 46 } }),
      sleevePart<P>(TETO_SLEEVE, TETO_TOP, { hand: true, push: true }),
      slots.hand(handPart<P>(TETO_HAND, { flatHint: 'chest', push: true })),
      ...slots.afterHands,
      topPart<P>(TETO_TOP, { collar: 2.45, hem: 'peplum' }),
    ] as Part<P, never, HandArm, LagKey>[],
  });
  return ch;
}

/** Teto as a character of the figure system with a host's pose type `P`. */
export type TetoCharacter<P extends TetoPose = TetoPose> = Character<P, HandArm, LagKey>;

/** Draw a standalone drill of her hair in style `st` (the helix of `paintDrill2d` with her drills `TETO_HAIR.drills`,
 *  as her figure draws them) at sheet `(x, y)` and `scale`. `funnel`: the inside of the opening drill shows in the
 *  hollow ink between its turns (`DrillPaint.funnel`). */
export function drawDrillSpiral(c: CanvasRenderingContext2D, st: FigureStyle, x: number, y: number, scale: number, d: DrillPose, spin = 0.4, funnel = false) {
  const ic = inkAt(st, scale), D = TETO_HAIR.drills!;
  const op = clamp01(d.open ?? 0);
  c.save();
  c.translate(x, y);
  c.scale(scale, scale);
  c.lineJoin = 'round';
  c.lineCap = 'round';
  c.rotate(-0.24 * (1 - op));
  paintDrill2d(c, ic, D.shape, D.flat, d, spin, 0, scale, { funnel });
  c.restore();
}

/** Draw one drill of her hair on Canvas2D in style `st` in its own frame placed by `m` (drill units to sheet px: her
 *  card, `drillCard` of a drill of a solve, under the figure's place and scale), with `px` sheet px a unit. `spin`
 *  and `bend` as `paintDrill2d`. `o.gpu` (0..1): how much it paints as her GPU drill does (`DrillPaint.gpu`): 1 for
 *  a 2D drill that takes the place of her GPU drill. `o.funnel` as `drawDrillSpiral`. */
export function drawDrillAt(c: CanvasRenderingContext2D, st: FigureStyle, m: DOMMatrix, px: number, d: DrillPose, spin: number, bend: number, o: { gpu?: number; funnel?: boolean } = {}) {
  const D = TETO_HAIR.drills!, gpu = o.gpu ?? 0;
  c.save();
  c.transform(m.a, m.b, m.c, m.d, m.e, m.f);
  c.lineJoin = 'round';
  c.lineCap = 'round';
  paintDrill2d(c, inkAt(st, px), D.shape, D.flat, d, spin, bend, px, { funnel: o.funnel, ...(gpu > 0 ? { gpu: { k: gpu, w: D.gpu.w } } : {}) });
  c.restore();
}

/** The inks of her drills in style `st` as sheet bytes: the fill, the hollow and the gloss of the 2D, the line and the
 *  gloss of the GPU (the palette of a `CanvasFigure` that holds a 2D drill in place of her GPU drill). */
export function drillInks(st: FigureStyle): RGB[] {
  const D = TETO_HAIR.drills!;
  return [...[D.flat.fill, D.flat.hollow, D.flat.gloss].map((c) => garmentBytes(st, c)), D.gpu.line, D.gpu.gloss];
}

/** The rest skirts (no sway): the volumes a hand keeps clear of. */
const REST_SKIRTS = skirts(0, 0, 1, 0, 0);

/**
 * The volumes of her body and clothes that her hands touch or keep clear of (`settleHands`), matched to the meshes
 * the GPU draws: the jacket on the chest; the peplum, the skirts (the tail on its own angles, down to its hem) and the
 * hips on the pelvis; the legs (`legCaps`); the drawn 3D head with its hair (`makeHead` of `head.ts` as a polar hull:
 * `headHull` of `@pve/engine/figure/head`, measured once for `TETO_HEAD`, the hidden variants left out). The cloth hangs a
 * little off its rest lathe: the pads hold that.
 */
function bodyVols(b: Bones, legs: readonly { s: number; l: Limb }[]): Vol[] {
  return [
    ...topVols(TETO_TOP, b.chest, b.pelvis, TRUNK),
    // the skirt drapes up to 5 units out of its rest lathe, the tail falls 5 to 15 units inside its rest lathe
    latheVol('skirt', DRAPE, REST_SKIRTS.sk, b.pelvis, 5),
    latheVol('tail', DRAPE, REST_SKIRTS.tail, b.pelvis, -4, TAIL_PHI, -340),
    capVol('hips', DRAPE, b.pelvis.apply(TETO_HIPS.a), b.pelvis.apply(TETO_HIPS.b), TETO_HIPS.r),
    ...legs.flatMap(legCaps).map((c) => capVol(c.name ?? 'leg', LEGS, c.a, c.b, c.r, c.rb ?? c.r, 1.5)),
    // the cloth over a thigh: the skirt lies on it (the thigh's 24.5, the solve's margin 6.5, the leather of the next
    // layer), so a lifted thigh carries it out to where a hand would cut it; the upper part only, the skirt ends above
    // the knee
    ...legs.map((l) => capVol('clothOverThigh', DRAPE, thighRoot(l.l.a, l.l.b), lerp3(l.l.a, l.l.b, 0.6), 34, 30)),
    polarVol('head', HEAD, headHull(TETO_HEAD, () => makeHead({})), b.head, 0.5),
  ];
}

/**
 * The rig of a pose of character `ch` for `pve rig` (figure units, feet at 0, y down, z toward the camera): the
 * joints, the arm and leg chains, the body volumes the hands must stay out of, the soles, and the draw layers that can
 * flip.
 */
export function tetoProbe(ch: TetoCharacter, p: TetoPose, t?: number, at?: (u: number) => TetoPose): RigProbe {
  const B = ch.body, R = B.rig(p), b = R.b;
  if (t !== undefined && at) B.steady(R, t, at);
  const core = B.probe(R, p);
  const handsTo = p.handsTo;
  // the legs as bodies (the thigh from `thighRoot`, like the colliders, with radii a little inside theirs) and the
  // skirts as cloth grids that must stay out of them. The probe has no screen placement: the skirts take no spring lag
  const legBodies = R.legs.flatMap((l) => {
    const n = l.s < 0 ? 'R' : 'L', H = l.l.a, K = l.l.b;
    return [{ name: `thigh${n}`, a: thighRoot(H, K), b: K, r: 21 }, { name: `shin${n}`, a: K, b: l.l.c, r: 15 }];
  });
  const cl = clothOf(B, R, p, B.still), hits = legBodies.map((x) => x.name);
  const cloth = (name: string, m: ClothMesh) => {
    const pts: V3[] = [];
    for (let i = 0; i < m.cols * m.rows; i++) pts.push(cl.X.apply([m.pos[i * 3]!, m.pos[i * 3 + 1]!, m.pos[i * 3 + 2]!]));
    return { name, rows: m.rows, cols: m.cols, closed: m.closed, pts, hits };
  };
  const straps = R.legs.length && !p.hide?.legs ? [cloth('strap', cl.meshes.strap!), cloth('loop', cl.meshes.loop!)] : [];
  return {
    joints: core.joints, limbs: core.limbs, layers: core.layers,
    bodies: [
      { name: 'head', a: b.head.apply([0, -905, 0]), b: b.head.apply([0, -850, 0]), r: 52 },
      { name: 'chest', a: b.chest.apply([0, -735, 0]), b: b.spine.apply([0, -600, 0]), r: 44 },
      { name: 'hips', a: b.pelvis.apply([0, -560, 0]), b: b.pelvis.apply([0, -470, 0]), r: 52 },
      ...legBodies,
    ],
    ends: [
      { joint: 'wristR', allow: handsTo ? ['head'] : [] }, { joint: 'wristL', allow: handsTo ? ['head'] : ['hips'] },
    ],
    soles: core.soles, anchors: core.anchors, ...(core.ground ? { ground: core.ground } : {}), ...(core.steps ? { steps: core.steps } : {}),
    cloth: R.legs.length ? [cloth('skirt', cl.meshes.sk!), cloth('underskirt', cl.meshes.under!), cloth('tail', cl.meshes.tail!), ...straps] : [],
  };
}
