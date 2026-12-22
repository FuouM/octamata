// Benchmarks of the hair (figure/hair.ts), on the mannequin's twin-tails (`hairdo: 'twintail'`: the bob and two
// helix drills): 4 figures a frame in a walk, a run, a crouch and an idle, turning. `figure.hair2d`: each solved and
// painted on Canvas2D (`paintHairBack2d`, `paintHairFront2d`, `paintDrills2d`, with the other parts). `figure.hairgl`:
// the same on the GPU (the shell and the bangs as meshes on the head, the drills on `Surf`s through `putDrill`)
// between the cuts of a `FigureLayer`, composited into a target. Engine modules load with import() in setup (bun test
// imports this file).
import { defineBench } from '../bench/kit';
import type { EffectBench } from '../bench/types';

const N = 4;
const ACTS = ['walk', 'run', 'crouch', 'idle'] as const;

const poseOf = (i: number, t: number) => ({ act: ACTS[i]!, actT: t + i * 0.1, yaw: 0.4 * i + t, hairdo: 'twintail' as const });

export const bench: EffectBench[] = [
  defineBench({
    id: 'figure.hair2d',
    kind: 'helper',
    async setup() {
      const [gl, m] = await Promise.all([import('../gl'), import('./mannequin')]);
      return { layer: new gl.Layer2D(), m, t: 0 };
    },
    run(_ctx, s) {
      s.t += 1 / 60;
      s.layer.clear('#f4f1ea');
      for (let i = 0; i < N; i++) {
        const x = 240 + i * 460, t = s.t;
        s.m.drawMannequin(s.layer.ctx, x, 1000, 0.8, poseOf(i, t), { t, at: (u) => ({ x, y: 1000, scale: 0.8, pose: poseOf(i, u) }) });
      }
      s.layer.upload();
    },
    dispose(_ctx, s) {
      s.layer.dispose();
    },
  }),
  defineBench({
    id: 'figure.hairgl',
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
        const x = 240 + i * 460, t = s.t;
        s.m.drawMannequin(c, x, 1000, 0.8, poseOf(i, t), { t, at: (u) => ({ x, y: 1000, scale: 0.8, pose: poseOf(i, u) }) }, 'gpu');
      }
      s.layer.end(s.out);
    },
    dispose(_ctx, s) {
      s.layer.dispose();
      s.out.dispose();
    },
  }),
];
