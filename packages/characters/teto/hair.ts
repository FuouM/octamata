// Teto's hair as data for the hair part of the engine (`@pve/engine/figure/hair`, `figure/drill`): her crimson
// shell with five pointed nape tips, her swept bangs with the nose-bridge lock, her cheek locks, the red cross clip,
// the crescent ahoge and her two helix drills. Canvas2D (`flat`) and GPU (`gpu`) numbers are her own drawings of the
// reference sheet (`user_input/teto_misprint_spritesheet.jpg`); the two renderers have their own shells and hems.
// `TETO_HAIR_PLAIN` is her plain variant (`TetoPose.plain`): straight-cut bangs, no strands, no ahoge, and no clip.
import { Lathe, type V3 } from '@pve/engine/puppet';
import { shellHem2d, type HairDef, type Hem, type ShellFlat, type SurfLine, type Tuft } from '@pve/engine/figure/hair';
import type { Q } from '@pve/engine/figure/paint2d';

// ---------- Canvas2D ----------

/** The hair shell: a full crown, rounded at the back. */
const SHELL = new Lathe([
  { y: -986, a: 9, b: 9, z: -10 }, { y: -977, a: 30, b: 34, z: -10 }, { y: -965, a: 50, b: 57, z: -10 },
  { y: -950, a: 64, b: 71, z: -10 }, { y: -928, a: 72, b: 79, z: -10 }, { y: -904, a: 76, b: 82, z: -11 },
  { y: -876, a: 71, b: 78, z: -12 }, { y: -846, a: 65, b: 71, z: -14 }, { y: -824, a: 57, b: 63, z: -17 },
  { y: -796, a: 45, b: 51, z: -20 },
]);

/** Where the back hair ends: tapered locks curving into the nape, five pointed V tips at the back. */
const HEM_2D: Hem = {
  front: -842, back: { from: 1.1, span: 0.9, drop: 36 }, taper: { w: 22, k: 1.05 }, tips: { depth: 13, n: 3.6 },
};

/** The shell; in front the hem goes up to the hairline under the bangs (the face opening). The shell stands 12 units
 *  in front of the face at eye level, so a shell down to the cheeks stuck out past the profile of a turned head. */
const SHELL_FLAT_BASE: Omit<ShellFlat, 'lines'> = {
  lathe: SHELL, top: -984, n: 44, hem: HEM_2D, opening: { depth: 88, from: 0.6, span: 0.4 },
  fill: 'accent', shade: { from: -834, ink: 'dots' },
};

/** The back of the head: the crown parting, strands converging to the nape tips, the gloss arc and its ticks. */
const BACK_LINES: SurfLine[] = [
  { uv: [[Math.PI - 0.05, -978], [Math.PI + 0.05, -958], [Math.PI - 0.04, -938], [Math.PI + 0.04, -920]], w: 1.5 },
  ...[-1.25, -0.82, -0.4, 0, 0.4, 0.82, 1.25].map((k): SurfLine => ({
    uv: [[Math.PI + k * 0.35, -968], [Math.PI + k * 0.78, -918], [Math.PI + k * 0.92, -858], [Math.PI + k * 0.85, shellHem2d({ ...SHELL_FLAT_BASE, lines: [] }, Math.PI + k) - 2]],
    w: 1.15,
  })),
  { uv: [[Math.PI - 0.88, -942], [Math.PI - 0.4, -952], [Math.PI, -955], [Math.PI + 0.4, -952], [Math.PI + 0.88, -942]], w: 3.6, ink: 'paper', lift: 1 },
  ...[-0.62, -0.22, 0.22, 0.62].map((k): SurfLine => ({ uv: [[Math.PI + k, -934], [Math.PI + k * 1.04, -921]], w: 2.2, ink: 'paper', lift: 1 })),
];

