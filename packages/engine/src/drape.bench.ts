// Benchmark of the garment drape (drape.ts): one skirt a frame draped over two thighs and two shins that squat and
// rise, the way a figure drapes its skirt, then its front and back halves drawn as lathe patches into a Layer2D,
// uploaded and sampled. `drape.strap`: a strap and a loop a frame hung over that draped skirt and the legs
// (`hangStrap`), drawn as ribbons. Engine modules load with import() in setup (bun test imports this file).
import { defineBench } from './bench/kit';
import type { EffectBench } from './bench/types';

export const bench: EffectBench[] = [
  defineBench({
    id: 'drape.skirt',
    kind: 'helper',
    async setup() {
      const [{ Layer2D, makeRT }, pp, dr] = await Promise.all([import('./gl'), import('./puppet'), import('./drape')]);
      const skirt = new pp.Lathe([{ y: -536, a: 65, b: 43 }, { y: -482, a: 96, b: 68 }, { y: -426, a: 122, b: 88 }]);
      return { layer: new Layer2D(), rt: makeRT(), skirt, pp, dr, t: 0 };
    },
    run({ engine, renderer }, s) {
      const { pp, dr, skirt } = s;
      s.t += 1 / 60;
      // a squat that goes down and up, the figure turning
      const d = 0.5 - 0.5 * Math.cos(s.t * 2.4), X = new pp.Xf(pp.euler(0.6 * Math.sin(s.t * 0.7), 0.1 * d, 0), [0, 150 * d, 0]);
      const caps = ([-1, 1] as const).flatMap((k) => {
        const hip = X.apply([k * 58, -505, 0]), knee: [number, number, number] = [k * (110 + 150 * d), -290 + 40 * d, 60 * d], ankle: [number, number, number] = [k * (120 + 40 * d), -60, 0];
        return [...dr.taper(hip, knee, 26, 18.5), ...dr.taper(knee, ankle, 18.5, 12.8)];
      });
      const D = new dr.DrapedLathe(skirt, X, caps, { margin: 8 });
      const L = s.layer, c = L.ctx;
      L.clear();
      c.save();
      c.translate(960, 1040);
      c.scale(0.9, 0.9);
      const fill = (ps: (readonly number[])[][], col: string) => {
        c.fillStyle = col;
        for (const p of ps) {
          c.beginPath();
          pp.trace(c, p);
          c.fill();
          c.stroke();
        }
      };
      c.lineWidth = 2.5;
      c.strokeStyle = '#0b0c0d';
      const ring: [number, number][] = [[-Math.PI, -536], [Math.PI, -536], [Math.PI, -426], [-Math.PI, -426]];
      fill(D.patch(X, ring, { back: true }), '#8a8a8a');
      fill(D.patch(X, [[-Math.PI, -536], [0, -536], [0, -426], [-Math.PI, -426]]), '#0b0c0d');
      fill(D.patch(X, [[0, -536], [Math.PI, -536], [Math.PI, -426], [0, -426]]), '#f2efe9');
      c.restore();
      engine.comp.draw(renderer, L.upload(), s.rt);
    },
    dispose(_, s) {
      s.layer.dispose();
      s.rt.dispose();
    },
  }),
  defineBench({
    id: 'drape.strap',
    kind: 'helper',
    async setup() {
      const [{ Layer2D, makeRT }, pp, dr] = await Promise.all([import('./gl'), import('./puppet'), import('./drape')]);
      const skirt = new pp.Lathe([{ y: -536, a: 65, b: 43 }, { y: -482, a: 96, b: 68 }, { y: -426, a: 122, b: 88 }]);
      return { layer: new Layer2D(), rt: makeRT(), skirt, pp, dr, t: 0 };
    },
    run({ engine, renderer }, s) {
      const { pp, dr, skirt } = s;
      s.t += 1 / 60;
      const d = 0.5 - 0.5 * Math.cos(s.t * 2.4), X = new pp.Xf(pp.euler(0.6 * Math.sin(s.t * 0.7), 0.1 * d, 0), [0, 150 * d, 0]);
      const caps = ([-1, 1] as const).flatMap((k) => {
        const hip = X.apply([k * 58, -505, 0]), knee: [number, number, number] = [k * (110 + 150 * d), -290 + 40 * d, 60 * d], ankle: [number, number, number] = [k * (120 + 40 * d), -60, 0];
        return [...dr.taper(hip, knee, 26, 18.5), ...dr.taper(knee, ankle, 18.5, 12.8)];
      });
      const D = new dr.DrapedLathe(skirt, X, caps, { margin: 8 }), Xi = X.inv();
      const hang = { bodies: [dr.latheBody(D, 3.5)], limbs: caps.map((c) => ({ ...c, a: Xi.apply(c.a), b: Xi.apply(c.b) })), lift: 5 };
      const down = Xi.dir([0.2 * Math.sin(s.t * 3), 1, 0]);
      const strap = dr.hangStrap({ a: [18, -594, 46], length: 189, n: 16, down, ...hang });
      const loop = dr.hangStrap({ a: [34, -596, 40], b: [44, -596, -40], length: 460, n: 26, down, ...hang });
      const L = s.layer, c = L.ctx;
      L.clear();
      c.save();
      c.translate(960, 1040);
      c.scale(0.9, 0.9);
      c.lineWidth = 12;
      c.strokeStyle = '#e8283c';
      for (const pts of [strap, loop]) {
        c.beginPath();
        pp.trace(c, pts.map((p) => X.apply(p)));
        c.stroke();
      }
      c.restore();
      engine.comp.draw(renderer, L.upload(), s.rt);
    },
    dispose(_, s) {
      s.layer.dispose();
      s.rt.dispose();
    },
  }),
];
