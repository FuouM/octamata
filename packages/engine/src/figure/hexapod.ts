// Spider legs for a figure (after Factorio's spidertron): six jointed 3D legs on a ring at the hips that run in an
// alternating tripod gait, and fold up under the ring. Geometry only: the caller draws the legs and the ring, in its
// own style, from the points this gives (a draw hook of the body: `BodyOpts` under / hips).
import { lerp } from '../util';

/** A point transform: rest model space of the figure's pelvis to the picture (the `X` of a body draw hook). */
export interface PointXf {
  apply: (p: readonly [number, number, number]) => [number, number, number];
}

/**
 * The spider legs of a figure (units, rest model space of its pelvis, y down). `ring`: the ring at the hips (height,
 * half width, half depth). Leg row k (front, middle, back on each side) leaves the front at `angles[k]` (rad) and
 * plants `reach[k]` out (`depth` of it forward). A foot steps `stride` forward and back and lifts `lift` in its
 * swing; the knee stands at height `kneeY` (it rises `kneeLift` more as the foot lifts), `kneeAt` of the way from the
 * socket to the foot; the ankle `ankleAt` of the way, `ankleUp` over the foot. The rows of a tripod land `rowLag` rad
 * apart. Folded, each foot comes in to `fold.reach` out and `fold.depth` forward, `fold.under` below the ring, its
 * knee `fold.knee` above the ring and `fold.kneeOut` out.
 */
export interface Hexapod {
  ring: { y: number; a: number; b: number };
  angles: readonly [number, number, number];
  reach: readonly [number, number, number];
  depth: number;
  stride: number;
  lift: number;
  kneeY: number;
  kneeLift: number;
  kneeAt: number;
  ankleAt: number;
  ankleUp: number;
  rowLag: number;
  fold: { reach: number; depth: number; under: number; knee: number; kneeOut: number };
}

/** The phase (rad) of a tripod gait at u that lands one tripod each `period` s from t0 (tripod 0 on the even
 *  periods, tripod 1 on the odd ones). */
export const tripodPhase = (u: number, t0: number, period: number) => ((u - t0) / period) * Math.PI + Math.PI / 2;

/** One spider leg: socket, knee, ankle and foot (picture), whether it is in front of the ring's centre, and its depth
 *  (for the draw order). */
export interface HexapodLeg {
  pts: [number, number, number][];
  front: boolean;
  z: number;
}

/**
 * The six legs of spider `H` at tripod phase `ph` (`tripodPhase`), folded by `fold` (0 out and running, 1 folded up
 * under the ring), through transform `X`: the legs back to front, and the depth of the ring's centre (`zc`).
 *
 * Use for a new figure: fit the ring to its hips and the reach and knee height to its size, then in a draw hook
 * behind the figure (`under`) draw the ring half and the legs with `front` false, and in a hook in front (`hips`)
 * those with `front` true. Drive `ph` with `tripodPhase` on the beat, and `fold` to hand over to its own legs.
 */
export function hexapodLegs(H: Hexapod, ph: number, fold: number, X: PointXf): { legs: HexapodLeg[]; zc: number } {
  const R0 = H.ring, F = H.fold;
  const legs: HexapodLeg[] = [];
  const zc = X.apply([0, R0.y, 0])[2];
  for (const side of [-1, 1] as const) {
    for (let row = 0; row < 3; row++) {
      const tripod = ((side < 0 ? 0 : 1) + row) % 2;
      // a tripod lands on every period (the two tripods take turns); the rows of a tripod land a hair apart
      const p = ph + tripod * Math.PI + (row - 1) * H.rowLag;
      const swing = Math.sin(p), lift = Math.max(0, Math.cos(p));
      // the angle of the leg from the front, and its way out over the floor
      const phi = H.angles[row]!, dx = side * Math.sin(phi), dz = Math.cos(phi);
      const R = H.reach[row]!;
      const sock: [number, number, number] = [dx * R0.a, R0.y, dz * R0.b];
      const foot0: [number, number, number] = [dx * R, -lift * H.lift, dz * R * H.depth + swing * H.stride];
      const foot: [number, number, number] = [lerp(foot0[0], dx * F.reach, fold), lerp(foot0[1], R0.y + F.under, fold), lerp(foot0[2], dz * F.depth, fold)];
      const knee: [number, number, number] = [lerp(sock[0], foot[0], H.kneeAt) + dx * F.kneeOut * fold, lerp(H.kneeY - lift * H.kneeLift, R0.y - F.knee, fold), lerp(sock[2], foot[2], H.kneeAt)];
      const ankle: [number, number, number] = [lerp(sock[0], foot[0], H.ankleAt), foot[1] - H.ankleUp, lerp(sock[2], foot[2], H.ankleAt)];
      const pts = [sock, knee, ankle, foot].map((q) => X.apply(q));
      legs.push({ pts, front: pts[0]![2] > zc, z: (pts[1]![2] + pts[2]![2]) * 0.5 });
    }
  }
  return { legs: legs.sort((a, b) => a.z - b.z), zc };
}
