// The mannequin: a plain figure of the engine, built from the parts of `figure/part` on the body of `figure/body`.
// It shows that a body is code plus numbers: a build (`MannequinBuild`: the height, the head, the neck, the shoulders,
// the hips, the legs, the arms, the girth) gives all the proportions and the shapes of its pieces. `NEUTRAL_BUILD`,
// `TALL_BUILD` and `CHIBI_BUILD` are three of them.
//   parts    head (an egg lathe with a centre line and an eye line, on a neck), torso (a chest lathe on the chest bone
//            and a pelvis lathe on the pelvis bone, with centre lines), arms (capsules and a mitt), legs (capsules and a
//            foot that turns with the ankle of `Body.footFlex` and `footRoll`), and a skirt (`dress: 'skirt'`: a cloth
//            garment of `figure/garment` on the pelvis, draped over the legs). `hands: 'hand'` puts five-finger gloved
//            hands of `figure/hand` (`plainHand`) in place of the mitts, `feet: 'shoe'` plain shoes of
//            `figure/footwear` (`plainShoe`) in place of the feet. `top: 'top'` puts on a plain top with a stand collar
//            and a red hem band (`figure/top`, on the trunk of the proportions) and long sleeves (`figure/sleeve`) in
//            place of the arms' capsules; `legwear: 'socks'` black socks with a red band (`figure/legwear`) in place
//            of the legs' capsules. `hairdo: 'bob'` puts a grey bob on the head (`figure/hair`: a shell to the jaw that
//            keeps the face open, bangs), `hairdo: 'twintail'` the bob with two helix twin-tails (`figure/drill`) on
//            head cards, swung by the head's springs. `face: 'simple'` puts a simple face on the head (`figure/face`:
//            dot eyes, brows, a mouth that opens for the visemes; the expressions of `expr` and the face fields work).
//            Each has a Canvas2D and a GPU painter.
//   style    the ink outline, a paper fill, one grey for the far side (an arm behind the body, the far leg).
//   poses    idle, tpose, walk, run, sprint (`figure/gait`, scaled to the legs), reach, crouch: `act` in the pose,
//            resolved for the build when it is drawn, so `--set build=` changes the pose with the body.
//   draw     `drawMannequin(c, x, y, scale, p, motion, renderer)`: '2d' paints on Canvas2D, 'gpu' puts the figure on a
//            `FigureLayer` (`figure/layer`). The figure pass knows it as the kind `mannequin`.
//   board    `mannequinRig(ctx)` is a `RigFigure` for `pve rig` with both renderers, and `mannequinBoard` its board.
//            `parts-<act>`: the act with the hands and the shoes; `top-<act>`: in the top, the sleeves and the socks.
import type { Capsule } from '../drape';
import { HAND, Lathe, norm3, type Ring, type V3, type Xf } from '../puppet';
import { rigBoard, type RigFigure, type RigParam, type RigValue } from '../rig';
import type { SceneCtx } from '../scene';
import { bootFrame, type BodyLeg, type FigureMotion, type FigurePose, type LagChannel } from './body';
import { CharacterGL, figure, limb2d, type Character, type CharacterSolve } from './character';
import { gait, RUN, SPRINT, WALK, type Gait } from './gait';
import { footwearPart, plainShoe, type BootLook } from './footwear';
import { garmentPart, legSweep, type Garment } from './garment';
import { legwearPart, type LegwearDef } from './legwear';
import { sleevePart, type SleeveDef } from './sleeve';
import { topPart, type TopDef } from './top';
import { handPart, plainHand, type HandLook, type HandParams } from './hand';
import { hairCards, hairPart, type HairDef, type HairParams, type Hem } from './hair';
import { FACE_PARAMS, facePart, type FaceDef, type FaceParams, type FaceSurface } from './face';
import { latheSurface } from './head';
import { FigureLayer, figureLayerOf } from './layer';
import { lines, shape } from './paint2d';
import type { FigureSolve, Part } from './part';
import type { Proportions } from './proportions';
import { figureKind, recordFigure } from './show';
import { FigureStyle, type RGB } from './style';
import { capVol, latheVol, LEGS, TRUNK } from './volumes';

/** The numbers of a mannequin body. Units: figure units (`figure/proportions`). */
export interface MannequinBuild {
  /** The top of the head over the floor. */
  height: number;
  /** The head from the chin to the top. */
  head: number;
  /** The chin to the shoulder line. */
  neck: number;
  /** The x of the shoulder joints and of the hip joints. */
  shoulders: number;
  hips: number;
  /** The hip joints over the floor, and the shoulder to the wrist, as parts of the height. */
  legs: number;
  arms: number;
  /** The thickness of the limbs and the trunk (1: plain). */
  girth: number;
}

/** A plain adult body about 7.7 heads tall. */
export const NEUTRAL_BUILD: MannequinBuild = { height: 1000, head: 130, neck: 40, shoulders: 82, hips: 46, legs: 0.5, arms: 0.29, girth: 1 };
/** A tall adult: long legs, broad shoulders, a smaller head for its height. */
export const TALL_BUILD: MannequinBuild = { height: 1150, head: 138, neck: 50, shoulders: 98, hips: 52, legs: 0.53, arms: 0.3, girth: 1.08 };
/** A chibi: a big head (2.6 heads tall), a short neck, short thick limbs. */
export const CHIBI_BUILD: MannequinBuild = { height: 640, head: 250, neck: 14, shoulders: 60, hips: 34, legs: 0.34, arms: 0.21, girth: 1.3 };

export const MANNEQUIN_BUILDS = { neutral: NEUTRAL_BUILD, tall: TALL_BUILD, chibi: CHIBI_BUILD } as const;
export type MannequinBuildName = keyof typeof MANNEQUIN_BUILDS;

/** The heights of a build that the proportions and the shapes share. */
function levels(b: MannequinBuild) {
  const H = b.height, top = -H, chin = top + b.head, sy = chin + b.neck, hy = -b.legs * H, T = hy - sy;
  const ankle = 0.15 * b.legs * H, k = H / 1000, g = k * b.girth;
  return { H, top, chin, sy, hy, T, ankle, k, g, legLen: -hy - ankle, arm: b.arms * H, foot: 0.15 * H, rx: 0.4 * b.head, rz: 0.44 * b.head };
}

/** The proportions (`figure/proportions`) of a build. */
export function mannequinProportions(b: MannequinBuild): Proportions {
  const v = levels(b), { k } = v;
  return {
    joints: { pelvis: v.hy - 0.08 * v.T, spine: v.sy + 0.62 * v.T, chest: v.sy + 0.3 * v.T, neck: v.sy - 0.3 * b.neck, head: v.chin - 0.12 * b.head },
    headMid: v.top + b.head / 2,
    neckMark: (v.chin + v.sy) / 2,
    spread: { pelvisPitch: 0.2, spinePitch: 0.8, neck: 0.3, head: 0.7, headX: 0.3 },
    breath: { lift: 4 * k, width: 0.012, depth: 0.03 },
    arm: {
      upper: 0.53 * v.arm, fore: 0.47 * v.arm, shoulder: [b.shoulders, v.sy + 0.08 * v.T], shrug: [3 * k, 14 * k],
      rest: 0.2, elbow: 0.06, flexFwd: 0.15, clavicle: { from: 1.47, lift: 9 * k },
      pole: [1, 0.7, -0.35], poleLen: 200 * k, soft: 0.03,
      to: {
        ears: { at: [1.05 * v.rx, v.top + 0.6 * b.head, 4 * k] },
        face: { at: [0.35 * v.rx, v.chin - 0.3 * b.head, 0.9 * v.rz], pole: [0.35, 1, 0.5] },
      },
    },
    leg: {
      thigh: 0.5 * v.legLen, shin: 0.5 * v.legLen, hip: [b.hips, v.hy], foot: b.hips + 4 * k, knee: 0.2,
      kneeOut: [6 * k, 170 * k, 260 * k], soft: 0.01, plant: { reach: 0.99, fade: 24 * k },
    },
    foot: {
      ankle: v.ankle, pivot: [0, 0, 0], boot: v.ankle, sole: { heel: -0.22 * v.foot, toe: 0.7 * v.foot, half: 0.2 * v.foot * b.girth },
      dorsi: 0.7, plantar: 0.85, relax: 0.2, roll: 0.35, stand: 60 * k, kneel: [40 * k, 60 * k], slide: 20 * k, length: 0.5 * v.foot,
    },
    layers: { side: 22 * k, over: 60 * k, overBack: -25 * k, card: 10 * k },
    trunk: { rings: shapeOf(b).trunk, blend: [v.sy + 0.5 * v.T, v.sy + 0.75 * v.T] },
  };
}

