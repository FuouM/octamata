// Benchmarks of the face (figure/face.ts), on the mannequin's simple face (`face: 'simple'`: dot eyes, brows, a mouth
// that opens for the visemes) with its bob: 4 figures a frame in a walk, a reach, a crouch and an idle, turning, each
// with a new expression and a sung viseme every few frames. `figure.face2d`: each solved (`solveFace`) and painted on
// Canvas2D (`paintFace2d` with the other parts). `figure.facegl`: the same on the GPU (the eye and mouth patches with
// their shaders, posed by `poseFace`) between the cuts of a `FigureLayer`, composited into a target. Engine modules
// load with import() in setup (bun test imports this file).
import { defineBench } from '../bench/kit';
import type { EffectBench } from '../bench/types';

const N = 4;
const ACTS = ['walk', 'reach', 'crouch', 'idle'] as const;
const EXPRS = ['neutral', 'happy', 'angry', 'sad', 'shock', 'sing'] as const;
const VISEMES = ['a', 'i', 'u', 'e', 'o', 'closed'] as const;

const poseOf = (i: number, t: number) => ({
  act: ACTS[i]!, actT: t + i * 0.1, yaw: 0.4 * i + 0.5 * Math.sin(t), face: 'simple' as const, hairdo: 'bob' as const,
  expr: EXPRS[Math.floor(t * 2 + i) % EXPRS.length]!, viseme: VISEMES[Math.floor(t * 6 + i) % VISEMES.length]!, vocal: 0.7, look: [Math.sin(t), 0] as [number, number],
});

export const bench: EffectBench[] = [
  defineBench({
    id: 'figure.face2d',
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
    id: 'figure.facegl',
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
