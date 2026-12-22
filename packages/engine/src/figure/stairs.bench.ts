// Benchmark of feet on footholds (figure/stairs.ts): 4 figures a frame climb a stair of 8 treads, each foot set from
// its footholds with the carry of its plants, then planted on the body, and the leap off the top. CPU only. Engine
// modules load with import() in setup (bun test imports this file).
import { defineBench } from '../bench/kit';
import type { EffectBench } from '../bench/types';
import type { FigurePose } from './body';
import type { Foothold } from './stairs';
import { BENCH_PROPORTIONS } from './body.bench';

/** Two floor holds, then 8 treads that the feet take in turn, an eighth apart from t = 1 s; px of a 0.4 scale figure. */
const HOLDS: Foothold[] = [
  { side: 0, kind: 'floor', from: 0.8, to: 1, X: 0, y: 900 },
  { side: 1, kind: 'floor', from: 0.9, to: 1.1, X: 60, y: 900 },
  ...Array.from({ length: 8 }, (_, k): Foothold => ({ side: k % 2, kind: 'step', from: 1.2 + k * 0.18, to: 1.36 + k * 0.18, X: 160 + k * 90, y: 860 - k * 40 })),
];

export const bench: EffectBench[] = [
  defineBench({
    id: 'figure.stairs',
    kind: 'helper',
    async setup() {
      const [{ Body }, { gait, RUN }, st] = await Promise.all([import('./body'), import('./gait'), import('./stairs')]);
      const body = new Body<FigurePose, object, never>(BENCH_PROPORTIONS, {});
      const free = (u: number) => gait(BENCH_PROPORTIONS, u * 1.4, RUN);
      const feet = st.footholds({
        body, free, holds: HOLDS, from: 0.8, ground: (u) => 500 * u, speed: () => 500, scale: 0.4, floor: 900,
        stride: (side, u) => ({ x: 20 * Math.sin(u * 9 + side * Math.PI), y: 900, pitch: 0 }),
        swing: { stepRise: 0.4, arcStep: 30, arcFloor: 50, clear: 40, toe: 0.4, toeSpan: 0.3, sweep: 0.2 },
      });
      return { body, free, feet, leap: st.leap(9000, 700, 160), t: 0, sink: 0 };
    },
    run(_ctx, s) {
      // the feet need a next foothold: stay before the last tread of each foot ends
      s.t = 0.8 + ((s.t + 1 / 60 - 0.8) % 1.5 + 1.5) % 1.5;
      for (let i = 0; i < 4; i++) {
        const u = s.t + i * 0.02, R = s.feet.foot(0, u, true), L = s.feet.foot(1, u, true);
        const p = s.body.plant(s.free(u), { R: R?.path ? [R.path.X / 0.4, 0, 0] : undefined, L: L?.path ? [L.path.X / 0.4, 0, 0] : undefined });
        s.sink += (R?.y ?? 0) + (L?.y ?? 0) + (p.footR?.[1] ?? 0) + s.leap.at(u, 2.6);
      }
    },
  }),
];