/** The proportions of the neutral build. */
export const MANNEQUIN_PROPORTIONS: Proportions = mannequinProportions(NEUTRAL_BUILD);

/** The style of the mannequin: a dark ink, a warm paper, a red accent, plain greys. */
export const MANNEQUIN_STYLE = new FigureStyle({
  ink: '#16181c', paper: '#f4f1ea', accent: '#d8343c',
  tone: (v) => `rgb(${Math.round(255 * v)},${Math.round(255 * v)},${Math.round(255 * v)})`,
  lw: 2.5, lt: 1.35, stitch: { dash: [5, 4], w: 1.55 },
  halftone: { cell: 6, r: 1.15, shade: 0.22, from: 0.35, span: 0.25 },
  sheet: { ink: 0.0035, paper: 0.89 },
});

/** The grey of the far side (an arm behind the body, the far leg). */
const FAR = 0.78;

/** The look of the hands (`hands: 'hand'`): a glove of the paper with a grey shade (linear colours of the final
 *  picture: the style's sheet calibration takes 0.89 to its paper). */
const GLOVE: HandLook = {
  light: [-0.32, 0.52, 0.79], lit: [0.89, 0.89, 0.89], shade: [0.62, 0.62, 0.62], deep: [0.48, 0.48, 0.48], steps: [0.24, -0.25],
  ink: [0.0035, 0.0035, 0.0035],
};
/** The look of the shoes (`feet: 'shoe'`): paper leather in three greys, no rim, an ink welt line. */
const SHOE: BootLook = {
  leather: { light: [-0.35, 0.55, 0.76], base: [0.45, 0.45, 0.45], mid: [0.68, 0.68, 0.68], hi: [0.89, 0.89, 0.89], rim: [0, 0, 0], steps: [0.6, 0.1], rimAt: 2 },
  metal: { light: [-0.3, 0.55, 0.78], lit: [0.89, 0.89, 0.89], shade: [0.6, 0.6, 0.6], step: 0.25 },
  flat: { ink: 0x16181c, paper: 0xf4f1ea, sheen: 0x8a8a8a, welt: 0x16181c },
};

/** The acting poses of the mannequin. */
export type MannequinAct = 'idle' | 'tpose' | 'walk' | 'run' | 'sprint' | 'reach' | 'crouch';
export const MANNEQUIN_ACTS: readonly MannequinAct[] = ['idle', 'tpose', 'walk', 'run', 'sprint', 'reach', 'crouch'];

/** A pose of the mannequin: the body fields, the hand fields (`figure/hand`), the hair fields (`figure/hair`), the face
 *  fields (`figure/face`), the build, an act at time `actT` (resolved for the build when it is drawn; the fields of the
 *  pose itself go over the act's), its clothes (`dress`, default none), its hands (`hands`: mitts, or five-finger
 *  hands), its feet (`feet`: bare feet, or shoes), its top (`top`: none, or a top with sleeves), its legwear
 *  (`legwear`: bare, or socks), its hair (`hairdo`: none, a bob, or a bob with twin-tails) and its face (`face`: none,
 *  or a simple face). */
export interface MannequinPose extends FigurePose, HandParams, HairParams, FaceParams {
  build?: MannequinBuildName;
  act?: MannequinAct;
  actT?: number;
  dress?: 'none' | 'skirt';
  hands?: 'mitt' | 'hand';
  feet?: 'bare' | 'shoe';
  top?: 'none' | 'top';
  legwear?: 'bare' | 'socks';
  hairdo?: MannequinHairdo;
  face?: 'none' | 'simple';
  hide?: { legs?: boolean; drills?: boolean; ahoge?: boolean };
}

/** The hair of the mannequin: none, a bob, a bob with twin-tails. */
export type MannequinHairdo = 'none' | 'bob' | 'twintail';

/** The hip to the ankle joint of the leg that the gait presets of `figure/gait` were made for. */
const GAIT_LEG = 465;

/** A gait for legs of another length: the stride and the float scale with the leg. */
const gaitFor = (P: Proportions, g: Gait): Gait => {
  const s = (P.leg.thigh + P.leg.shin + P.foot.pivot[1]) / GAIT_LEG;
  return { ...g, stride: g.stride * s, float: g.float * s };
};

/** The body fields of an act at time t for a body of build b. Pure function of t. */
export function mannequinAct(b: MannequinBuild, name: MannequinAct, t: number): FigurePose {
  const P = mannequinProportions(b), v = levels(b), A = P.arm, reach = A.upper + A.fore, Lg = P.leg.thigh + P.leg.shin;
  const breath = 0.5 + 0.5 * Math.sin(t * 2.2);
  switch (name) {
    case 'idle':
      return { breath, armR: 0.05, armL: 0.08, elbowR: 0.15, elbowL: 0.12, headYaw: 0.04 * Math.sin(t * 0.7) };
    case 'tpose':
      return { armR: Math.PI / 2 - A.rest, armL: Math.PI / 2 - A.rest, elbowR: A.elbow, elbowL: A.elbow };
    case 'walk':
      return { breath, ...gait(P, t / 1.0588, gaitFor(P, WALK)) };
    case 'run':
      return { ...gait(P, t / 0.7059, gaitFor(P, RUN)) };
    case 'sprint':
      return { ...gait(P, t / 0.6, gaitFor(P, SPRINT)) };
    case 'reach':
      return {
        breath, headYaw: -0.12, headPitch: -0.1, twist: -0.06,
        reachR: [-0.5 * b.shoulders, v.sy - 0.1 * reach, 0.8 * reach], reachL: [1.3 * b.shoulders, v.sy - 0.7 * reach, 0.25 * reach],
      };
    case 'crouch': {
      const br = Math.sin(t * 3.2);
      return {
        hip: [0, (0.5 + 0.01 * br) * Lg, -0.15 * Lg], footR: [-0.1 * Lg, 0, 0.08 * Lg], footL: [0.1 * Lg, 0, 0.08 * Lg], kneeR: -0.6, kneeL: 0.6,
        pitch: 0.5 + 0.02 * br, headPitch: -0.4, armFwdR: 0.7, armFwdL: 0.7, elbowR: 0.6, elbowL: 0.6, shrug: 0.2,
      };
    }
  }
}

// ---------------------------------------------------------------- parts

/** The shapes of the pieces of a build. */
interface Shape {
  head: Lathe; top: number; chin: number; eye: number;
  neck: { a: number; b: number; r: number };
  chest: Lathe; pelvis: Lathe; waist: number; hip: number; sy: number;
  /** The trunk as one surface (`Proportions.trunk`): the chest rings, then the pelvis rings below the waist. */
  trunk: Ring[];
  arm: [number, number, number]; mitt: [number, number, number];
  leg: [number, number, number]; foot: [number, number];
}

function shapeOf(b: MannequinBuild): Shape {
  const v = levels(b), W = b.shoulders, g = v.g, h = b.head, rx = v.rx, rz = v.rz;
  const thigh = 40 * g, hipW = b.hips + thigh;
  const ring = (y: number, f: number, fz: number, z = 0) => ({ y, a: rx * f, b: rz * fz, z });
  const chest: Ring[] = [
    { y: v.sy - 0.06 * v.T, a: 0.45 * W, b: 0.35 * W }, { y: v.sy + 0.05 * v.T, a: 0.95 * W, b: 0.5 * W * b.girth },
    { y: v.sy + 0.3 * v.T, a: 0.88 * W, b: 0.52 * W * b.girth }, { y: v.sy + 0.62 * v.T, a: 0.7 * W, b: 0.42 * W * b.girth },
  ];
  const pelvis: Ring[] = [
    { y: v.sy + 0.55 * v.T, a: 0.72 * W, b: 0.42 * W * b.girth }, { y: v.hy - 0.1 * v.T, a: Math.max(0.8 * W, 0.95 * hipW), b: 0.5 * W * b.girth },
    { y: v.hy + 0.1 * v.T, a: 0.85 * hipW, b: 0.44 * W * b.girth },
  ];
  const waist = v.sy + 0.62 * v.T;
  return {
    head: new Lathe([
      ring(v.top, 0.12, 0.12), ring(v.top + 0.08 * h, 0.62, 0.62), ring(v.top + 0.25 * h, 0.92, 0.92), ring(v.top + 0.5 * h, 1, 1),
      ring(v.top + 0.72 * h, 0.86, 0.9, 0.03 * rz), ring(v.top + 0.9 * h, 0.55, 0.62, 0.06 * rz), ring(v.chin, 0.18, 0.22, 0.06 * rz),
    ]),
    top: v.top, chin: v.chin, eye: v.top + 0.55 * h,
    neck: { a: v.sy + 0.02 * v.T, b: v.chin - 0.25 * h, r: Math.min(0.42 * rx, 0.32 * W) },
    chest: new Lathe(chest),
    pelvis: new Lathe(pelvis),
    trunk: [...chest, ...pelvis.filter((r) => r.y > waist)],
    waist, hip: v.hy + 0.1 * v.T, sy: v.sy,
    arm: [24 * g, 19 * g, 14 * g], mitt: [0.4 * (0.47 * v.arm), 17 * g, 13 * g],
    leg: [thigh, 27 * g, 17 * g], foot: [15 * g, 12 * g],
  };
}

