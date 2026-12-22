// The GPU kit of the figure painters: a figure drawn as triangle meshes into an orthographic layer whose camera looks
// along -z at figure space mapped to device px (y down). The depth buffer decides what is in front.
//   meshes    `Surf`: a dynamic mesh with a tint and three aux vectors per vertex (the inputs of the part shaders) and
//             an optional ink hull. `gridIndex`, `quadIndex`, `stripIndex`, `fan` build their indices.
//   shaders   `shader` makes a material on the shared vertex shader `VERT`. `FLAT_FRAG`, `PLAIN_FRAG`, `inkFrag`,
//             `CARD_FRAG` are the plain fragment shaders. `capsuleFrag`: the capsule impostor (limbs, thin lines).
//   order     `rank` and `figureSort`: a draw order that does not depend on what was made before.
//   pictures  `Picture`: a canvas texture of a Canvas2D drawing, painted once per key.
//   pieces    `sheetMat`, `flatten`, `outline`, `placeOn`: cel-shaded three.js models in the figure layer.
//   outlines  `smoothLoop`, `inflate`: 2D outlines for fans of fills and their ink rims. `gridHull`: the ink hull of a
//             lathe grid or a cloth panel.
//   weights   `inkSteps`: the line weight steps of the baked designs and the cards of one draw.
// Colours are sheet bytes (`FigureStyle.bytes`).
import * as THREE from 'three';
import type { Xf } from '../puppet';
import type { FigureStyle, RGB } from './style';

/** A GLSL float literal: an integer gets a `.0`. */
export const glf = (x: number) => (Number.isInteger(x) ? x.toFixed(1) : String(x));

/**
 * The vertex shader of the figure meshes: it passes `tint` and `aux`, `aux2`, `aux3` on (`vTint`, `vAux`, `vAux2`,
 * `vAux3`). vDz: the change of the window depth for one figure unit toward the camera.
 */
export const VERT = /* glsl */ `
in vec3 tint;
in vec4 aux;
in vec4 aux2;
in vec4 aux3;
out vec3 vTint;
out vec4 vAux;
out vec4 vAux2;
out vec4 vAux3;
out float vDz;
void main() {
  vTint = tint;
  vAux = aux;
  vAux2 = aux2;
  vAux3 = aux3;
  mat4 pm = projectionMatrix * modelViewMatrix;
  vec4 p0 = pm * vec4(position, 1.0), p1 = pm * vec4(position + vec3(0.0, 0.0, 1.0), 1.0);
  vDz = 0.5 * (p1.z / p1.w - p0.z / p0.w);
  gl_Position = p0;
}`;
/** A flat shape (a card's silhouette): its colour on both faces. */
export const FLAT_FRAG = /* glsl */ `
in vec3 vTint;
out vec4 fragColor;
void main() { fragColor = vec4(vTint, 1.0); }`;
/** Its colour on the front face, `uBack` on the back face. */
export const PLAIN_FRAG = /* glsl */ `
uniform vec3 uBack;
in vec3 vTint;
out vec4 fragColor;
void main() { fragColor = vec4(gl_FrontFacing ? vTint : uBack, 1.0); }`;
/** The style's ink (an ink hull). */
export const inkFrag = (style: FigureStyle) => /* glsl */ `
out vec4 fragColor;
void main() { fragColor = vec4(${style.bytes.ink.map(glf).join(', ')}, 1.0); }`;
/** A picture card (`Picture`, aux.xy its texture coordinates): its alpha cut at 0.5, its colour unpremultiplied. */
export const CARD_FRAG = /* glsl */ `
uniform sampler2D uPic;
in vec4 vAux;
out vec4 fragColor;
void main() {
  vec4 pic = texture(uPic, vAux.xy);
  if (pic.a < 0.5) discard;
  fragColor = vec4(pic.rgb / pic.a, 1.0);
}`;

/** The capsule impostor's own parts (`capsuleFrag`): a plain capsule, a dashed line, an ellipse. */
export const CAP_PART = { plain: 0, dash: 9, ellipse: 10 } as const;

