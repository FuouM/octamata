// A figure surface (`FigureSurface` of `figure/show`) of a Canvas2D layer with GPU figures between its cuts. A
// figure that draws on the GPU (`CharacterGL` of `figure/character`) cuts the layer where it draws: what the canvas
// holds so far becomes a layer of its own, the canvas starts empty, and the figures of the cut go between the two. So
// what a caller draws on the canvas after the figure (the bones of `pve rig show`) shows over it.
//   begin  clears the canvas and the figures of the frame before, and gives the context
//   cut    makes a cut for a kind of GPU figures (`GpuFigures`) and gives its index
//   end    composites the cuts, their figures and the canvas (device px, rows top down, premultiplied sRGB bytes)
//          and writes it into the target in linear colour with straight alpha (alpha 0 where nothing was drawn)
import * as THREE from 'three';
import { FSPass, Layer2D } from '../gl';
import type { FigureSurface } from './show';

/** GPU figures drawn between the cuts of a `FigureLayer`. `render` draws the figures of cut `cut` into `target`
 *  (device px, rows top down, premultiplied sRGB bytes) over what it holds; `clear` drops them for the next frame. */
export interface GpuFigures {
  render(target: THREE.WebGLRenderTarget, cut: number): void;
  clear(): void;
}

const OVER_FRAG = /* glsl */ `uniform sampler2D src; void main() { fragColor = texture(src, vUv); }`;
/** The composite to the target: rows flipped to the GL order, alpha divided out, sRGB decoded. */
const OUT_FRAG = /* glsl */ `
uniform sampler2D src;
void main() {
  vec4 c = texture(src, vec2(vUv.x, 1.0 - vUv.y));
  vec3 s = c.a > 0.0 ? clamp(c.rgb / c.a, 0.0, 1.0) : vec3(0.0);
  fragColor = vec4(mix(s / 12.92, pow((s + 0.055) / 1.055, vec3(2.4)), step(0.04045, s)), c.a);
}`;

const LAYERS = new WeakMap<CanvasRenderingContext2D, FigureLayer>();

/** The figure layer whose canvas `c` is (none for another canvas). */
export const figureLayerOf = (c: CanvasRenderingContext2D): FigureLayer | null => LAYERS.get(c) ?? null;

/** A canvas texture as the composite reads it: premultiplied, top row first, the canvas's sRGB bytes. */
function canvasTexture(cv: HTMLCanvasElement): THREE.CanvasTexture {
  const tex = new THREE.CanvasTexture(cv);
  tex.premultiplyAlpha = true;
  tex.flipY = false;
  tex.minFilter = THREE.LinearFilter;
  tex.generateMipmaps = false;
  return tex;
}

/** A Canvas2D layer (1920 x 1080 units) with GPU figures between its cuts (see the header). */
export class FigureLayer implements FigureSurface {
  readonly layer = new Layer2D();
  private cuts: { tex: THREE.CanvasTexture; figs: GpuFigures }[] = [];
  private n = 0;
  private top: THREE.CanvasTexture;
  private comp: THREE.WebGLRenderTarget;
  private over = new FSPass(OVER_FRAG, { src: { value: null } }, { blending: THREE.CustomBlending, transparent: true });
  private out = new FSPass(OUT_FRAG, { src: { value: null } });

  constructor(readonly renderer: THREE.WebGLRenderer) {
    const cv = this.layer.canvas;
    this.top = canvasTexture(cv);
    this.comp = new THREE.WebGLRenderTarget(cv.width, cv.height, { type: THREE.UnsignedByteType, format: THREE.RGBAFormat, samples: 4, depthBuffer: true });
    const m = this.over.mat;
    m.blendSrc = m.blendSrcAlpha = THREE.OneFactor;
    m.blendDst = m.blendDstAlpha = THREE.OneMinusSrcAlphaFactor;
    LAYERS.set(this.layer.ctx, this);
  }

  begin(): CanvasRenderingContext2D {
    for (const f of new Set(this.cuts.slice(0, this.n).map((L) => L.figs))) f.clear();
    this.n = 0;
    this.layer.clear();
    const c = this.layer.ctx;
    c.lineCap = 'round';
    c.lineJoin = 'round';
    return c;
  }

  /** Cut the layer under the GPU figures `figs` (see the header). Returns the cut index for `GpuFigures.render`. */
  cut(figs: GpuFigures): number {
    let L = this.cuts[this.n];
    if (!L) this.cuts.push((L = { tex: canvasTexture(this.layer.canvas), figs }));
    L.figs = figs;
    L.tex.needsUpdate = true;
    this.renderer.initTexture(L.tex);
    const c = this.layer.ctx;
    c.save();
    c.setTransform(1, 0, 0, 1, 0, 0);
    c.globalAlpha = 1;
    c.globalCompositeOperation = 'source-over';
    c.clearRect(0, 0, this.layer.canvas.width, this.layer.canvas.height);
    c.restore();
    return this.n++;
  }

  end(out: THREE.WebGLRenderTarget) {
    const r = this.renderer, keepC = new THREE.Color(), keepA = r.getClearAlpha();
    r.getClearColor(keepC);
    r.setClearColor(0x000000, 0);
    r.setRenderTarget(this.comp);
    r.clear(true, true, true);
    r.setClearColor(keepC, keepA);
    for (let i = 0; i < this.n; i++) {
      const L = this.cuts[i]!;
      this.over.u.src!.value = L.tex;
      this.over.render(r, this.comp);
      L.figs.render(this.comp, i);
    }
    this.top.needsUpdate = true;
    this.over.u.src!.value = this.top;
    this.over.render(r, this.comp);
    this.out.u.src!.value = this.comp.texture;
    this.out.render(r, out);
  }

  dispose() {
    this.layer.dispose();
    this.top.dispose();
    for (const L of this.cuts) L.tex.dispose();
    this.comp.dispose();
    this.over.dispose();
    this.out.dispose();
  }
}
