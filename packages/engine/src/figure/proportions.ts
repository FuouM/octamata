// The proportions of a figure body (`figure/body.ts`): every number of the skeleton, the limbs, the feet and the draw
// layers. A body of another size or shape (taller, wider, another head) is the same code with other numbers.
//
// Units: figure units. The figure stands with its feet at y = 0, y goes down (a head is at about y = -900 on a body
// 1000 units tall), +z goes toward the camera, the figure's right side is at -x in the front view. A point with an x
// that a side mirrors is given for the figure's left side (+x): the right side takes -x. Angles are in rad.
import type { Ring, V3 } from '../puppet';

export interface Proportions {
  /** The pivots of the spine bones: their heights (y) in the rest pose, on the axis (x = z = 0). The pelvis carries
   *  the hips and the legs, the spine bends at the waist, the chest carries the arms, the neck and the head turn the
   *  head between them. */
  joints: { pelvis: number; spine: number; chest: number; neck: number; head: number };
  /** The middle of the head (y in head space): the springs follow it, a head card in front of it by `layers.card`
   *  draws over the head, and the probe names it `head`. */
  headMid: number;
  /** The neck point of the probe (y in neck space). */
  neckMark: number;
  /** How the turns of a pose spread over the bones. `pelvisPitch` and `spinePitch`: the parts of the bow (`pitch`)
   *  at the pelvis and at the waist. `neck` and `head`: the parts of the head turn, nod and tilt at the neck and at
   *  the head. `headX`: the side turns (yaw units) of `headX` 1. */
  spread: { pelvisPitch: number; spinePitch: number; neck: number; head: number; headX: number };
  /** The chest at `breath` 1: it comes up by `lift`, and grows by the parts `width` (x) and `depth` (z). */
  breath: { lift: number; width: number; depth: number };
  arm: {
    /** The upper arm (shoulder to elbow) and the forearm (elbow to wrist). */
    upper: number;
    fore: number;
    /** The shoulder joint in chest space (x, y; left side). */
    shoulder: [number, number];
    /** How far a full shrug moves the shoulder in (x) and up (y). */
    shrug: [number, number];
    /** The A pose: the angle of the upper arm from hanging (+ out). The forearm hangs `elbow` less than that. A
     *  bent elbow swings the forearm forward by `flexFwd` of the bend. */
    rest: number;
    elbow: number;
    flexFwd: number;
    /** The clavicle: past `from` (the angle of the upper arm from hanging), the shoulder comes up by `lift` units a
     *  rad. */
    clavicle: { from: number; lift: number };
    /** The pole of an arm IK in chest space (left side): the elbow goes toward it. `poleLen`: its distance from the
     *  shoulder. `soft`: the part of the reach over which an arm out of reach eases to full stretch. */
    pole: V3;
    poleLen: number;
    soft: number;
    /** The IK targets of the hands on the head (`FigurePose.handsTo`) in head space (left side), with a pole of their
     *  own when the default pole does not fit. */
    to: { ears: { at: V3; pole?: V3 }; face: { at: V3; pole?: V3 } };
  };
  leg: {
    /** The thigh (hip to knee) and the shin (knee to the ankle point). */
    thigh: number;
    shin: number;
    /** The hip joint in pelvis space (x, y; left side). */
    hip: [number, number];
    /** The x of the ankle point of a foot at rest (left side). */
    foot: number;
    /** The knee turn of a pose without one (`kneeR`/`kneeL`; left side, the right one is its mirror). The knee
     *  hinge turns out by atan2(out + turn * swing, depth): `kneeOut` is [out, swing, depth]. */
    knee: number;
    kneeOut: [number, number, number];
    /** The part of the reach over which a leg out of reach eases to full stretch. */
    soft: number;
    /** A planted foot holds the pelvis down to `reach` of the leg's length. Its hold fades out as the foot lifts by
     *  `fade` units. */
    plant: { reach: number; fade: number };
  };
  foot: {
    /** The height of the ankle point (the top of the boot shaft, the end of the shin) over the floor when the foot
     *  stands flat. */
    ankle: number;
    /** The ankle joint in boot space (the frame of `Body.bootFrame`): the foot turns about the x axis through it. */
    pivot: V3;
    /** The ankle point to the bottom of the sole along the shaft. */
    boot: number;
    /** The sole: its heel and toe (boot space z) and its half width at the tread (boot space x). */
    sole: { heel: number; toe: number; half: number };
    /** The ankle range: the most it flexes the toes up (`dorsi`) and down (`plantar`), the point of a free foot past
     *  the pose's pitch (`relax`), and the most it rolls the sole to the side (`roll`). */
    dorsi: number;
    plantar: number;
    relax: number;
    roll: number;
    /** A foot stands on the floor while its ankle is near its standing height: the hold fades out over `stand` units
     *  up. A foot `kneel[0]` units under its standing height starts to lie on its instep, fully `kneel[1]` units
     *  further down. A boot slides down its shin at most `slide` units to stand on the floor. */
    stand: number;
    kneel: [number, number];
    slide: number;
    /** The ankle to the ball of the foot: the heel of a gait rises by this times the sine of the toe pitch. */
    length: number;
  };
  /** The draw layers of the arms: an arm `side` units in front of (behind) the chest draws over (under) the trunk,
   *  a hand `over` units above its shoulder and no more than `overBack` behind the chest draws over the head. A head
   *  card `card` units nearer the camera than the head middle draws over the head. */
  layers: { side: number; over: number; overBack: number; card: number };
  /** The trunk as one surface (optional): the rings of a lathe from the neck to the hips (`rings`, y in rest space),
   *  skinned to the chest above `blend[0]` and to the pelvis below `blend[1]`, the rings between blended
   *  (`Body.trunkOf`). A top (`figure/top`) is a shell over it. */
  trunk?: { rings: readonly Ring[]; blend: readonly [number, number] };
}
