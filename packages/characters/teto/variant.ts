// Teto's variant part (`@pve/engine/figure/part`): a variant's genes (`TetoPose.geneHair`, `geneLegs`, `geneStamp`
// of `genes.ts`) and a scene's own drawings (`TetoPose.hair`, `under`, `hips`, `over`; a scene's `hair` replaces
// `geneHair`, its `under` replaces `geneLegs`). Canvas2D: what grows in place of the drills behind her (-0.1) and over
// her head (3.01), as her drills draw; the legs (`under` or `geneLegs`) join the depth-sorted pass of her cloth
// (`cloth`) as a member when they name colliders (`underCaps`), else they draw behind her skirts; `hips` in front of
// the skirts, under her front arm; `over` and the stamp over her head in head space. GPU: the genes are geometry
// (`genesgl.ts`); a scene's drawings are painted on pictures in figure space (`VARIANT_BOX`), at the depths of the 2D
// order (the hair behind all of her and in front of the head, `HAIR_DEPTH`; the legs at the depth of her pelvis;
// `hips` in front of the skirt, `HIPS_FRONT`), painted again only when a drawing or its transform changes
// (`drawKey`).
import * as THREE from 'three';
import type { Xf } from '@pve/engine/puppet';
import { CARD_FRAG, Picture, shader } from '@pve/engine/figure/gpu';
import { HAIR_DEPTH, type Part, type PartPiece } from '@pve/engine/figure/part';
import type { TetoPose } from './character';
import { paintGeneHair2d, paintGeneLegs2d, paintStamp2d } from './genes';
import { buildGenes, poseGenes, type GenesGL } from './genesgl';

/** The box (figure units: x, y, w, h) of a variant's pictures: all of her, and room round her. */
const VARIANT_BOX = [-480, -1280, 960, 1400] as const;

/** A variant's state: the head and pelvis transforms and the pose (its genes and drawings). */
interface VariantState { H: Xf; pelvis: Xf; p: TetoPose }

/** The pictures of a scene's drawings by slot, and the gene meshes, of one figure instance. */
interface VariantGL { pics: Map<string, { pic: Picture; mat: THREE.ShaderMaterial }>; genes: GenesGL }

/** A number for each drawing function (a scene that makes its drawing anew on each frame gets a new number). */
const drawIds = new WeakMap<object, number>();
let lastDrawId = 0;
/** The key of a picture: its drawing functions and the transform they draw with. A drawing is a pure function of its
 *  transform, so the picture is painted again only when one of them changes. */
function drawKey(fns: readonly (object | undefined)[], X: Xf, kc: number): string {
  const ids = fns.map((fn) => {
    if (!fn) return 0;
    let id = drawIds.get(fn);
    if (id === undefined) drawIds.set(fn, (id = ++lastDrawId));
    return id;
  });
  return `${ids.join(',')}|${X.m.join(',')}|${X.t.join(',')}|${kc}`;
}

/** The ring of the skirt that `hips` draws in front of (pelvis space: y, half widths x and z), a little outside the
 *  pleated skirt at its belt (74 x 49 at y -504). */
const HIPS_FRONT = [-505, 96, 68] as const;

