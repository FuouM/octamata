// Benchmarks of the hands (figure/hand.ts), on the mannequin's gloved hands (`hands: 'hand'`): 4 figures a frame in
// a walk, a reach, a crouch and an idle, each with a new hand shape every few frames. `figure.hand2d`: each solved and
// painted on Canvas2D (`paintHand2d` with the other parts). `figure.handgl`: the same on the GPU (`HandMeshes`: a
// shape built once, then placed again) between the cuts of a `FigureLayer`, composited into a target. Engine modules
// load with import() in setup (bun test imports this file).
import { defineBench } from '../bench/kit';
import type { EffectBench } from '../bench/types';

const N = 4;
const ACTS = ['walk', 'reach', 'crouch', 'idle'] as const;
const SHAPES = ['open', 'fist', 'point', 'peace', 'grab', 'wave'] as const;

const poseOf = (i: number, t: number) => ({
  act: ACTS[i]!, actT: t + i * 0.1, yaw: 0.4 * i, hands: 'hand' as const,
  handR: SHAPES[Math.floor(t * 4 + i) % SHAPES.length]!, handL: SHAPES[Math.floor(t * 3 + i + 2) % SHAPES.length]!,
});

export const bench: EffectBench[] = [
  defineBench({
    id: 'figure.hand2d',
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
    id: 'figure.handgl',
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
