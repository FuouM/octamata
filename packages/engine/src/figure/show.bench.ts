// Benchmark of the figure pass (figure/show.ts): 8 recorded figure calls (a filled and stroked body of 40 points
// each) on one 2D surface drawn again, uploaded, composited over the transparent ground and encoded into an 8-bit
// target, as `pve still --figures` does after the scenes of a frame. Engine modules load with import() in setup
// (bun test imports this file).
import { defineBench } from '../bench/kit';
import type { EffectBench } from '../bench/types';
import type { FigureSurface } from './show';

export const bench: EffectBench[] = [
  defineBench({
    id: 'figure.show',
    kind: 'stage',
    async setup({ renderer }) {
      const [THREE, gl, show] = await Promise.all([import('three'), import('../gl'), import('./show')]);
      const layer = new gl.Layer2D();
      const copy = new gl.FSPass(gl.COPY_FRAG, { src: { value: null } });
      const surface: FigureSurface = {
        begin: () => { layer.clear(); return layer.ctx; },
        end: (out) => { copy.u.src!.value = layer.upload(); copy.render(renderer, out); },
      };
      const kind = show.figureKind<[number, number, number]>('bench', (c, x, y, s) => {
        c.beginPath();
        for (let i = 0; i < 40; i++) {
          const a = (i / 40) * Math.PI * 2, r = s * (1 + 0.2 * Math.sin(5 * a));
          c.lineTo(x + Math.cos(a) * r, y + Math.sin(a) * r * 2);
        }
        c.closePath();
        c.fillStyle = '#e8283c';
        c.fill();
        c.lineWidth = 3;
        c.strokeStyle = '#000000';
        c.stroke();
      }, () => surface);
      const out = new THREE.WebGLRenderTarget(gl.PW, gl.PH, { type: THREE.UnsignedByteType, depthBuffer: false });
      return { show, kind, layer, copy, out, c: layer.ctx };
    },
    run({ renderer }, s) {
      s.show.setFigureMode('only');
      for (let k = 0; k < 8; k++) s.show.recordFigure(s.kind, s.c, 200 + k * 200, 540, 60);
      s.show.renderFigures(renderer, 0, s.out);
      s.show.setFigureMode('all');
    },
    dispose(_ctx, s) {
      s.show.setFigureMode('all');
      s.layer.dispose();
      s.copy.dispose();
      s.out.dispose();
    },
  }),
];
