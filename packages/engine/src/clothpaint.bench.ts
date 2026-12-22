// Benchmark of the Canvas2D cloth painter (clothpaint.ts): a pleated skirt solved once over two thighs that lift into
// a crouch (cloth.ts), refined 2 x 3 (`refineGrid`) and drawn with its two legs in one depth order (`paintCloth`) into a
// Layer2D, the figure turning a little each frame, then uploaded and sampled. Engine modules load with import() in
// setup (bun test imports this file).
import { defineBench } from './bench/kit';
import type { EffectBench } from './bench/types';

export const bench: EffectBench[] = [
  defineBench({
    id: 'clothpaint.skirt',
    kind: 'helper',
    async setup() {
      const [{ Layer2D, makeRT }, pp, cl, cp] = await Promise.all([import('./gl'), import('./puppet'), import('./cloth'), import('./clothpaint')]);
      const skirt = new pp.Lathe([{ y: -536, a: 46, b: 36 }, { y: -482, a: 64, b: 52 }, { y: -426, a: 84, b: 70 }]);
      const rest = cl.latheMesh(skirt, { cols: 24, rows: 7, pleatDepth: 3, hemRows: 2 });
      // the legs lift forward and apart into a crouch (pelvis space)
      const legs = (u: number) => ([-1, 1] as const).flatMap((k) => {
        const a = 1.35 * u, hip: [number, number, number] = [k * 26, -500, 0];
        const knee: [number, number, number] = [hip[0] + k * 40 * u, hip[1] + 120 * Math.cos(a), 120 * Math.sin(a)];
        const ankle: [number, number, number] = [knee[0], knee[1] + 110, knee[2] - 60 * u];
        return [{ a: hip, b: knee, r: 25, rb: 18.5 }, { a: knee, b: ankle, r: 18.5, rb: 12.8 }];
      });
      const mesh = cl.solveCloth(rest, legs);
      return { layer: new Layer2D(), rt: makeRT(), pp, cp, mesh, caps: legs(1), t: 0 };
    },
    run({ engine, renderer }, s) {
      const { pp, cp, mesh } = s;
      s.t += 1 / 60;
      const X = new pp.Xf(pp.euler(0.8 * Math.sin(s.t * 0.7), 0, 0), [0, 0, 0]);
      const raw = Array.from({ length: mesh.cols * mesh.rows }, (_, i): [number, number, number] => X.apply([mesh.pos[i * 3]!, mesh.pos[i * 3 + 1]!, mesh.pos[i * 3 + 2]!]));
      const g = cp.refineGrid(raw, mesh.cols, mesh.rows, true, 2, 3);
      const grid = {
        pts: g.pts, cols: g.cols, rows: g.rows, closed: true, layer: 0,
        fill: (k: number, j: number, out: boolean) => (!out ? '#8a8a8a' : j >= g.rows - 4 ? '#e8283c' : k < g.cols / 2 ? '#0b0c0d' : '#f2efe9'),
        outline: { w: 2.5, col: '#0b0c0d' },
        fold: { w: 1.35, col: '#0b0c0d' },
      };
      const limbs = s.caps.map((c) => {
        const a = X.apply(c.a), b = X.apply(c.b);
        return {
          pieces: [0, 1, 2].map((i) => {
            const u0 = i / 3, u1 = (i + 1) / 3, L = (u: number): [number, number, number] => [a[0] + (b[0] - a[0]) * u, a[1] + (b[1] - a[1]) * u, a[2] + (b[2] - a[2]) * u];
            return { a: L(u0), b: L(u1), ra: c.r + (c.rb - c.r) * u0, rb: c.r + (c.rb - c.r) * u1 };
          }),
          pad: 3,
          draw: (ctx: CanvasRenderingContext2D) => {
            ctx.lineCap = 'round';
            ctx.lineWidth = c.r + c.rb;
            ctx.strokeStyle = '#f2efe9';
            ctx.beginPath();
            ctx.moveTo(a[0], a[1]);
            ctx.lineTo(b[0], b[1]);
            ctx.stroke();
          },
        };
      });
      const L = s.layer, c = L.ctx;
      L.clear();
      c.save();
      c.translate(960, 1040);
      c.scale(1.6, 1.6);
      cp.paintCloth(c, [grid], limbs);
      c.restore();
      engine.comp.draw(renderer, L.upload(), s.rt);
    },
    dispose(_, s) {
      s.layer.dispose();
      s.rt.dispose();
    },
  }),
];
