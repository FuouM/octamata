// Benchmark of the GPU figure kit (figure/gpu.ts): 400 capsule impostors (`capsuleFrag` with no parts of its own:
// plain, dashed and elliptic capsules) in one `Surf`, moved each frame, plus 40 picture cards of one `Picture`, drawn
// with `figureSort` through an orthographic camera in device px into a render target with depth. Engine modules load
// with import() in setup (bun test imports this file).
import { defineBench } from '../bench/kit';
import type { EffectBench } from '../bench/types';

const N = 400, CARDS = 40;

export const bench: EffectBench[] = [
  defineBench({
    id: 'figure.capsules',
    kind: 'helper',
    async setup() {
      const [THREE, { makeRT, W, H }, { FigureStyle }, k] = await Promise.all([import('three'), import('../gl'), import('./style'), import('./gpu')]);
      const style = new FigureStyle({
        ink: '#000000', paper: '#ffffff', accent: '#e8283c', tone: (v) => `rgb(${Math.round(255 * v)},${Math.round(255 * v)},${Math.round(255 * v)})`,
        lw: 2.5, lt: 1.35, stitch: { dash: [5, 4], w: 1.55 },
        halftone: { cell: 6, r: 1.15, shade: 0.22, from: 0.35, span: 0.25 },
        sheet: { ink: 0.0035, paper: 0.89 },
      });
      const scene = new THREE.Scene(), cam = new THREE.OrthographicCamera(0, W, 0, H, -20000, 20000);
      const capMat = k.rank(k.shader(k.capsuleFrag(style, ''), THREE.DoubleSide, { uG: { value: 1 }, uLv: { value: 1 }, uAccent: { value: new THREE.Color(...style.bytes.accent) } }), 1);
      const caps = new k.Surf(N * 4, k.quadIndex(N), capMat, null, 'caps');
      const pic = new k.Picture();
      pic.paint([-20, -20, 40, 40], 4, 'disc', (g) => {
        g.beginPath();
        g.arc(0, 0, 16, 0, Math.PI * 2);
        g.fillStyle = style.accent;
        g.fill();
        g.lineWidth = 2.5;
        g.strokeStyle = style.ink;
        g.stroke();
      });
      const cards = new k.Surf(CARDS * 4, k.quadIndex(CARDS), k.shader(k.CARD_FRAG, THREE.DoubleSide, { uPic: { value: pic.tex } }), null, 'cards');
      scene.add(...caps.meshes, ...cards.meshes);
      return { rt: makeRT(), scene, cam, caps, cards, capMat, pic, figureSort: k.figureSort, t: 0 };
    },
    run({ renderer }, s) {
      s.t += 1 / 60;
      const { caps, cards } = s;
      for (let q = 0; q < N; q++) {
        const ax = 80 + (q % 25) * 72, ay = 120 + Math.floor(q / 25) * 58, an = s.t + q * 0.21;
        const L = 40 + 20 * Math.sin(an), dx = Math.cos(an), dy = Math.sin(an), ra = 9, rb = 6, ink = 2.5, R = ra + ink + 3.5;
        const part = q % 7 === 0 ? 9 : q % 11 === 0 ? 10 : 0;
        const corners = [[-R, -R], [R, -R], [R, L + R], [-R, L + R]];
        for (let i = 0; i < 4; i++) {
          const cx = corners[i]![0]!, cy = corners[i]![1]!, v = q * 4 + i;
          caps.p(v, ax - dy * cx + dx * cy, ay + dx * cx + dy * cy, cy < 0 ? 0 : 20);
          caps.c(v, [1, 1, 1]);
          caps.a(v, cx, cy, 20, part);
          caps.a(v, ra, rb, L, ink, caps.aux2);
          caps.a(v, 5, 4, 0, 0, caps.aux3);
        }
      }
      caps.done();
      for (let q = 0; q < CARDS; q++) {
        const x = 100 + q * 44, y = 980 + 30 * Math.sin(s.t + q);
        [[0, 0], [1, 0], [1, 1], [0, 1]].forEach(([u, v], i) => {
          cards.p(q * 4 + i, x + 40 * u!, y + 40 * v!, 40);
          cards.a(q * 4 + i, u!, v!, 0, 0);
        });
      }
      cards.done();
      renderer.setOpaqueSort(s.figureSort);
      renderer.setRenderTarget(s.rt);
      renderer.clear();
      renderer.render(s.scene, s.cam);
      renderer.setRenderTarget(null);
      renderer.setOpaqueSort(null);
    },
    dispose(_, s) {
      s.rt.dispose();
      s.caps.geo.dispose();
      s.cards.geo.dispose();
      s.capMat.dispose();
      s.pic.tex.dispose();
    },
  }),
];
