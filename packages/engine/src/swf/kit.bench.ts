// The benches of the package swfkit (swfkit/bench/*) in the pve bench contract: pve gives the full frame. swf.draw
// draws into a full-frame Layer2D and uploads it; swf.gpu and swf.library draw into a full-frame target.
// Engine modules load with import() in setup (bun test imports this file).
import type { Bench } from 'swfkit/bench/types';
import { bench as draw } from 'swfkit/bench/draw';
import { bench as gpu } from 'swfkit/bench/gpu';
import { bench as library } from 'swfkit/bench/library';
import { bench as saffron } from 'swfkit/bench/saffron';
import { defineBench } from '../bench/kit';
import type { EffectBench } from '../bench/types';

/** A WebGL bench of swfkit that draws into a full-frame target. */
function webgl<S>(b: Bench<'webgl', S>): EffectBench {
  return defineBench({
    id: b.id,
    kind: 'helper',
    async setup({ renderer }) {
      const { makeRT, PW, PH } = await import('../gl');
      const rt = makeRT();
      return { rt, kit: await b.setup({ renderer, width: PW, height: PH, target: rt }) };
    },
    run(_, s) {
      b.run(s.kit);
    },
    dispose(_, s) {
      b.dispose(s.kit);
      s.rt.dispose();
    },
  });
}

export const bench: EffectBench[] = [
  defineBench({
    id: draw.id,
    kind: 'helper',
    async setup() {
      const { Layer2D, makeRT, PW, PH } = await import('../gl');
      const layer = new Layer2D(PW, PH, 1);
      return { layer, rt: makeRT(), kit: await draw.setup({ ctx: layer.ctx, width: PW, height: PH }) };
    },
    run({ engine, renderer }, s) {
      s.layer.clear('#000');
      draw.run(s.kit);
      engine.comp.draw(renderer, s.layer.upload(), s.rt);
    },
    dispose(_, s) {
      draw.dispose(s.kit);
      s.layer.dispose();
      s.rt.dispose();
    },
  }),
  webgl(gpu),
  webgl(library),
  defineBench({
    id: saffron.id,
    kind: 'helper',
    setup: () => saffron.setup({}),
    run(_, s) {
      saffron.run(s);
    },
    dispose(_, s) {
      saffron.dispose(s);
    },
  }),
];
