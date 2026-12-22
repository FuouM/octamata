// Benchmarks of the head (figure/head.ts), on a plain sculpted test head (`HEAD`: an egg with a nose, lips and a
// chin, ears): 8 heads a frame, turning and nodding. `figure.head2d`: the face patch with its shades (`paintHead2d`),
// the nose (`paintNose2d`) and the neck (`paintNeck2d`) on Canvas2D. `figure.headgl`: the sculpted mesh with its skin
// shader (the nose tick, the blush) and the ears (`addHead`, the geometries made once), placed on each head and drawn
// into a target. Engine modules load with import() in setup (bun test imports this file).
import { defineBench } from '../bench/kit';
import type { EffectBench } from '../bench/types';
import type { Group, ShaderMaterial } from 'three';
import type { HeadDef } from './head';

const N = 8;
const RINGS = [
  { y: -200, rx: 12, rz: 14, z0: -4 }, { y: -184, rx: 46, rz: 50, z0: -4 }, { y: -150, rx: 60, rz: 62, z0: -3 },
  { y: -110, rx: 58, rz: 56, z0: -1 }, { y: -80, rx: 46, rz: 46, z0: 1 }, { y: -58, rx: 22, rz: 28, z0: 4 }, { y: -50, rx: 2, rz: 4, z0: 6 },
];
const INK: [number, number, number] = [0.0035, 0.0035, 0.0035], PAPER: [number, number, number] = [0.89, 0.89, 0.89];

/** The test head: its numbers only (its lathe is made in setup). */
const head = (L: HeadDef['flat']['lathe'], neck: HeadDef['flat']['lathe']): HeadDef => ({
  flat: {
    lathe: L, patch: { span: 1.3, top: { y: -160, drop: 40, from: 0.9, span: 0.5 }, chin: -50, n: 24 }, fill: 'paper',
    shades: [{ outline: [[-56, -162], [56, -162], [56, -130], [0, -124], [-56, -130]], fill: 0.86 }, { view: [-100, -50, Math.PI / 2 - 0.34, Math.PI / 2], fill: 0.92 }],
  },
  gpu: {
    rings: RINGS,
    cheek: { k: 2.5, f: [['phi', 'g', 0.7, 0.4], ['y', 'g', -80, 14]] },
    tuck: { k: 8, f: [['phi', 's', 1.15, 0.9], ['y', 's', -84, 30]] },
    front: 1.45,
    sculpt: [
      { k: -3, f: [['phi', 'g', 0.5, 0.25], ['y', 'g', -112, 12]] },
      { nose: { y: [-110, -88], tip: -96, from: -110, to: -89, pow: [1.5, 1.2], k: 6, narrow: [[0.75, 0.11], [0.25, 0.2]] } },
      { k: 0.8, f: [['y', 'g', -76, 2], ['phi', 'g', 0, 0.18]] },
      { k: 1, f: [['y', 'g', -56, 4], ['phi', 'g', 0, 0.34]] },
    ],
    side: [{ k: 2.5, f: [['y', 'g', -150, 26], ['phi', 'g', 0, 0.7]] }, { k: 4, f: [['phi', 's', 2, 0.9]] }],
    morph: [0.42, 0.92],
    mesh: { cols: 72, rows: [[-200, -120, 8], [-120, -50, 30]] },
    shade: { centre: [0, -125, -16], front: [1.35, 0.5], sphere: [0.88, 0.35], geo: [0.12, 0.65] },
    noseHull: { phi: 0.14, y: [-110, -88], soft: 4, fade: [0.16, 0.4] },
    chin: { at: [0, -49.8, 6], side: -1 },
    ears: {
      path: [[0, -14], [10, -15, 14, -7, 12, 2], [11, 11, 5, 16, 0, 14], [-2, 13, -2, -12, 0, -14]],
      extrude: { depth: 4, bevelEnabled: true, bevelThickness: 1.8, bevelSize: 1.6, bevelSegments: 2, curveSegments: 12 },
      turn: [['y', -0.35]], at: [58, -108, -16], look: { light: [-0.32, 0.52, 0.79], lit: PAPER, shade: [0.75, 0.75, 0.75], step: 0.25 }, hull: 0.85,
    },
    skin: {
      light: [-0.32, 0.52, 0.79], ink: INK, paper: PAPER, bangShade: [0.7, 0.7, 0.7], sideShade: [0.78, 0.78, 0.78], accent: [0.8, 0.02, 0.05],
      bangs: { mid: -130, edge: -136, at: 24, side: -130, span: 36 }, cel: { ndl: 0.24, below: -120 },
    },
  },
  neck: { lathe: neck, bottom: 0, fill: 'paper', shade: { to: -40, fill: 0.84 }, flat: { top: -60 }, gpu: { top: -60, cols: 16, rows: 4 } },
  anchors: {},
  collision: { center: [0, -125, -8], radii: [64, 80, 66] },
});

