// Benchmark of the figure layer (figure/layer.ts): a frame of a board on a `FigureLayer`: the canvas painted, two cuts
// (each an upload of the canvas) with empty GPU figures between them, then the composite into a target in linear
// colour. Engine modules load with import() in setup (bun test imports this file).
import { defineBench } from '../bench/kit';
import type { EffectBench } from '../bench/types';

export const bench: EffectBench[] = [
  defineBench({
    id: 'figure.layer',
    kind: 'stage',
    async setup({ renderer }) {
      const [THREE, gl, { FigureLayer }] = await Promise.all([import('three'), import('../gl'), import('./layer')]);
      const layer = new FigureLayer(renderer);
      const out = new THREE.WebGLRenderTarget(gl.PW, gl.PH, { type: THREE.HalfFloatType });
      const figs = { render: () => {}, clear: () => {} };
      return { layer, out, figs };
    },
    run(_ctx, s) {
      const c = s.layer.begin();
      c.fillStyle = '#f4f1ea';
      c.fillRect(0, 0, 1920, 1080);
      s.layer.cut(s.figs);
      c.fillStyle = '#16181c';
      c.fillRect(400, 300, 200, 400);
      s.layer.cut(s.figs);
      c.fillRect(900, 300, 200, 400);
      s.layer.end(s.out);
    },
    dispose(_ctx, s) {
      s.layer.dispose();
      s.out.dispose();
    },
  }),
];
