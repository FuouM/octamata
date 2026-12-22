// Teto's top (`teto_misprint_spritesheet.jpg`) as the data of `@pve/engine/figure/top` (`TETO_TOP`):
//   2D       the jacket on her trunk (`TETO_PROPORTIONS.trunk`): black all round, the white panel on her right (its
//            front edge just right of the centre, its hem flap), the shades, the folds at the waist, the red dashed
//            seams (`STITCH_JACKET`, the back seams), the collar button, the bar badge in corner marks on the black
//            chest, the barcode tag and the corner marks on the white flap, the red belt with its webbing stitch and
//            the buckle; the stand collar (black, white on her right, a red dashed seam, the throat clasp).
//   GPU      the stand collar (`collar`), the bodice (`BODICE_RINGS`), the raised red belt with its ink borders, the
//            buckle and the keeper (boxes), and the peplum below the belt (the hem: a `mesh` garment of the cloth
//            solve, `TETO_GARMENTS`), in one cel shader: white her right, black her left, the centre seam, the collar's
//            ink edges, the peplum's ink hem and red hem stitch, the red dashed princess seams, the barcode tag and the
//            red dot on the white flap, the collar button, the bracketed bar badge.
//   volumes  the jacket (the bodice and the belt, on the chest), the peplum as the cloth solve hangs it and the zone of
//            the hip loop (on the pelvis): what her hands keep clear of.
// Coordinates: chest and pelvis space (+y down, +z front, -x her right / the white side, +x her left / the black side).
import type { Ring } from '@pve/engine/puppet';
import { line, rect, shape, type Q } from '@pve/engine/figure/paint2d';
import type { Ink } from '@pve/engine/figure/ink';
import type { TopDef } from '@pve/engine/figure/top';

/** The bodice of the GPU jacket (chest space): the sleeves weld to it (`TETO_SLEEVE`). */
export const BODICE_RINGS: readonly Ring[] = [
  { y: -764, a: 24, b: 22, z: -2 },
  { y: -756, a: 39, b: 29, z: -2 },
  { y: -745, a: 55, b: 36, z: -1 },
  { y: -732, a: 64, b: 42, z: 0 },
  { y: -712, a: 64, b: 45, z: 3 },
  { y: -684, a: 60, b: 43, z: 3 },
  { y: -644, a: 51, b: 35, z: 1 },
  { y: -606, a: 45, b: 31, z: 0 },
  { y: -592, a: 49, b: 33, z: 0 },
];

/** The peplum at rest (pelvis space, pinned at the belt). */
export const PEPLUM_RINGS: readonly Ring[] = [
  { y: -594, a: 48, b: 33, z: 0 },
  { y: -564, a: 58, b: 40, z: -1 },
  { y: -532, a: 72, b: 49, z: -2 },
  { y: -502, a: 83, b: 56, z: -2 },
];

/** The white panel of the jacket: the centre line in front, a clean front flap. */
const WHITE_FRONT: [number, number][] = [[1, -762], [3, -748], [4, -718], [4, -668], [3, -612], [3, -558], [2, -508]];

/** The red dashed seams (front view): the shoulder yokes, the princess seams, the flap's top, the centre front, the
 *  white flap's hem. */
const STITCH_JACKET: Q[][] = [
  [[24, -754], [46, -746], [64, -736]], [[44, -742], [50, -694], [40, -646], [38, -622]], [[40, -594], [46, -556], [52, -526]],
  [[14, -526], [74, -526]], [[-24, -754], [-46, -746], [-64, -736]], [[-44, -742], [-50, -696], [-40, -650], [-38, -622]],
  [[-40, -594], [-44, -556], [-50, -514]], [[-3, -746], [-2, -696], [-2, -636], [-2, -560], [-3, -508]],
  [[-72, -512], [-30, -509], [-4, -508]],
];

/** Subtle tailored folds from the cinched belt waist (front view). */
const FOLDS: Q[][] = [[[-34, -638], [-22, -622]], [[-14, -636], [-10, -622]], [[-30, -588], [-38, -568]], [[-12, -588], [-15, -570]]];

/** The white bar badge in corner marks (front view, the black left chest), with its red clinic accent bar. */
function badgeArt(c: CanvasRenderingContext2D, ic: Ink) {
  shape(c, ic, rect(23, -703, 49, -693), ic.style.paper, 1.2);
  shape(c, ic, rect(25.5, -700.5, 31, -695.5), ic.style.accent, 0);
  for (const [x, y, dx, dy] of [[18, -708, 1, 1], [54, -708, -1, 1], [18, -687, 1, -1], [54, -687, -1, -1]] as [number, number, number, number][]) {
    line(c, ic, [[x + dx * 4.5, y], [x, y], [x, y + dy * 4.5]], 1.35, ic.style.paper);
  }
}