/**
 * A capsule impostor. aux: x across, y along (from the capsule's start a), dz (b.z - a.z), part + 16 * flags;
 * aux2: ra, rb, length, ink rim width; aux3: the part's own values. The ink rim lies outside the capsule (a 2D painter
 * strokes and then fills the union), the fill gets the depth of a round tube, the rim a little less, so the rims of
 * the capsules of one limb join into one outline. Parts (`CAP_PART`): 0 plain (the tint), 9 a dashed line (aux3: on,
 * off, phase), 10 an ellipse. Flags: 1 flat end at b, 8 a paper rim round the ink. `parts` is GLSL that colours the
 * other part ids (1..8): it sets `col` from `x`, `y`, `t`, `G` (the ink factor), `vAux3`, `shade(c, uLv)` (the
 * style's halftone) and `uAccent`. Uniforms: uG the ink factor, uLv the halftone level (0..1), uAccent.
 */
export const capsuleFrag = (style: FigureStyle, parts: string) => /* glsl */ `
uniform float uG;
uniform float uLv;
uniform vec3 uAccent;
in vec3 vTint;
in vec4 vAux;
in vec4 vAux2;
in vec4 vAux3;
in float vDz;
out vec4 fragColor;
${style.glsl.dots}
float sdCap(vec2 p, float r1, float r2, float h) {
  p.x = abs(p.x);
  if (h <= abs(r1 - r2) + 1e-3) return r1 >= r2 ? length(p) - r1 : length(p - vec2(0.0, h)) - r2;
  float b = (r1 - r2) / h, a = sqrt(1.0 - b * b), k = dot(p, vec2(-b, a));
  if (k < 0.0) return length(p) - r1;
  if (k > a * h) return length(p - vec2(0.0, h)) - r2;
  return dot(p, vec2(a, b)) - r1;
}
bool dash(float s, float on, float off) { return mod(s, on + off) < on; }
void main() {
  float x = vAux.x, y = vAux.y, dz = vAux.z;
  float ra = vAux2.x, rb = vAux2.y, L = vAux2.z, ink = vAux2.w;
  float f = floor(vAux.w + 0.5), part = mod(f, 16.0), fl = floor(f / 16.0);
  bool flatEnd = mod(fl, 2.0) > 0.5, rim = mod(floor(fl / 8.0), 2.0) > 0.5;
  float d;
  if (part == 10.0) d = (length(vec2(x / ra, y / rb)) - 1.0) * min(ra, rb);
  else {
    d = sdCap(vec2(x, y), ra, rb, L);
    if (flatEnd) d = max(d, y - L);
  }
  float rimW = rim ? 1.7 * uG : 0.0;
  if (d > ink + rimW) discard;
  float Ls = max(L, 1e-3), t = part == 10.0 ? 0.0 : clamp(y / Ls, 0.0, 1.0);
  float h = 0.0, G = uG;
  vec3 col = vTint;
  if (d > 0.0) {
    col = d > ink ? vec3(${style.bytes.paper.map(glf).join(', ')}) : vec3(${style.bytes.ink.map(glf).join(', ')});
    h = -0.5;
  } else {
    float r = mix(ra, rb, t);
    if (part != 10.0) h = sqrt(max(r * r - x * x, 0.0));
    if (part == 9.0) {
      if (!dash(y + vAux3.z, vAux3.x, vAux3.y)) discard;
    } else {
${parts}
    }
  }
  gl_FragDepth = gl_FragCoord.z + vDz * (h + dz * (t - y / Ls));
  fragColor = vec4(col, 1.0);
}`;

/** A GLSL3 material of a fragment shader on `VERT`. */
export const shader = (frag: string, side: THREE.Side, uniforms: Record<string, THREE.IUniform> = {}) =>
  new THREE.ShaderMaterial({ glslVersion: THREE.GLSL3, vertexShader: VERT, fragmentShader: frag, side, uniforms });

/** A number for a string (FNV-1a): the stable draw order of a surface by its key (`figureSort`). */
export const keyOrd = (s: string) => {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193);
  return h >>> 0;
};

/** The rank of a material in the draw order of a figure (`figureSort`): set where it is made, the same on every page;
 *  a material without one (a picture card) goes after the ranked ones. */
export const rank = <M extends THREE.Material>(m: M, r: number): M => {
  m.userData.rank = r;
  return m;
};

/**
 * The draw order of the opaque meshes of the figures (a renderer's `setOpaqueSort`): three's own order, but by a
 * material's rank and a surface's key where three takes the ids of the material and the mesh. Ids depend on what was
 * made before (a spare figure that drew another pose), so with ids the meshes that meet at the same depth would draw
 * in another order after other frames.
 */
