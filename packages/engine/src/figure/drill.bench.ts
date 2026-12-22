// Benchmark of a drill (figure/drill.ts) alone: `figure.drill2d` paints 6 helix drills a frame on Canvas2D
// (`paintDrill2d`), two closed, two half open, two open into a spiral (the most segments), spinning.
// `figure.drill2d.gpu` paints the same drills as the GPU ribbon (`DrillPaint.gpu`: hard dots, the halves of each
// segment in depth order, the bands) with the inside of the funnel (`DrillPaint.funnel`). Engine modules load with
// import() in setup (bun test imports this file).
import { defineBench } from '../bench/kit';
import type { EffectBench } from '../bench/types';
import type { Layer2D } from '../gl';
import type * as DrillModule from './drill';
import type { DrillPaint, DrillShape } from './drill';
import type { Ink } from './ink';

const OPEN = [0, 0, 0.5, 0.5, 1, 1];

/** The bench state: the layer, the drill module, the ink, the shape and the time. */
interface State {
  layer: Layer2D;
  d: typeof DrillModule;
  k: Ink;
  shape: DrillShape;
  t: number;
}

async function setup(): Promise<State> {
  const [gl, d, { inkAt }, { MANNEQUIN_STYLE }] = await Promise.all([import('../gl'), import('./drill'), import('./ink'), import('./mannequin')]);
  const shape: DrillShape = {
    turns: 4.5, length: 152, radius: 56, taper: 0.88, tip: 3.2, segments: [48, 72, 92], light: [-0.32, -0.74, 0.58], bend: 72,
    open: { turns: 8.5, segments: 260, length: 1.4, radius: 920, decay: 0.66 },
  };
  return { layer: new gl.Layer2D(), d, k: inkAt(MANNEQUIN_STYLE, 1.2), shape, t: 0 };
}

/** One frame of the 6 drills, each painted with `paint(open)`. */
function frame(s: State, paint: (open: number) => DrillPaint) {
  s.t += 1 / 60;
  const c = s.layer.ctx;
  s.layer.clear('#f4f1ea');
  OPEN.forEach((open, i) => {
    c.save();
    c.translate(200 + i * 300, 300);
    c.scale(1.2, 1.2);
    c.scale(0.2 + 0.8 * (1 - open * 0.8), 0.2 + 0.8 * (1 - open * 0.8));
    s.d.paintDrill2d(c, s.k, s.shape, { fill: 'accent', hollow: 'ink', gloss: 'paper' }, { open, spin: s.t * 3 }, 0.4 + i, 0.2 * Math.sin(s.t), 1.2, paint(open));
    c.restore();
  });
  s.layer.upload();
}

export const bench: EffectBench[] = [
  defineBench({
    id: 'figure.drill2d',
    kind: 'helper',
    setup,
    run: (_ctx, s) => frame(s, () => ({})),
    dispose: (_ctx, s) => s.layer.dispose(),
  }),
  defineBench({
    id: 'figure.drill2d.gpu',
    kind: 'helper',
    setup,
    run: (_ctx, s) => frame(s, (open) => ({ gpu: { k: 1 - open, w: 2.2 }, funnel: true })),
    dispose: (_ctx, s) => s.layer.dispose(),
  }),
];