/** Swept bangs as on the sprite sheet: a fuller crown, eye-framing locks, the nose-bridge lock in the middle. */
const BANGS: Q[] = [
  [-70, -880, 1], [-68, -932], [-48, -966], [0, -980], [48, -966], [68, -932], [70, -878, 1],
  [58, -848, 1], [52, -878], [44, -894, 1],
  [36, -876], [24, -866, 1], [17, -892], [11, -904, 1],
  [7, -874], [-1, -846, 1], [-6, -876], [-11, -902, 1],
  [-18, -878], [-27, -864, 1], [-33, -890], [-39, -900, 1],
  [-47, -878], [-56, -850, 1], [-64, -874],
];
/** Straight-cut bangs (the plain variant). */
const BANGS_PLAIN: Q[] = [
  [-70, -880, 1], [-68, -932], [-48, -966], [0, -980], [48, -966], [68, -932], [70, -878, 1],
  [56, -878, 1], [-56, -878, 1],
];
const BANGS_FLAT = {
  outline: BANGS, fringe: 6, fill: 'accent' as const, shadeInk: 'dots' as const, haloInk: 'paper' as const, strandW: 1.15,
  // the halftone under her left side and along the fringe
  shade: [[[46, -914], [72, -914], [72, -840], [42, -840]], [[-72, -864], [72, -864], [72, -840], [-72, -840]]] as Q[][],
  strands: [
    [[-24, -962], [-34, -922], [-46, -864]], [[-10, -968], [-17, -924], [-26, -866]], [[-1, -970], [-1, -912], [-1, -848]],
    [[14, -964], [20, -922], [23, -868]], [[34, -954], [44, -916], [54, -856]],
  ] as Q[][],
  // the gloss across the crown and the bangs (two arcs) and its four ticks
  halo: [{ pts: [[-48, -932], [-30, -950], [-8, -958]] as Q[], w: 3.8 }, { pts: [[8, -958], [28, -951], [44, -938]] as Q[], w: 3.6 }],
  ticks: { at: [[-34, -916], [-16, -922], [6, -920], [22, -916]] as [number, number][], d: [-1.5, 10] as const, w: 2.5 },
};

/** The cheek-framing side locks, curving in along the jaw (her right one; the left one has a halftone at its tip). */
const LOCK: Q[] = [[-68, -902], [-68, -858], [-58, -822], [-40, -792, 1], [-46, -824], [-51, -862], [-56, -896]];
const LOCK_OUT: Q[] = [[-65, -876], [-72, -846], [-64, -818, 1], [-59, -848]];

/** The cross clip over her left brow: a bold + with a white bevel. */
const CROSS: Q[] = [
  [-4.6, -14.5, 1], [4.6, -14.5, 1], [4.6, -4.6, 1], [14.5, -4.6, 1], [14.5, 4.6, 1], [4.6, 4.6, 1],
  [4.6, 14.5, 1], [-4.6, 14.5, 1], [-4.6, 4.6, 1], [-14.5, 4.6, 1], [-14.5, -4.6, 1], [-4.6, -4.6, 1],
];

// ---------- GPU ----------

/** The GPU shell rings (head space). The 偽 stamp of a variant sticks on them (the gene geometry). */
export const SHELL_RINGS = [
  { y: -988, rx: 9, rz: 10, z0: -10 }, { y: -978, rx: 32, rz: 36, z0: -10 }, { y: -965, rx: 52, rz: 59, z0: -10 },
  { y: -948, rx: 66, rz: 73, z0: -10 }, { y: -924, rx: 74, rz: 82, z0: -11 }, { y: -898, rx: 77, rz: 84, z0: -12 },
  { y: -870, rx: 72, rz: 80, z0: -13 }, { y: -842, rx: 66, rz: 72, z0: -15 }, { y: -818, rx: 57, rz: 63, z0: -17 },
  { y: -792, rx: 46, rz: 52, z0: -19 },
];
/** The GPU hem: the hairline over the temple, the side hair over the whole ear (from behind the cheek to below the
 *  lobe), then down to the five nape tips. */
const HEM_GPU: Hem = {
  front: -918, side: { from: 0.65, span: 0.45, drop: 46 }, ear: { from: 1.28, span: 0.3, drop: 44 },
  back: { from: 1.55, span: 0.55, y: -800 }, taper: { w: 22, k: 1.05 }, tips: { depth: 16, n: 3.8 },
};

/** The bangs: the broad nose-bridge lock, two broad sweeps out over the brows to the temples (the left one carries
 *  the clip), two softer inner tufts. At the hairline (y -912) each tuft stands in front of the lip of the shell's
 *  front hem (y -918), so the hem does not draw as a straight line across them. Under the crown each tuft runs deep
 *  under the shell (its root at y -968, z 4, its edges at y -946 well under the surface): a tuft near the surface let
 *  its ink hull show through the crown as thin lines. */
