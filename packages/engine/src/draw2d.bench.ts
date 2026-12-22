// Benchmark of the Canvas2D helpers (draw2d.ts): a frame of a busy print plate. A grid, 40 edged boxes and polygons,
// 30 labels, 12 impact stars (half of them shrinking flashes), 4 reticles, a crack and a pane that breaks into
// shards, into a Layer2D, then uploaded and sampled. Engine modules load with import() in setup (bun test imports
// this file).
import { defineBench } from './bench/kit';
import type { EffectBench } from './bench/types';

const INK = '#141414', PAPER = '#f2efe8', RED = '#e8283c', FAMILY = 'monospace';

export const bench: EffectBench[] = [
  defineBench({
    id: 'draw2d.plate',
    kind: 'helper',
    async setup() {
      const [{ Layer2D, makeRT }, d] = await Promise.all([import('./gl'), import('./draw2d')]);
      return { layer: new Layer2D(), rt: makeRT(), d, t: 0 };
    },
    run({ engine, renderer }, s) {
      s.t += 1 / 60;
      const { d } = s, L = s.layer, c = L.ctx;
      L.clear();
      d.grid(c, 0, 0, 1920, 1080, 60, { color: '#d8d4cc', major: 4 });
      for (let i = 0; i < 40; i++) {
        const x = 40 + (i % 10) * 185, y = 60 + Math.floor(i / 10) * 230;
        d.inkRect(c, x, y, 160, 90, i % 3 ? PAPER : RED, 4, INK);
        d.poly(c, [[x, y + 120], [x + 80, y + 100], [x + 160, y + 140], [x + 80, y + 200]], PAPER, 3, INK);
      }
      for (let i = 0; i < 30; i++) d.fillLabel(c, `LABEL ${i} // 診断`, 60 + (i % 6) * 300, 120 + Math.floor(i / 6) * 200, { family: FAMILY, color: INK, size: 26 });
      for (let i = 0; i < 12; i++) {
        const x = 160 + i * 140, y = 540 + 120 * Math.sin(i + s.t);
        if (i % 2) d.flash(c, x, y, (s.t * 3 + i * 0.01) % 0.2, 0.2, 90, 120, { fill: RED, edge: INK, n: 11, inner: 0.45, seed: i });
        else d.burst(c, x, y, 120, { fill: PAPER, edge: INK, n: 13, inner: 0.42, seed: i });
      }
      for (let i = 0; i < 4; i++) d.reticle(c, 200 + i * 420, 700, 300, 260, { color: RED, lw: 6, tag: { text: '選択', size: 28, family: FAMILY, color: PAPER } });
      d.crack(c, [1500, 250], 74, INK);
      d.shatter(c, { x: 1080, y: 400, w: 560, h: 340 }, [1360, 570], (s.t % 1) * 0.6, 42, INK, (g) => d.inkRect(g, 1080, 400, 560, 340, PAPER, 5, INK));
      engine.comp.draw(renderer, L.upload(), s.rt);
    },
    dispose(_, s) {
      s.layer.dispose();
      s.rt.dispose();
    },
  }),
];
