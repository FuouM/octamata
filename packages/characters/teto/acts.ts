// Teto's acting poses (`character.ts`): pure functions of time that return a `TetoPose`. `act` gives the looping
// acting poses (kick, slam, cover ears, ...) that a host plays. Her walk, run and sprint are
// the gaits of `@pve/engine/figure/gait` on her proportions (`TETO_PROPORTIONS`).
//
// A foot target of a pose is the top of the boot shaft; the boot hangs down the shin from it, and its ankle joint (the
// anchor of a planted sole) moves across the floor when the shin turns. So the acts plant their standing feet by the
// ankle joint (`Body.plant`): the walk at its planted point in each step (`gaitPlant`), the other acts where the foot
// stands at rest.
import { gait, gaitPlant, RUN, SPRINT, WALK } from '@pve/engine/figure/gait';
import { handPose, keyed } from '@pve/engine/puppet';
import { TETO_PROPORTIONS, type TetoCharacter, type TetoPose } from './character';

/** A sprinter's hands: loose, the fingers half curled (not a fist, not a blade). */
const SPRINT_HAND = handPose('flat', 'fist', 0.4);

// ---------- acting ----------

export type Act = 'idle' | 'walk' | 'run' | 'sprint' | 'kick' | 'crouch' | 'slam' | 'coverEars' | 'resist' | 'weep' | 'victory';
export const ACTS: readonly Act[] = ['walk', 'run', 'sprint', 'kick', 'crouch', 'slam', 'coverEars', 'resist', 'weep', 'victory'];

/** Rest defaults for pop-free keyframe blending in `act()`. */
const REST_ACT: Partial<TetoPose> = {
  pitch: 0, twist: 0, body: 0, squash: 1, hip: [0, 0, 0], hipTilt: 0, head: 0, headPitch: 0,
  armR: 0, elbowR: 0, armL: 0, elbowL: 0, armFwdR: 0, armFwdL: 0, wristR: 0, wristL: 0, shrug: 0,
  footR: [0, 0, 0], footL: [0, 0, 0], kneeR: -0.25, kneeL: 0.25, footPitchR: 0, footPitchL: 0, drillMood: 0,
};

/** The turn each act reads best at (the side of a kick, three-quarter for the rest). */
const ACT_TURN: Record<Act, number> = { idle: 0.3, walk: 0.7, run: 0.85, sprint: 0.85, kick: 0.85, crouch: 0.35, slam: 0.55, coverEars: 0.2, resist: 0.55, weep: 0.45, victory: 0.3 };

/**
 * An acting pose of character `ch` at time t (s): the motion loops (a run cycle of two steps per 0.71 s, a walk per
 * 1.06 s: ~113 steps a minute, a kick, a slam per 1.41 s). `yaw` is her turn (default: the turn the act reads best
 * at). Pure function of t, so the springs of a draw can replay it.
 */