/** The barcode tag and the misprint registration dot (front view, the white lower flap). */
function tagArt(c: CanvasRenderingContext2D, ic: Ink) {
  shape(c, ic, rect(-64.5, -557, -51.5, -537), ic.style.ink, 1.1);
  for (const y of [-552, -548, -544, -540]) line(c, ic, [[-61.5, y], [-54.5, y]], 0.95, ic.style.paper);
  c.beginPath(); c.arc(-45, -547, 2.2, 0, Math.PI * 2); c.fillStyle = ic.style.accent; c.fill();
}

/** The belt buckle (front view): metallic silver/paper frame with dark cutout and centre prong, a red keeper loop. */
function buckleArt(c: CanvasRenderingContext2D, ic: Ink) {
  shape(c, ic, rect(4, -624, 24, -589), ic.style.paper, 1.8);
  shape(c, ic, rect(8.5, -619, 19.5, -594), ic.style.accent, 1.2);
  line(c, ic, [[14, -619], [14, -594]], 1.9, ic.style.paper);
  line(c, ic, [[14, -606.5], [22, -606.5]], 1.6, ic.style.ink);
  shape(c, ic, rect(27, -623, 35, -590), ic.style.accent, 1.7);
}

/** A round dot (a button, the clasp) at (x, y). */
const dot = (x: number, y: number, r: number) => (c: CanvasRenderingContext2D, ic: Ink) => {
  c.beginPath(); c.arc(x, y, r, 0, Math.PI * 2); c.fillStyle = ic.style.ink; c.fill();
};

