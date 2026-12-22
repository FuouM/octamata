// Benchmarks of the garments (figure/garment.ts), on the mannequin's skirt (`dress: 'skirt'`): 4 figures a frame in a
// walk, a crouch and an idle. `figure.garment2d`: each solved (the rig, the cloth replay of `solveGarments` over the
// legs that `legSweep` turns from hanging to their pose) and painted on Canvas2D (`paintGarments`: the refined cells
// in one depth order). `figure.garmentgl`: the same on the GPU (`GarmentGL`: the solved mesh with the baked design and
// its ink hull) between the cuts of a `FigureLayer`, composited into a target. `figure.garmentpin`: the cloth alone of
// 4 crowd figures that kick (`pinGarments`: a 24x6 pleated skirt turned with the thighs, no solve). Engine modules
// load with import() in setup (bun test imports this file).
import { defineBench } from '../bench/kit';
import type { EffectBench } from '../bench/types';

const N = 4;
const ACTS = ['walk', 'crouch', 'idle', 'walk'] as const;

export const bench: EffectBench[] = [
  defineBench({
    id: 'figure.garment2d',
    kind: 'helper',
    async setup() {
      const [gl, m] = await Promise.all([import('../gl'), import('./mannequin')]);
      return { layer: new gl.Layer2D(), m, t: 0 };
    },
    run(_ctx, s) {
      s.t += 1 / 60;
      s.layer.clear('#f4f1ea');
      for (let i = 0; i < N; i++) {
        const p = { act: ACTS[i]!, actT: s.t + i * 0.1, yaw: 0.4 * i, dress: 'skirt' as const };
        s.m.drawMannequin(s.layer.ctx, 240 + i * 460, 1000, 0.8, p);
      }
      s.layer.upload();
    },
    dispose(_ctx, s) {
      s.layer.dispose();
    },
  }),
  defineBench({
    id: 'figure.garmentgl',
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
        const p = { act: ACTS[i]!, actT: s.t + i * 0.1, yaw: 0.4 * i, dress: 'skirt' as const };
        s.m.drawMannequin(c, 240 + i * 460, 1000, 0.8, p, undefined, 'gpu');
      }
      s.layer.end(s.out);
    },
    dispose(_ctx, s) {
      s.layer.dispose();
      s.out.dispose();
    },
  }),
  defineBench({
    id: 'figure.garmentpin',
    kind: 'helper',
    async setup() {
      const [g, { Lathe, Xf }] = await Promise.all([import('./garment'), import('../puppet')]);
      const lathe = new Lathe([{ y: -620, a: 70, b: 55 }, { y: -560, a: 95, b: 80 }, { y: -380, a: 150, b: 135 }]);
      return { g, X: Xf.I, rests: { skirt: { lathe, grid: { cols: 24, rows: 6, pleatDepth: 3, hemRows: 1 } } }, t: 0 };
    },
    run(_ctx, s) {
      s.t += 1 / 60;
      const list = [{ kind: 'cloth', name: 'skirt' }] as const;
      for (let i = 0; i < N; i++) {
        // the right thigh kicks forward and back, the left hangs
        const k = 0.8 + 0.6 * Math.sin(s.t * 3 + i);
        const leg = (x: number, a: number) => {
          const H: [number, number, number] = [x, -560, 0], K: [number, number, number] = [x, -560 + 260 * Math.cos(a), 260 * Math.sin(a)];
          return { s: x < 0 ? (-1 as const) : (1 as const), l: { a: H, b: K, c: [K[0], K[1] + 260, K[2]] as [number, number, number] } };
        };
        const motion = s.g.legSweep([leg(-50, k), leg(50, 0)], s.X, [], { thigh: [42, 30], shin: [30, 20] });
        s.g.pinGarments(list, s.X, s.rests, motion, { margin: 5 });
      }
    },
  }),
];
