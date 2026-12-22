// Benchmark of the timed lyric lines (lyricline.ts): 6 sung lines of 12 glyphs (each glyph on its syllable, with its
// knock and jitter), their English phrases, and a streamed text count, into a Layer2D, then uploaded and sampled.
// Engine modules load with import() in setup (bun test imports this file).
import { defineBench } from './bench/kit';
import type { EffectBench } from './bench/types';
import type { Line } from './lyrics';

/** A written line of n glyphs, one syllable each, sung from t0 (s) at one glyph per `step` s, with 3 English phrases. */
function line(i: number, t0: number, n: number, step: number): Line {
  const units = Array.from({ length: n }, (_, k) => ({ glyph: '生き延びてしまった煩悩が'[k % 12]!, from: k, to: k + 1, start: t0 + k * step, end: t0 + (k + 1) * step }));
  const phrases = [0, 1, 2].map((k) => ({ text: ['survived', 'after all', 'the worldly desires'][k]!, from: k * 4, to: k * 4 + 4, loose: false, start: t0 + k * 4 * step, end: t0 + (k + 1) * 4 * step }));
  return { i, text: '', start: t0, end: t0 + n * step, words: [], written: { jp: '', units, en: '', phrases, ghosts: [] } };
}

export const bench: EffectBench[] = [
  defineBench({
    id: 'lyricline.lines',
    kind: 'helper',
    async setup() {
      const [{ Layer2D, makeRT }, ll] = await Promise.all([import('./gl'), import('./lyricline')]);
      const lines = Array.from({ length: 6 }, (_, i) => line(i, i * 0.2, 12, 0.18));
      return { layer: new Layer2D(), rt: makeRT(), ll, lines, t: 0, sink: 0 };
    },
    run({ engine, renderer }, s) {
      s.t = (s.t + 1 / 60) % 4;
      const { ll } = s, L = s.layer, c = L.ctx;
      L.clear();
      s.lines.forEach((l, i) => {
        ll.sungLine(c, l, s.t, 80, 160 + i * 150, { family: 'serif', weight: 900, size: 96, color: '#141414', fps: 24 });
        ll.glossLine(c, l, s.t, 80, 70 + i * 150, { family: 'serif', weight: 700, size: 32, color: '#e8283c', fps: 24 });
        s.sink += ll.sungChars(l, s.t, 24) + ll.streamed('Dr.キドリ // chat answer', s.t, i * 0.1, 28, 24);
      });
      engine.comp.draw(renderer, L.upload(), s.rt);
    },
    dispose(_, s) {
      s.layer.dispose();
      s.rt.dispose();
    },
  }),
];
