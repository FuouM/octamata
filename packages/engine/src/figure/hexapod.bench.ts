// Benchmark of the spider legs (figure/hexapod.ts): 24 figures a frame with six legs each on a tripod gait, half of
// them folding, through a point transform. CPU only. Engine modules load with import() in setup (bun test imports
// this file).
import { defineBench } from '../bench/kit';
import type { EffectBench } from '../bench/types';
import type { Hexapod, PointXf } from './hexapod';

/** A plain spider for a body about 1000 units tall (the benchmark only: no character's data). */
const H: Hexapod = {
  ring: { y: -480, a: 120, b: 80 },
  angles: [0.6, 1.5, 2.4],
  reach: [300, 330, 300],
  depth: 0.4,
  stride: 90,
  lift: 60,
  kneeY: -620,
  kneeLift: 40,
  kneeAt: 0.4,
  ankleAt: 0.85,
  ankleUp: 40,
  rowLag: 0.15,
  fold: { reach: 90, depth: 0.2, under: 60, knee: 80, kneeOut: 130 },
};

export const bench: EffectBench[] = [
  defineBench({
    id: 'figure.hexapod',
    kind: 'helper',
    async setup() {
      const hx = await import('./hexapod');
      const X: PointXf = { apply: (p) => [960 + 0.4 * p[0], 900 + 0.4 * p[1], p[2]] };
      return { hx, X, t: 0, sink: 0 };
    },
    run(_ctx, s) {
      s.t += 1 / 60;
      for (let i = 0; i < 24; i++) {
        const { legs, zc } = s.hx.hexapodLegs(H, s.hx.tripodPhase(s.t + i * 0.05, 0, 0.353), i % 2 ? 0.5 + 0.5 * Math.sin(s.t) : 0, s.X);
        s.sink += zc + legs[i % 6]!.pts[3]![1];
      }
    },
  }),
];
