// Benchmark of the desktop chrome (chrome2d.ts): a frame of a busy desktop. 3 windows, a 36-window error trail
// (the worst frame of a hung desktop), a context menu, keycaps, 2 pointers and 8 file-name pills, into a Layer2D,
// then uploaded and sampled. Engine modules load with import() in setup (bun test imports this file).
import { defineBench } from './bench/kit';
import type { EffectBench } from './bench/types';

export const bench: EffectBench[] = [
  defineBench({
    id: 'chrome2d.desktop',
    kind: 'helper',
    async setup() {
      const [{ Layer2D, makeRT }, k] = await Promise.all([import('./gl'), import('./chrome2d')]);
      const s = { ink: '#141414', paper: '#f2efe8', accent: '#e8283c', ui: 'monospace', text: 'sans-serif', glyph: 'serif' };
      return { layer: new Layer2D(), rt: makeRT(), k, s, t: 0 };
    },
    run({ engine, renderer }, st) {
      st.t += 1 / 60;
      const { k, s } = st, L = st.layer, c = L.ctx;
      L.clear();
      for (let i = 0; i < 3; i++) k.win(c, s, { x: 300 + i * 420, y: 120 + i * 90, w: 560, h: 330, title: `window_${i}.txt` });
      for (let i = 0; i < 36; i++) k.dialog(c, s, { x: 80 + i * 32, y: 60 + i * 14, w: 640, h: 260 }, 'エラー', ['teto.exe を削除できません。', 'ファイルは使用中です。'], ['再試行', 'キャンセル'], { hot: i % 2 ? 0 : -1, bar: s.accent, icon: i % 3 ? 'err' : { shield: '権' } });
      k.menu(c, s, [480, 660], ['開く', '切り取り', 'コピー', '削除', 'プロパティ'], 2);
      k.keycaps(c, s, [800, 400], 'V', s.accent, st.t % 0.4);
      k.pointer(c, s, [820, 420]);
      k.pointer(c, s, [1200, 300], s.accent, 1, 0.3);
      for (let i = 0; i < 8; i++) k.pill(c, s, 200 + i * 200, 900, `teto - コピー (${i + 1})`, i % 2 ? s.paper : s.accent, i % 2 ? s.ink : s.paper);
      engine.comp.draw(renderer, L.upload(), st.rt);
    },
    dispose(_, s) {
      s.layer.dispose();
      s.rt.dispose();
    },
  }),
];