export function figureSort(a: THREE.RenderItem, b: THREE.RenderItem): number {
  if (a.groupOrder !== b.groupOrder) return a.groupOrder - b.groupOrder;
  if (a.renderOrder !== b.renderOrder) return a.renderOrder - b.renderOrder;
  const ra = (a.material.userData.rank as number | undefined) ?? 1e6, rb = (b.material.userData.rank as number | undefined) ?? 1e6;
  if (ra !== rb) return ra - rb;
  if (a.z !== b.z) return a.z - b.z;
  return (a.object.userData.ord as number) - (b.object.userData.ord as number);
}

/** One mesh: positions, a tint and three aux vectors per vertex, an optional ink hull (its own positions). */
export class Surf {
  readonly geo = new THREE.BufferGeometry();
  readonly pos: Float32Array;
  readonly tint: Float32Array;
  readonly aux: Float32Array;
  readonly aux2: Float32Array;
  readonly aux3: Float32Array;
  readonly mesh: THREE.Mesh;
  hull: THREE.Mesh | null = null;
  hullPos: Float32Array | null = null;
  constructor(readonly n: number, index: number[], mat: THREE.Material, hullMat: THREE.Material | null, key = '') {
    this.pos = new Float32Array(n * 3);
    this.tint = new Float32Array(n * 3);
    this.aux = new Float32Array(n * 4);
    this.aux2 = new Float32Array(n * 4);
    this.aux3 = new Float32Array(n * 4);
    this.geo.setIndex(index);
    const attr = (a: Float32Array, k: number) => new THREE.BufferAttribute(a, k).setUsage(THREE.DynamicDrawUsage);
    this.geo.setAttribute('position', attr(this.pos, 3));
    this.geo.setAttribute('tint', attr(this.tint, 3));
    this.geo.setAttribute('aux', attr(this.aux, 4));
    this.geo.setAttribute('aux2', attr(this.aux2, 4));
    this.geo.setAttribute('aux3', attr(this.aux3, 4));
    this.mesh = new THREE.Mesh(this.geo, mat);
    this.mesh.frustumCulled = false;
    this.mesh.userData.ord = keyOrd(`${key}|mesh`);
    if (hullMat) {
      this.hullPos = new Float32Array(n * 3);
      const g = new THREE.BufferGeometry();
      g.setIndex(index);
      g.setAttribute('position', attr(this.hullPos, 3));
      this.hull = new THREE.Mesh(g, hullMat);
      this.hull.frustumCulled = false;
      this.hull.userData.ord = keyOrd(`${key}|hull`);
    }
  }
  /** The meshes to add to the figure's group. */
  get meshes(): THREE.Mesh[] {
    return [this.mesh, ...(this.hull ? [this.hull] : [])];
  }
  p(k: number, x: number, y: number, z: number) {
    const i = k * 3;
    this.pos[i] = x; this.pos[i + 1] = y; this.pos[i + 2] = z;
  }
  c(k: number, c: RGB) {
    const i = k * 3;
    this.tint[i] = c[0]; this.tint[i + 1] = c[1]; this.tint[i + 2] = c[2];
  }
  a(k: number, x: number, y: number, z: number, w: number, to = this.aux) {
    const j = k * 4;
    to[j] = x; to[j + 1] = y; to[j + 2] = z; to[j + 3] = w;
  }
  h(k: number, x: number, y: number, z: number) {
    const i = k * 3, h = this.hullPos!;
    h[i] = x; h[i + 1] = y; h[i + 2] = z;
  }
  /** Draw only the first `count` indices (a mesh made for more than it holds now). */
  done(count?: number) {
    for (const a of ['position', 'tint', 'aux', 'aux2', 'aux3'] as const) this.geo.attributes[a]!.needsUpdate = true;
    if (this.hull) this.hull.geometry.attributes.position!.needsUpdate = true;
    this.geo.setDrawRange(0, count ?? Infinity);
    this.hull?.geometry.setDrawRange(0, count ?? Infinity);
  }
  show(v: boolean) {
    this.mesh.visible = v;
    if (this.hull) this.hull.visible = v;
  }
}