type MF = FigureSolve<MannequinPose>;
const paper = (k: { style: FigureStyle }, far: boolean) => (far ? k.style.tone(FAR) : k.style.paper);
const paperBytes = (st: FigureStyle, far: boolean): RGB => (far ? st.grey(FAR) : st.bytes.paper);
/** The 2D draw order of an arm on draw layer `l` of `figure/body`: 0 behind all, else over the trunk of that layer. */
const armOrder = (l: number) => (l === 0 ? 0 : l + 0.5);

/** Surface lines of a lathe as polylines (the runs that face the camera). */
const surfaceLines = (L: Lathe, X: Xf, uvs: readonly (readonly [number, number])[][]) => uvs.flatMap((uv) => L.curve(X, uv, { lift: 0.5 }));
/** The same lines on the GPU: every sample, lifted off the surface (the depth test hides the far ones). */
const surfacePts = (L: Lathe, X: Xf, uv: readonly (readonly [number, number])[], lift: number): V3[] => {
  const out: V3[] = [];
  for (let i = 0; i + 1 < uv.length; i++) {
    const [p0, y0] = uv[i]!, [p1, y1] = uv[i + 1]!, n = Math.max(10, Math.ceil(Math.abs(p1 - p0) / 0.12));
    for (let j = 0; j < n; j++) out.push(L.at(X, p0 + ((p1 - p0) * j) / n, y0 + ((y1 - y0) * j) / n, lift));
  }
  const [pl, yl] = uv[uv.length - 1]!;
  out.push(L.at(X, pl, yl, lift));
  return out;
};

function headPart(sh: Shape): Part<MannequinPose, { X: Xf; na: V3; nb: V3; collar: boolean; guides: boolean }> {
  const centre = [[0, sh.top + 0.3 * (sh.chin - sh.top)], [0, sh.chin]] as const;
  const eyes = [[-1.2, sh.eye], [1.2, sh.eye]] as const;
  const tag = { part: 'head', side: 0, layer: 3 } as const;
  return {
    name: 'head',
    // the centre line and the eye line are the guides of a head without a face (`face`)
    solve: (f: MF) => ({
      X: f.R.b.head, na: f.R.b.chest.apply([0, sh.neck.a, 0]), nb: f.R.b.head.apply([0, sh.neck.b, 0]), collar: f.p.top === 'top',
      guides: f.p.face !== 'simple',
    }),
    colliders: (s) => [latheVol('head', TRUNK, sh.head, s.X)],
    // in a top the neck draws on its own under the top's collar (piece 1), else with the head
    pieces: (s) => (s.collar ? [{ order: 2.25, tag, i: 1 }, { order: 3, tag, i: 0 }] : [{ order: 3, tag, i: 0 }]),
    paint2d: (c, k, s, piece) => {
      if (piece.i === 1 || !s.collar) limb2d(c, k, [[s.na, s.nb, sh.neck.r, sh.neck.r]], k.style.paper);
      if (piece.i === 1) return;
      shape(c, k, sh.head.outline(s.X, sh.top, sh.chin), k.style.paper);
      if (s.guides) lines(c, k, surfaceLines(sh.head, s.X, [[...centre], [...eyes]]));
    },
    gpu: {
      update: (_h, s, f) => {
        const fill = f.tint(tag, f.style.bytes.paper);
        f.cap(s.na, s.nb, sh.neck.r, sh.neck.r, fill);
        f.lathe('head', sh.head, s.X, 24, 14, sh.top, sh.chin, () => fill);
        if (!s.guides) return;
        const ink = f.style.bytes.ink, w = f.style.lt;
        f.line(surfacePts(sh.head, s.X, centre, 1), w, ink);
        f.line(surfacePts(sh.head, s.X, eyes, 1), w, ink);
      },
    },
    probe: (s) => {
      const a = s.X.apply([0, sh.top + 0.35 * (sh.chin - sh.top), 0]), b = s.X.apply([0, sh.top + 0.65 * (sh.chin - sh.top), 0]);
      return { bodies: [{ name: 'head', a, b, r: 0.85 * sh.head.ring(sh.eye).a }] };
    },
  };
}

/**
 * The simple face of a build (`face: 'simple'`, `figure/face`): dot eyes, brows, a line mouth that opens into a bowl
 * for the visemes, on the head's egg lathe. Its numbers are parts of the head's half width (`u`: 1 at 52 units).
 */
