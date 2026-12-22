// Benchmark of the XPBD cloth solver (cloth.ts): a pleated skirt solved over two lifting thighs (squat/rise) and
// drawn as a mesh into a Layer2D, uploaded and sampled. `cloth.layers`: the skirt and a longer tail over it, the tail
// pushed out of the solved skirt along its own normals (`innerSteep`), the solve of a layered costume. CPU only.
// Engine modules load with import() in setup (bun test imports this file).
import { defineBench } from './bench/kit';
import type { EffectBench } from './bench/types';

/** Two thighs that lift and spread with d (0..1) over the replay u, as tapered capsules. */
async function thighs() {
  const dr = await import('./drape');
  return (d: number) => (u: number) => {
    const lift = 1.35 * d * u, spread = 0.35 * d * u;
    return ([-1, 1] as const).flatMap((side) => {
      const hip: [number, number, number] = [side * 26, 36, 0];
      const knee: [number, number, number] = [
        hip[0] + side * Math.sin(spread) * Math.cos(lift) * 118,
        hip[1] + Math.cos(spread) * Math.cos(lift) * 118,
        Math.sin(lift) * 118,
      ];
      return dr.taper(hip, knee, 25, 18, 1);
    });
  };
}

export const bench: EffectBench[] = [
  defineBench({
    id: 'cloth.skirt',
    kind: 'helper',
    async setup() {
      const [{ Layer2D, makeRT }, pp, dr, cl] = await Promise.all([
        import('./gl'),
        import('./puppet'),
        import('./drape'),
        import('./cloth'),
      ]);
      const skirt = new pp.Lathe([
        { y: 0, a: 46, b: 36 },
        { y: 52, a: 65, b: 53 },
        { y: 104, a: 84, b: 70 },
      ]);
      const rest = cl.latheMesh(skirt, { cols: 32, rows: 8, pleatDepth: 3, hemRows: 2 });
      return { layer: new Layer2D(), rt: makeRT(), rest, pp, dr, cl, t: 0 };
    },
    run({ engine, renderer }, s) {
      const { cl, dr, rest } = s;
      s.t += 1 / 60;
      const d = 0.5 - 0.5 * Math.cos(s.t * 2.4);
      const motion = (u: number) => {
        const lift = 1.35 * d * u, spread = 0.35 * d * u;
        return ([-1, 1] as const).flatMap((side) => {
          const hip: [number, number, number] = [side * 26, 36, 0];
          const knee: [number, number, number] = [
            hip[0] + side * Math.sin(spread) * Math.cos(lift) * 118,
            hip[1] + Math.cos(spread) * Math.cos(lift) * 118,
            Math.sin(lift) * 118,
          ];
          return dr.taper(hip, knee, 25, 18, 1);
        });
      };
      const mesh = cl.solveCloth(rest, motion, { margin: 5 });
      const L = s.layer, c = L.ctx, K = mesh.cols, J = mesh.rows, pos = mesh.pos;
      L.clear();
      c.save();
      c.translate(960, 460);
      c.scale(3, 3);
      c.fillStyle = '#e8c547';
      c.strokeStyle = '#0b0c0d';
      c.lineWidth = 0.8;
      for (let j = 0; j + 1 < J; j++) {
        for (let k = 0; k < K; k++) {
          const k1 = (k + 1) % K;
          const i0 = (j * K + k) * 3, i1 = (j * K + k1) * 3;
          const i2 = ((j + 1) * K + k1) * 3, i3 = ((j + 1) * K + k) * 3;
          c.beginPath();
          c.moveTo(pos[i0]!, pos[i0 + 1]!);
          c.lineTo(pos[i1]!, pos[i1 + 1]!);
          c.lineTo(pos[i2]!, pos[i2 + 1]!);
          c.lineTo(pos[i3]!, pos[i3 + 1]!);
          c.closePath();
          c.fill();
          c.stroke();
        }
      }
      c.restore();
      engine.comp.draw(renderer, L.upload(), s.rt);
    },
    dispose(_, s) {
      s.layer.dispose();
      s.rt.dispose();
    },
  }),
  defineBench({
    id: 'cloth.layers',
    kind: 'helper',
    async setup() {
      const [pp, cl, motionOf] = await Promise.all([import('./puppet'), import('./cloth'), thighs()]);
      const skirt = cl.latheMesh(new pp.Lathe([{ y: 0, a: 46, b: 36 }, { y: 52, a: 65, b: 53 }, { y: 104, a: 84, b: 70 }]), { cols: 24, rows: 6, pleatDepth: 4.5, hemRows: 2 });
      const tail = cl.latheMesh(new pp.Lathe([{ y: 0, a: 50, b: 40 }, { y: 70, a: 76, b: 64 }, { y: 140, a: 98, b: 84 }]), { cols: 10, rows: 9, hemRows: 1 });
      return { cl, motionOf, layers: [skirt, tail], t: 0, sink: 0 };
    },
    run(_ctx, s) {
      s.t += 1 / 60;
      const out = s.cl.solveLayers(s.layers, s.motionOf(0.5 - 0.5 * Math.cos(s.t * 2.4)), { steps: 10, innerSteep: 0.3 });
      s.sink += out[1]!.pos[5]!;
    },
  }),
];
