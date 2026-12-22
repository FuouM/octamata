// Benchmark of the frame path of the Flash movie scene (swf/scene.ts): playback of the synthetic movie of
// swfkit/bench/movie, one tick per run (the timeline steps, then the GPU draw), as the scene renders it.
import { benchMovie } from 'swfkit/bench/movie';
import { defineBench } from '../bench/kit';
import type { EffectBench } from '../bench/types';

export const bench: EffectBench[] = [
  defineBench({
    id: 'swf.playback',
    kind: 'helper',
    async setup({ renderer }) {
      const [{ makeRT, PW, PH }, { SwfPlayer }, { SwfGpuRenderer }] = await Promise.all([import('../gl'), import('swfkit/play'), import('swfkit/gpu')]);
      const player = new SwfPlayer(benchMovie());
      const s = Math.min(PW / 10240, PH / 7680);
      const r = new SwfGpuRenderer(renderer, player, { images: new Map(), videos: new Map() }, PW, PH);
      r.warm();
      return { rt: makeRT(), r, view: { a: s, b: 0, c: 0, d: s, tx: (PW - 10240 * s) / 2, ty: 0 }, px: s * 20, tick: 0 };
    },
    run(_, s) {
      s.tick = (s.tick + 1) % 600;
      s.r.begin([0, 0, 0, 255]);
      s.r.draw(s.tick, s.view, s.px);
      s.r.end(s.rt);
    },
    dispose(_, s) {
      s.r.dispose();
      s.rt.dispose();
    },
  }),
];