function faceOf(b: MannequinBuild, sh: Shape): { def: FaceDef; surf: FaceSurface } {
  const v = levels(b), h = b.head, u = v.rx / 52, L = sh.head, eye = sh.eye, mouthY = sh.top + 0.8 * h;
  const eyeX = 0.36 * v.rx, ePhi = Math.asin(eyeX / L.ring(eye).a), span = 0.7 * L.ring(eye).a;
  // linear colours of a final picture: the sheet calibration (`sheetMat`) takes 0.0035 to the ink, 0.89 to the paper
  const ink = CLOTH.ink as RGB, paper = CLOTH.paper as RGB, accent = CLOTH.accent as RGB;
  const U = (p: readonly (readonly number[])[]) => p.map((q) => q.map((x) => x * u)) as [number, number][];
  const lines2 = (p: readonly (readonly number[])[]) => [U(p)];
  const closed: [number, number, number][] = [[-6 * u, 0, u], [0, 1.5 * u, -2 * u], [6 * u, 0, u]];
  const ma = L.ring(mouthY).a;
  const def: FaceDef = {
    flat: {
      eyes: {
        at: [eyeX, eye],
        brow: { y: -11 * u, lift: 3 * u, pts: [[-6 * u, u, 0, 2.5 * u], [0, -0.8 * u, -0.8 * u, 0.2 * u], [6 * u, 0, 0, -2 * u]], w: 1.8 },
        closed: { pts: U([[-6, 0], [0, 1.5], [6, 0]]), w: 2.2 },
        x: [{ pts: U([[-4.5, -4.5], [4.5, 4.5]]), w: 2.2, fixed: true }, { pts: U([[4.5, -4.5], [-4.5, 4.5]]), w: 2.2, fixed: true }],
        happy: { pts: U([[-6, 2], [0, -3], [6, 2]]), w: 2.4 },
        wince: { pts: [[5 * u, -4 * u, 1], [-4 * u, 0, 1], [5 * u, 4 * u, 1]], w: 2.4 },
        dream: { line: { pts: U([[-6, -1], [0, 2], [6, -1]]), w: 2.2 } },
        dizzy: { n: 30, turns: 4, r: [0.5 * u, 5 * u], w: 1.8 },
        blink: { below: 0.12, pts: closed, w: 2.2 },
        open: { kind: 'dot', r: 3.6 * u, wide: 1.3, half: 0.5, squint: 0.35, look: [2.5 * u, 1.5 * u], glint: { x: -0.35, y: -0.35, r: 0.3, above: 0.3 } },
      },
      mouth: {
        at: [0, mouthY], y: mouthY,
        line: { bend: 3 * u, hw: 5 * u, wide: 1.8 * u, form: 2 * u, corner: 0.72, inner: 0.35, sag: 0.32, w: 1.8 },
        bowl: { min: 2.5 * u, hw: 5 * u, wide: 2.5 * u, round: 2 * u, depth: [u, 6 * u, u], top: [1.2 * u, u], corner: [1.2 * u, 1.2 * u], lip: { fv: 0.6 * u, smile: 0.8 * u, round: u }, side: [0.5, 0.42], low: [0.34, 0.3] },
        open: { curve: [0.9, 0.1], flare: 1.6, w: [1.1, 1.8] },
        side: { from: 0.8, span: 0.2, probe: 0.6, grow: 1.15, max: 1.1, steps: 12, lift: 0.4, n: 8 },
      },
    },
    gpu: {
      eyes: {
        patch: { phi: [ePhi - 0.35, ePhi + 0.35], y: [eye - 16 * u, eye + 10 * u], lift: 1, cols: 12, rows: 10 },
        turn: [0.4, 0.92],
        across: { span, from: span / 2, slide: 0, grow: 1 },
        down: { half: 13 * u, mid: 3 * u },
        ink, paper, accent,
        brow: {
          y: [-11 * u, -11 * u], lift: [3 * u, 0.8 * u],
          inner: { x: [6 * u, 6 * u], y: u, tilt: 2.5 * u }, mid: { x: 0, y: -0.8 * u, tilt: 0.2 * u }, outer: { x: [6 * u, 6 * u], y: 0, tilt: -2 * u },
          w: [0.9, 0.7], taper: [0.6, 1],
        },
        closed: { open: 0.12, pts: closed, w: 1.1 },
        x: { lines: [U([[-4.5, -4.5], [4.5, 4.5]]), U([[4.5, -4.5], [-4.5, 4.5]])], w: 1.1 },
        happy: { lines: lines2([[-6, 2], [0, -3], [6, 2]]), w: 1.2 },
        wince: { lines: lines2([[5, -4], [-4, 0], [5, 4]]), w: 1.2 },
        dream: { lines: lines2([[-6, -1], [0, 2], [6, -1]]), w: 1.1 },
        dizzy: { k: 0.16 / u, r: 5 * u, w: 0.16 },
        open: { kind: 'dot', r: 3.6 * u, wide: 1.3, half: 0.5, squint: 0.35, look: [2.5 * u, 1.5 * u], glint: { x: -0.35, y: -0.35, r: 0.3, above: 0.3 } },
      },
      mouth: {
        patch: { phi: [-0.6, 0.6], y: [mouthY - 12 * u, mouthY + 12 * u], lift: 1, cols: 18, rows: 12 },
        size: [0.6 * ma, 12 * u], morph: [0.42, 0.92],
        side: { open: 0.07, shift: [6 * u, 4 * u], near: 1.5, far: 1.3 },
        ink, paper, accent, shade: [0.55, 0.55, 0.55],
        line: { hw: 5 * u, wide: 1.8 * u, smile: 2 * u, bend: 2.2 * u, mid: 0.35, w: 0.9 },
        open: {
          pow: 0.7, min: 2.5 * u, hw: 5 * u, wide: 2.5 * u, round: 2 * u, grow: 2 * u, depth: [1.2 * u, 8 * u, 2 * u], top: [-u, 1.6 * u],
          cut: 1.15, smile: 1.2 * u, arc: 0.28, p: [2.4, 2.0], lip: { x: 1.06, w: 0.9 }, rim: 0.7,
        },
      },
    },
    cards: [],
  };
  return { def, surf: { lathe: L, clip: (H) => [L.outline(H, sh.top, sh.chin)], gpu: latheSurface(L), morph: [0.42, 0.92] } };
}

function torsoPart(sh: Shape): Part<MannequinPose, { C: Xf; P: Xf }> {
  const front = (y0: number, y1: number) => [[0, y0], [0, y1]] as const;
  const back = (y0: number, y1: number) => [[Math.PI, y0], [Math.PI, y1]] as const;
  const cTop = sh.chest.rings[0]!.y, pTop = sh.pelvis.rings[0]!.y;
  const tag = { part: 'torso', side: 0, layer: 2 } as const;
  return {
    name: 'torso',
    solve: (f: MF) => ({ C: f.R.b.chest, P: f.R.b.pelvis }),
    colliders: (s) => [latheVol('chest', TRUNK, sh.chest, s.C), latheVol('pelvis', TRUNK, sh.pelvis, s.P)],
    pieces: () => [{ order: 2, tag, i: 0 }],
    paint2d: (c, k, s) => {
      shape(c, k, sh.pelvis.outline(s.P, pTop, sh.hip), k.style.paper);
      lines(c, k, surfaceLines(sh.pelvis, s.P, [[...front(sh.waist, sh.hip)], [...back(sh.waist, sh.hip)]]));
      shape(c, k, sh.chest.outline(s.C, cTop, sh.waist), k.style.paper);
      lines(c, k, surfaceLines(sh.chest, s.C, [[...front(cTop + 8, sh.waist)], [...back(cTop + 8, sh.waist)]]));
    },
    gpu: {
      update: (_h, s, f) => {
        const fill = f.tint(tag, f.style.bytes.paper), ink = f.style.bytes.ink, w = f.style.lt;
        f.lathe('pelvis', sh.pelvis, s.P, 24, 8, pTop, sh.hip, () => fill);
        f.lathe('chest', sh.chest, s.C, 24, 10, cTop, sh.waist, () => fill);
        f.line(surfacePts(sh.pelvis, s.P, front(sh.waist, sh.hip), 1), w, ink);
        f.line(surfacePts(sh.pelvis, s.P, back(sh.waist, sh.hip), 1), w, ink);
        f.line(surfacePts(sh.chest, s.C, front(cTop + 8, sh.waist), 1), w, ink);
        f.line(surfacePts(sh.chest, s.C, back(cTop + 8, sh.waist), 1), w, ink);
        // the chest's lower edge over the pelvis, as the 2D outline of the chest draws it: the waist seam
        f.line(surfacePts(sh.chest, s.C, [[-Math.PI, sh.waist], [Math.PI, sh.waist]], 1.5), f.style.lw, ink);
      },
    },
    probe: (s) => ({
      bodies: [
        { name: 'chest', a: s.C.apply([0, sh.chest.rings[1]!.y, 0]), b: s.C.apply([0, sh.waist, 0]), r: 0.85 * sh.chest.ring(sh.waist).b },
      ],
      ends: [{ joint: 'wristR' }, { joint: 'wristL' }],
    }),
  };
}

interface ArmState { s: -1 | 1; S: V3; E: V3; W: V3; M: V3; layer: number; mitt: boolean; sleeve: boolean }

function armsPart(sh: Shape): Part<MannequinPose, ArmState[]> {
  const [r0, r1, r2] = sh.arm, [ml, ma, mb] = sh.mitt;
  // the upper arm and the forearm unless the pose wears sleeves (`sleevePart`), and the mitt unless it wears hands
  // (`handPart`)
  const caps = (a: ArmState) => {
    const limb = a.sleeve ? [] : [[a.S, a.E, r0, r1], [a.E, a.W, r1, r2]] as const;
    return a.mitt ? [...limb, [a.W, a.M, ma, mb] as const] : limb;
  };
  const tagOf = (a: ArmState) => ({ part: 'arm', side: a.s, layer: a.layer });
  return {
    name: 'arm',
    solve: (f: MF) => f.R.arms.map((a) => {
      const d = [a.l.c[0] - a.l.b[0], a.l.c[1] - a.l.b[1], a.l.c[2] - a.l.b[2]], n = Math.hypot(d[0]!, d[1]!, d[2]!) || 1;
      const M: V3 = [a.l.c[0] + (d[0]! / n) * ml, a.l.c[1] + (d[1]! / n) * ml, a.l.c[2] + (d[2]! / n) * ml];
      return { s: a.s, S: a.l.a, E: a.l.b, W: a.l.c, M, layer: a.layer, mitt: f.p.hands !== 'hand', sleeve: f.p.top === 'top' };
    }),
    pieces: (st) => st.flatMap((a, i) => (caps(a).length ? [{ order: armOrder(a.layer), tag: tagOf(a), i }] : [])),
    paint2d: (c, k, st, piece) => {
      const a = st[piece.i]!;
      limb2d(c, k, caps(a), paper(k, a.layer === 0));
    },
    gpu: {
      update: (_h, st, f) => {
        for (const a of st) {
          const fill = f.tint(tagOf(a), paperBytes(f.style, a.layer === 0));
          for (const [p, q, ra, rb] of caps(a)) f.cap(p, q, ra, rb, fill);
        }
      },
    },
  };
}

interface LegState { s: -1 | 1; H: V3; K: V3; A: V3; heel: V3; toe: V3; far: boolean; shoe: boolean; sock: boolean }

