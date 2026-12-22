// Benchmark of the 2.5D puppet (puppet.ts): one figure a frame, the way a scene draws a rigged character. Solve a bone
// tree, replay the springs of its motion, solve four limbs by IK, project lathe bodies (silhouettes and surface
// patches in three-quarter view), draw it all into a Layer2D, upload and sample it. Engine modules load with import()
// in setup (bun test imports this file).
import { defineBench } from './bench/kit';
import type { EffectBench } from './bench/types';

export const bench: EffectBench[] = [
  defineBench({
    id: 'puppet.figure',
    kind: 'helper',
    async setup() {
      const [{ Layer2D, makeRT }, pp] = await Promise.all([import('./gl'), import('./puppet')]);
      const skel = new pp.Skeleton([
        { name: 'root', at: [0, 0, 0] },
        { name: 'hip', parent: 'root', at: [0, -500, 0] },
        { name: 'chest', parent: 'hip', at: [0, -700, 0] },
        { name: 'head', parent: 'chest', at: [0, -800, 0] },
      ]);
      const ring = (y: number, a: number, b: number) => ({ y, a, b });
      const bodies = {
        head: new pp.Lathe([ring(-980, 10, 10), ring(-940, 60, 64), ring(-860, 58, 60), ring(-806, 4, 6)]),
        torso: new pp.Lathe([ring(-768, 15, 15), ring(-736, 73, 38), ring(-606, 55, 33), ring(-500, 84, 54)]),
        skirt: new pp.Lathe([ring(-528, 82, 56), ring(-426, 126, 94)]),
      };
      return { layer: new Layer2D(), rt: makeRT(), skel, bodies, pp, t: 0 };
    },
    run({ engine, renderer }, s) {
      const { pp, skel, bodies } = s;
      s.t += 1 / 60;
      const pose = (t: number) => {
        const u = ((t * 0.7) % 1 + 1) % 1;
        const k = pp.keyed(u, [
          { at: 0, pose: { yaw: 0.4, sq: 1.0, hipY: 0, pitch: 0 } },
          { at: 0.35, pose: { yaw: 0.85, sq: 1.08, hipY: -18, pitch: -0.18 }, ease: 'snap' },
          { at: 0.55, pose: { yaw: 0.65, sq: 0.88, hipY: 26, pitch: 0.24 }, ease: 'back' },
          { at: 1, pose: { yaw: 0.4, sq: 1.0, hipY: 0, pitch: 0 }, ease: 'inOut' },
        ], { yaw: 0.4, sq: 1, hipY: 0, pitch: 0 });
        return {
          root: { rot: [k.yaw, 0, 0] as [number, number, number], scale: pp.squash(k.sq) },
          hip: { move: [35 * Math.sin(t * 3), k.hipY, 0] as [number, number, number] },
          chest: { rot: [0, k.pitch, 0.1 * Math.sin(t * 3)] as [number, number, number] },
          head: { rot: [0.3 * Math.sin(t * 1.3), -k.pitch * 0.5, 0.1] as [number, number, number] },
        };
      };
      const b = skel.solve(pose(s.t));
      const lag = pp.springs((u) => {
        const h = skel.solve(pose(u)).head!.apply([0, -880, 0]);
        return [h[0], h[1], h[0], h[1]];
      }, s.t, [{ hz: 2.3, zeta: 0.3 }, { hz: 2.3, zeta: 0.3 }, { hz: 4.5, zeta: 0.2 }, { hz: 4.5, zeta: 0.2 }]);
      const L = s.layer, c = L.ctx;
      L.clear();
      c.save();
      c.translate(960, 1040);
      c.scale(0.9, 0.9);
      c.lineJoin = 'round';
      const fill = (ps: (readonly number[])[][], col: string) => {
        c.beginPath();
        for (const p of ps) pp.trace(c, p);
        c.fillStyle = col;
        c.fill();
        c.stroke();
      };
      c.lineWidth = 2.5;
      c.strokeStyle = '#0b0c0d';
      for (const s2 of [-1, 1]) {
        const leg = pp.ik2({ root: b.hip!.apply([s2 * 34, -500, 0]), target: b.root!.apply([s2 * 48, -182, 40]), l1: 207, l2: 126, pole: b.root!.apply([s2 * 60, -330, 260]) });
        c.beginPath();
        pp.capsule(c, b.hip!.apply([s2 * 34, -500, 0]), leg.mid, 27, 20);
        pp.capsule(c, leg.mid, leg.end, 20, 14);
        c.fillStyle = '#f2efe9';
        c.fill();
        c.stroke();
      }
      const ringUV = (y0: number, y1: number): [number, number][] => [[-Math.PI, y0], [Math.PI, y0], [Math.PI, y1], [-Math.PI, y1]];
      fill(bodies.skirt.patch(b.hip!, [[-Math.PI, -528], [0, -528], [0, -426], [-Math.PI, -426]]), '#0b0c0d');
      fill(bodies.skirt.patch(b.hip!, [[0, -528], [Math.PI, -528], [Math.PI, -426], [0, -426]]), '#f2efe9');
      fill(bodies.torso.patch(b.chest!, ringUV(-768, -500)), '#0b0c0d');
      fill(bodies.torso.patch(b.chest!, [[-Math.PI, -768], [0.2, -768], [0.2, -500], [-Math.PI, -500]]), '#f2efe9');
      for (const s2 of [-1, 1]) {
        const arm = pp.ik2({ root: b.chest!.apply([s2 * 63, -734, 0]), target: b.head!.apply([s2 * 66, -866, 4]), l1: 132, l2: 114, pole: b.chest!.apply([s2 * 200, -600, -80]) });
        c.beginPath();
        pp.capsule(c, b.chest!.apply([s2 * 63, -734, 0]), arm.mid, 16, 14.5);
        pp.capsule(c, arm.mid, arm.end, 14.5, 20);
        c.fillStyle = s2 < 0 ? '#f2efe9' : '#0b0c0d';
        c.fill();
        c.stroke();
        const hf = pp.limbFrame(arm.mid, arm.end, b.chest!.dir([0, 0, 1]));
        const sh = pp.solveHand(hf, s2 as -1 | 1, pp.handPose('open', 'peace', 0.5 + 0.5 * Math.sin(s.t * 3)), 1.1);
        c.beginPath();
        for (const fg of sh.fingers) {
          pp.capsule(c, fg.pts[0], fg.pts[1], fg.r[0], fg.r[1]);
          pp.capsule(c, fg.pts[1], fg.pts[2], fg.r[1], fg.r[2]);
        }
        c.fillStyle = '#f2efe9';
        c.fill();
        c.stroke();
      }
      fill(bodies.head.patch(b.head!, ringUV(-980, -806)), '#e6192e');
      fill(bodies.head.patch(b.head!, [[-1.45, -935], [1.45, -935], [1.45, -806], [-1.45, -806]]), '#f2efe9');
      for (const s2 of [-1, 1]) {
        const f = bodies.head.frame(b.head!, s2 * 26, -860);
        if (f.facing > 0) {
          c.save();
          c.transform(...f.m);
          c.fillStyle = '#e6192e';
          c.fillRect(s2 * 26 - 9, -870, 18, 20);
          c.restore();
        }
        const d = b.head!.apply([s2 * 82, -937, -58]);
        c.save();
        c.translate(d[0], d[1]);
        c.rotate(-0.015 * (lag[0]! - b.head!.apply([0, -880, 0])[0]));
        c.fillStyle = '#e6192e';
        c.fillRect(-30, 0, 60, 140);
        c.restore();
      }
      c.restore();
      engine.comp.draw(renderer, L.upload(), s.rt);
    },
    dispose(_, s) {
      s.layer.texture.dispose();
      s.rt.dispose();
    },
  }),
];
