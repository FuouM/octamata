// Benchmarks of a character of parts (figure/character.ts), on the mannequin's parts: 8 figures a frame, each solved
// (rig, steadied layers, the parts in order) and painted. `figure.character2d`: on Canvas2D (the pieces sorted by
// draw order, each through `rigPart`). `figure.charactergl`: on the GPU (`CharacterGL`: capsule impostors and lathe
// grids with ink hulls) between the cuts of a `FigureLayer`, composited into a target. `figure.charactergl.held`: the
// same figures held (`CharacterGL.draw` with a key that changes on twos at 12 fps): a frame between two keys only
// places them again. Engine modules load with import() in setup (bun test imports this file).
import { defineBench } from '../bench/kit';
import type { EffectBench } from '../bench/types';

const N = 8;

export const bench: EffectBench[] = [
  defineBench({
    id: 'figure.character2d',
    kind: 'helper',
    async setup() {
      const [gl, m] = await Promise.all([import('../gl'), import('./mannequin')]);
      return { layer: new gl.Layer2D(), m, t: 0 };
    },
    run(_ctx, s) {
      s.t += 1 / 60;
      s.layer.clear('#f4f1ea');
      for (let i = 0; i < N; i++) {
        const p = { act: (['walk', 'run', 'idle', 'reach'] as const)[i % 4], actT: s.t + i * 0.1, yaw: 0.25 * i, build: i % 3 ? 'neutral' as const : 'tall' as const };
        s.m.drawMannequin(s.layer.ctx, 120 + i * 230, 1000, 0.7, p, { t: s.t, at: (u) => ({ x: 0, y: 0, scale: 0.7, pose: { ...p, actT: u + i * 0.1 } }) });
      }
      s.layer.upload();
    },
    dispose(_ctx, s) {
      s.layer.dispose();
    },
  }),
  defineBench({
    id: 'figure.charactergl',
    kind: 'stage',
    async setup({ renderer }) {
      const [THREE, gl, m, { FigureLayer }] = await Promise.all([import('three'), import('../gl'), import('./mannequin'), import('./layer')]);
      const layer = new FigureLayer(renderer);
      const out = new THREE.WebGLRenderTarget(gl.PW, gl.PH, { type: THREE.HalfFloatType });
      return { layer, out, m, t: 0 };
    },
    run(_ctx, s) {
      s.t += 1 / 60;
      const c = s.layer.begin();
      for (let i = 0; i < N; i++) {
        const p = { act: (['walk', 'run', 'idle', 'reach'] as const)[i % 4], actT: s.t + i * 0.1, yaw: 0.25 * i };
        s.m.drawMannequin(c, 120 + i * 230, 1000, 0.7, p, undefined, 'gpu');
      }
      s.layer.end(s.out);
    },
    dispose(_ctx, s) {
      s.layer.dispose();
      s.out.dispose();
    },
  }),
  defineBench({
    id: 'figure.charactergl.held',
    kind: 'stage',
    async setup({ renderer }) {
      const [THREE, gl, m, { FigureLayer }, { CharacterGL }] = await Promise.all([
        import('three'), import('../gl'), import('./mannequin'), import('./layer'), import('./character'),
      ]);
      const layer = new FigureLayer(renderer), ch = m.mannequinOf(m.NEUTRAL_BUILD);
      const out = new THREE.WebGLRenderTarget(gl.PW, gl.PH, { type: THREE.HalfFloatType });
      const figs = new CharacterGL(ch, renderer);
      figs.reserve(N);
      return { layer, out, m, ch, figs, t: 0 };
    },
    run(_ctx, s) {
      s.t += 1 / 60;
      const c = s.layer.begin(), key = Math.floor(s.t * 12);
      for (let i = 0; i < N; i++) {
        const p = s.m.mannequinPose({ act: (['walk', 'run', 'idle', 'reach'] as const)[i % 4], actT: key / 12 + i * 0.1, yaw: 0.25 * i });
        s.figs.draw(c.getTransform(), 120 + i * 230, 1000, 0.7, () => s.ch.solve(p), s.layer.cut(s.figs), `fig${i}|${key}`);
      }
      s.layer.end(s.out);
    },
    dispose(_ctx, s) {
      s.layer.dispose();
      s.out.dispose();
    },
  }),
];