const BANG_TUFTS: Tuft[] = [
  { pts: [[3, -968, 4], [0, -948, 50], [-2, -912, 75], [-1, -882, 64], [1, -858, 58.0]], w: [17, 19, 15.5, 8.5, 0.3], th: [4.5, 6.0, 5.4, 3.6, 0.25], out: [0, 0.12, 1] },
  { pts: [[-4, -968, 4], [-26, -946, 42], [-50, -912, 54], [-66, -882, 34], [-76, -866, 18]], w: [15, 20, 19, 11.5, 0.3], th: [4.4, 5.8, 5.4, 3.6, 0.25], out: [-0.65, 0.10, 0.75] },
  { pts: [[4, -968, 4], [26, -946, 42], [50, -912, 54], [66, -882, 34], [76, -866, 18]], w: [15, 20, 19, 11.5, 0.3], th: [4.4, 5.8, 5.4, 3.6, 0.25], out: [0.65, 0.10, 0.75] },
  { pts: [[-8, -968, 4], [-22, -944, 46], [-31, -908, 68], [-30, -882, 57]], w: [12, 14, 11, 0.3], th: [4.0, 5.2, 4.4, 0.25], out: [-0.38, 0.1, 0.92] },
  { pts: [[8, -968, 4], [22, -944, 46], [31, -908, 68], [30, -882, 57]], w: [12, 14, 11, 0.3], th: [4.0, 5.2, 4.4, 0.25], out: [0.38, 0.1, 0.92] },
];
/** The straight-cut fringe of the plain variant: seven tufts round the forehead. */
const PLAIN_TUFTS: Tuft[] = [-3, -2, -1, 0, 1, 2, 3].map((k): Tuft => {
  const ang = k * 0.34, sx = Math.sin(ang), cz = Math.cos(ang);
  return {
    pts: [[sx * 24, -974, -8 + cz * 34], [sx * 54, -942, -4 + cz * 64], [sx * 63, -906, -1 + cz * 65], [sx * 64, -878, 0 + cz * 62]],
    w: [14, 15, 14.5, 11], th: [4.5, 6.0, 5.5, 2.2],
  };
});
/** The cheek locks: a crescent along the cheek in front of the ear. */
const LOCK_TUFTS: Tuft[] = ([-1, 1] as const).map((s): Tuft => ({
  pts: [[s * 59, -914, -4], [s * 64, -882, 2], [s * 60, -848, 6], [s * 51, -818, 2], [s * 42, -796, -4]],
  w: [8.8, 9.8, 8.2, 4.6, 0.25], th: [4.2, 4.6, 4.0, 2.4, 0.25], out: [s * 0.94, 0, 0.34] as V3,
}));
/** The cross clip: the + (arms 14, half width 3.2) extruded, proud on the left sweep, tilted about -32°. */
const ARM = 14.0, HALF = 3.2;
const CLIP_OUTLINE: [number, number][] = [
  [-HALF, -ARM], [HALF, -ARM], [HALF, -HALF], [ARM, -HALF], [ARM, HALF], [HALF, HALF],
  [HALF, ARM], [-HALF, ARM], [-HALF, HALF], [-ARM, HALF], [-ARM, -HALF], [-HALF, -HALF],
];

const INK_LIN: [number, number, number] = [0.0035, 0.0035, 0.0035];

