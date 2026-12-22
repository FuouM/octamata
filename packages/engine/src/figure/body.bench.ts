// Benchmark of the figure body (figure/body.ts): 8 figures a frame, the way a scene draws a crowd. Each solves its
// rig (bones, plant drop, legs and arms by IK, layers, head cards), replays the springs of its motion, steadies its
// layers over the frames around t (4 more rigs) and takes the boot kinematics of both feet. CPU only. Engine modules
// load with import() in setup (bun test imports this file).
import { defineBench } from '../bench/kit';
import type { EffectBench } from '../bench/types';
import type { FigurePose } from './body';
import type { Proportions } from './proportions';

/** A plain body about 1000 units tall (the benchmarks only: no character's data). */
export const BENCH_PROPORTIONS: Proportions = {
  joints: { pelvis: -520, spine: -610, chest: -700, neck: -790, head: -805 },
  headMid: -885,
  neckMark: -795,
  spread: { pelvisPitch: 0.2, spinePitch: 0.8, neck: 0.3, head: 0.7, headX: 0.3 },
  breath: { lift: 4, width: 0.01, depth: 0.03 },
  arm: {
    upper: 140, fore: 120, shoulder: [64, -735], shrug: [3, 14], rest: 0.5, elbow: 0.05, flexFwd: 0.15,
    clavicle: { from: 1.5, lift: 9 }, pole: [1, 0.7, -0.35], poleLen: 200, soft: 0.03,
    to: { ears: { at: [68, -870, 4] }, face: { at: [30, -850, 54], pole: [0.35, 1, 0.5] } },
  },
  leg: { thigh: 210, shin: 200, hip: [36, -500], foot: 44, knee: 0.2, kneeOut: [6, 170, 260], soft: 0.01, plant: { reach: 0.99, fade: 24 } },
  foot: {
    ankle: 90, pivot: [0, 40, 0], boot: 90, sole: { heel: -30, toe: 90, half: 26 },
    dorsi: 0.7, plantar: 0.85, relax: 0.2, roll: 0.35, stand: 60, kneel: [40, 60], slide: 60, length: 70,
  },
  layers: { side: 22, over: 60, overBack: -25, card: 10 },
};

export const bench: EffectBench[] = [
  defineBench({
    id: 'figure.body',
    kind: 'helper',
    async setup() {
      const [{ Body }, { gait, RUN }] = await Promise.all([import('./body'), import('./gait')]);
      const body = new Body<FigurePose, object, 'hx' | 'px'>(BENCH_PROPORTIONS, {
        springs: [
          { name: 'hx', follows: 'headX', hz: 2.3, zeta: 0.3, rate: 24, clamp: 160 },
          { name: 'px', follows: 'pelvisX', hz: 2.8, zeta: 0.35, clamp: 160 },
        ],
        cards: [{ name: 'earR', at: [-70, -880, 0] }, { name: 'earL', at: [70, -880, 0] }],
      });
      const pose = (i: number, u: number): FigurePose => ({
        ...gait(BENCH_PROPORTIONS, u * 1.4 + i * 0.13, RUN), yaw: 0.3 + 0.2 * i, armR: 0.4 * Math.sin(u + i), reachL: i % 3 ? undefined : [80, -700, 120],
      });
      return { body, pose, t: 0, sink: 0 };
    },
    run(_ctx, s) {
      s.t += 1 / 60;
      for (let i = 0; i < 8; i++) {
        const at = (u: number) => s.pose(i, u);
        const R = s.body.rig(at(s.t));
        s.body.steady(R, s.t, at);
        const lag = s.body.lag({ t: s.t, at: (u) => ({ x: 960, y: 1000, scale: 0.5, pose: at(u) }) });
        let k = lag.hx + lag.px;
        for (const l of R.legs) k += s.body.bootDrop(l) + s.body.footRoll(l);
        s.sink += k + s.body.probe(R).limbs.length;
      }
    },
  }),
];