/** The indices of a grid of `cols` x `rows` vertices (row by row). */
export const gridIndex = (cols: number, rows: number) => {
  const idx: number[] = [];
  for (let j = 0; j + 1 < rows; j++) {
    for (let i = 0; i + 1 < cols; i++) {
      const a = j * cols + i, b = a + 1, c = b + cols, d = a + cols;
      idx.push(a, b, c, a, c, d);
    }
  }
  return idx;
};
/** The indices of n quads of 4 vertices each. */
export const quadIndex = (n: number) => {
  const idx: number[] = [];
  for (let q = 0; q < n; q++) idx.push(4 * q, 4 * q + 1, 4 * q + 2, 4 * q, 4 * q + 2, 4 * q + 3);
  return idx;
};
/** The indices of a strip of n vertex pairs. */
export const stripIndex = (n: number) => {
  const idx: number[] = [];
  for (let i = 0; i + 1 < n; i++) idx.push(2 * i, 2 * i + 1, 2 * i + 3, 2 * i, 2 * i + 3, 2 * i + 2);
  return idx;
};
/** Two fans of n vertices each: a fill (0..n-1) and its ink rim behind it (n..2n-1). */
export const fan = (n: number): number[] => {
  const idx: number[] = [];
  for (let i = 1; i + 1 < n; i++) idx.push(0, i, i + 1, n, n + i, n + i + 1);
  return idx;
};
/** n angles from `from` to `to` (both ends), with `extra` angles added in order. */
export const angles = (n: number, from = -Math.PI, to = Math.PI, extra: readonly number[] = []) => {
  const o: number[] = [];
  for (let i = 0; i <= n; i++) o.push(from + ((to - from) * i) / n);
  return [...o, ...extra].sort((a, b) => a - b);
};

/** A canvas texture of a drawing: `box` is its rect in the drawing's units, painted at `k` px a unit. */
export class Picture {
  readonly cv = document.createElement('canvas');
  readonly g = this.cv.getContext('2d')!;
  readonly tex = new THREE.CanvasTexture(this.cv);
  key = '';
  constructor() {
    this.tex.flipY = false;
    this.tex.minFilter = THREE.LinearFilter;
    this.tex.generateMipmaps = false;
  }
  paint(box: readonly [number, number, number, number], k: number, key: string, fn: (g: CanvasRenderingContext2D) => void) {
    if (key === this.key) return;
    this.key = key;
    const w = Math.max(8, Math.ceil(box[2] * k)), h = Math.max(8, Math.ceil(box[3] * k));
    if (this.cv.width !== w || this.cv.height !== h) {
      this.cv.width = w;
      this.cv.height = h;
      this.tex.dispose();
    }
    const g = this.g;
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.clearRect(0, 0, w, h);
    g.setTransform(w / box[2], 0, 0, h / box[3], -box[0] * (w / box[2]), -box[1] * (h / box[3]));
    g.lineJoin = 'round';
    g.lineCap = 'round';
    fn(g);
    this.tex.needsUpdate = true;
  }
}

/** A closed outline smoothed as `trace` in the engine draws it (Catmull-Rom as cubic Beziers, a point with a third
 *  value 1 stays a corner): `sub` points a segment, from each given point on toward the next. */
export function smoothLoop(pts: readonly (readonly number[])[], sub: number): [number, number][] {
  const n = pts.length, at = (i: number) => pts[(i + n) % n]!, corner = (p: readonly number[]) => p[2] === 1, out: [number, number][] = [];
  for (let i = 0; i < n; i++) {
    const p0 = at(i - 1), p1 = at(i), p2 = at(i + 1), p3 = at(i + 2);
    const k1 = corner(p1) ? 0 : 1 / 6, k2 = corner(p2) ? 0 : 1 / 6;
    const c1 = [p1[0]! + (p2[0]! - p0[0]!) * k1, p1[1]! + (p2[1]! - p0[1]!) * k1];
    const c2 = [p2[0]! - (p3[0]! - p1[0]!) * k2, p2[1]! - (p3[1]! - p1[1]!) * k2];
    for (let k = 0; k < sub; k++) {
      const t = k / sub, u = 1 - t, a = u * u * u, b = 3 * u * u * t, c = 3 * u * t * t, d = t * t * t;
      out.push([a * p1[0]! + b * c1[0]! + c * c2[0]! + d * p2[0]!, a * p1[1]! + b * c1[1]! + c * c2[1]! + d * p2[1]!]);
    }
  }
  return out;
}