/** A variant's genes and a scene's drawings (see the header). */
export const variantPart: Part<TetoPose, VariantState> = {
  name: 'variant',
  solve: (f) => ({ H: f.R.b.head, pelvis: f.R.b.pelvis, p: f.p }),
  pieces: (s) => {
    const p = s.p, out: PartPiece[] = [];
    if (p.hide?.drills && p.geneHair && !p.hair) {
      out.push({ order: -0.1, tag: { part: 'gene', side: 0, layer: 0 }, i: 3 }, { order: 3.01, tag: { part: 'gene', side: 0, layer: 3 }, i: 4 });
    }
    if (p.hide?.legs && (p.under || p.geneLegs)) {
      const sort = (p.underCaps?.(s.pelvis) ?? []).map((cp) => ({ a: cp.a, b: cp.b, ra: cp.r, rb: cp.rb ?? cp.r }));
      const tag = { part: 'under', side: 0 as const, layer: 1 };
      out.push(sort.length ? { order: 1, tag, i: 0, join: { pass: 'cloth', member: 'under', sort } } : { order: 0.99, tag, i: 0 });
    }
    if (p.hips) out.push({ order: 2.49, tag: { part: 'hips', side: 0, layer: 2 }, i: 2 });
    if (p.over) out.push({ order: 3.02, tag: { part: 'over', side: 0, layer: 3 }, i: 1 });
    if (p.geneStamp) out.push({ order: 3.02, tag: { part: 'stamp', side: 0, layer: 3 }, i: 5 });
    return out;
  },
  paint2d: (c, k, s, piece) => {
    const p = s.p;
    if (piece.i === 0) {
      if (p.under) p.under(c, s.pelvis);
      else paintGeneLegs2d(c, k.style, p.geneLegs!, s.pelvis);
      return;
    }
    if (piece.i === 2) {
      p.hips!(c, s.pelvis);
      return;
    }
    if (piece.i === 3 || piece.i === 4) {
      paintGeneHair2d(c, k.style, p.geneHair!, s.H, piece.i === 4);
      return;
    }
    c.save();
    c.transform(...s.H.affine());
    if (piece.i === 1) p.over!(c);
    else paintStamp2d(c, k.style);
    c.restore();
  },
  gpu: {
    build: ({ style, group }): VariantGL => ({ pics: new Map(), genes: buildGenes(style, group) }),
    update: (h, s, f) => {
      const { pics, genes } = h as VariantGL, p = s.p;
      poseGenes(genes, p, s.H, s.pelvis, f);
      if (!(p.hair || p.under || p.hips || p.over)) return;
      const swap = p.hide?.drills ? p.hair : undefined, d = f.ch.get(HAIR_DEPTH)!;
      const kc = Math.min(1.5, Math.max(0.3, f.px)), B = VARIANT_BOX;
      // a drawing on a picture in figure space at depth z (the drawings take the line weights of the figure's scale,
      // and the halftone without smoothing, as the 2D draws them)
      const variant = (slot: string, z: number, key: string, paint: (g: CanvasRenderingContext2D) => void) => {
        let v = pics.get(slot);
        if (!v) {
          const pic = new Picture();
          pics.set(slot, (v = { pic, mat: shader(CARD_FRAG, THREE.DoubleSide, { uPic: { value: pic.tex } }) }));
        }
        v.pic.paint(B, kc, key, (g) => {
          g.imageSmoothingEnabled = false;
          paint(g);
        });
        const q = f.surf(slot, 4, () => [0, 1, 2, 0, 2, 3], v.mat, false);
        [[0, 0], [1, 0], [1, 1], [0, 1]].forEach(([u, w], i) => {
          q.p(i, B[0] + u! * B[2], B[1] + w! * B[3], z);
          q.a(i, u!, w!, 0, 0);
        });
        q.done();
      };
      if (swap) variant('variantHairBack', d.back - 2, drawKey([swap], s.H, kc), (g) => swap(g, s.H, false));
      if (p.hide?.legs && p.under) variant('variantUnder', s.pelvis.apply([0, -470, 0])[2], drawKey([p.under], s.pelvis, kc), (g) => p.under!(g, s.pelvis));
      if (p.hips) {
        const [y, a, b] = HIPS_FRONT;
        let z = -Infinity;
        for (let i = 0; i < 16; i++) z = Math.max(z, s.pelvis.apply([Math.sin(i * Math.PI / 8) * a, y, Math.cos(i * Math.PI / 8) * b])[2]);
        variant('variantHips', z + 2, drawKey([p.hips], s.pelvis, kc), (g) => p.hips!(g, s.pelvis));
      }
      if (swap || p.over) {
        variant('variantFront', d.front + 2, drawKey([swap, p.over], s.H, kc), (g) => {
          swap?.(g, s.H, true);
          if (p.over) {
            g.save();
            g.transform(...s.H.affine());
            p.over(g);
            g.restore();
          }
        });
      }
    },
  },
};