/** Her hair (without its plain variant). */
const HAIR: HairDef = {
  flat: {
    shell: { ...SHELL_FLAT_BASE, lines: BACK_LINES },
    bangs: BANGS_FLAT,
    locks: {
      root: [60, -862], turn: 0.25, far: -0.3, near: 0.12, fill: 'accent',
      pieces: [{ outline: LOCK }, { outline: LOCK_OUT, w: 1.6 }],
      // a subtle inner strand line
      strands: [{ pts: [[-61, -888], [-56, -844], [-48, -804]], w: 1.0 }],
      shade: { side: 1, box: [[40, -836], [76, -836], [76, -782], [40, -782]], ink: 'dots' },
      lag: { name: 'hx', k: 0.004 },
    },
    clip: {
      at: [32, -916], min: 0.05, lift: 2, rotate: -0.26, outline: CROSS, w: 2.5, fill: 'accent',
      lines: [{ pts: [[-11.5, -1.8], [-1.8, -1.8], [-1.8, -11.5]], w: 1.8, ink: 'paper' }, { pts: [[1.8, -11.5], [1.8, -1.8], [11.5, -1.8]], w: 1.2, ink: 'paper' }],
    },
  },
  gpu: {
    shell: { rings: SHELL_RINGS, hem: HEM_GPU, cols: 64, rows: 20, pow: 1.35, curl: { k: 0.08, v: [0.72, 0.28], phi: [1.3, 0.8] }, inset: 4.5, lift: 2.5, hull: 1.05 },
    bangs: { tufts: BANG_TUFTS, hull: 0.92 },
    locks: { tufts: LOCK_TUFTS, hull: 0.92 },
    clip: {
      outline: CLIP_OUTLINE, depth: 2.6, bevel: { thickness: 0.7, size: 0.5, segments: 1 }, turn: [-0.54, 0.58, -0.14], at: [39, -916, 71.5], hull: 0.85,
      look: { light: [-0.35, 0.55, 0.76], ink: INK_LIN, lit: [0.84, 0.026, 0.055], shade: [0.50, 0.014, 0.030], step: 0.20, rim: 0.62 },
    },
    look: {
      light: [-0.30, 0.55, 0.78], ink: INK_LIN, paper: [0.890, 0.880, 0.865],
      lit: [0.82, 0.024, 0.052], shade: [0.42, 0.010, 0.026], deep: [0.24, 0.006, 0.016],
      steps: { lit: 0.22, deep: -0.18 },
      // a darker shade at the nape tips
      nape: { y: -848, ndl: 0.45 },
      dots: { cell: 6, r: 1.05, at: [1.5, 4.5], k: 0.32, below: 0.55 },
      // inked strands along the back hair, fading in under the crown
      strands: { z: -22, y: -940, wave: [0.08, 880, 0.032], freq: 2.2, w: 0.018, fade: [-940, -912] },
      // the gloss arc across the crown and the bangs
      halo: { y: -952, k: 0.0055, w: 2.4, taper: [32, 56], z: 8, ndl: 0.18, breaks: [1, 30, 0.14, 0.085, 0.16] },
      rim: { at: 0.90, mix: 0.65 },
    },
  },
  // the crescent ahoge: a 3D spine from the crown with a screen-space width, swung by its spring (`ax`)
  ahoge: {
    spine: [[0, -974, -6], [-4, -996, -2], [-16, -1016, 4], [-34, -1028, 12]], halfW: [4.6, 5.2, 3.8, 0],
    swing: 0.018, clamp: 0.9, lag: 'ax', minDx: 12, nudge: [0, 2, 7, 16],
    flat: { fill: 'accent', w: 2.1 }, gpu: { sub: 4, line: 1.05 },
  },
  // the drills: outward-tilted helices of 4.5 turns hung at the sides of the head, swung by the head's springs
  drills: {
    shape: {
      turns: 4.5, length: 152, radius: 56, taper: 0.88, tip: 3.2, segments: [48, 72, 92], light: [-0.32, -0.74, 0.58], bend: 72,
      open: { turns: 8.5, segments: 260, length: 1.4, radius: 920, decay: 0.66 },
    },
    at: [76, -944, -66], tilt: 0.3, spin: 0.4, mood: { tilt: 0.35, stretch: 0.2 },
    lag: { x: 'hx', y: 'hy', roll: 'hr' }, swing: { x: -0.022, roll: 1.3, max: 1.2, stretch: 0.004 },
    flat: { fill: 'accent', hollow: 'ink', gloss: 'paper' },
    gpu: { line: [0, 0, 0], gloss: [1, 1, 1], w: 2.2 },
  },
};

/** Her plain hair (`TetoPose.plain`, the smoothed average of the variants): straight-cut bangs without strands, no
 *  ahoge, no clip. */
export const TETO_HAIR_PLAIN: HairDef = {
  ...HAIR,
  flat: { ...HAIR.flat, bangs: { ...BANGS_FLAT, outline: BANGS_PLAIN, strands: [] }, clip: undefined },
  gpu: { ...HAIR.gpu, bangs: { tufts: PLAIN_TUFTS, hull: 0.92 }, clip: undefined },
  ahoge: undefined,
};

/** Teto's hair: the part's definition, its plain variant `TETO_HAIR_PLAIN`. */
export const TETO_HAIR: HairDef = { ...HAIR, plain: TETO_HAIR_PLAIN };