/** A closed outline pushed out by `w` along each corner's bisector (its outward side from the winding). */
export function inflate(pts: readonly (readonly number[])[], w: number): [number, number][] {
  const n = pts.length;
  let area = 0;
  for (let i = 0; i < n; i++) {
    const a = pts[i]!, c = pts[(i + 1) % n]!;
    area += a[0]! * c[1]! - c[0]! * a[1]!;
  }
  const sg = area >= 0 ? 1 : -1;
  return pts.map((q, i) => {
    const a = pts[(i - 1 + n) % n]!, c = pts[(i + 1) % n]!;
    const e1 = [q[0]! - a[0]!, q[1]! - a[1]!], e2 = [c[0]! - q[0]!, c[1]! - q[1]!];
    const l1 = Math.hypot(e1[0]!, e1[1]!) || 1, l2 = Math.hypot(e2[0]!, e2[1]!) || 1;
    let nx = (e1[1]! / l1 + e2[1]! / l2) * sg, ny = (-e1[0]! / l1 - e2[0]! / l2) * sg;
    const nl = Math.hypot(nx, ny) || 1;
    nx /= nl;
    ny /= nl;
    return [q[0]! + nx * w, q[1]! + ny * w];
  });
}

// ---- 3D pieces: three.js groups with their own cel shaders, made for a final linear picture in a y-up view (their
// boards). `sheetMat` turns a material's output into sheet bytes (the style's ink to 0, its lit paper to 1, then sRGB:
// `FigureStyle.glsl.sheetOut`), turns its normals so the light comes from above in the layer's y-down view, and faces
// each normal to the camera by its own z (the layer's winding is the mirror of the boards'). `flatten` merges the
// meshes of one material into one draw call. `outline` adds the inverted hull of the 2D outline to a cel-shaded mesh.

const POS_VERT = 'void main() { gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }';

/**
 * A piece's material for the figure layer (a flat colour of a basic material becomes a shader of its own). The patch
 * relies on these names in a piece's shaders:
 * - vertex: `vN = normalize(normalMatrix * normal);` or `vViewN = normalize(normalMatrix * aShadeN);` (the normal
 *   turns to y-down),
 * - fragment: `gl_FrontFacing ? normalize(vN) : -normalize(vN)` (the normal faces the camera by its own z) and
 *   `void main()` (renamed `pieceMain`, called by the style's `sheetOut`).
 */
export function sheetMat(m: THREE.Material, style: FigureStyle): THREE.ShaderMaterial {
  const s = m instanceof THREE.ShaderMaterial ? m : new THREE.ShaderMaterial({
    side: m.side,
    uniforms: { uC: { value: (m as THREE.MeshBasicMaterial).color.clone() } },
    vertexShader: POS_VERT,
    fragmentShader: 'uniform vec3 uC;\nvoid main() { gl_FragColor = vec4(uC, 1.0); }',
  });
  if (s.userData.sheet) return s;
  s.userData.sheet = true;
  // figure space is y-down: a piece's normals turn up for its light (the head's spherical face normals `aShadeN` and
  // the eyes' `vViewN` too)
  s.vertexShader = s.vertexShader.replace(/(vN|vViewN) = normalize\(normalMatrix \* (normal|aShadeN)\);/g, '$& $1.y = -$1.y;');
  s.fragmentShader = s.fragmentShader
    .replace(/gl_FrontFacing \? normalize\(vN\) : -normalize\(vN\)/g, 'normalize(vN) * (vN.z < 0.0 ? -1.0 : 1.0)')
    .replace('void main()', 'void pieceMain()') + style.glsl.sheetOut;
  s.needsUpdate = true;
  return s;
}

/** The geometries of one material as one (the attributes that all of them have, indexed; an unindexed geometry
 *  takes its vertices in order). */
