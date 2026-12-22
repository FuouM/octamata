// Benchmark of the gaits (figure/gait.ts): 24 figures a frame on a gait between a run and a sprint, each at its own
// phase (the hip table of each mixed gait is built once and kept). CPU only. Engine modules load with import() in
// setup (bun test imports this file).
import { defineBench } from '../bench/kit';
import type { EffectBench } from '../bench/types';
import { BENCH_PROPORTIONS } from './body.bench';

export const bench: EffectBench[] = [
  defineBench({
    id: 'figure.gait',
    kind: 'helper',
    async setup() {
      const g = await import('./gait');
      const gaits = [0, 0.25, 0.5, 0.75].map((k) => g.mixGait(g.RUN, g.SPRINT, k));
      return { g, gaits, t: 0, sink: 0 };
    },
    run(_ctx, s) {
      s.t += 1 / 60;
      for (let i = 0; i < 24; i++) {
        const p = s.g.gait(BENCH_PROPORTIONS, s.t * 1.4 + i * 0.07, s.gaits[i % 4]!);
        s.sink += p.footR[1] + p.footL[2];
      }
    },
  }),
];