function legsPart(sh: Shape, P: Proportions): Part<MannequinPose, LegState[]> {
  const [t0, t1, t2] = sh.leg, [fa, fb] = sh.foot, F = P.foot;
  /** A point of the foot (boot space of `bootFrame`) turned by the ankle flex and roll, after the slide. */
  const footPt = (f: MF, l: BodyLeg, x: number, y: number, z: number): V3 => {
    const X = bootFrame(l), a = -f.body.footFlex(l), r = f.body.footRoll(l), d = f.body.bootDrop(l) - (F.ankle - F.boot), [px, py, pz] = F.pivot;
    const ca = Math.cos(a), sa = Math.sin(a), cr = Math.cos(r), sr = Math.sin(r);
    const dy = y + d - py, dz = z - pz, Xx = x * cr - dy * sr, Y = x * sr + dy * cr;
    return X.apply([px + Xx, py + Y * ca - dz * sa, pz + Y * sa + dz * ca]);
  };
  // the thigh and the shin unless the pose wears legwear (`legwearPart`), and the foot unless it wears shoes
  // (`footwearPart`)
  const caps = (l: LegState) => {
    const limb = l.sock ? [] : [[l.H, l.K, t0, t1], [l.K, l.A, t1, t2]] as const;
    return l.shoe ? limb : [...limb, [l.A, l.heel, t2, fa] as const, [l.heel, l.toe, fa, fb] as const];
  };
  const tagOf = (l: LegState) => ({ part: 'leg', side: l.s, layer: 1 });
  return {
    name: 'leg',
    solve: (f: MF) => {
      const legs = f.R.legs, k = P.layers.side;
      return legs.map((l, i) => ({
        s: l.s, H: l.l.a, K: l.l.b, A: l.l.c, far: legs.length === 2 && i === 0 && legs[1]!.z - l.z > 2 * k,
        heel: footPt(f, l, 0, F.boot - fa, F.sole.heel + fa), toe: footPt(f, l, 0, F.boot - fb, F.sole.toe - fb), shoe: f.p.feet === 'shoe',
        sock: f.p.legwear === 'socks',
      }));
    },
    colliders: (st) => st.flatMap((l) => [capVol(`thigh${l.s < 0 ? 'R' : 'L'}`, LEGS, l.H, l.K, t0, t1), capVol(`shin${l.s < 0 ? 'R' : 'L'}`, LEGS, l.K, l.A, t1, t2)]),
    pieces: (st) => st.flatMap((l, i) => (caps(l).length ? [{ order: 1 + 0.01 * i, tag: tagOf(l), i }] : [])),
    paint2d: (c, k, st, piece) => {
      const l = st[piece.i]!;
      limb2d(c, k, caps(l), paper(k, l.far));
    },
    gpu: {
      update: (_h, st, f) => {
        for (const l of st) {
          const fill = f.tint(tagOf(l), paperBytes(f.style, l.far));
          for (const [p, q, ra, rb] of caps(l)) f.cap(p, q, ra, rb, fill);
        }
      },
    },
  };
}

/** The mannequin's skirt (`figure/garment`): a plain pleated A-line skirt, paper with grey pleat lines, a red hem band
 *  and a red stitch round the waistband, a grey lining. */
const SKIRT: readonly Garment[] = [{
  kind: 'cloth', name: 'skirt',
  design: {
    panels: [{ phi: [-Math.PI, Math.PI], fill: 'paper', line: 0.55 }], hem: { from: 0.86, fill: 'accent' },
    lines: { at: 'pleats', w: 1.2, to: 'hem' }, stitches: [{ v: 0.08, col: 'accent' }], edge: 5, back: { mode: 'plain', lining: 0.5 },
  },
}];

/** The skirt of a build (`dress: 'skirt'`): from the waist of the pelvis lathe out over the hips to above the knee,
 *  draped over the hips and the legs (`legSweep`, the leg shapes grown by the solve's clearance). */
function skirtPart(sh: Shape, P: Proportions) {
  const y1 = sh.hip - 0.2 * (sh.hip - sh.waist), R0 = sh.pelvis.ring(sh.waist), R1 = sh.pelvis.ring(y1), hemY = P.leg.hip[1] + 0.6 * P.leg.thigh;
  const lathe = new Lathe([
    { y: sh.waist, a: R0.a * 1.04, b: R0.b * 1.04 },
    { y: y1, a: R1.a * 1.08, b: R1.b * 1.1 },
    { y: hemY, a: R1.a * 1.55, b: R1.b * 1.65 },
  ]);
  const [t0, t1, t2] = sh.leg, hipX = P.leg.hip[0];
  const hips: Capsule = { a: [-hipX, P.leg.hip[1], 0], b: [hipX, P.leg.hip[1], 0], r: t0 * 1.1, name: 'hips' };
  return garmentPart<MannequinPose>({
    name: 'skirt', garments: SKIRT, order: 2.2, gap: 6, hull: 0.8,
    params: { dress: { choices: ['none', 'skirt'], doc: 'clothes: none, or a skirt (figure/garment)' } },
    wear: (f) => {
      if (f.p.dress !== 'skirt') return null;
      const X = f.R.b.pelvis, Xi = X.inv(), down = norm3(Xi.dir([0, 1, 0]));
      return {
        X,
        rests: { skirt: { lathe, grid: { cols: 24, rows: 6, pleatDepth: 3, hemRows: 1 } } },
        motion: legSweep(f.R.legs, Xi, [hips], { thigh: [t0, t1], shin: [t1, t2] }),
        opts: {
          steps: 10, substeps: 2, margin: 5, layerGap: 3, gravity: [down[0] * 2800, down[1] * 2800, down[2] * 2800],
          shearComp: 5e-5, bendMerComp: 1e-4, bendRingComp: 3e-5, flarePull: 0.03,
        },
      };
    },
  });
}

/** The hand of a build: the plain hand (`plainHand`, about 40 hand units from the wrist to the middle fingertip) a
 *  little over a third of the arm long, the forearm spheres of its sleeve (the arm's capsules). */
function handOf(b: MannequinBuild) {
  const v = levels(b), g = v.g;
  return plainHand((0.36 * v.arm) / 40, GLOVE, [[0.45, 17 * g], [0.7, 15.5 * g], [0.9, 14.5 * g]]);
}

/** The grey of the mannequin's hair. */
const HAIR_GREY = 0.42;

/**
 * The hair of a build (`figure/hair`): a grey bob, a shell over the head from the crown to the jaw that draws over the
 * head (its hem goes up to the hairline in front, so the face stays open), bangs with a notched fringe, strands down
 * the back, a halftone at the nape; with `tails` two helix twin-tails hung at the sides of the head, behind the ears.
 * All its numbers are parts of the head (`b.head`) and of the head's radii.
 */
