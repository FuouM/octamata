// Teto's sleeves (`teto_misprint_spritesheet.jpg`) as the data of `@pve/engine/figure/sleeve` (`TETO_SLEEVE`): white on
// her right, black on her left, a stripe down the outer side (halftone on the white, grey on the black), red dashed
// seams, a flared cuff with its line, its stitch and a V mark, the shield badge on the black upper arm.
//   2D   the arm in one outline (or the upper arm and the forearm back to front), the cuff opening of a forearm that
//        points at the camera, the shoulder merged into her jacket (`TETO_TOP`), the armhole seam.
//   GPU  one swept tube from the armhole (welded to the bodice, `BODICE_RINGS`) through a rounded elbow to the flared
//        cuff, its dark inside and the wrist; the cuff lip, the cuff stitch, the outer seam, the V mark and the shield
//        crest on the black sleeve in its shader.
// Coordinates: figure space (2D), chest space (GPU): +y down, +z front, -x her right.
import { line, shape } from '@pve/engine/figure/paint2d';
import type { Ink } from '@pve/engine/figure/ink';
import type { SleeveDef } from '@pve/engine/figure/sleeve';
import { BODICE_RINGS } from './top';

/** The shield badge on the black upper sleeve (its own frame: +y down the arm). */
function armBadgeArt(c: CanvasRenderingContext2D, ic: Ink) {
  shape(c, ic, [[-6.5, -7, 1], [6.5, -7, 1], [6.5, 2], [0, 8.5, 1], [-6.5, 2]], ic.style.paper, 1.3);
  line(c, ic, [[-3.2, -2], [0, 2.5], [3.2, -2]], 1.2, ic.style.ink);
}

/** Her sleeves (`@pve/engine/figure/sleeve`): [her right (white), her left (black)]. */
export const TETO_SLEEVE: SleeveDef = {
  flat: {
    r: { shoulder: 16, elbow: 13.4, cuff: 14.5, union: 14.0 },
    bell: [14.0, 16.5],
    cuff: { back: 3, len: 18, line: 15, half: 19, stitch: 6, v: 11, vHalf: 4.2 },
    seams: { upper: [12, 10.5], lower: [10.5, 12], taper: 1.15 },
    depth: { k: 0.0016, range: [0.82, 1.32] },
    front: { vz: 0.48, dz: 38 },
    overlap: 42,
    opening: { vz: 0.48, k: 0.72, min: 2.2, line: 0.9 },
    show: { lines: 0.35, vmark: 0.42 },
    crease: { dot: 0.96, w: 1.35 },
    shoulder: {
      in: [44, -732, 0], r: 17.5, pit: [54, -714, 4], mid: 0.65, back: 4, tip: [12, 10], w: 1.25,
      side: 0.72, top: [54, -742, 0], topR: 13.5, lift: 4, crease: [[-12, -6], [-4, 5], [10, -4]], creaseW: 1.35,
    },
    merge: { in: [48, -733, 0], out: 14, r: 12.2, pit: [57, -714, 4], tip: [4, 10], w: 1.25 },
    armhole: { x: 60, lean: 4, y: -724, ry: 24, rz: 26, n: 40, nx: 0.5, back: -0.15, w: 1.3, out: 3, stitch: { dash: [5, 4], w: 1.4 } },
    sides: [
      { fill: 'paper', stripe: { k: -15.5, w: 11, fill: 'dots' }, cuff: 'ink', crease: 'ink', shoulder: 'ink', opening: 0.18, vmark: { w: 1.5, col: 'ink' }, armhole: 0.55 },
      {
        // a black sleeve in front of the black jacket gets a paper rim round its ink line (side views of her left)
        fill: 'ink', rim: 1.7, stripe: { k: 8, w: 4.5, fill: 0.3 }, cuff: 'paper', crease: 'paper', shoulder: 0.55, opening: 0.24,
        vmark: { w: 1.6, col: 'paper' }, armhole: 0.4, badge: { at: 32, out: 5.5, art: armBadgeArt },
      },
    ],
  },
  gpu: {
    rings: 30, cols: 24, back: 4, fillet: 0.14,
    radius: { top: 17.6, elbow: 13.8, at: 0.50, cuff: 0.88, flare: [0.7, 3.5] },
    weld: { rings: BODICE_RINGS, y: [-762, -690], inset: 1.2, min: 8, r: [22, 19], drop: 7, morph: 0.16, up: [0.55, -0.83, 0.0] },
    inner: { lip: [1.2, 16.0], deep: [20, 11.2], col: [0x525258, 0x24262c] },
    wrist: {
      from: [18, 9.6], past: [0, 7.2], light: [-0.35, 0.55, 0.76], lit: [0.91, 0.87, 0.82], shade: [0.76, 0.72, 0.67], step: 0.25, rimAt: 0.80,
      ink: [0.004, 0.0045, 0.005],
    },
    rest: [[60, -727, 0], [70, -600, 0], [72, -480, 0]],
    shader: {
      light: [-0.35, 0.55, 0.76], ink: [0.003, 0.0035, 0.004], paper: [0.895, 0.875, 0.835], accent: [0.80, 0.024, 0.052],
      lip: 0.986,
      ring: { v: [0.910, 0.922], n: 18, on: 0.52 },
      seam: { w: 0.013, v: [0.08, 0.91], n: 34, on: 0.50 },
      chevron: { v: 0.858, k: 6.5, h: 0.030, w: 0.21, at: 0.013, rise: [0.026, 0.14], line: 0.0055, col: ['ink', 'paper'] },
      crest: [null, { v: 0.22, h: 0.046, w: 0.115, taper: [0.15, 1.15], border: [0.78, 0.22], inner: [0.05, 0.26, 0.42], col: 'paper', fill: [0.76, 0.74, 0.70] }],
      looks: [
        // the white sleeve: its ink edge left out near the welded armhole, so the jacket and the sleeve merge
        { kind: 'light', lit: [0.895, 0.875, 0.835], shade: [0.680, 0.665, 0.638], step: 0.28, rimAt: { lo: [0.08, 0.96], hi: [0.90, 0.86], mid: 0.74 } },
        { kind: 'dark', base: [0.003, 0.0035, 0.004], mid: [0.011, 0.012, 0.015], hi: [0.032, 0.034, 0.042], rim: [0.068, 0.072, 0.084], steps: [0.74, 0.38], rimAt: 0.85 },
      ],
    },
  },
};