export function merge(gs: readonly THREE.BufferGeometry[]): THREE.BufferGeometry {
  if (gs.length === 1) return gs[0]!;
  const out = new THREE.BufferGeometry();
  for (const n of ['position', 'normal', 'uv', 'aRest'].filter((n) => gs.every((g) => g.getAttribute(n)))) {
    const sz = gs[0]!.getAttribute(n).itemSize, arr = new Float32Array(gs.reduce((k, g) => k + g.getAttribute(n).count * sz, 0));
    let o = 0;
    for (const g of gs) {
      const a = g.getAttribute(n) as THREE.BufferAttribute;
      arr.set((a.array as Float32Array).subarray(0, a.count * sz), o);
      o += a.count * sz;
    }
    out.setAttribute(n, new THREE.BufferAttribute(arr, sz));
  }
  const idx: number[] = [];
  let base = 0;
  for (const g of gs) {
    const ix = g.getIndex();
    if (ix) for (let i = 0; i < ix.count; i++) idx.push(ix.getX(i) + base);
    else for (let i = 0; i < g.getAttribute('position').count; i++) idx.push(i + base);
    base += g.getAttribute('position').count;
  }
  out.setIndex(idx);
  return out;
}

/** The meshes under `root` merged by material into its own space, with `sheetMat` materials. `cel`: the material was
 *  a shader of the piece (a shaded surface, not a flat stitch or band). */
export function flatten(root: THREE.Object3D, style: FigureStyle): { mesh: THREE.Mesh; cel: boolean }[] {
  root.updateMatrixWorld(true);
  const inv = root.matrixWorld.clone().invert(), by = new Map<THREE.Material, THREE.BufferGeometry[]>();
  const conv = new Map<THREE.Material, THREE.ShaderMaterial>(), cel = new Set<THREE.Material>(), meshes: THREE.Mesh[] = [];
  root.traverse((o) => { if ((o as THREE.Mesh).isMesh) meshes.push(o as THREE.Mesh); });
  for (const m of meshes) {
    const src = m.material as THREE.Material;
    let mat = conv.get(src);
    if (!mat) {
      conv.set(src, (mat = sheetMat(src, style)));
      if (src instanceof THREE.ShaderMaterial) cel.add(mat);
    }
    const g = m.geometry.clone().applyMatrix4(new THREE.Matrix4().multiplyMatrices(inv, m.matrixWorld));
    by.set(mat, [...(by.get(mat) ?? []), g]);
  }
  root.clear();
  return [...by].map(([mat, gs]) => {
    const mesh = new THREE.Mesh(merge(gs), mat);
    root.add(mesh);
    return { mesh, cel: cel.has(mat) };
  });
}

/** The ink hull of a piece's surface: its vertices pushed along their normals by uW, drawn with its far faces. */
export const outlineMat = (sign: 1 | -1, style: FigureStyle) => new THREE.ShaderMaterial({
  side: sign > 0 ? THREE.BackSide : THREE.FrontSide,
  uniforms: { uW: { value: 0 } },
  vertexShader: 'uniform float uW;\nvoid main() { gl_Position = projectionMatrix * modelViewMatrix * vec4(position + normalize(normal) * uW, 1.0); }',
  fragmentShader: `void main() { gl_FragColor = vec4(${style.bytes.ink.map(glf).join(', ')}, 1.0); }`,
});

/** Add the hull of `mesh` (the same geometry): the material that pushes it outward, by the side its normals face. */
export function outline(mesh: THREE.Mesh, hull: readonly [THREE.ShaderMaterial, THREE.ShaderMaterial]) {
  const g = mesh.geometry, p = g.getAttribute('position'), n = g.getAttribute('normal');
  const c = [0, 0, 0];
  for (let i = 0; i < p.count; i++) for (let k = 0; k < 3; k++) c[k] += p.getComponent(i, k) / p.count;
  let out = 0;
  for (let i = 0; i < p.count; i++) for (let k = 0; k < 3; k++) out += n.getComponent(i, k) * (p.getComponent(i, k) - c[k]!);
  mesh.add(new THREE.Mesh(g, hull[out >= 0 ? 0 : 1]));
}

/** Place a piece on the transform X (figure space), moved by `down` units along its own +y. */
export function placeOn(o: THREE.Object3D, X: Xf, down = 0) {
  const m = X.m, t = X.t;
  o.matrix.set(m[0], m[1], m[2], t[0] + m[1] * down, m[3], m[4], m[5], t[1] + m[4] * down, m[6], m[7], m[8], t[2] + m[7] * down, 0, 0, 0, 1);
  o.matrixWorldNeedsUpdate = true;
  o.visible = true;
}

