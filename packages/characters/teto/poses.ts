// Teto's pose library: her named whole-body poses and the mix of poses. A named pose is a shape of her body that a
// host plays: it moves with its own time and with what drives it (`PoseDrive`), never with a song. The host lays its
// own life over it (breath, gaze, lip-sync, a groove).
import { mixFigurePoses } from '@pve/engine/figure/body';
import { handPose } from '@pve/engine/puppet';
import type { TetoPose } from './character';

/** The names of the pose library. */
export type PoseName = 'idle' | 'resist' | 'coverEars' | 'wave' | 'sleep' | 'victory';

/** What moves a named pose: its time (s; its own cycles: a wave, a sway, a tremble), two accents (0..1, a push that
 *  decays: `left` moves her right arm and right foot, `right` her left arm), the slow rock of her weight (-1..1), and
 *  the free right hand of `idle` (offsets of its raise, elbow, swing and wrist, and whether it opens). */
export interface PoseDrive {
  t: number;
  left: number;
  right: number;
  rock: number;
  free: { arm: number; elbow: number; fwd: number; wrist: number; open: boolean };
}

/** Where `victory` puts her hip and feet (units): a host that lifts the hip carries the feet with it. */
export const VICTORY_LEGS = { hipY: -76, footR: [-22, -170], footL: [46, -112] } as const;

/**
 * The shape of the named pose `name` (the fields it sets): a whole-body drawing, where the weight is, what the hips
 * and the shoulders do against each other, what the hands say. The feet stay planted unless the pose lifts them.
 */
