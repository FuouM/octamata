// Benchmarks of the top (figure/top.ts), on the mannequin's plain top (`top: 'top'`, with its sleeves): 4 figures a
// frame in a walk, a run, a crouch and an idle. `figure.top2d`: each solved and painted on Canvas2D (`paintTop2d` and
// `paintCollar2d` with the other parts). `figure.topgl`: the same on the GPU (`makeTop` built once per figure instance,
// placed on the chest each draw) between the cuts of a `FigureLayer`, composited into a target. Engine modules load
// with import() in setup (bun test imports this file).
import { defineBench } from '../bench/kit';
import type { EffectBench } from '../bench/types';

const N = 4;
const ACTS = ['walk', 'run', 'crouch', 'idle'] as const;

const poseOf = (i: number, t: number) => ({ act: ACTS[i]!, actT: t + i * 0.1, yaw: 0.4 * i, top: 'top' as const });

export const bench: EffectBench[] = [
  defineBench({
    id: 'figure.top2d',
    kind: 'helper',
    async setup() {
      const [gl, m] = await Promise.all([import('../gl'), import('./mannequin')]);
      return { layer: new gl.Layer2D(), m, t: 0 };
    },
    run(_ctx, s) {
      s.t += 1 / 60;
      s.layer.clear('#f4f1ea');
      for (let i = 0; i < N; i++) s.m.drawMannequin(s.layer.ctx, 240 + i * 460, 1000, 0.8, poseOf(i, s.t));
      s.layer.upload();
    },
    dispose(_ctx, s) {
      s.layer.dispose();
    },
  }),
  defineBench({
    id: 'figure.topgl',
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
      for (let i = 0; i < N; i++) s.m.drawMannequin(c, 240 + i * 460, 1000, 0.8, poseOf(i, s.t), undefined, 'gpu');
      s.layer.end(s.out);
    },
    dispose(_ctx, s) {
      s.layer.dispose();
      s.out.dispose();
    },
  }),
];
