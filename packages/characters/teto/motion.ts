// Teto's tuned numbers for the motion solvers of the engine: her quick stutter step (`@pve/engine/figure/gait`,
// `figure/stride`) and the spider legs that fit her hips (`figure/hexapod`). A host gives them the timing.
import type { Gait } from '@pve/engine/figure/gait';
import type { Hexapod } from '@pve/engine/figure/hexapod';

/** Her quick steps (a stutter step before a stair, low and short): lay it over her run gait. The swing heel stays
 *  under the knee (a small knee bend in recovery, the thigh in front), not up at the seat. */
export const QUICK_STEP: Partial<Gait> = { recover: 1.05, thighRecover: 0.55, thighMax: 0.85, kneeHigh: 1.0, kneeStrike: 0.4, float: 3 };

/** The ground contact of her quick steps against the gait under them: one and a half (a foot is on the floor most of
 *  the time). */
export const QUICK_DUTY = 1.5;

/** Spider legs on her hips (after Factorio's spidertron): the ring clamps on the skirt below the jacket; each socket
 *  sits on it, the femur rises up and out to a knee above her shoulders, the tibia comes down far from her, a short
 *  tarsus to the floor. The skirt hangs free inside the cage of legs: no leg touches it. */
export const SPIDER: Hexapod = {
  ring: { y: -505, a: 92, b: 66 },
  angles: [0.85, 1.57, 2.3],
  reach: [540, 580, 540],
  depth: 0.8,
  stride: 150,
  lift: 110,
  kneeY: -690,
  kneeLift: 50,
  kneeAt: 0.62,
  ankleAt: 0.94,
  ankleUp: 120,
  rowLag: 0.15,
  fold: { reach: 170, depth: 130, under: 90, knee: 60, kneeOut: 120 },
};