export function namedPose(name: PoseName, d: PoseDrive): TetoPose {
  const th = d.t, k = d.left, s = d.right;
  if (name === 'idle') {
    // weight on her right leg, the hip out to that side, her left foot set out; her left hand on her hip. The weight
    // rocks a little across and back, and the shoulders answer against the hips
    const rock = d.rock, lk = d.free;
    return {
      hip: [-18 + 7 * rock, 6], hipTilt: 0.05 + 0.02 * rock, body: -0.07 - 0.025 * rock, head: 0.08 + 0.03 * Math.sin(th * 1.7),
      footR: [-14, 0], footL: [34, 0], armL: 0.2, elbowL: -1.8, wristL: 0.22,
      // the free right hand
      armR: -0.36 + lk.arm, elbowR: -0.16 - 0.06 * rock + lk.elbow, armFwdR: lk.fwd, wristR: -0.1 * rock + lk.wrist,
      ...(lk.open ? { handR: 'open' as const } : {}),
    };
  }
  if (name === 'resist') {
    // braced: feet wide, knees out, low; both splayed palms flex back pushing out against what closes on her
    return {
      hip: [6 * Math.sin(th * 9), 56], footR: [-80, 0], footL: [80, 0], kneeR: -1, kneeL: 1, shrug: 0.4,
      armR: 0.88 + 0.14 * k, armL: 0.88 + 0.14 * s, elbowR: -0.28 + 0.25 * k, elbowL: -0.28 + 0.25 * s,
      handR: 'spread', handL: 'spread', wristR: -1.05, wristL: -1.05,
      body: 0.03 * Math.sin(th * 9), head: -0.04, browTilt: 0.9, eyes: 'wince', mouth: 'frown', drillMood: 0.35,
    };
  }
  if (name === 'coverEars') {
    // small: knees knocked together, shoulders hunched, hands clamped flat over her ears, head ducked
    return {
      hip: [0, 50], footR: [22, 0], footL: [-22, 0], kneeR: 0.9, kneeL: -0.9, shrug: 0.85,
      body: 0.05, head: 0.13 + 0.03 * Math.sin(th * 7), handsTo: 'ears', handR: 'spread', handL: 'spread',
      eyes: 'wince', mouth: 'frown', browTilt: -0.8, vocal: 0, drillMood: -0.4, sweat: 0.75,
    };
  }
  if (name === 'wave') {
    // on her left leg, her right foot kicked up with pointed toe; right arm waves with secondary wrist lag
    const wv = Math.sin(th * 8.9), wvLag = Math.sin(th * 8.9 - 0.85);
    return {
      hip: [16, 4], hipTilt: -0.06, body: 0.08, head: -0.1 + 0.05 * wv,
      footR: [-54, -74 - 22 * k], footPitchR: 0.42,
      armR: 1.78, elbowR: 0.55 + 0.42 * wv, wristR: -0.28 * wvLag, armL: 0.2, elbowL: -1.8, mouth: 'smile',
    };
  }
  if (name === 'sleep') {
    // asleep on her feet: the weight sinks, the knees give and knock together, the back rounds forward and the head
    // falls forward onto her left shoulder. The arms hang dead from the shoulders: a soft bend at the elbow, the
    // wrists limp, the fingers half curled, the hands in front of her thighs (the chest leans over them). She sways
    // slowly and her head nods down and lifts a little, as someone who dozes off standing
    const sway = Math.sin(th * 0.9), nod = 0.5 + 0.5 * Math.sin(th * 0.55 - 1.2);
    const limp = handPose('open', 'fist', 0.42);
    return {
      hip: [10 + 4 * sway, 50], hipTilt: -0.05, footR: [-24, 0], footL: [30, 0], kneeR: 0.55, kneeL: -0.45,
      pitch: 0.28 + 0.03 * nod, body: 0.07 + 0.02 * sway, head: 0.3, headPitch: 0.26 + 0.12 * nod,
      armR: -0.5, elbowR: 0.18, armFwdR: 0.28 + 0.02 * sway, flexR: 0.3, wristR: 0.45, handR: limp,
      armL: -0.54, elbowL: 0.2, armFwdL: 0.24 - 0.02 * sway, flexL: 0.34, wristL: 0.5, handL: limp,
      eyes: 'dream', tears: th * 0.7, mouth: 'frown', vocal: 0, drillMood: -0.7,
      drillL: { sway: -0.12, stretch: 1.08 }, drillR: { sway: 0.2, stretch: 1.08 },
    };
  }
  // victory: a jump at its top: both feet off the ground with pointed toes, one knee up, peace sign in the air
  const V = VICTORY_LEGS;
  return {
    hip: [0, V.hipY], hipTilt: 0.08, body: -0.1, head: 0.12, squash: 1.05, shrug: 0.3,
    footR: [V.footR[0], V.footR[1]], footL: [V.footL[0], V.footL[1]], kneeL: 1, footPitchR: 0.48, footPitchL: 0.32,
    armR: 2.38, elbowR: 0.25, wristR: -0.1, handR: 'peace', armL: 0.2, elbowL: -1.8,
    eyes: 'happy', mouth: 'open', blush: true, vocal: 0.7, drillMood: 0.75,
    drillL: { sway: 0.3, stretch: 1.25 }, drillR: { sway: 0.3, stretch: 1.25 }, skirtSway: 0.8,
  };
}

/** The rest value of each field a pose can leave out: a blend of poses fades such a field instead of switching it. */
const REST: TetoPose = {
  yaw: 0, pitch: 0, twist: 0, body: 0, squash: 1, hip: [0, 0, 0], hipTilt: 0, head: 0, headYaw: 0, headPitch: 0,
  armR: 0, elbowR: 0, armL: 0, elbowL: 0, armFwdR: 0, armFwdL: 0, wristR: 0, wristL: 0, shrug: 0, handsW: 0, touchR: 0, touchL: 0,
  footR: [0, 0, 0], footL: [0, 0, 0], kneeR: -0.25, kneeL: 0.25, footPitchR: 0, footPitchL: 0,
  drillMood: 0, skirtSway: 0, sweat: 0, browTilt: 0, browLift: 0, mouthForm: 0, blush: 0, squint: 0,
};

/** A weighted mix of her poses (`mixFigurePoses` with her rest pose; her blush blends as 0..1). */
export function mixPoses(ps: readonly [TetoPose, number][]): TetoPose {
  return mixFigurePoses(ps, REST, (p) => ({ blush: +(p.blush ?? 0) }));
}