/** Her jacket and its collar (`@pve/engine/figure/top`). */
export const TETO_TOP: TopDef = {
  flat: {
    base: { top: -764, hem: -524, fill: 'ink', shades: [{ view: [-740, -530, 0.55, 0.7], fill: 0.3 }] },
    panel: {
      side: -1, edge: WHITE_FRONT, hem: [[-0.95, -508], [-1.35, -514], [-1.75, -524], [-Math.PI, -524, 1]], top: -764, fill: 'paper',
      shades: [
        { view: [-756, -502, -Math.PI / 2, -Math.PI / 2 + 0.48], fill: 'dots' },
        { xy: [[-34, -762], [4, -762], [4, -748], [-34, -750]], fill: 0.84 },
        // the cast shadow right under the red belt on the white peplum
        { xy: [[-60, -593], [4, -593], [4, -584], [-60, -584]], fill: 0.84 },
      ],
    },
    lines: [
      ...FOLDS.map((xy) => ({ xy, w: 1.05, col: 0.55, lift: 0.4 })),
      ...STITCH_JACKET.map((xy) => ({ xy, w: 1.5, col: 'accent' as const, dash: [5, 4] as const, lift: 0.5 })),
      // the back seams
      ...[2.35, -2.35].map((ph) => ({ uv: [[ph, -744], [ph * 1.02, -650], [ph, -530]] as const, w: 1.5, col: 'accent' as const, dash: [5, 4] as const, lift: 0.5 })),
    ],
    marks: [
      { at: [-5, -744], art: dot(-5, -744, 3.0) },
      { at: [36, -698], art: badgeArt },
      { at: [-58, -547], art: tagArt },
      { at: [-66, -522], art: (c, k) => line(c, k, [[-68, -528], [-68, -518], [-60, -518]], 1.45) },
      { at: [-8, -522], art: (c, k) => line(c, k, [[-6, -528], [-6, -518], [-14, -518]], 1.45) },
    ],
    // the belt: red all round, a halftone under it, the paper webbing stitch at its top, the buckle
    bands: [{
      top: -620, bottom: -593, fill: 'accent', lift: 1.5, shades: [{ top: -598, bottom: -592, fill: 'dots' }],
      stitch: { y: -616, w: 0.85, col: 'paper', dash: [3, 4], lift: 1.6 }, marks: [{ at: [16, -606], art: buckleArt, min: 0.02, lift: 3 }],
    }],
    // the stand collar: tall enough to hide most of her neck, a little narrower at the top, leaning forward with the
    // neck, its top edge dipping toward the opening in front, so it reads as a collar round the neck in side and
    // three-quarter views
    collar: {
      lathe: [{ y: -812, a: 18, b: 16, z: -4 }, { y: -783, a: 21, b: 19, z: -1.5 }, { y: -754, a: 23.5, b: 21.5, z: 0 }],
      top: { y: -812, dip: 13, pow: 1.6 },
      bottom: -754,
      base: { fill: 'ink', mid: -777, n: 32 },
      // a top-rim highlight on the black side, so the collar stands off the neck and the chest
      rim: { from: 0.04, span: 2.76, n: 12, below: 4, w: 1.2, col: 0.45, lift: 0.4 },
      // the white side, with the low shadow of the head: a thin band, so the collar keeps one light face
      panel: { phi: [-Math.PI, 0.02], fill: 'paper', shades: [{ uv: [[-Math.PI, -763], [0.02, -763], [0.02, -752], [-Math.PI, -752]], fill: 'dots' }] },
      lines: [
        { xy: [[-18, -791], [-2, -792]], w: 1.45, col: 'accent', dash: [5, 4] },
        { xy: [[-3, -790], [-3, -758]], w: 1.45, col: 'accent', dash: [5, 4] },
      ],
      marks: [{ at: [-6, -784], art: dot(-6, -784, 2.1), min: 0.1, lift: 0.5 }],
    },
    // what comes forward in front of the jacket (the straps over it, a lap or a knee) clips to its ring from the
    // collar to the panel's hem
    outline: { top: -764, hem: -508 },
  },
  gpu: {
    collar: { rings: [{ y: -804, a: 23.5, b: 21.5, z: -2 }, { y: -784, a: 24.5, b: 22.0, z: -2 }, { y: -762, a: 26.5, b: 23.5, z: -2 }], cols: 28, rows: 6 },
    bodice: { rings: BODICE_RINGS, cols: 32, rows: 14 },
    bands: [
      // the raised red belt (y -606..-582) and its ink top and bottom borders
      { rings: [{ y: -606, a: 49.0, b: 34.0, z: 0 }, { y: -594, a: 51.5, b: 35.8, z: 0 }, { y: -582, a: 54.0, b: 37.4, z: 0 }], cols: 32, rows: 4, mat: 'accent' },
      { rings: [{ y: -607.6, a: 49.4, b: 34.3, z: 0 }, { y: -605.4, a: 49.8, b: 34.6, z: 0 }], cols: 32, rows: 2, mat: 'ink' },
      { rings: [{ y: -582.6, a: 54.2, b: 37.6, z: 0 }, { y: -580.4, a: 54.6, b: 37.9, z: 0 }], cols: 32, rows: 2, mat: 'ink' },
    ],
    blocks: [
      {
        // the hollow metal buckle at the front: an ink backing frame (it stands off the white half), the bars, the prong
        at: [0, -594, 38.2],
        boxes: [
          { at: [0, -15.5, -0.8], size: [28, 6.2, 4.0], mat: 'ink' }, { at: [0, 15.5, -0.8], size: [28, 6.2, 4.0], mat: 'ink' },
          { at: [-11.2, 0, -0.8], size: [6.2, 37.2, 4.0], mat: 'ink' }, { at: [11.2, 0, -0.8], size: [6.2, 37.2, 4.0], mat: 'ink' },
          { at: [0, -15.5, 0.2], size: [25, 4.2, 4.2], mat: 'metal' }, { at: [0, 15.5, 0.2], size: [25, 4.2, 4.2], mat: 'metal' },
          { at: [-11.2, 0, 0.2], size: [4.2, 35.0, 4.2], mat: 'metal' }, { at: [11.2, 0, 0.2], size: [4.2, 35.0, 4.2], mat: 'metal' },
          { at: [0, 0, 0.6], size: [3.2, 27.0, 3.8], mat: 'metal' },
        ],
      },
      // the red strap keeper beside the buckle, with its ink outline
      { at: [19.5, -594, 36.2], rotY: 0.34, boxes: [{ at: [0, 0, -0.5], size: [9.2, 32.5, 5.6], mat: 'ink' }, { at: [0, 0, 0.2], size: [7.2, 30.2, 5.8], mat: 'accent' }] },
    ],
    // the peplum: a stiff anime cage that stands clear of the skirt under it. Where a raised thigh lifts the skirt and
    // the coat tail into a lap under it (the sumo squat of verse_1 埋まった), it swings out along its own normal over
    // the lap (`innerSteep`): a push along the lap's normal folded its lower rows, and the fold changed on each frame
    hem: {
      rings: PEPLUM_RINGS, grid: [24, 6], coarse: [16, 4],
      opts: { margin: 13, layerGap: 10, shearComp: 1.5e-4, bendMerComp: 3e-4, bendRingComp: 1e-4, flarePull: 0.035, innerSteep: 0.9 },
    },
    shader: {
      light: [-0.35, 0.55, 0.76], ink: [0.003, 0.0035, 0.004], accent: [0.80, 0.024, 0.052],
      centre: 1.35,
      collarEdge: [0.09, 0.91],
      // the peplum's ink hem (in v, so it stays crisp when a crouch lifts it) and its red hem stitch
      hem: { edge: 0.955, stitch: { v: [0.875, 0.905], n: 26, on: 0.55 } },
      seams: { x: 20.5, at: -594, slope: 0.045, clamp: [-3.5, 9.0], w: 1.15, y: [-742, -514], dash: [0.145, 0.52] },
      marks: [
        {
          // the barcode vent tag and the red dot on the front of the white flap
          piece: 'hem', z: 8, side: -1, marks: [
            { kind: 'tag', by: 'v', at: [-42, 0.72], half: [10.5, 0.115], fill: 'ink', bars: { half: 7.5, n: 26, on: 0.36, col: [0.86, 0.84, 0.80] } },
            { kind: 'oval', by: 'v', at: [-25.5, 0.74], r: [3.8, 0.032], col: 'accent' },
          ],
        },
        {
          // the collar button on the white chest, the bracketed white bar badge with its red accent on the black chest
          piece: 'bodice', z: 10, marks: [
            { kind: 'square', side: -1, by: 'y', at: [-10, -736], half: 2.2, col: 'ink' },
            {
              kind: 'badge', side: 1, by: 'y', at: [39, -696], bar: [8.5, 2.8], col: [0.91, 0.89, 0.86],
              dot: { x: [-6.5, -2.0], h: 1.5, col: 'accent' }, ticks: { x: 11.2, w: 0.9, h: 4.8, span: [9.4, 12.0], y: 4.4, hw: 0.85 },
            },
          ],
        },
      ],
      looks: [
        // warm paper white with a cool grey cel shadow; ink at the grazing edge
        { kind: 'light', lit: [0.895, 0.875, 0.835], shade: [0.680, 0.665, 0.638], step: 0.28, rimAt: 0.885 },
        // print-ink black with a restrained cel sheen and a grazing rim
        { kind: 'dark', base: [0.003, 0.0035, 0.004], mid: [0.011, 0.012, 0.015], hi: [0.032, 0.034, 0.042], rim: [0.055, 0.058, 0.068], steps: [0.76, 0.40], rimAt: 0.87 },
      ],
    },
    accent: { light: [-0.3, 0.55, 0.78], lit: [0.82, 0.024, 0.052], shade: [0.42, 0.010, 0.024], step: 0.22 },
    metal: { light: [-0.3, 0.55, 0.78], lit: [0.92, 0.90, 0.87], shade: [0.60, 0.58, 0.55], step: 0.25 },
    ink: 0x0b0c0d,
  },
  colliders: [
    // the jacket of the GPU (rigid on the chest): the bodice down to its waist, then the belt over it
    { name: 'jacket', bone: 'chest', rings: [...BODICE_RINGS.filter((r) => r.y < -606), { y: -606, a: 49.4, b: 34.3 }, { y: -594, a: 51.5, b: 35.8 }, { y: -580.4, a: 54.6, b: 37.9 }], pad: 0.5 },
    // the peplum as the cloth solve hangs it: pinned at the belt, its lower half stands 9 to 13 units off its rest
    // lathe (`PEPLUM_RINGS`) to clear the skirt (`.scratch/igaku/lab/peplum_excess.ts`)
    { name: 'peplum', bone: 'pelvis', rings: [{ y: -594, a: 48, b: 33 }, { y: -564, a: 59, b: 41 }, { y: -539, a: 78.5, b: 56.5 }, { y: -520, a: 88, b: 63.5 }, { y: -502, a: 96, b: 69 }], pad: 1.5 },
    // the hip loop on her left hip (`LOOP_REST` of her cloth): the belt and the peplum grown by the leather and its
    // gap, between the angles of its front and back arms. A hand on that hip lies on the loop
    {
      name: 'loop', bone: 'pelvis', pad: 0, phi: [0.8, 2.4],
      rings: [{ y: -598, a: 60, b: 43 }, { y: -564, a: 67, b: 49 }, { y: -539, a: 86, b: 64 }, { y: -520, a: 96, b: 71 }, { y: -502, a: 104, b: 77 }, { y: -474, a: 112, b: 84 }],
    },
  ],
};