function hairOf(b: MannequinBuild, style: FigureStyle, tails: boolean): HairDef {
  const v = levels(b), h = b.head, rx = v.rx, rz = v.rz, Y = (f: number) => v.top + f * h;
  // the shell's rings: [height (part of the head), half width, half depth, centre z (parts of the radii)]
  const R: readonly (readonly [number, number, number, number])[] = [
    [-0.03, 0.2, 0.2, -0.03], [0.06, 0.72, 0.74, -0.03], [0.25, 1.03, 1.05, -0.04], [0.5, 1.1, 1.12, -0.05], [0.72, 1.0, 1.04, -0.04],
    [0.9, 0.8, 0.86, -0.03],
  ];
  const lathe = new Lathe(R.map(([y, a, bb, z]) => ({ y: Y(y), a: a * rx, b: bb * rz, z: z * rz })));
  // the hairline in front, down to the jaw past the cheeks, a little longer at the back
  const hem: Hem = { front: Y(0.3), side: { from: 0.8, span: 0.5, drop: 0.52 * h }, back: { from: 1.7, span: 0.9, drop: 0.05 * h }, taper: { w: 0, k: 1 }, tips: { depth: 0, n: 1 } };
  const ink = style.bytes.ink, paper = style.bytes.paper;
  const strands = [-0.8, -0.4, 0, 0.4, 0.8].map((k) => ({ uv: [[Math.PI + k * 0.4, Y(0.08)], [Math.PI + k * 0.8, Y(0.5)], [Math.PI + k * 0.85, Y(0.85)]] as [number, number][], w: 1.15 }));
  const tufts = [-2, -1, 0, 1, 2].map((k) => {
    const sx = Math.sin(k * 0.36), cz = Math.cos(k * 0.36);
    return {
      pts: [[sx * 0.3 * rx, Y(0.02), -0.03 * rz + cz * 0.35 * rz], [sx * 0.92 * rx, Y(0.16), cz * 1.02 * rz], [sx * 1.02 * rx, Y(0.28), cz * 1.07 * rz], [sx * rx, Y(0.37), cz * 1.03 * rz]] as V3[],
      w: [0.16 * rx, 0.2 * rx, 0.18 * rx, 0.1 * rx], th: [0.04 * h, 0.05 * h, 0.045 * h, 0.02 * h], out: [sx, 0.15, cz] as V3,
    };
  });
  return {
    flat: {
      shell: { lathe, top: Y(-0.02), hem, n: 40, fill: HAIR_GREY, shade: { from: Y(0.7), ink: 'dots' }, lines: strands, over: true },
      bangs: {
        outline: [
          [-0.92 * rx, Y(0.34), 1], [-0.85 * rx, Y(0.15)], [0, Y(0.01)], [0.85 * rx, Y(0.15)], [0.92 * rx, Y(0.34), 1],
          [0.62 * rx, Y(0.37)], [0.36 * rx, Y(0.31), 1], [0.12 * rx, Y(0.38)], [-0.12 * rx, Y(0.31), 1], [-0.38 * rx, Y(0.38)], [-0.62 * rx, Y(0.31), 1],
        ],
        fringe: 4, fill: HAIR_GREY, shade: [], shadeInk: 'dots',
        strands: [[[-0.3 * rx, Y(0.06)], [-0.42 * rx, Y(0.3)]], [[0.3 * rx, Y(0.06)], [0.4 * rx, Y(0.3)]]], strandW: 1.15,
        halo: [{ pts: [[-0.55 * rx, Y(0.17)], [0, Y(0.1)], [0.55 * rx, Y(0.17)]], w: 2.8 }], haloInk: 'paper',
      },
    },
    gpu: {
      shell: {
        rings: R.map(([y, a, bb, z]) => ({ y: Y(y), rx: a * rx, rz: bb * rz, z0: z * rz })), hem, cols: 48, rows: 14, pow: 1.35,
        curl: { k: 0.05, v: [0.72, 0.28], phi: [1.3, 0.8] }, inset: 0.03 * h, lift: 0.015 * h, hull: 1,
      },
      bangs: { tufts, hull: 1 },
      look: {
        light: [-0.32, 0.55, 0.78], ink: [0.0035, 0.0035, 0.0035], paper: [0.89, 0.89, 0.89],
        lit: [0.16, 0.16, 0.17], shade: [0.08, 0.08, 0.085], deep: [0.04, 0.04, 0.045], steps: { lit: 0.22, deep: -0.18 },
        dots: { cell: 6, r: 1.05, at: [1.5, 4.5], k: 0.32, below: 0.12 }, rim: { at: 0.9, mix: 0.65 },
      },
    },
    ...(tails ? {
      drills: {
        shape: {
          turns: 3.5, length: 0.9 * h, radius: 0.2 * h, taper: 0.9, tip: 0.02 * h, segments: [48, 72, 92] as const, light: [-0.32, -0.74, 0.58] as const,
          bend: 0.4 * h, open: { turns: 8.5, segments: 260, length: 1.4, radius: 5 * h, decay: 0.66 },
        },
        at: [0.98 * rx, Y(0.3), -0.58 * rz] as V3, tilt: 0.3, spin: 0.4, mood: { tilt: 0.35, stretch: 0.2 },
        lag: { x: 'hx', y: 'hy', roll: 'hr' }, swing: { x: -0.022 / v.k, roll: 1.3, max: 1.2, stretch: 0.004 / v.k },
        flat: { fill: HAIR_GREY, hollow: 'ink' as const, gloss: 'paper' as const },
        gpu: { line: ink, gloss: paper, w: 2.2 },
      },
    } : {}),
  };
}

/** The springs of the twin-tails: the head's x, y (units) and roll (rad), clamped for the size of the body. */
const hairSprings = (k: number): LagChannel[] => [
  { name: 'hx', follows: 'headX', hz: 2.3, zeta: 0.3, rate: 24, clamp: 160 * k },
  { name: 'hy', follows: 'headY', hz: 2.3, zeta: 0.3, clamp: 160 * k },
  { name: 'hr', follows: 'headRoll', hz: 2.3, zeta: 0.3, clamp: 0.8 },
];

/** The linear colours of the mannequin's cloth on the GPU (the style's sheet calibration takes 0.89 to its paper). */
const CLOTH = { light: [-0.35, 0.55, 0.76], ink: [0.0035, 0.0035, 0.0035], paper: [0.89, 0.89, 0.89], shade: [0.66, 0.66, 0.66], accent: [0.6, 0.03, 0.04], accentShade: [0.35, 0.015, 0.02] };

/**
 * The clothes of a build from the same parts as a character's (`figure/top`, `figure/sleeve`, `figure/legwear`): a
 * plain paper top to the waist with a front seam, a shade on its far edge, a red hem band with a paper stitch and a
 * low stand collar; long paper sleeves with a grey stripe, dashed seams and a cuff; black socks to the middle of the
 * shin with a red band.
 */
