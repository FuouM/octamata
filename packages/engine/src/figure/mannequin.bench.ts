// Benchmark of the mannequin (figure/mannequin.ts): its acts resolved for the three builds and solved with their
// probes (the rig, the parts, the probe of `pve rig`), 8 figures a frame. CPU only; the draws are in
// `figure.character2d` and `figure.charactergl`. Engine modules load with import() in setup (bun test imports this
// file).
import { defineBench } from '../bench/kit';
import type { EffectBench } from '../bench/types';

export const bench: EffectBench[] = [
  defineBench({
    id: 'figure.mannequin',
    kind: 'helper',
    async setup() {
      const m = await import('./mannequin');
      return { m, t: 0, sink: 0 };
    },
    run(_ctx, s) {
      s.t += 1 / 60;
      for (let i = 0; i < 8; i++) {
        const build = (['neutral', 'tall', 'chibi'] as const)[i % 3], act = s.m.MANNEQUIN_ACTS[i % s.m.MANNEQUIN_ACTS.length]!;
        const { ch, S } = s.m.solveMannequin({ build, act, actT: s.t + i * 0.13, yaw: 0.3 * i });
        s.sink += ch.probe(S).limbs?.length ?? 0;
      }
    },
  }),
];
