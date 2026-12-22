// Teto's hand as numbers (`HandDef` of `@pve/engine/figure/hand`): the size, the finger chains the mesh is built on
// and the solve reads, the sleeve round her forearm, the 2D hand and the look (`handlook.ts`). The engine has the
// skeleton, the solve, the painters and the part; her contacts (`TETO_CONTACTS`) are in her character, the grip on a
// held prop comes from the host (`TetoSlots.grip`).
import type { HandDef } from '@pve/engine/figure/hand';
import { TETO_HAND_LOOK } from './handlook';

/** Her hand: 2.3 hand units to a figure unit, her five fingers, her sleeve, the 2D hand at 1.46, bare skin. */
export const TETO_HAND: HandDef = {
  // On the reference sheet (`teto_misprint_spritesheet.jpg`) a hand is about 0.6 of her head's height long and a third
  // of its width wide: ~100 and ~40 units. The 2D's 1.46 made hands half that, and a fist or an edge-on hand read as a
  // stub. One size for every hand in every scene.
  scale: 2.3,
  // seated inside the palm's knuckle ridge, the thumb first
  fingers: [
    { base: [5.4, 4.6, 1.4], l1: 6.4, l2: 6.8, l3: 5.4, r: [3.2, 2.35, 1.95, 1.42], thumb: true },
    { base: [5.3, 17.2, 0.1], l1: 9.6, l2: 6.2, l3: 4.8, r: [2.10, 1.78, 1.50, 1.12] },
    { base: [1.7, 18.0, -0.1], l1: 10.6, l2: 6.8, l3: 5.2, r: [2.12, 1.80, 1.52, 1.12] },
    { base: [-2.0, 17.4, -0.1], l1: 9.6, l2: 6.2, l3: 4.8, r: [2.00, 1.68, 1.42, 1.05] },
    { base: [-5.4, 15.8, 0.2], l1: 7.5, l2: 5.0, l3: 4.1, r: [1.78, 1.48, 1.24, 0.94] },
  ],
  palm: { width: 1, length: 1 },
  // her sleeve from the elbow to the cuff
  fore: [[0.45, 13.8], [0.7, 14.2], [0.9, 15.5]],
  sleeve: { upper: [17.6, 13.8], fore: [13.8, 18], pad: 1 },
  line: 1.55,
  flat: { scale: 1.46, boost: 0.14 },
  look: TETO_HAND_LOOK,
};