export function act(ch: TetoCharacter, name: Act, t: number, yaw?: number): TetoPose {
  const B = ch.body, turn = yaw ?? ACT_TURN[name];
  const P1 = 1.4118, u = (((t / P1) % 1) + 1) % 1, step = t / (P1 / 2);
  const blink = t % 3.1 < 0.1;
  const base: TetoPose = { yaw: turn, breath: 0.5 + 0.5 * Math.sin(t * 2.2), eyes: blink ? 'closed' : 'open' };
  switch (name) {
    case 'idle': {
      const sw = Math.sin(t * 1.6);
      return {
        ...base, hip: [-18 + 6 * sw, 6 + 2 * Math.abs(sw)], hipTilt: 0.05 + 0.02 * sw, body: -0.07 - 0.025 * sw,
        head: 0.08 - 0.03 * sw, footR: [-14, 0], footL: [34, 0],
        armR: -0.36, elbowR: -0.16 - 0.06 * sw, wristR: -0.12 * sw, armL: 0.2, elbowL: -1.8, wristL: 0.25,
      };
    }
    case 'walk': {
      const at = (v: number): TetoPose => ({ ...base, ...gait(TETO_PROPORTIONS, v, WALK), mouth: 'flat', look: [0.45, 0] });
      const v = t / 1.0588;
      return B.plant(at(v), { R: gaitPlant(B, WALK, at, v, 0, 'R'), L: gaitPlant(B, WALK, at, v, 0.5, 'L') });
    }
    case 'run':
      return { ...base, ...gait(TETO_PROPORTIONS, step, RUN), handR: 'fist', handL: 'fist', mouth: 'open', vocal: 0.35, look: [0.6, 0], drillMood: 0.3 };
    case 'sprint':
      return { ...base, ...gait(TETO_PROPORTIONS, step, SPRINT), handR: SPRINT_HAND, handL: SPRINT_HAND, mouth: 'shout', vocal: 0.5, look: [0.7, 0.1], drillMood: 0.5 };
    case 'kick': {
      // the standing foot holds its ankle joint where it stands at rest, the kicking foot until it lifts
      const at = (v: number): TetoPose => ({
        ...base, eyes: 'wide', mouth: 'shout', drillMood: 0.35,
        ...keyed(v, [
          { at: 0, pose: { yaw: turn, hip: [10, 22, 0], footR: [0, 0, 0], footL: [12, 0, 0], armR: 0.35, armL: 0.45, pitch: 0.08, squash: 0.96 } },
          // coiled chamber anticipation
          { at: 0.28, pose: { yaw: turn, hip: [20, 48, -14], footR: [0, -230, 105], footL: [14, 0, 0], kneeR: -0.25, footPitchR: 0.45, armR: 0.95, armL: 1.05, elbowR: 0.7, elbowL: 0.6, pitch: 0.16, twist: -0.18, squash: 0.91, shrug: 0.35 }, ease: 'in' },
          // explosive high kick snap
          { at: 0.40, pose: { yaw: turn, hip: [22, 4, -36], footR: [10, -355, 345], footL: [14, 0, 0], footPitchR: 0.55, armR: 0.55, armL: 1.5, elbowR: 0.2, elbowL: 0.15, pitch: -0.32, twist: 0.24, squash: 1.07, handR: 'fist', handL: 'spread', drillMood: 0.65 }, ease: 'snap' },
          // brief hang at peak extension
          { at: 0.60, pose: { yaw: turn, hip: [22, 10, -32], footR: [10, -340, 330], footL: [14, 0, 0], footPitchR: 0.48, armR: 0.6, armL: 1.4, elbowL: 0.2, pitch: -0.26, twist: 0.18, squash: 1.01, handR: 'fist', handL: 'spread', drillMood: 0.45 }, ease: 'out' },
          // recoil & grounded settle
          { at: 1, pose: { yaw: turn, hip: [10, 22, 0], footR: [0, 0, 0], footL: [12, 0, 0], armR: 0.35, armL: 0.45, pitch: 0.08, squash: 0.96 }, ease: 'inOut' },
        ], REST_ACT),
      });
      return B.plant(at(u), B.pivots(at(0)));
    }
    case 'crouch': {
      const br = Math.sin(t * 3.2);
      return {
        ...base, eyes: 'half', look: [0, -0.82], mouth: 'flat', mouthForm: -0.5, browTilt: 0.4,
        hip: [0, 204 + 7 * br, -62], footR: [-38, 0, 32], footL: [42, 0, 32], kneeR: -0.75, kneeL: 0.75,
        pitch: 0.54 + 0.02 * br, headPitch: -0.48, shrug: 0.3,
        // the hands on the knees, within the arms' reach over the whole breath (pve rig check: no 'reach' fault)
        reachR: [-80, -320, 136], reachL: [86, -320, 136], touchR: 1, touchL: 1, handR: 'fist', handL: 'spread', wristL: -0.65,
      };
    }
    case 'slam': {
      // both feet hold their ankle joints where they stand at rest. The squash scales the hip height too, so the impact
      // squashes less and sits back: the shins stay steep enough that the boots stand on the floor
      const at = (v: number): TetoPose => ({
        ...base, browTilt: 1, handR: 'fist', handL: 'fist',
        ...keyed(v, [
          { at: 0, pose: { yaw: turn, hip: [0, 24, 0], pitch: 0.08, reachR: [-60, -560, 140], reachL: [60, -560, 140], eyes: 'half', mouth: 'flat', squash: 0.97 } },
          // overhead wind-up stretch
          // the hands straight up at the arms' full reach: a target past it would leave the end short of it
          { at: 0.34, pose: { yaw: turn, hip: [0, -18, -10], pitch: -0.34, headPitch: -0.22, reachR: [-43, -915, -57], reachL: [43, -915, -57], squash: 1.09, shrug: 0.65, eyes: 'wide', mouth: 'open', drillMood: 0.4 }, ease: 'inOut' },
          // explosive snap impact (the fists where the shoulders put them: in reach)
          { at: 0.45, pose: { yaw: turn, hip: [0, 60, -26], pitch: 0.6, headPitch: 0.18, reachR: [-22, -463, 216], reachL: [22, -463, 216], squash: 0.92, shrug: 0.4, eyes: 'wince', mouth: 'shout', kneeR: -0.68, kneeL: 0.68, drillMood: 0.75 }, ease: 'snap' },
          // damped rebound settle
          { at: 0.62, pose: { yaw: turn, hip: [0, 48, -18], pitch: 0.48, headPitch: 0.1, reachR: [-22, -489, 212], reachL: [22, -489, 212], squash: 0.97, eyes: 'wince', mouth: 'shout', kneeR: -0.6, kneeL: 0.6, drillMood: 0.3 }, ease: 'back' },
          { at: 1, pose: { yaw: turn, hip: [0, 24, 0], pitch: 0.08, reachR: [-60, -560, 140], reachL: [60, -560, 140], eyes: 'half', mouth: 'flat', squash: 0.97 }, ease: 'inOut' },
        ], REST_ACT),
      });
      return B.plant(at(u), B.pivots(at(0)));
    }
    case 'coverEars': {
      const tr = Math.sin(t * 41) * 0.5 + Math.sin(t * 29) * 0.5;
      return {
        ...base, handsTo: 'ears', handR: 'spread', handL: 'spread', shrug: 0.85,
        hip: [3.5 * tr, 48], footR: [24, 0], footL: [-24, 0], kneeR: 0.92, kneeL: -0.92,
        pitch: 0.14, headPitch: 0.2, head: 0.13 + 0.025 * tr, squash: 0.95, eyes: 'wince', mouth: 'frown', browTilt: -0.85,
        drillMood: -0.45, drillR: { sway: 0.07 * tr }, drillL: { sway: -0.07 * tr }, sweat: 0.85,
      };
    }
    case 'resist': {
      // the front foot holds its ankle joint through the tremor (the back foot stands on its toes, its sole off the
      // floor)
      const at = (tr: number): TetoPose => ({
        ...base, yaw: turn + 0.2, hip: [0, 76 + 5 * tr, 0], pitch: 0.4, headPitch: -0.28, shrug: 0.45,
        footR: [-12, 0, -195], footL: [22, 0, 165], kneeL: 0.32, footYawR: -0.3, footPitchR: 0.28,
        reachR: [-33, -754 + 6 * tr, 274], reachL: [45, -744 - 6 * tr, 278],
        handR: 'spread', handL: 'spread', wristR: -1.05, wristL: -1.05,
        eyes: 'wince', mouth: 'shout', browTilt: 1, drillMood: 0.55,
      });
      return B.plant(at(Math.sin(t * 37)), { L: B.pivots(at(0)).L });
    }
    case 'weep': {
      const sob = Math.pow(0.5 + 0.5 * Math.sin(t * 8.5), 2);
      return {
        ...base, eyes: 'dream', tears: t * 0.9, mouth: 'frown', handsTo: 'face', shrug: 0.65 + 0.2 * sob, drillMood: -0.95,
        // a kneel: the shins low behind her, the ankles near the floor, the feet on their insteps
        hip: [0, 306 + 9 * sob, -62], footR: [-60, 150, -230], footL: [60, 150, -230], kneeR: -0.2, kneeL: 0.2,
        pitch: 0.42 + 0.05 * sob, headPitch: 0.36 + 0.06 * sob, head: 0.09 * Math.sin(t * 2.4), breath: sob,
      };
    }
    case 'victory':
      return {
        ...base, eyes: 'happy', mouth: 'open', vocal: 0.75, blush: true,
        ...keyed(u, [
          // coiled jump anticipation dip
          { at: 0, pose: { yaw: turn, hip: [0, 34, 0], hipTilt: 0.04, body: -0.05, head: 0.06, squash: 0.88, footR: [-14, 0, 0], footL: [36, 0, 0], kneeR: -0.45, kneeL: 0.45, armR: 0.8, elbowR: 1.1, armL: 0.2, elbowL: -1.8, handR: 'peace', drillMood: 0.2 } },
          // explosive launch to apex with peace sign & pointed toes
          { at: 0.35, pose: { yaw: turn, hip: [0, -118, 0], hipTilt: 0.1, body: -0.12, head: 0.14, squash: 1.08, shrug: 0.35, footR: [-24, -205, 45], footL: [48, -90, 20], kneeL: 1, footPitchR: 0.5, footPitchL: 0.35, armR: 2.55, elbowR: 0.15, wristR: -0.12, handR: 'peace', armL: 0.22, elbowL: -1.8, drillMood: 0.85 }, ease: 'snap' },
          // playful hang at peak
          { at: 0.62, pose: { yaw: turn, hip: [0, -108, 0], hipTilt: 0.08, body: -0.1, head: 0.12, squash: 1.02, shrug: 0.25, footR: [-20, -195, 40], footL: [46, -82, 20], kneeL: 1, footPitchR: 0.45, footPitchL: 0.3, armR: 2.48, elbowR: 0.22, handR: 'peace', armL: 0.2, elbowL: -1.8, drillMood: 0.75 }, ease: 'out' },
          // landing cushion
          { at: 1, pose: { yaw: turn, hip: [0, 34, 0], hipTilt: 0.04, body: -0.05, head: 0.06, squash: 0.88, footR: [-14, 0, 0], footL: [36, 0, 0], kneeR: -0.45, kneeL: 0.45, armR: 0.8, elbowR: 1.1, armL: 0.2, elbowL: -1.8, handR: 'peace', drillMood: 0.2 }, ease: 'in' },
        ], REST_ACT),
      };
  }
}
