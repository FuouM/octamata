// The look of Teto's 3D hands (`teto_misprint_spritesheet.jpg`): bare skin, a clean anime paper tone with a soft warm
// shade band and no rim, an ink hull. The hand itself (palm, fingers, solve, painters) is the engine's
// (`@pve/engine/figure/hand`); her hand's numbers are `TETO_HAND` (`hand.ts`).
import type { HandLook } from '@pve/engine/figure/hand';

/** Linear colours for the final picture (the figure layer turns them into sheet bytes): lit, shade, deep skin. */
export const TETO_HAND_LOOK: HandLook = {
  light: [-0.32, 0.52, 0.79],
  lit: [0.925, 0.888, 0.842],
  shade: [0.775, 0.725, 0.672],
  deep: [0.665, 0.612, 0.562],
  steps: [0.24, -0.25],
  ink: [0.004, 0.0045, 0.005],
};
