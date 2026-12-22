// Benchmark of the stride clock (figure/stride.ts): 24 runners a frame, each on a clock of 6 knots that quickens
// its step, with the gait fitted to a scrolling floor and the landing lift of both feet. CPU only. Engine modules
// load with import() in setup (bun test imports this file).
import { defineBench } from '../bench/kit';
import type { EffectBench } from '../bench/types';
import { BENCH_PROPORTIONS } from './body.bench';

export const bench: EffectBench[] = [
  defineBench({
    id: 'figure.stride',
    kind: 'helper',
    async setup() {
      const [st, g] = await Promise.all([import('./stride'), import('./gait')]);
      const knots = [0, 1, 2, 3, 4, 5].map((k) => [1 + k * 0.35, 1.2 + k * (k < 2 ? 0.5 : 1), k < 2 ? 1.4 : 2.8] as const);
      const clocks = Array.from({ length: 24 }, (_, i) => st.strideClock(i * 0.03, 1.4, knots));
      return { st, g, clocks, t: 0, sink: 0 };
    },
    run(_ctx, s) {
      s.t = (s.t + 1 / 60) % 4;
      s.clocks.forEach((ck, i) => {
        const u = s.t + i * 0.01, cyc = ck.cycleAt(u), gait = s.st.groundGait(s.g.RUN, 900, cyc, 0.4);
        const p = s.g.gait(BENCH_PROPORTIONS, ck.phaseAt(u), gait);
        s.sink += p.footR[1] + s.st.swingLanding(ck.phaseAt(u), 0, gait.duty, cyc, 0.12) + s.st.swingLanding(ck.phaseAt(u), 1, gait.duty, cyc, 0.12) + ck.timeAt(3);
      });
    },
  }),
];