/** A box mesh centred at (x, y, z) of size (w, h, d): a block of a 3D piece (a buckle bar, a stitch, a lug). */
export function box(x: number, y: number, z: number, w: number, h: number, d: number, mat: THREE.Material): THREE.Mesh {
  const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat);
  m.position.set(x, y, z);
  return m;
}

/**
 * The debug colour of a 3D piece (`pve rig --debug`, `debugColor` of `../rig`): each sheet material under `root`
 * (`sheetMat`) gives its picture in `tint`, as light as it was (the ink stays dark). `null` gives back the piece's own
 * colours. A piece that never takes a tint keeps its shaders as they are.
 */
export function tintPiece(root: THREE.Object3D, tint: RGB | null) {
  root.traverse((o) => {
    const m = (o as THREE.Mesh).material as THREE.ShaderMaterial | undefined;
    if (!m?.userData?.sheet) return;
    const on = 'PIECE_TINT' in m.defines;
    if (tint) {
      const u = (m.uniforms.uTint ??= { value: new THREE.Vector3() });
      (u.value as THREE.Vector3).set(tint[0], tint[1], tint[2]);
      if (!on) {
        m.defines.PIECE_TINT = '';
        m.needsUpdate = true;
      }
    } else if (on) {
      delete m.defines.PIECE_TINT;
      m.needsUpdate = true;
    }
  });
}

/**
 * The ink hull of a grid of columns at `phis` (rest angles round the body) and `rows` rows on transform X: each vertex
 * pushed out by `w` along the grid's normal (the cross of its tangents round the ring and down it, turned outward), so
 * the outline runs round the top and the bottom of a body too and not only round its sides. `sheet`: an open cloth
 * panel whose inside can face the camera (a tail between the legs, a lifted skirt). There the hull, pushed out along a
 * normal that points away, lies just behind the panel: the hull of a pleat's ridge then covers the deeper faces of the
 * pleats next to it (a saw of black teeth over the lining). So a vertex that faces away goes straight back instead (it
 * hides behind its own face); the panel's edge columns and hem keep the full push, for the outline round the panel. A
 * sheet takes one side for all its normals (the grid's own winding, turned outward on the whole): a panel that drapes
 * forward between the legs or folds round a thigh has parts whose own radial test would flip their normal.
 */
export function gridHull(s: Surf, X: Xf, phis: readonly number[], rows: number, w: number, sheet = false) {
  const nc = phis.length, P = s.pos, closed = Math.abs(phis[nc - 1]! - phis[0]! - Math.PI * 2) < 1e-6, n = [0, 0, 0];
  // the grid normal at vertex (i, j): the cross of its tangents round the ring and down it
  const normal = (i: number, j: number) => {
    const j0 = Math.max(0, j - 1) * nc, j1 = Math.min(rows - 1, j + 1) * nc;
    const i0 = (i > 0 ? i - 1 : closed ? nc - 2 : 0) + j * nc, i1 = (i < nc - 1 ? i + 1 : closed ? 1 : nc - 1) + j * nc;
    const a0 = P[i1 * 3]! - P[i0 * 3]!, a1 = P[i1 * 3 + 1]! - P[i0 * 3 + 1]!, a2 = P[i1 * 3 + 2]! - P[i0 * 3 + 2]!;
    const c0 = P[(j1 + i) * 3]! - P[(j0 + i) * 3]!, c1 = P[(j1 + i) * 3 + 1]! - P[(j0 + i) * 3 + 1]!, c2 = P[(j1 + i) * 3 + 2]! - P[(j0 + i) * 3 + 2]!;
    n[0] = a1 * c2 - a2 * c1; n[1] = a2 * c0 - a0 * c2; n[2] = a0 * c1 - a1 * c0;
  };
  const out = (i: number) => {
    const r = X.dir([Math.sin(phis[i]!), 0, Math.cos(phis[i]!)]);
    return n[0]! * r[0] + n[1]! * r[1] + n[2]! * r[2];
  };
  let side = 0;
  if (sheet) for (let j = 0; j < rows; j++) for (let i = 0; i < nc; i++) { normal(i, j); side += Math.sign(out(i)); }
  for (let j = 0; j < rows; j++) {
    for (let i = 0; i < nc; i++) {
      const v = j * nc + i, q = v * 3;
      normal(i, j);
      const nl = (Math.hypot(n[0]!, n[1]!, n[2]!) || 1) * ((sheet ? side : out(i)) < 0 ? -1 : 1);
      const n0 = n[0]! / nl, n1 = n[1]! / nl, n2 = n[2]! / nl;
      const edge = !closed && (i === 0 || i === nc - 1) || j === rows - 1;
      const k = sheet && !edge ? Math.max(0, Math.min(1, 1 + n2 * 4)) : 1;
      s.h(v, P[q]! + n0 * w * k, P[q + 1]! + n1 * w * k, P[q + 2]! + n2 * w * k - (1 - k) * w);
    }
  }
}