function outfitOf(b: MannequinBuild, sh: Shape, P: Proportions): { top: TopDef; sleeve: SleeveDef; socks: LegwearDef } {
  const v = levels(b), k = v.k, T = v.T, W = b.shoulders, shY = P.arm.shoulder[1], [r0, r1, r2] = sh.arm, [t0, t1, t2] = sh.leg;
  const cTop = sh.chest.rings[0]!.y, hem = sh.waist, r = sh.neck.r, cH = Math.max(10 * k, 0.6 * b.neck), y1 = cTop + 0.02 * T, y0 = y1 - cH;
  const collar: Ring[] = [{ y: y0, a: r * 1.3, b: r * 1.25, z: 0 }, { y: y1, a: r * 1.6, b: r * 1.5, z: 0 }];
  const ring = (y: number, f: number): Ring => { const q = sh.chest.ring(y); return { y, a: q.a * f, b: q.b * f, z: q.z }; };
  const bodice = sh.chest.rings.map((q) => ring(q.y, 1.02));
  const light = { kind: 'light', lit: CLOTH.paper, shade: CLOTH.shade, step: 0.28, rimAt: 0.9 } as const;
  const top: TopDef = {
    flat: {
      base: { top: cTop, hem, fill: 'paper', shades: [{ view: [cTop + 0.05 * T, hem, 0.95, 1.5], fill: 0.86 }] },
      lines: [{ uv: [[0, cTop + 0.06 * T], [0, hem]], w: 1.2, col: 0.55, lift: 0.5 }],
      bands: [{ top: hem - 0.07 * T, bottom: hem, fill: 'accent', lift: 1, stitch: { y: hem - 0.05 * T, w: 0.8, col: 'paper', dash: [3, 4], lift: 1.2 } }],
      collar: { lathe: collar, top: { y: y0, dip: 0.3 * cH, pow: 1.6 }, bottom: y1, base: { fill: 'paper', mid: (y0 + y1) / 2, n: 32 } },
    },
    gpu: {
      collar: { rings: collar, cols: 24, rows: 4 },
      bodice: { rings: bodice, cols: 32, rows: 12 },
      bands: [{ rings: [ring(hem - 0.07 * T, 1.05), ring(hem, 1.05)], cols: 32, rows: 3, mat: 'accent' }],
      shader: { light: CLOTH.light, ink: CLOTH.ink, accent: CLOTH.accent, centre: 1.0, collarEdge: [0.15, 0.85], looks: [light, light] },
      accent: { light: CLOTH.light, lit: CLOTH.accent, shade: CLOTH.accentShade, step: 0.22 },
      metal: { light: CLOTH.light, lit: CLOTH.paper, shade: CLOTH.shade, step: 0.25 },
      ink: 0x16181c,
    },
  };
  const side = { fill: 'paper', stripe: { k: 0.55 * r1, w: 0.35 * r1, fill: 0.8 }, cuff: 'ink', crease: 'ink', shoulder: 0.55, opening: 0.3, vmark: { w: 1.2, col: 'ink' }, armhole: 0.55 } as const;
  const sleeve: SleeveDef = {
    flat: {
      r: { shoulder: r0 * 1.05, elbow: r1 * 1.05, cuff: r2 * 1.12, union: r2 * 1.08 },
      bell: [r2 * 1.08, r2 * 1.25],
      cuff: { back: 2 * k, len: 14 * k, line: 11 * k, half: r2 * 1.4, stitch: 4 * k, v: 8 * k, vHalf: 3 * k },
      seams: { upper: [0.7 * r0, 0.65 * r1], lower: [0.65 * r1, 0.75 * r2], taper: 1.1 },
      depth: { k: 0.0016 / k, range: [0.82, 1.32] },
      front: { vz: 0.48, dz: 38 * k },
      overlap: 42 * k,
      opening: { vz: 0.48, k: 0.72, min: 2.2 * k, line: 0.9 },
      show: { lines: 0.35, vmark: 0.42 },
      crease: { dot: 0.96, w: 1.2 },
      shoulder: {
        in: [0.65 * W, shY + 0.1 * r0, 0], r: 0.75 * r0, pit: [0.8 * W, shY + 0.75 * r0, 4 * k], mid: 0.65, back: 4 * k, tip: [12 * k, 10 * k], w: 1.2,
        side: 0.72, top: [0.85 * W, shY - 0.3 * r0, 0], topR: 0.6 * r0, lift: 4 * k, crease: [[-12 * k, -6 * k], [-4 * k, 5 * k], [10 * k, -4 * k]], creaseW: 1.2,
      },
      merge: { in: [0.7 * W, shY + 0.05 * r0, 0], out: 0.6 * r0, r: 0.55 * r0, pit: [0.85 * W, shY + 0.75 * r0, 4 * k], tip: [4 * k, 10 * k], w: 1.2 },
      armhole: { x: W, lean: 0.15 * r0, y: shY + 0.25 * r0, ry: 1.1 * r0, rz: 1.15 * r0, n: 40, nx: 0.5, back: -0.15, w: 1.2, out: 3 * k, stitch: { dash: [5, 4], w: 1.3 } },
      sides: [side, side],
    },
    gpu: {
      rings: 24, cols: 20, back: 3 * k, fillet: 0.14,
      radius: { top: r0 * 1.1, elbow: r1 * 1.08, at: 0.5, cuff: 0.88, flare: [0.05 * r1, 0.25 * r2] },
      weld: { rings: bodice, y: [cTop + 0.02 * T, shY + 0.9 * r0], inset: 1.2 * k, min: 8 * k, r: [1.15 * r0, 1.0 * r0], drop: 0.3 * r0, morph: 0.16, up: [0.55, -0.83, 0] },
      inner: { lip: [1.2 * k, r2 * 1.15], deep: [20 * k, r2 * 0.8], col: [0x8a8a8a, 0x8a8a8a] },
      wrist: { from: [18 * k, r2 * 0.7], past: [8 * k, r2 * 0.6], light: CLOTH.light, lit: CLOTH.paper, shade: [0.62, 0.62, 0.62], step: 0.25, rimAt: 0.8, ink: CLOTH.ink },
      rest: [[W, shY, 0], [W + 10 * k, shY + P.arm.upper, 0], [W + 12 * k, shY + P.arm.upper + P.arm.fore, 0]],
      shader: {
        light: CLOTH.light, ink: CLOTH.ink, paper: CLOTH.paper, accent: CLOTH.accent, lip: 0.986,
        ring: { v: [0.91, 0.922], n: 18, on: 0.52 }, seam: { w: 0.013, v: [0.08, 0.91], n: 34, on: 0.5 },
        chevron: { v: 0.858, k: 6.5, h: 0.03, w: 0.21, at: 0.013, rise: [0.026, 0.14], line: 0.0055, col: ['ink', 'ink'] },
        looks: [{ ...light, rimAt: { lo: [0.08, 0.96], hi: [0.9, 0.86], mid: 0.8 } }, { ...light, rimAt: { lo: [0.08, 0.96], hi: [0.9, 0.86], mid: 0.8 } }],
      },
    },
  };
  const sock = { cover: { from: 1.55, fill: 'ink', band: { to: 1.62, fill: 'accent', line: 1.35 } } } as const;
  const socks: LegwearDef = { shape: { thigh: [t0, t1], shin: [t1, t2] }, fill: 'paper', legs: [sock, sock] };
  return { top, sleeve, socks };
}

/** The mannequin character of a build, with its hair (`hairdo`; the hair's springs and head cards only with hair) and
 *  its simple face (shown with `face: 'simple'`). */
export function mannequinOf(b: MannequinBuild, style: FigureStyle = MANNEQUIN_STYLE, hairdo: MannequinHairdo = 'none'): Character<MannequinPose> {
  const P = mannequinProportions(b), sh = shapeOf(b), wear = outfitOf(b, sh, P), top = (p: MannequinPose) => p.top === 'top';
  const hair = hairdo === 'none' ? null : hairOf(b, style, hairdo === 'twintail'), face = faceOf(b, sh);
  return figure<MannequinPose>({
    proportions: P, style,
    ...(hair ? { springs: hairSprings(levels(b).k), hooks: { cards: hairCards(hair) } } : {}),
    parts: [
      torsoPart(sh), topPart<MannequinPose>(wear.top, { when: top }), headPart(sh),
      facePart<MannequinPose>(face.def, face.surf, { when: (p) => p.face === 'simple' }), ...(hair ? [hairPart<MannequinPose>(hair)] : []),
      sleevePart<MannequinPose>(wear.sleeve, wear.top, { when: top }), armsPart(sh),
      handPart<MannequinPose>(handOf(b), { when: (p) => p.hands === 'hand' }), legsPart(sh, P),
      legwearPart<MannequinPose>(wear.socks, style, { when: (p) => p.legwear === 'socks' }),
      footwearPart<MannequinPose>(plainShoe(P.foot, SHOE), P, { when: (p) => p.feet === 'shoe' }), skirtPart(sh, P),
    ] as Part<MannequinPose, never>[],
  });
}

const CHARS = new Map<string, Character<MannequinPose>>();
/** The character of a pose's build and hair (made once). */
const charOf = (p: MannequinPose) => {
  const name = p.build ?? 'neutral', hairdo = p.hairdo ?? 'none', key = `${name}|${hairdo}`;
  let ch = CHARS.get(key);
  if (!ch) CHARS.set(key, (ch = mannequinOf(MANNEQUIN_BUILDS[name], MANNEQUIN_STYLE, hairdo)));
  return ch;
};

/** A pose with its act resolved for its build: the act's fields, then the pose's own over them. */
export function mannequinPose(p: MannequinPose): MannequinPose {
  if (!p.act) return p;
  const { act, actT, ...own } = p;
  return { ...mannequinAct(MANNEQUIN_BUILDS[p.build ?? 'neutral'], act, actT ?? 0), ...own };
}

/** The solve of a mannequin pose (`Character.solve`), its act resolved. */
export function solveMannequin(p: MannequinPose, t = 0, motion?: FigureMotion<MannequinPose>): { ch: Character<MannequinPose>; S: CharacterSolve<MannequinPose, object, string> } {
  const ch = charOf(p), m = motion && { t: motion.t, at: (u: number) => { const f = motion.at(u); return { ...f, pose: mannequinPose(f.pose) }; } };
  return { ch, S: ch.solve(mannequinPose(p), t, m) };
}

/** The renderers of the mannequin. */
export type MannequinRenderer = '2d' | 'gpu';

const GL = new WeakMap<FigureLayer, Map<Character<MannequinPose>, CharacterGL<MannequinPose>>>();

/** The mannequin for the figure pass (`figure/show`): drawn again on the `FigureLayer` it was drawn on. */
const MANNEQUIN_FIGURE = figureKind<[number, number, number, MannequinPose, FigureMotion<MannequinPose> | undefined, MannequinRenderer]>(
  'mannequin',
  (c, x, y, scale, p, motion, r) => drawMannequin(c, x, y, scale, p, motion, r),
  (c) => {
    const L = figureLayerOf(c);
    if (!L) throw new Error('drawMannequin: the figure pass draws the mannequin again on its FigureLayer, and this canvas is not one');
    return L;
  },
  (x, y) => [x, y],
);

/**
 * Draw the mannequin with its feet at (x, y), `scale` px per unit. With `motion`, the draw layers are steadied over
 * it. `renderer` 'gpu' needs a canvas of a `FigureLayer` (`figure/layer`).
 */
