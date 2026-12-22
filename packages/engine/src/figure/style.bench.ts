// Benchmark of the halftone of a figure style (figure/style.ts): 240 discs filled with `FigureStyle.dots` at sheet px
// per unit that sweep through the level of detail (so the tiles of all 9 levels are made and reused), drawn into a
// Layer2D, then uploaded and sampled. Engine modules load with import() in setup (bun test imports this file).
import { defineBench } from '../bench/kit';
import type { EffectBench } from '../bench/types';

export const bench: EffectBench[] = [
  defineBench({
    id: 'figure.dots',
    kind: 'helper',
    async setup() {
      const [{ Layer2D, makeRT }, { FigureStyle }] = await Promise.all([import('../gl'), import('./style')]);
      const style = new FigureStyle({
        ink: '#000000', paper: '#ffffff', accent: '#e8283c', tone: (v) => `rgb(${Math.round(255 * v)},${Math.round(255 * v)},${Math.round(255 * v)})`,
        lw: 2.5, lt: 1.35, stitch: { dash: [5, 4], w: 1.55 },
        halftone: { cell: 6, r: 1.15, shade: 0.22, from: 0.35, span: 0.25 },
        sheet: { ink: 0.0035, paper: 0.89 },
      });
      return { layer: new Layer2D(), rt: makeRT(), style, t: 0 };
    },
    run({ engine, renderer }, s) {
      s.t += 1 / 60;
      const L = s.layer, c = L.ctx;
      L.clear();
      for (let i = 0; i < 240; i++) {
        const x = 60 + (i % 20) * 92, y = 60 + Math.floor(i / 20) * 82;
        c.beginPath();
        c.arc(x, y, 38, 0, Math.PI * 2);
        c.fillStyle = s.style.dots(c, 0.3 + 0.4 * (0.5 + 0.5 * Math.sin(s.t + i * 0.37)));
        c.fill();
      }
      engine.comp.draw(renderer, L.upload(), s.rt);
    },
    dispose(_, s) {
      s.layer.dispose();
      s.rt.dispose();
    },
  }),
];