/**
 * The steps of the line weights of one GPU figure draw of ink factor `G` (`inkScale`) at `px` device px a unit: `gq`
 * the ink factor in steps of a third of an octave (the baked designs and the cards are made once per step), `sR` the
 * scale that gives `gq` to a 2D painter, `res` the px a unit of the baked designs (1..4), `ck` the px a unit of the
 * cards (1..4).
 */
export function inkSteps(G: number, px: number) {
  const gq = Math.pow(2, Math.round(Math.log2(G) * 3) / 3);
  const sR = gq > 1.0001 ? 0.5 / gq : gq < 0.9999 ? 1.8 / gq : 1;
  const res = px <= 0.7 ? 1 : px <= 1.6 ? 2 : px <= 2.6 ? 3 : 4;
  return { gq, sR, res, ck: Math.min(4, Math.max(1, Math.round(px * 1.25))) };
}

/** A GLSL vec3 literal. */
export const vec3 = (v: readonly number[]) => `vec3(${v.map(glf).join(', ')})`;

/**
 * The cel shade of a cloth piece (linear colours of the final picture). `light`: a pale cloth, `lit` and `shade` split
 * at `step` of n·l, ink where the surface turns away (`rim` = 1 - |n.z| over `rimAt`; `RimBy` takes another edge near
 * the ends of the piece's v). `dark`: a dark cloth in three steps (`hi` over `steps[0]`, `mid` over `steps[1]`, else
 * `base`) with a lighter rim colour over `rimAt`, so dark pieces that overlap stay apart.
 */
export type CelLook =
  | { kind: 'light'; lit: readonly number[]; shade: readonly number[]; step: number; rimAt: number | RimBy }
  | { kind: 'dark'; base: readonly number[]; mid: readonly number[]; hi: readonly number[]; rim: readonly number[]; steps: readonly [number, number]; rimAt: number };
/** A rim edge by the piece's v (`vUv.y`): `lo[1]` under v `lo[0]`, `hi[1]` over v `hi[0]`, `mid` between. */
export interface RimBy { lo: readonly [number, number]; hi: readonly [number, number]; mid: number }

/**
 * The GLSL of a `CelLook`: it sets `gl_FragColor`. It reads `ndl` (n·l), `rim` (1 - |n.z|), `vUv` and `ink` (the ink
 * colour), as the cloth shaders of `figure/top` and `figure/sleeve` declare them.
 */
export function celLookGlsl(l: CelLook, pad = '          '): string {
  if (l.kind === 'light') {
    const r = l.rimAt, edge = typeof r === 'number'
      ? `if (rim > ${glf(r)}) col = ink;`
      : `float rimCut = vUv.y < ${glf(r.lo[0])} ? ${glf(r.lo[1])} : (vUv.y > ${glf(r.hi[0])} ? ${glf(r.hi[1])} : ${glf(r.mid)});\n${pad}if (rim > rimCut) col = ink;`;
    return [
      `vec3 lit = ${vec3(l.lit)};`, `vec3 shd = ${vec3(l.shade)};`, `vec3 col = ndl > ${glf(l.step)} ? lit : shd;`, edge, 'gl_FragColor = vec4(col, 1.0);',
    ].join(`\n${pad}`);
  }
  return [
    `vec3 base = ${vec3(l.base)};`, `vec3 mid  = ${vec3(l.mid)};`, `vec3 hi   = ${vec3(l.hi)};`, `vec3 rimC = ${vec3(l.rim)};`, 'vec3 col = base;',
    `if (ndl > ${glf(l.steps[0])}) col = hi;`, `else if (ndl > ${glf(l.steps[1])}) col = mid;`, `if (rim > ${glf(l.rimAt)}) col = max(col, rimC);`,
    'gl_FragColor = vec4(col, 1.0);',
  ].join(`\n${pad}`);
}