export const bench: EffectBench[] = [
  defineBench({
    id: 'figure.head2d',
    kind: 'helper',
    async setup() {
      const [gl, puppet, H, ink, m] = await Promise.all([import('../gl'), import('../puppet'), import('./head'), import('./ink'), import('./mannequin')]);
      const L = new puppet.Lathe(RINGS.map((r) => ({ y: r.y, a: r.rx, b: r.rz, z: r.z0 })));
      const def = head(L, new puppet.Lathe([{ y: -60, a: 14, b: 13 }, { y: 0, a: 15, b: 14 }]));
      const nose = { bridge: { y: -110, lift: 0.5 }, tip: { y: -96, lift: 5.8, min: 0.18 }, base: { y: -90, lift: 0.5 }, facing: -0.2, profile: 0.28, line: { w: 1.6, grow: 1.15, k: 0.75 }, tick: { pts: [[-0.6, -2], [0.8, 1]] as [number, number][], w: 1.4 } };
      return { layer: new gl.Layer2D(), puppet, H, k: ink.inkAt(m.MANNEQUIN_STYLE, 2), def, nose, t: 0 };
    },
    run(_ctx, s) {
      s.t += 1 / 60;
      s.layer.clear('#f4f1ea');
      const c = s.layer.ctx;
      for (let i = 0; i < N; i++) {
        const X = new s.puppet.Xf(s.puppet.euler(0.6 * Math.sin(s.t + i), 0.2 * Math.sin(s.t * 0.7 + i), 0));
        c.save();
        c.translate(120 + i * 230, 800);
        c.scale(2, 2);
        s.H.paintNeck2d(c, s.k, s.def.neck!, X);
        s.H.paintHead2d(c, s.k, s.def.flat, X);
        s.H.paintNose2d(c, s.k, s.nose, s.def.flat.lathe, X);
        c.restore();
      }
      s.layer.upload();
    },
    dispose(_ctx, s) {
      s.layer.dispose();
    },
  }),
  defineBench({
    id: 'figure.headgl',
    kind: 'stage',
    async setup({ renderer }) {
      const [THREE, gl, puppet, H] = await Promise.all([import('three'), import('../gl'), import('../puppet'), import('./head')]);
      const L = new puppet.Lathe(RINGS.map((r) => ({ y: r.y, a: r.rx, b: r.rz, z: r.z0 })));
      const def = head(L, new puppet.Lathe([{ y: -60, a: 14, b: 13 }, { y: 0, a: 15, b: 14 }]));
      const scene = new THREE.Scene(), heads: { g: Group; skin: ShaderMaterial }[] = [];
      for (let i = 0; i < N; i++) {
        const g = new THREE.Group();
        const h = H.addHead(def, g, 1.6, {
          nose: { fade: [0.18, 0.42], phi: 0.14, y: [-102, -90], at: -96, slope: 0.28, w: 0.78, h: 2.2 },
          blush: { min: 0.22, u: [0.28, 0.92], y: [-92, -76], at: [0.58, -84], w: 0.22, h: 5.4, wash: 0.14, hatch: { k: 52, slope: 0.42, period: 4.2, w: 0.68, h: 0.68, x: 0.78 } },
        });
        g.position.set(120 + i * 230, 540, 0);
        g.scale.set(2, -2, 2);
        scene.add(g);
        heads.push({ g, skin: h.skin });
      }
      const cam = new THREE.OrthographicCamera(0, gl.PW, gl.PH, 0, -2000, 2000);
      const out = new THREE.WebGLRenderTarget(gl.PW, gl.PH, { type: THREE.HalfFloatType });
      return { renderer, scene, cam, heads, out, t: 0 };
    },
    run(_ctx, s) {
      s.t += 1 / 60;
      s.heads.forEach((h, i) => {
        h.g.rotation.set(0.2 * Math.sin(s.t * 0.7 + i), 0.6 * Math.sin(s.t + i), 0);
        h.skin.uniforms.uBlush!.value = 0.5 + 0.5 * Math.sin(s.t * 2 + i);
      });
      s.renderer.setRenderTarget(s.out);
      s.renderer.render(s.scene, s.cam);
      s.renderer.setRenderTarget(null);
    },
    dispose(_ctx, s) {
      s.out.dispose();
    },
  }),
];
