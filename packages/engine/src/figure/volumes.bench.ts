// Benchmark of the body volumes (figure/volumes.ts): the distance queries of two hand solves. 30 spheres of a hand
// against a body of a lathe trunk, a lathe skirt on some angles, a polar hull head and four leg capsules, then the
// deepest sphere of the same hand, 16 times a frame. CPU only. Engine modules load with import() in setup (bun test
// imports this file).
import { defineBench } from '../bench/kit';
import type { EffectBench } from '../bench/types';
import type { V3 } from '../puppet';

export const bench: EffectBench[] = [
  defineBench({
    id: 'figure.volumes',
    kind: 'helper',
    async setup() {
      const [pp, v] = await Promise.all([import('../puppet'), import('./volumes')]);
      const X = pp.Xf.I;
      const trunk = new pp.Lathe([{ y: -760, a: 30, b: 25 }, { y: -730, a: 66, b: 44 }, { y: -610, a: 46, b: 31 }, { y: -500, a: 80, b: 54 }]);
      const skirt = new pp.Lathe([{ y: -536, a: 65, b: 43 }, { y: -474, a: 98, b: 69 }, { y: -426, a: 122, b: 88 }]);
      // a head: points on an ellipsoid
      const pts: number[] = [];
      for (let i = 0; i < 24; i++) for (let j = 0; j < 12; j++) {
        const a = (i / 24) * Math.PI * 2, b = (j / 11) * Math.PI;
        pts.push(60 * Math.sin(b) * Math.sin(a), -880 - 95 * Math.cos(b), 58 * Math.sin(b) * Math.cos(a));
      }
      const vols = [
        v.latheVol('trunk', v.TRUNK, trunk, X, 0.5),
        v.latheVol('skirt', v.DRAPE, skirt, X, 5, [-2.9, -0.4]),
        v.polarVol('head', v.HEAD, v.polarHull(pts, 0), X, 0.5),
        v.capVol('thighR', v.LEGS, [-34, -470, 0], [-40, -300, 20], 24.5, 18.5),
        v.capVol('shinR', v.LEGS, [-40, -300, 20], [-44, -180, 0], 18.5, 12.8),
        v.capVol('thighL', v.LEGS, [34, -470, 0], [40, -300, 20], 24.5, 18.5),
        v.capVol('shinL', v.LEGS, [40, -300, 20], [44, -180, 0], 18.5, 12.8),
      ];
      const w = new Float64Array(30 * 4);
      const hit = { d: 0, n: [0, 0, 0] as [number, number, number], vol: -1 }, out = { d: 0, n: [0, 0, 0] as [number, number, number], vol: -1 };
      return { v, vols, w, hit, out, push: [0, 0, 0] as V3, t: 0, sink: 0 };
    },
    run(_ctx, s) {
      s.t += 1 / 60;
      for (let k = 0; k < 16; k++) {
        const cx = 70 * Math.sin(s.t + k), cy = -600 + 200 * Math.sin(0.7 * s.t + k), cz = 40 * Math.cos(s.t + k);
        for (let i = 0; i < 30; i++) {
          s.w[i * 4] = cx + (i % 5) * 4; s.w[i * 4 + 1] = cy + Math.floor(i / 5) * 4; s.w[i * 4 + 2] = cz; s.w[i * 4 + 3] = 4;
          s.sink += s.v.bodyDist(s.vols, s.v.ALL, s.w[i * 4]!, s.w[i * 4 + 1]!, s.w[i * 4 + 2]!, s.hit);
        }
        s.push[0] = 0; s.push[1] = 0; s.push[2] = 0;
        s.sink += s.v.deepest(s.vols, s.v.ALL, s.w, 0, 30, 1.5, s.hit, s.out, s.push);
      }
    },
  }),
];