export function drawMannequin(c: CanvasRenderingContext2D, x: number, y: number, scale: number, p: MannequinPose, motion?: FigureMotion<MannequinPose>, renderer: MannequinRenderer = '2d') {
  recordFigure(MANNEQUIN_FIGURE, c, x, y, scale, p, motion, renderer);
  const { ch, S } = solveMannequin(p, motion?.t ?? 0, motion);
  if (renderer === '2d') {
    ch.paint2d(c, x, y, scale, S);
    return;
  }
  const L = figureLayerOf(c);
  if (!L) throw new Error('drawMannequin: the gpu renderer draws on a FigureLayer');
  let m = GL.get(L);
  if (!m) GL.set(L, (m = new Map()));
  let gl = m.get(ch);
  if (!gl) m.set(ch, (gl = new CharacterGL(ch, L.renderer)));
  gl.draw(c.getTransform(), x, y, scale, S, L.cut(gl));
}

type Num = { min: number; max: number; doc: string };
const n = (min: number, max: number, doc: string): Num => ({ min, max, doc });
const SCALARS: Record<string, Num> = {
  yaw: n(-2, 2, 'turn: 0 front, 0.5 three-quarter, 1 side, 2 back'), pitch: n(-1, 1, 'bow of the upper body (rad)'),
  lean: n(-0.2, 0.9, 'lean from the feet (rad, + forward)'), twist: n(-1, 1, 'upper body turn against the hips (turns)'),
  body: n(-0.6, 0.6, 'lean from the waist (rad, + the left)'), breath: n(0, 1, 'breathing'), squash: n(0.6, 1.4, 'squash and stretch'),
  hipTilt: n(-0.4, 0.4, 'tip of the pelvis (rad)'), head: n(-0.6, 0.6, 'head tilt (rad)'), headYaw: n(-1, 1, 'head turn (turns)'),
  headPitch: n(-0.6, 0.6, 'nod (rad, + down)'), shrug: n(0, 1, 'shoulder lift'),
  armR: n(-0.8, 2.6, 'right arm raise (rad)'), armL: n(-0.8, 2.6, 'left arm raise (rad)'),
  elbowR: n(-2.4, 2.4, 'right elbow bend (rad)'), elbowL: n(-2.4, 2.4, 'left elbow bend (rad)'),
  armFwdR: n(-1.4, 1.4, 'right arm swing forward (rad)'), armFwdL: n(-1.4, 1.4, 'left arm swing forward (rad)'),
  flexR: n(-0.5, 2.6, 'right elbow flexion to the front (rad)'), flexL: n(-0.5, 2.6, 'left elbow flexion to the front (rad)'),
  kneeR: n(-1, 1, 'right knee direction'), kneeL: n(-1, 1, 'left knee direction'),
  footYawR: n(-1, 1, 'right foot turn (turns)'), footYawL: n(-1, 1, 'left foot turn (turns)'),
  footPitchR: n(-0.8, 0.8, 'right ankle pitch (rad)'), footPitchL: n(-0.8, 0.8, 'left ankle pitch (rad)'),
  actT: n(0, 10, 'the time of the act (s)'),
};
const VECTORS: Record<string, { min: number; max: number; doc: string }> = {
  hip: { min: -400, max: 400, doc: 'pelvis shift (units, +y crouches)' },
  footR: { min: -400, max: 400, doc: 'right foot from rest (units, -y lifts)' },
  footL: { min: -400, max: 400, doc: 'left foot from rest (units, -y lifts)' },
  reachR: { min: -1200, max: 1200, doc: 'right wrist IK target (root space)' },
  reachL: { min: -1200, max: 1200, doc: 'left wrist IK target (root space)' },
};

function params(): Record<string, RigParam> {
  const out: Record<string, RigParam> = {
    ...SCALARS,
    build: { choices: Object.keys(MANNEQUIN_BUILDS), doc: 'the body: neutral, tall adult, chibi' },
    act: { choices: MANNEQUIN_ACTS, doc: 'the act (a vector setting replaces the act\'s vector)' },
    dress: { choices: ['none', 'skirt'], doc: 'clothes: none, or a skirt (figure/garment)' },
    hands: { choices: ['mitt', 'hand'], doc: 'the hands: mitts, or five-finger gloved hands (figure/hand)' },
    feet: { choices: ['bare', 'shoe'], doc: 'the feet: bare, or plain shoes (figure/footwear)' },
    top: { choices: ['none', 'top'], doc: 'the top: none, or a plain top with sleeves (figure/top, figure/sleeve)' },
    legwear: { choices: ['bare', 'socks'], doc: 'the legs: bare, or socks (figure/legwear)' },
    hairdo: { choices: ['none', 'bob', 'twintail'], doc: 'the hair: none, a bob, or a bob with twin-tails (figure/hair, figure/drill)' },
    face: { choices: ['none', 'simple'], doc: 'the face: none (guide lines), or a simple face (figure/face)' },
    ...FACE_PARAMS,
    handR: { choices: Object.keys(HAND), doc: 'the right hand shape (hands=hand)' },
    handL: { choices: Object.keys(HAND), doc: 'the left hand shape (hands=hand)' },
  };
  for (const [k, v] of Object.entries(VECTORS)) for (const ax of 'xyz') out[`${k}.${ax}`] = n(v.min, v.max, `${v.doc}: ${ax}`);
  return out;
}

function set(p: MannequinPose, key: string, v: RigValue): MannequinPose {
  if (typeof v === 'string') return { ...p, [key]: v };
  const [k, ax] = key.split('.');
  if (!ax) return { ...p, [k!]: v };
  const cur = (p as Record<string, unknown>)[k!] as number[] | undefined, vec = [...(cur ?? [0, 0, 0])];
  while (vec.length < 3) vec.push(0);
  vec['xyz'.indexOf(ax)] = v;
  return { ...p, [k!]: vec };
}

/** The mannequin as a `RigFigure` of `pve rig`: the acts as poses (`--set build=` for another body), the acts in the
 *  skirt (`skirt-idle`, `skirt-walk`, `skirt-crouch`; `--set dress=skirt` dresses any pose), the acts with hands and
 *  shoes (`parts-<act>`; `--set hands=hand,feet=shoe`), the acts in the top, the sleeves and the socks (`top-<act>`;
 *  `--set top=top,legwear=socks`), the renderers `2d` and `gpu`, and four regression frames. */
export function mannequinRig(ctx: SceneCtx): RigFigure<MannequinPose> {
  const layer = new FigureLayer(ctx.renderer);
  const draw = (r: MannequinRenderer): RigFigure<MannequinPose>['draw'] => (c, x, y, scale, p, t, at) =>
    drawMannequin(c, x, y, scale, p, { t, at: (u) => ({ x, y, scale, pose: at(u) }) }, r);
  const poses: Record<string, (t: number) => MannequinPose> = {};
  for (const a of MANNEQUIN_ACTS) poses[a] = (t) => ({ act: a, actT: t });
  for (const a of ['idle', 'walk', 'crouch'] as const) poses[`skirt-${a}`] = (t) => ({ act: a, actT: t, dress: 'skirt' });
  for (const a of MANNEQUIN_ACTS) poses[`parts-${a}`] = (t) => ({ act: a, actT: t, hands: 'hand', feet: 'shoe' });
  for (const a of MANNEQUIN_ACTS) poses[`top-${a}`] = (t) => ({ act: a, actT: t, hands: 'hand', feet: 'shoe', top: 'top', legwear: 'socks' });
  return {
    height: TALL_BUILD.height,
    poses,
    params: params(),
    set,
    draw: draw('2d'),
    renderers: [{ name: '2d' }, { name: 'gpu', draw: draw('gpu') }],
    probe: (p, t, at) => {
      const { ch, S } = solveMannequin(p, t ?? 0, at ? { t: t ?? 0, at: (u) => ({ x: 0, y: 0, scale: 1, pose: at(u) }) } : undefined);
      return ch.probe(S);
    },
    surface: layer,
    regress: [
      { name: 'idle-34', pose: 'idle', t: 0, yaw: 0.5, renderer: 'gpu' },
      { name: 'tpose-front', pose: 'tpose', t: 0, yaw: 0, renderer: '2d' },
      { name: 'walk-tall-side', pose: 'walk', t: 0.3, yaw: 1, renderer: 'gpu', set: [['build', 'tall']] },
      { name: 'crouch-chibi', pose: 'crouch', t: 0, yaw: -0.5, renderer: '2d', set: [['build', 'chibi']] },
    ],
  };
}

/** The board of the mannequin for `pve rig` (a project module default-exports it: `pve rig --rig <file>`). */
export const mannequinBoard = rigBoard(mannequinRig);
