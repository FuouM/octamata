// Benchmark of an ejected shot (swf/shot.ts): 50 keyframed layers of the synthetic movie of swfkit/bench/movie (place,
// alpha and morph-ratio tracks sampled per frame), drawn through the symbol library on the GPU.
import { benchMovie } from 'swfkit/bench/movie';
import { defineBench } from '../bench/kit';
import type { EffectBench } from '../bench/types';
import type { ShotLayer } from './shot';

export const bench: EffectBench[] = [
  defineBench({
    id: 'swf.shot',
    kind: 'helper',
    async setup({ renderer }) {
      const [{ makeRT, PW, PH }, { SwfLibrary }, { fitView }, shot] = await Promise.all([import('../gl'), import('swfkit/library'), import('swfkit/geom'), import('./shot')]);
      const doc = benchMovie();
      const lib = new SwfLibrary(renderer, PW, PH, doc, { images: new Map(), videos: new Map() }, { star: 10, morph: 3 });
      const layers: ShotLayer[] = Array.from({ length: 50 }, (_, i) => ({
        sym: i % 10 === 0 ? 'morph' : 'star', depth: i + 1, in: 0, out: 119, age: i,
        at: [[0, { x: 20 + (i % 10) * 50, y: 30 + Math.floor(i / 10) * 70, sx: 0.4, sy: 0.4 }], [60, { x: 40 + (i % 10) * 50, y: 60 + Math.floor(i / 10) * 70, sx: 0.6, sy: 0.6, rot: 90 }], [119, { x: 20 + (i % 10) * 50, y: 30 + Math.floor(i / 10) * 70, sx: 0.4, sy: 0.4, rot: 180 }]],
        alpha: [[0, 1], [119, 0.3]],
        ...(i % 10 === 0 ? { ratio: [[0, 0], [119, 1]] as [number, number][] } : {}),
      }));
      const view = fitView(doc.stage, PW, PH);
      return { rt: makeRT(), lib, shot, layers, view, px: view.a * 20, k: 0 };
    },
    run(_, s) {
      s.k = (s.k + 1) % 120;
      const list = s.layers.map((l) => ({
        sym: l.sym, depth: l.depth, at: s.shot.samplePlace(l.at, s.k), alpha: s.shot.sampleNumber(l.alpha!, s.k),
        ...(l.ratio ? { ratio: s.shot.sampleNumber(l.ratio, s.k) } : {}), tick: (l.age ?? 0) + s.k,
      }));
      s.lib.renderer.begin([0, 0, 0, 255]);
      s.lib.draw(list, s.view, s.px);
      s.lib.renderer.end(s.rt);
    },
    dispose(_, s) {
      s.lib.dispose();
      s.rt.dispose();
    },
  }),
];
