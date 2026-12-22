// Benchmark of a garment bake (figure/bake.ts): a pleated skirt's design (two halves, a hem band, 24 pleat lines, a
// dashed seam and an outline, with the halftone mask) painted into a new `Bake` on a skirt lathe and uploaded, once
// per run, as a figure does on the first draw of a size. Engine modules load with import() in setup (bun test imports
// this file).
import { defineBench } from '../bench/kit';
import type { EffectBench } from '../bench/types';

export const bench: EffectBench[] = [
  defineBench({
    id: 'figure.bake',
    kind: 'helper',
    n: 10,
    warmup: 2,
    async setup() {
      const [pp, { Bake, rectUV }] = await Promise.all([import('../puppet'), import('./bake')]);
      const skirt = new pp.Lathe([{ y: -536, a: 46, b: 36 }, { y: -482, a: 64, b: 52 }, { y: -426, a: 84, b: 70 }]);
      return { Bake, rectUV, skirt, i: 0 };
    },
    run({ renderer }, s) {
      const y0 = -536, y1 = -426, hem = y0 + (y1 - y0) * 0.8;
      // a new line weight each run: a new bake, as a figure of another size makes
      const b = new s.Bake(s.skirt, y0, y1, 3, 1 + (s.i++ % 7) * 0.05);
      for (const [a, c, fill] of [[-Math.PI, 0.01, '#000000'], [0.01, Math.PI, '#ffffff']] as const) {
        b.fill(s.rectUV(a, c, y0, y1), fill, '#000');
        b.fill(s.rectUV(a, c, hem, y1 + 4), '#e8283c', '#ff0000');
        b.line([[a, hem], [c, hem]], 1.35, '#000000');
        b.line(s.rectUV(a, c, y0, y1), 2.5, '#000000', undefined, true);
      }
      for (let k = 0; k < 24; k++) {
        const ph = -Math.PI + ((k + 0.5) / 24) * 2 * Math.PI;
        b.line([[ph, y0], [ph, y1]], 1.4, '#7a7a7a');
      }
      b.line([[-1, -520], [1, -520]], 1.5, '#e8283c', [5, 4]);
      b.done();
      renderer.initTexture(b.colTex);
      renderer.initTexture(b.maskTex);
      b.colTex.dispose();
      b.maskTex.dispose();
    },
  }),
];
