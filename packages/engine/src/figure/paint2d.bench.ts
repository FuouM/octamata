// Benchmark of the Canvas2D figure kit (figure/paint2d.ts): 60 small figures of filled and inked outlines, lines,
// dashed lines, stitches and halftone fills (`shape`, `polys`, `line`, `lines`, `stitch`, `within`, `dots`) at sizes
// that cross the line level of detail, into a Layer2D, then uploaded and sampled. Engine modules load with import()
// in setup (bun test imports this file).
import { defineBench } from '../bench/kit';
import type { EffectBench } from '../bench/types';

export const bench: EffectBench[] = [
  defineBench({
    id: 'figure.paint2d',
    kind: 'helper',
    async setup() {
      const [{ Layer2D, makeRT }, { FigureStyle }, ink, k2] = await Promise.all([import('../gl'), import('./style'), import('./ink'), import('./paint2d')]);
      const style = new FigureStyle({
        ink: '#000000', paper: '#ffffff', accent: '#e8283c', tone: (v) => `rgb(${Math.round(255 * v)},${Math.round(255 * v)},${Math.round(255 * v)})`,
        lw: 2.5, lt: 1.35, stitch: { dash: [5, 4], w: 1.55 },
        halftone: { cell: 6, r: 1.15, shade: 0.22, from: 0.35, span: 0.25 },
        sheet: { ink: 0.0035, paper: 0.89 },
      });
      // a body outline (soft corners) and a panel (sharp corners), in figure units
      const body: [number, number][] = Array.from({ length: 24 }, (_, i) => {
        const a = (i / 24) * Math.PI * 2;
        return [60 * Math.sin(a), -500 + 480 * Math.cos(a)];
      });
      return { layer: new Layer2D(), rt: makeRT(), style, ink, k2, body, panel: k2.rect(-40, -760, 40, -520), t: 0 };
    },
    run({ engine, renderer }, s) {
      s.t += 1 / 60;
      const { k2 } = s, L = s.layer, c = L.ctx;
      L.clear();
      c.lineJoin = 'round';
      c.lineCap = 'round';
      for (let i = 0; i < 60; i++) {
        const scale = 0.12 + 0.5 * (0.5 + 0.5 * Math.sin(s.t * 0.8 + i)), k = s.ink.inkAt(s.style, scale);
        c.save();
        c.translate(40 + (i % 15) * 125, 260 + Math.floor(i / 15) * 260);
        c.scale(scale, scale);
        k2.shape(c, k, s.body, s.style.paper);
        k2.polys(c, k, [s.panel, k2.mirror(s.panel)], s.style.ink);
        k2.within(c, s.body, k2.rect(0, -980, 80, -20), k2.dots(c, k));
        k2.line(c, k, [[-30, -900], [0, -860], [30, -900]]);
        k2.lines(c, k, [[[-50, -700], [50, -700]], [[-50, -600], [50, -600]]], 1.4, s.style.accent, [5, 4]);
        k2.stitch(c, k, [[-40, -540], [40, -540]], s.style.accent);
        c.restore();
      }
      engine.comp.draw(renderer, L.upload(), s.rt);
    },
    dispose(_, s) {
      s.layer.dispose();
      s.rt.dispose();
    },
  }),
];
