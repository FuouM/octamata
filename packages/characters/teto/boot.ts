// Teto's three-buckle lug-sole combat boot (`teto_misprint_spritesheet.jpg`) as numbers (`BootDef` of
// `@pve/engine/figure/footwear`): the shaft slightly wider at the calf top and narrow at the ankle, a white cuff rim,
// a shine strip, side and back stitches, the tongue with four lace bars, a bulbous toe box with a stitched toe cap, a
// chunky platform sole with a white welt stripe and lugs, three straps with white buckles on the outer side (the
// lowest with its end sticking out). Ankle space: the top of the shaft at y = 0, the bottom of the sole at y = 174
// (`TETO_PROPORTIONS.foot.boot`). The engine has the painters, the part and the kinematics.
import { lugTeeth, type BootDef } from '@pve/engine/figure/footwear';

/** Her boot: three straps with buckles (the lowest with a tail), four lace bars, the lofted shaft, toe box and sole,
 *  the lugs, the 2D keyforms, the black leather look. */
export const TETO_BOOT: BootDef = {
  straps: [{ y: 26, r: 25.0, z: 0, tail: 0 }, { y: 57, r: 24.4, z: 0, tail: 0 }, { y: 88, r: 23.8, z: 0.6, tail: 14 }],
  laces: [14, 41, 72, 102],
  gpu: {
    shaft: [
      { y: 0, cx: 0, cz: 0, rx: 25, rz: 25 },
      { y: 30, cx: 0, cz: 0, rx: 24.5, rz: 24.5 },
      { y: 62, cx: 0, cz: 0, rx: 24, rz: 24 },
      { y: 100, cx: 0, cz: 1, rx: 23, rz: 23.5 },
      { y: 122, cx: 0, cz: 4, rx: 26, rz: 28, front: 10 },
    ],
    cuff: { ring: { y: 4, cx: 0, cz: 0, rx: 25, rz: 25 }, h: 1.6, lift: 0.4, segs: 24 },
    sheen: { angle: 0.45, r: 24.4, y: 61, w: 5.5, h: 108, d: 1.2 },
    stitches: { x: 24.4, back: 24.5, from: 10, to: 112, step: 7 },
    placket: { x: 6.8, y: 59, z: 24.2, h: 98 },
    laceBar: { z: 24.8, w: 12.5 },
    // the vamp and the toe box, y = 114..160, z = -32..+86
    foot: [
      { y: 114, cx: 0, cz: 3, rx: 24.5, rz: 26, front: 12 },
      { y: 124, cx: 0, cz: 9, rx: 27.5, rz: 34, front: 22 },
      { y: 135, cx: 0, cz: 16, rx: 31.5, rz: 43, front: 26 },
      { y: 147, cx: 0, cz: 21, rx: 34, rz: 49, front: 20 },
      { y: 159, cx: 0, cz: 22, rx: 35, rz: 51, front: 15 },
    ],
    toeWelt: { ring: { y: 145, cx: 0, cz: 20, rx: 33.6, rz: 48, front: 21 }, h: 1.6, lift: 0.5, segs: 44, dashed: true },
    heelSeam: { ring: { y: 124, cx: 0, cz: 9, rx: 27.5, rz: 34, front: 22 }, h: 1.4, lift: 0.4, segs: 28 },
    sole: [
      { y: 158, cx: 0, cz: 23, rx: 36.5, rz: 53, front: 14 },
      { y: 166, cx: 0, cz: 23, rx: 37.5, rz: 54, front: 14 },
    ],
    welt: { ring: { y: 162.5, cx: 0, cz: 23, rx: 37.2, rz: 53.6, front: 14 }, h: 2.0, lift: 0.45, segs: 32 },
    // four columns; no lugs under the arch (z = +7..+23)
    lugs: {
      rows: [[-25, 8], [-11, 8], [3, 8], [27, 8], [41, 8], [55, 8], [69, 8], [82, 7.5]], cols: [-24, -8, 8, 24],
      y: 169.8, w: 11.5, h: 8.8, mid: 25, half: 62, width: [18, 36],
    },
  },
  flat: {
    fill: 'ink',
    shaft: [[-25, 0, 1], [25, 0, 1], [24, 62], [23, 104], [26, 122, 1], [-26, 122, 1], [-23, 104], [-24, 62]],
    sheen: { pts: [[12, 8], [6.5, 8], [6, 118], [11, 118]], tone: 0.34 },
    seams: [[21, 4], [20, 114]],
    cuff: [[-21, 3], [0, 7], [21, 3]],
    toe: [
      [[-26, 108], [-34, 140], [-33, 162, 1], [33, 162, 1], [34, 140], [26, 108]],
      [[-26, 108], [-31, 140], [-29, 162, 1], [84, 162, 1], [86, 144], [48, 114]],
    ],
    sole: [
      [[-37, 160, 1], [37, 160, 1], [38, 174, 1], ...lugTeeth(-36, 36, 7, 182, 5, [3.6, 3.2]), [-38, 174, 1]],
      [[-34, 160, 1], [90, 160, 1], [91, 174, 1], ...lugTeeth(-33, 89, 7, 182, 5, [3.6, 3.2], [2, 30, 7]), [-35, 174, 1]],
    ],
    heel: { seam: [[0, 6], [0, 124]], counter: [[-23, 124], [0, 116], [23, 124]] },
    tongue: { x: 6.5, y: [10, 108], bar: 5.5 },
    toeWelt: [[-28, 144], [0, 138, 28], [28, 146, 50]],
    welt: [[-34, 164], [34, 164, 52]],
    tread: [[-33, 173], [33, 173, 50]],
    strapX: 25,
  },
  look: {
    // deep print-ink black leather with a stepped sheen and a grazing rim, so overlapping boots stay apart
    leather: {
      light: [-0.35, 0.55, 0.76], base: [0.003, 0.0035, 0.004], mid: [0.0045, 0.005, 0.0055], hi: [0.010, 0.011, 0.012],
      rim: [0.016, 0.017, 0.019], steps: [0.74, 0.34], rimAt: 0.85,
    },
    metal: { light: [-0.3, 0.55, 0.78], lit: [0.949, 0.937, 0.914], shade: [0.745, 0.730, 0.705], step: 0.25 },
    flat: { ink: 0x0b0c0d, paper: 0xf2efe9, sheen: 0x454547, welt: 0xe8e4dc },
  },
};
