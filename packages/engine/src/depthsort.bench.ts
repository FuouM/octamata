// Benchmark of the depth order (depthsort.ts): about 1100 cloth cells of a turning skirt ring and 14 limb pieces of
// two legs that move through it, ordered with `depthOrder` each frame (no drawing). Engine modules load with import()
// in setup (bun test imports this file).
import { defineBench } from './bench/kit';
import type { EffectBench } from './bench/types';

export const bench: EffectBench[] = [
  defineBench({
    id: 'depthsort.order',
    kind: 'helper',
    async setup() {
      const ds = await import('./depthsort');
      return { ds, t: 0, breaks: 0 };
    },
    run(_, s) {
      s.t += 1 / 60;
      type V3 = [number, number, number];
      const K = 48, J = 24, yaw = 0.8 * Math.sin(s.t * 0.7), cy = Math.cos(yaw), sy = Math.sin(yaw);
      const view = (p: V3): V3 => [p[0] * cy + p[2] * sy, p[1], -p[0] * sy + p[2] * cy];
      const cells = [];
      for (let j = 0; j < J; j++) {
        for (let k = 0; k < K; k++) {
          const ph = ((k + 0.5) / K) * 2 * Math.PI - Math.PI, r = 46 + 38 * (j / J);
          const m = view([r * Math.sin(ph), j * 4.5, 0.8 * r * Math.cos(ph)]);
          cells.push({ m, z: m[2], size: 4 });
        }
      }
      const d = 0.5 - 0.5 * Math.cos(s.t * 2.4), pieces = [];
      for (const k of [-1, 1]) {
        for (let i = 0; i < 7; i++) {
          const a = view([k * 26, 20 + i * 30, 90 * d * (i / 7)]), b = view([k * 26, 50 + i * 30, 90 * d * ((i + 1) / 7)]);
          pieces.push({ a, b, ra: 25 - i * 1.5, rb: 23.5 - i * 1.5 });
        }
      }
      s.breaks += s.ds.depthOrder(pieces, cells).breaks;
    },
  }),
];
