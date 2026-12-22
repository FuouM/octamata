// The head of a figure as data (`HeadDef`): the code is the same for every head. Head space is the rest space of the
// head bone of `figure/body` (y down, +z the front, +x the figure's left).
//   flat     Canvas2D: the face surface (a lathe), the face patch on it (from a top edge under the hair down to the
//            chin), its fill and its shades. The hair draws the rest of the head (`figure/hair`). `paintHead2d` gives
//            the face's outline: the face features lie inside it (`figure/face`), the hair clips its turned locks out
//            of it.
//   gpu      a sculpted head mesh: rings (`HeadRing`) with sculpt bumps on the front (brow, eye orbits, nose, lips,
//            chin), a cheek fullness and a tuck of the back skull into the neck; a profile morph (`aSideDelta`) that the
//            shaders blend in as the head turns to the side; spherical face normals for the cel shade (`aShadeN`); a
//            hull mask that hides the ink hull on the nose in a front view; the ears (an outline extruded and
//            bevelled); the skin shader (a cast shade under the bangs, a cel band, and the marks of the face part:
//            the nose tick and the blush).
//   neck     the neck lathe under the head (Canvas2D and GPU numbers).
//   anchors  named points in head space (the ears, where a palm lies over an ear, the top of the neck).
//   hull     `headHull`: the head as a polar hull (`figure/volumes`) measured from the GPU head of a figure (its skull,
//            its face, its hair), once per head definition: the volume a hand keeps clear of.
// The surfaces that the face features follow (`HeadSurface`): `sculptSurface` (the sculpted head) and `latheSurface`
// (a plain lathe head).
import * as THREE from 'three';
import type { Lathe, UV, V3, Xf } from '../puppet';
import { clamp01, smooth, TAU } from '../util';
import type { FigurePose } from './body';
import { garmentBytes, garmentCss, type GarmentInk } from './garment';
import { glf, merge, placeOn, sheetMat } from './gpu';
import type { Ink } from './ink';
import { clipped, fillIn, line, polys, ringUV, toUV, viewBand, type Pts, type Q } from './paint2d';
import { FACE_OUTLINE, HEAD_DEPTH, HEAD_MESHES, type FigureSolve, type Part, type PartTag } from './part';
import type { RGB } from './style';
import { polarHull, type PolarHull } from './volumes';

// ---------- the definition ----------

/** A ring of the sculpted head (head space): its height, its half width and depth, its centre z. */
export interface HeadRing { y: number; rx: number; rz: number; z0: number }

/** A fall-off along the height y or the angle |phi|: a gaussian (`g`: exp(-((v - c) / w)²)) or a smooth step (`s`:
 *  smooth((v - c) / w)). */
export type HeadFall = readonly ['y' | 'phi', 'g' | 's', number, number];

/** A term of the sculpt: k and its fall-offs. A bump of the front (`HeadGpu.sculpt`) is k f0 f1 (multiplied from
 *  the left); the cheek, the tuck and the profile morph take k (f0 f1). */
export interface HeadTerm { k: number; f: readonly HeadFall[] }

/** The nose of the sculpt: between the heights `y`, a profile that rises from `from` to the tip as a power
 *  (`pow[0]`) and falls from the tip to `to` (`pow[1]`), k units high, narrowed across by gaussians of |phi| (each a
 *  weight and a width). */
export interface HeadNose {
  nose: { y: readonly [number, number]; tip: number; from: number; to: number; pow: readonly [number, number]; k: number; narrow: readonly (readonly [number, number])[] };
}

/** An outline of cubic Bezier segments: its start point, then each segment's two control points and its end. */
export type HeadPath = readonly [readonly [number, number], ...(readonly [number, number, number, number, number, number])[]];

/** An extruded and bevelled outline (three's `ExtrudeGeometry` options). */
export interface HeadExtrude {
  path: HeadPath;
  extrude: THREE.ExtrudeGeometryOptions;
  /** The turns about the axes after the outline is centred (and mirrored for the right side), in order. */
  turn: readonly (readonly ['x' | 'y' | 'z', number])[];
  /** Its place (head space; x of the left one, the right one mirrored). */
  at: V3;
}

/** The look of the skin on the GPU (linear colours of a final picture): the light, the inks, the shade under the
 *  bangs (above a bent edge: `mid` at x 0, `edge` at |x| `at`, `side` at |x| `at` + `span`), the far-cheek cel band
 *  (under `ndl`, below the height `below`). */
export interface HeadSkin {
  light: V3;
  ink: RGB;
  paper: RGB;
  bangShade: RGB;
  sideShade: RGB;
  accent: RGB;
  bangs: { mid: number; edge: number; at: number; side: number; span: number };
  cel: { ndl: number; below: number };
}

/** The GPU head: the sculpted mesh, its ears, its skin. */
export interface HeadGpu {
  rings: readonly HeadRing[];
  /** The cheek fullness (added to the ring's half width), the tuck of the back skull (taken off y). */
  cheek: HeadTerm;
  tuck: HeadTerm;
  /** The bumps of the front (under |phi| `front`), summed into z in order. */
  front: number;
  sculpt: readonly (HeadTerm | HeadNose)[];
  /** The profile morph (z), summed in order. */
  side: readonly HeadTerm[];
  /** The screen x of the head's forward axis over which the profile morph comes in (smoothstep). */
  morph: readonly [number, number];
  /** The columns round the head and the rows (bands from y0 to y1 in n steps; the first band from its y0). */
  mesh: { cols: number; rows: readonly (readonly [number, number, number])[] };
  /** The spherical shade normals: from `centre`, blended with the surface normal (the sphere's weight in front and at
   *  the back, the surface's in front and at the back; front = smooth((front[0] - |phi|) / front[1])). */
  shade: { centre: V3; front: readonly [number, number]; sphere: readonly [number, number]; geo: readonly [number, number] };
  /** Where the ink hull leaves out the nose in a front view: a gaussian of phi, between the heights y with soft edges,
   *  faded in from the turn `fade`. */
  noseHull: { phi: number; y: readonly [number, number]; soft: number; fade: readonly [number, number] };
  /** The chin cap: its point and its profile morph (z). */
  chin: { at: V3; side: number };
  ears: HeadExtrude & { look: { light: V3; lit: RGB; shade: RGB; step: number }; hull: number };
  skin: HeadSkin;
}

/** The Canvas2D head: the face surface, the face patch on it (phi within ±`span`, from the top edge `top.y` + `top.drop`
 *  smooth((|phi| - top.from) / top.span) down to `chin`, `n` columns), its fill and its shades (front-view outlines or
 *  view bands, clipped to the face). */
export interface HeadFlat {
  lathe: Lathe;
  patch: { span: number; top: { y: number; drop: number; from: number; span: number }; chin: number; n: number };
  fill: GarmentInk;
  shades: readonly ({ outline: readonly Q[]; fill: GarmentInk } | { view: readonly [number, number, number, number]; fill: GarmentInk })[];
}

/** The neck: a lathe on the neck bone. Canvas2D: a band from `flat.top` to `bottom`; GPU: a grid from `gpu.top`, its
 *  inside the grey `gpu.back` where it shows (none: the fill). A shade from the top to `shade.to`. */
export interface NeckDef {
  lathe: Lathe;
  bottom: number;
  fill: GarmentInk;
  shade: { to: number; fill: GarmentInk };
  flat: { top: number };
  gpu: { top: number; cols: number; rows: number; back?: number };
}

/** A head. */
export interface HeadDef {
  flat: HeadFlat;
  gpu: HeadGpu;
  neck?: NeckDef;
  anchors: Readonly<Record<string, V3>>;
  /** The outer ellipsoid of the head (a collision proxy); its centre z is the axis of `headHull`. */
  collision: { center: V3; radii: V3 };
}

// ---------- the sculpted surface ----------

/** The surface that face features follow (head space): a point at (phi, y) raised `lift` along the normal, and the
 *  profile morph there. */
export interface HeadSurface {
  point(phi: number, y: number, lift?: number): THREE.Vector3;
  side(phi: number, y: number): THREE.Vector3;
}

const gauss = (v: number, c: number, w: number) => {
  const d = (v - c) / w;
  return Math.exp(-d * d);
};
const fall = (f: HeadFall, y: number, ap: number) => {
  const v = f[0] === 'y' ? y : ap;
  return f[1] === 'g' ? gauss(v, f[2], f[3]) : smooth((v - f[2]) / f[3]);
};
/** k (f0 f1 ..). */
const term = (t: HeadTerm, y: number, ap: number) => t.k * t.f.reduce((a, f) => a * fall(f, y, ap), 1);

/** The ring of a head (or a hair shell) at height y: the rings interpolated, held at the ends. */
export function headRingAt(rings: readonly HeadRing[], y: number): { rx: number; rz: number; z0: number } {
  if (y <= rings[0]!.y) return rings[0]!;
  const last = rings[rings.length - 1]!;
  if (y >= last.y) return last;
  for (let i = 0; i < rings.length - 1; i++) {
    const a = rings[i]!, b = rings[i + 1]!;
    if (y >= a.y && y <= b.y) {
      const t = (y - a.y) / (b.y - a.y);
      return { rx: a.rx + (b.rx - a.rx) * t, rz: a.rz + (b.rz - a.rz) * t, z0: a.z0 + (b.z0 - a.z0) * t };
    }
  }
  return last;
}

/** A sculpted head's surface, with its outward normal. */
export interface SculptSurface extends HeadSurface { normal(phi: number, y: number): THREE.Vector3 }

const SURFACES = new WeakMap<HeadGpu, SculptSurface>();

/** The surface of a sculpted head (made once per definition). */
export function sculptSurface(G: HeadGpu): SculptSurface {
  let s = SURFACES.get(G);
  if (s) return s;
  const top = G.rings[0]!.y + 0.5, bottom = G.rings[G.rings.length - 1]!.y - 0.5;
  const point = (phi: number, y: number, lift = 0): THREE.Vector3 => {
    const ap = Math.abs(phi), r = headRingAt(G.rings, y);
    let rx = r.rx;
    const rz = r.rz;
    rx += term(G.cheek, y, ap);
    const x = rx * Math.sin(phi);
    let z = r.z0 + rz * Math.cos(phi);
    const yy = y - term(G.tuck, y, ap);
    if (ap < G.front) {
      let dz = 0;
      for (const t of G.sculpt) {
        if ('nose' in t) {
          const N = t.nose;
          let nose = 0;
          if (y > N.y[0] && y < N.y[1]) {
            const vProfile = y < N.tip
              ? Math.pow(clamp01((y - N.from) / (N.tip - N.from)), N.pow[0])
              : Math.pow(clamp01((N.to - y) / (N.to - N.tip)), N.pow[1]);
            const hNarrow = N.narrow.reduce((a, [k, w]) => a + k * gauss(ap, 0, w), 0);
            nose = N.k * vProfile * hNarrow;
          }
          dz += nose;
        } else {
          dz += t.f.reduce((a, f) => a * fall(f, y, ap), t.k);
        }
      }
      z += dz;
    }
    const p = new THREE.Vector3(x, yy, z);
    if (lift !== 0) p.addScaledVector(normal(phi, y), lift);
    return p;
  };
  // the finite-difference outward normal (in head space +y down, +x left: at phi 0, tPhi x tY = +z)
  const normal = (phi: number, y: number): THREE.Vector3 => {
    const dp = 0.015, dy = 0.4;
    const tPhi = point(phi + dp, y, 0).sub(point(phi - dp, y, 0));
    const tY = point(phi, Math.min(bottom, y + dy), 0).sub(point(phi, Math.max(top, y - dy), 0));
    const n = new THREE.Vector3().crossVectors(tPhi, tY);
    if (n.lengthSq() < 1e-8) return new THREE.Vector3(Math.sin(phi), 0, Math.cos(phi));
    return n.normalize();
  };
  const side = (phi: number, y: number) => {
    const ap = Math.abs(phi);
    let dz = 0;
    for (const t of G.side) dz += term(t, y, ap);
    return new THREE.Vector3(0, 0, dz);
  };
  s = { point, side, normal };
  SURFACES.set(G, s);
  return s;
}

const ZERO = new THREE.Vector3();
/** The surface of a plain lathe head (a point raised along the ring, no profile morph). */
export const latheSurface = (L: Lathe): HeadSurface => ({
  point: (phi, y, lift = 0) => new THREE.Vector3(...L.local(phi, y, lift)),
  side: () => ZERO.clone(),
});

// ---------- geometry ----------

/** The geometries of a definition (`HeadGpu`, a face's data), by name: made once, shared by every figure. */
const GEOS = new WeakMap<object, Map<string, THREE.BufferGeometry>>();
/** The geometry `key` of the data `of`, made by `make` the first time. */
export function headGeo(of: object, key: string, make: () => THREE.BufferGeometry): THREE.BufferGeometry {
  let m = GEOS.get(of);
  if (!m) GEOS.set(of, (m = new Map()));
  let g = m.get(key);
  if (!g) m.set(key, (g = make()));
  return g;
}

/** The sculpted head mesh: position, uv (phi, y), aRest, aShadeN (the spherical shade normals), aSideDelta (the
 *  profile morph), aHullMask (the nose), normal; closed under the chin. */
function sculptGeo(G: HeadGpu): THREE.BufferGeometry {
  const S = sculptSurface(G);
  const cols = G.mesh.cols, ys: number[] = [];
  G.mesh.rows.forEach(([y0, y1, n], b) => {
    for (let i = b === 0 ? 0 : 1; i <= n; i++) ys.push(y0 + ((y1 - y0) * i) / n);
  });
  const rows = ys.length, pos: number[] = [], uv: number[] = [], rest: number[] = [], shadeN: number[] = [], sideDelta: number[] = [], hullMask: number[] = [];
  const sphereCenter = new THREE.Vector3(...G.shade.centre), Sh = G.shade, NH = G.noseHull;
  for (let j = 0; j < rows; j++) {
    const y = ys[j]!;
    for (let i = 0; i <= cols; i++) {
      const u = i / cols;
      const phi = -Math.PI + TAU * u;
      const p = S.point(phi, y);
      const sd = S.side(phi, y);
      pos.push(p.x, p.y, p.z);
      uv.push(phi, y);
      rest.push(p.x, p.y, p.z);
      sideDelta.push(sd.x, sd.y, sd.z);
      // the spherical face normal blended with the surface normal: no shade blobs on the nose and the lips, a clean
      // cel band on the far cheek and under the jaw
      const sn = p.clone().sub(sphereCenter).normalize();
      const gn = S.normal(phi, y);
      const isFront = smooth((Sh.front[0] - Math.abs(phi)) / Sh.front[1]);
      const blended = sn.multiplyScalar(Sh.sphere[0] * isFront + Sh.sphere[1] * (1 - isFront))
        .addScaledVector(gn, Sh.geo[0] * isFront + Sh.geo[1] * (1 - isFront))
        .normalize();
      shadeN.push(blended.x, blended.y, blended.z);
      hullMask.push(gauss(phi, 0, NH.phi) * smooth((y - NH.y[0]) / NH.soft) * smooth((NH.y[1] - y) / NH.soft));
    }
  }
  const idx: number[] = [], stride = cols + 1;
  for (let j = 0; j < rows - 1; j++) {
    for (let i = 0; i < cols; i++) {
      const a = j * stride + i, b = a + 1, c = (j + 1) * stride + i, d = c + 1;
      idx.push(a, b, c, b, d, c);
    }
  }
  // the chin cap: a closed solid, so the ink hull has no gap at the chin
  const cap = pos.length / 3, C = G.chin;
  pos.push(C.at[0], C.at[1], C.at[2]);
  uv.push(0, G.rings[G.rings.length - 1]!.y);
  rest.push(C.at[0], C.at[1], C.at[2]);
  shadeN.push(0, 1, 0);
  sideDelta.push(0, 0, C.side);
  hullMask.push(0);
  const lastRow = (rows - 1) * stride;
  for (let i = 0; i < cols; i++) idx.push(lastRow + i, lastRow + i + 1, cap);
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  geo.setAttribute('aRest', new THREE.Float32BufferAttribute(rest, 3));
  geo.setAttribute('aShadeN', new THREE.Float32BufferAttribute(shadeN, 3));
  geo.setAttribute('aSideDelta', new THREE.Float32BufferAttribute(sideDelta, 3));
  geo.setAttribute('aHullMask', new THREE.Float32BufferAttribute(hullMask, 1));
  geo.setIndex(idx);
  geo.computeVertexNormals();
  return geo;
}

/** An extruded outline (an ear, a drop): centred, mirrored for side -1, turned, placed at x `side` times its x. */
export function extrudeGeo(e: HeadExtrude, side: -1 | 1 = 1): THREE.BufferGeometry {
  const shape = new THREE.Shape(), [p0, ...segs] = e.path;
  shape.moveTo(p0[0], p0[1]);
  for (const s of segs) shape.bezierCurveTo(s[0], s[1], s[2], s[3], s[4], s[5]);
  const geo = new THREE.ExtrudeGeometry(shape, e.extrude);
  geo.center();
  if (side < 0) geo.applyMatrix4(new THREE.Matrix4().makeScale(-1, 1, 1));
  for (const [ax, a] of e.turn) {
    if (ax === 'x') geo.rotateX(side * a);
    else if (ax === 'y') geo.rotateY(side * a);
    else geo.rotateZ(side * a);
  }
  geo.translate(side * e.at[0], e.at[1], e.at[2]);
  geo.computeVertexNormals();
  return geo;
}

/** A patch of a head surface from (phi0, y0) to (phi1, y1), `lift` off it, `cols` x `rows` cells: position, uv (u
 *  across, flipped with `uFlip`; v down), aRest, aSideDelta, normal. */
export function surfacePatch(S: HeadSurface, phi0: number, phi1: number, y0: number, y1: number, lift: number, cols = 14, rows = 12, uFlip = false): THREE.BufferGeometry {
  return patchGeo(cols, rows, (u, v) => [phi0 + (phi1 - phi0) * u, y0 + (y1 - y0) * v], S, lift, uFlip);
}

/** A patch of a head surface round (phi, y) = `at`: half sizes `half` (phi, y) in a tangent plane where phi counts
 *  `k` units, turned `turn` rad. */
export function tiltedPatch(S: HeadSurface, at: readonly [number, number], turn: number, half: readonly [number, number], k: number, lift: number, cols: number, rows: number): THREE.BufferGeometry {
  const ca = Math.cos(turn), sa = Math.sin(turn);
  return patchGeo(cols, rows, (u, v) => {
    const lx = (u * 2 - 1) * half[0], ly = (v * 2 - 1) * half[1];
    const px = lx * k * ca - ly * sa;
    const py = lx * k * sa + ly * ca;
    return [at[0] + px / k, at[1] + py];
  }, S, lift, false);
}

function patchGeo(cols: number, rows: number, at: (u: number, v: number) => [number, number], S: HeadSurface, lift: number, uFlip: boolean): THREE.BufferGeometry {
  const pos: number[] = [], uv: number[] = [], rest: number[] = [], sideDelta: number[] = [];
  for (let j = 0; j <= rows; j++) {
    const v = j / rows;
    for (let i = 0; i <= cols; i++) {
      const u = i / cols;
      const [phi, y] = at(u, v);
      const p = S.point(phi, y, lift);
      const sd = S.side(phi, y);
      pos.push(p.x, p.y, p.z);
      uv.push(uFlip ? 1 - u : u, v);
      rest.push(p.x, p.y, p.z);
      sideDelta.push(sd.x, sd.y, sd.z);
    }
  }
  const idx: number[] = [], stride = cols + 1;
  for (let j = 0; j < rows; j++) {
    for (let i = 0; i < cols; i++) {
      const a = j * stride + i, b = a + 1, c = (j + 1) * stride + i, d = c + 1;
      idx.push(a, b, c, b, d, c);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  geo.setAttribute('aRest', new THREE.Float32BufferAttribute(rest, 3));
  geo.setAttribute('aSideDelta', new THREE.Float32BufferAttribute(sideDelta, 3));
  geo.setIndex(idx);
  geo.computeVertexNormals();
  return geo;
}

// ---------- materials ----------

/** A GLSL vec3 of three numbers (one when they are equal). */
export const v3 = (v: readonly number[]) => (v[0] === v[1] && v[1] === v[2] ? `vec3(${glf(v[0]!)})` : `vec3(${v.map(glf).join(', ')})`);

/** The marks of a face drawn by the skin shader (`figure/face`: `FaceDef.gpu.skin`). */
export interface SkinMarks {
  /** The nose tick of a front view: within |u| `phi` and the heights `y`, at (x, y + at) a tilted stroke (`slope`,
   *  half width `w`, half height `h`), faded out over the turn `fade`. */
  nose?: { fade: readonly [number, number]; phi: number; y: readonly [number, number]; at: number; slope: number; w: number; h: number };
  /** The blush (uniform `uBlush` over `min`): a wash ellipse round (|u| at[0], y at[1]) (`w` times the blush across,
   *  `h` units down) of `wash`, and red hatches (`k` units per u, slanted by `slope`, every `period`, `w` wide, within
   *  `h` and `x` of the ellipse). */
  blush?: {
    min: number; u: readonly [number, number]; y: readonly [number, number]; at: readonly [number, number]; w: number; h: number; wash: number;
    hatch: { k: number; slope: number; period: number; w: number; h: number; x: number };
  };
}

/** The skin shader of a sculpted head (a three.js material for a y-up view; `sheetMat` of `figure/gpu` puts it in a
 *  figure layer). Uniform `uBlush`. */
export function skinMat(G: HeadGpu, marks: SkinMarks = {}): THREE.ShaderMaterial {
  const S = G.skin, B = S.bangs, N = marks.nose, Bl = marks.blush;
  return new THREE.ShaderMaterial({
    side: THREE.DoubleSide,
    uniforms: {
      uBlush: { value: 0 },
    },
    vertexShader: `
      attribute vec3 aRest;
      attribute vec3 aShadeN;
      attribute vec3 aSideDelta;
      varying vec3 vN;
      varying vec3 vRest;
      varying vec2 vUv;
      varying float vHeadFwdX;
      void main() {
        vN = normalize(normalMatrix * aShadeN);
        vRest = aRest;
        vUv = uv;
        vHeadFwdX = normalize(normalMatrix * vec3(0.0, 0.0, 1.0)).x;
        float side = smoothstep(${glf(G.morph[0])}, ${glf(G.morph[1])}, abs(vHeadFwdX));
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position + aSideDelta * side, 1.0);
      }
    `,
    fragmentShader: `
      uniform float uBlush;
      varying vec3 vN;
      varying vec3 vRest;
      varying vec2 vUv;
      varying float vHeadFwdX;
      void main() {
        vec3 n = gl_FrontFacing ? normalize(vN) : -normalize(vN);
        vec3 L = normalize(${v3(S.light)});
        float ndl = dot(n, L);

        vec3 ink   = ${v3(S.ink)};
        vec3 paper = ${v3(S.paper)};
        vec3 bangS = ${v3(S.bangShade)};
        vec3 sideS = ${v3(S.sideShade)};
        vec3 red   = ${v3(S.accent)};

        vec3 col = paper;

        // the shade cast by the bangs, then the far-cheek and under-jaw cel band
        float ax = abs(vRest.x);
        float bangEdge = ax < ${glf(B.at)}
          ? mix(${glf(B.mid)}, ${glf(B.edge)}, ax / ${glf(B.at)})
          : mix(${glf(B.edge)}, ${glf(B.side)}, clamp((ax - ${glf(B.at)}) / ${glf(B.span)}, 0.0, 1.0));
        if (vRest.y < bangEdge) {
          col = bangS;
        } else if (ndl < ${glf(S.cel.ndl)} && vRest.y > ${glf(S.cel.below)}) {
          col = sideS;
        }
${N ? `
        // the nose tick of a front view (it fades out as the head turns: the sculpted nose and its ink hull take over)
        float frontW = 1.0 - smoothstep(${glf(N.fade[0])}, ${glf(N.fade[1])}, abs(vHeadFwdX));
        if (frontW > 0.01 && abs(vUv.x) < ${glf(N.phi)} && vRest.y > ${glf(N.y[0])} && vRest.y < ${glf(N.y[1])}) {
          float nx = vRest.x;
          float ny = vRest.y + ${glf(-N.at)};
          float d = abs(nx - ny * ${glf(N.slope)});
          if (d < ${glf(N.w)} && abs(ny) < ${glf(N.h)}) {
            col = mix(col, ink, frontW);
          }
        }
` : ''}${Bl ? `
        // the blush: a light red wash and diagonal red hatches on both cheeks
        if (uBlush > ${glf(Bl.min)} && abs(vUv.x) > ${glf(Bl.u[0])} && abs(vUv.x) < ${glf(Bl.u[1])} && vRest.y > ${glf(Bl.y[0])} && vRest.y < ${glf(Bl.y[1])}) {
          float cx = abs(vUv.x) - ${glf(Bl.at[0])};
          float cy = (vRest.y + ${glf(-Bl.at[1])}) / ${glf(Bl.h)};
          float rx = cx / (${glf(Bl.w)} * uBlush);
          float ell = rx * rx + cy * cy;
          if (ell < 1.0) {
            col = mix(col, red, ${glf(Bl.wash)} * uBlush);
            float hx = (cx * ${glf(Bl.hatch.k)}) + (vRest.y + ${glf(-Bl.at[1])}) * ${glf(Bl.hatch.slope)};
            float stripe = abs(fract(hx / ${glf(Bl.hatch.period)} + 0.5) - 0.5) * ${glf(Bl.hatch.period)};
            if (stripe < ${glf(Bl.hatch.w)} && abs(cy) < ${glf(Bl.hatch.h)} && abs(rx) < ${glf(Bl.hatch.x)}) {
              col = red;
            }
          }
        }
` : ''}
        gl_FragColor = vec4(col, 1.0);
      }
    `,
  });
}

/** The cel shader of the ears. */
export function earMat(L: HeadGpu['ears']['look']): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    side: THREE.DoubleSide,
    vertexShader: `
      varying vec3 vN;
      varying vec3 vLocal;
      void main() {
        vN = normalize(normalMatrix * normal);
        vLocal = position;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: `
      varying vec3 vN;
      varying vec3 vLocal;
      void main() {
        vec3 n = gl_FrontFacing ? normalize(vN) : -normalize(vN);
        vec3 L = normalize(${v3(L.light)});
        float ndl = dot(n, L);
        vec3 paper = ${v3(L.lit)};
        vec3 shd   = ${v3(L.shade)};
        gl_FragColor = vec4(ndl > ${glf(L.step)} ? paper : shd, 1.0);
      }
    `,
  });
}

/**
 * Smooth outward normals (`aHullN`) averaged over the vertices that share a place (uv seams, tips, the chin pole,
 * bevels), so an inverted-hull outline never splits.
 */
export function attachSmoothHullNormals(geo: THREE.BufferGeometry): void {
  const pos = geo.getAttribute('position') as THREE.BufferAttribute;
  const nor = geo.getAttribute('normal') as THREE.BufferAttribute;
  const buckets = new Map<string, [number, number, number]>();
  const keys: string[] = new Array(pos.count);
  for (let i = 0; i < pos.count; i++) {
    const k = `${Math.round(pos.getX(i) * 20)},${Math.round(pos.getY(i) * 20)},${Math.round(pos.getZ(i) * 20)}`;
    keys[i] = k;
    let acc = buckets.get(k);
    if (!acc) {
      acc = [0, 0, 0];
      buckets.set(k, acc);
    }
    acc[0] += nor.getX(i);
    acc[1] += nor.getY(i);
    acc[2] += nor.getZ(i);
  }
  const out = new Float32Array(pos.count * 3);
  for (let i = 0; i < pos.count; i++) {
    const acc = buckets.get(keys[i]!)!;
    const len = Math.hypot(acc[0], acc[1], acc[2]) || 1;
    out[i * 3] = acc[0] / len;
    out[i * 3 + 1] = acc[1] / len;
    out[i * 3 + 2] = acc[2] / len;
  }
  geo.setAttribute('aHullN', new THREE.Float32BufferAttribute(out, 3));
}

/** The ink hull material of a head piece (along `aHullN`, `w` units). With `nose` (a sculpted head's face): on the
 *  profile morph, and thinned on the nose (`aHullMask`) in a front view. */
export function hullMat(w: number, ink: RGB, nose?: { morph: readonly [number, number]; fade: readonly [number, number] }): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    side: THREE.BackSide,
    uniforms: { uW: { value: w } },
    vertexShader: nose
      ? `
        attribute vec3 aHullN;
        attribute vec3 aSideDelta;
        attribute float aHullMask;
        uniform float uW;
        void main() {
          float fwdX = abs(normalize(normalMatrix * vec3(0.0, 0.0, 1.0)).x);
          float side = smoothstep(${glf(nose.morph[0])}, ${glf(nose.morph[1])}, fwdX);
          // no hull on the nose in a front view; the full silhouette at 3/4 and in profile
          float noseScale = mix(1.0, smoothstep(${glf(nose.fade[0])}, ${glf(nose.fade[1])}, fwdX), aHullMask);
          vec3 p = position + aSideDelta * side;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(p + normalize(aHullN) * (uW * noseScale), 1.0);
        }
      `
      : `
        attribute vec3 aHullN;
        uniform float uW;
        void main() {
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position + normalize(aHullN) * uW, 1.0);
        }
      `,
    fragmentShader: `void main() { gl_FragColor = vec4(${ink.map(glf).join(', ')}, 1.0); }`,
  });
}

/** Add the ink hull of `mesh` (a child named `<name>_hull`, `w` units; none at 0). */
export function inkHull(mesh: THREE.Mesh, w: number, ink: RGB, nose?: { morph: readonly [number, number]; fade: readonly [number, number] }) {
  if (w <= 0) return;
  if (!mesh.geometry.getAttribute('aHullN')) attachSmoothHullNormals(mesh.geometry);
  const h = new THREE.Mesh(mesh.geometry, hullMat(w, ink, nose));
  h.name = `${mesh.name}_hull`;
  mesh.add(h);
}

/** The head's own meshes in a group (`face`: the skull with the skin shader, `ears`). */
export interface HeadMeshes { skin: THREE.ShaderMaterial; face: THREE.Mesh; ears: THREE.Mesh }

/**
 * Add the sculpted head of `def` to `root` (head space): the skull with its skin shader (the face's skin marks) and
 * the ears, each with an ink hull of `ow` units (the ears 0.85 of it, `ears.hull`; none at 0). The geometries are made
 * once per definition.
 */
export function addHead(def: HeadDef, root: THREE.Group, ow: number, marks: SkinMarks = {}): HeadMeshes {
  const G = def.gpu, ink = G.skin.ink;
  const skin = skinMat(G, marks);
  const face = new THREE.Mesh(headGeo(G, 'face', () => sculptGeo(G)), skin);
  face.name = 'face';
  inkHull(face, ow, ink, { morph: G.morph, fade: G.noseHull.fade });
  root.add(face);
  const ears = new THREE.Mesh(headGeo(G, 'ears', () => merge([extrudeGeo(G.ears, -1), extrudeGeo(G.ears, 1)])), earMat(G.ears.look));
  ears.name = 'ears';
  inkHull(ears, ow * G.ears.hull, ink);
  root.add(ears);
  return { skin, face, ears };
}

const HULLS = new WeakMap<HeadDef, PolarHull>();

/**
 * The head of a figure as a polar hull in head space (`figure/volumes`): measured once per head definition from the
 * visible meshes of the GPU head that `build` makes (the skull, the face, the hair: what a hand must keep clear of),
 * about the axis z = the centre z of `HeadDef.collision`.
 */
export function headHull(def: HeadDef, build: () => THREE.Object3D): PolarHull {
  let h = HULLS.get(def);
  if (h) return h;
  const g = build(), pts: number[] = [], v = new THREE.Vector3();
  g.updateMatrixWorld(true);
  g.traverseVisible((o) => {
    const pos = (o as THREE.Mesh).isMesh ? (o as THREE.Mesh).geometry.getAttribute('position') : undefined;
    if (!pos) return;
    for (let i = 0; i < pos.count; i++) { v.fromBufferAttribute(pos, i).applyMatrix4(o.matrixWorld); pts.push(v.x, v.y, v.z); }
  });
  h = polarHull(pts, def.collision.center[2]);
  HULLS.set(def, h);
  return h;
}

// ---------- Canvas2D ----------

/** The face patch of a Canvas2D head as UV for `Lathe.patch` (corners marked): the top edge under the hair, the chin. */
export function faceUV(F: HeadFlat, n = F.patch.n): UV[] {
  const P = F.patch, T = P.top, top: UV[] = [], bot: UV[] = [];
  for (let k = 0; k <= n; k++) {
    const ph = -P.span + (2 * P.span * k) / n, cr = k === 0 || k === n, y = T.y + T.drop * smooth((Math.abs(ph) - T.from) / T.span);
    top.push(cr ? [ph, y, 1] : [ph, y]);
    bot.push(cr ? [ph, P.chin, 1] : [ph, P.chin]);
  }
  return [...top, ...bot.reverse()];
}

/** The outline of the face on head transform H (`Lathe.patch`: one or two polygons, none when it faces away). */
export const faceOutline = (F: HeadFlat, H: Xf): Pts[] => F.lathe.patch(H, faceUV(F));

/** Paint the face of a Canvas2D head (its fill, its shades) on head transform H; gives the face's outline (the face
 *  features lie in it; the hair clips its turned locks out of it). */
export function paintHead2d(c: CanvasRenderingContext2D, k: Ink, F: HeadFlat, H: Xf): Pts[] {
  const L = F.lathe, st = k.style, face = L.patch(H, faceUV(F));
  polys(c, k, face, garmentCss(st, F.fill));
  clipped(c, face, () => {
    for (const s of F.shades) fillIn(c, L.patch(H, 'outline' in s ? toUV(L, s.outline) : viewBand(L, H, ...s.view)), garmentCss(st, s.fill));
  });
  return face;
}

/** Paint the neck on its bone X (Canvas2D): the band, the shade under the chin. */
export function paintNeck2d(c: CanvasRenderingContext2D, k: Ink, N: NeckDef, X: Xf) {
  const L = N.lathe, top = N.flat.top, neck = L.patch(X, ringUV(L, X, top, () => N.bottom));
  polys(c, k, neck, garmentCss(k.style, N.fill));
  clipped(c, neck, () => fillIn(c, L.patch(X, ringUV(L, X, top, () => N.shade.to)), garmentCss(k.style, N.shade.fill)));
}

/** The Canvas2D nose (`FaceDef.flat.nose` of `figure/face`): three points down the middle of the face (the bridge,
 *  the tip raised `tip.lift` times the head's turn but at least `tip.min`, the base), shown while the tip faces the
 *  camera over `facing`. Past the turn `profile` a paper wedge with an ink line round the tip (`w` grown by `grow`
 *  with the turn, to `k` of the way down to the base); else a tick at the tip. */
export interface NoseFlat {
  bridge: { y: number; lift: number };
  tip: { y: number; lift: number; min: number };
  base: { y: number; lift: number };
  facing: number;
  profile: number;
  line: { w: number; grow: number; k: number };
  tick: { pts: readonly (readonly [number, number])[]; w: number };
}

/** Paint the nose on the face lathe L at head transform H. */
export function paintNose2d(c: CanvasRenderingContext2D, k: Ink, N: NoseFlat, L: Lathe, H: Xf) {
  const side = Math.abs(H.dir([0, 0, 1])[0]);
  const n0 = H.apply(L.local(0, N.bridge.y, N.bridge.lift)), n1 = H.apply(L.local(0, N.tip.y, N.tip.lift * Math.max(N.tip.min, side))), n2 = H.apply(L.local(0, N.base.y, N.base.lift));
  if (L.facing(H, 0, N.tip.y) <= N.facing) return;
  if (side > N.profile) {
    c.beginPath();
    c.moveTo(n0[0], n0[1]);
    c.lineTo(n1[0], n1[1]);
    c.lineTo(n2[0], n2[1]);
    c.closePath();
    c.fillStyle = k.style.paper;
    c.fill();
    line(c, k, [[n0[0], n0[1]], [n1[0], n1[1], 1], [n1[0] + (n2[0] - n1[0]) * N.line.k, n1[1] + (n2[1] - n1[1]) * N.line.k]], N.line.w * Math.min(1, side * N.line.grow));
  } else {
    const [a, b] = N.tick.pts;
    line(c, k, [[n1[0] + a![0], n1[1] + a![1]], [n1[0] + b![0], n1[1] + b![1]]], N.tick.w);
  }
}

// ---------- the part ----------

/** The box of `root`'s meshes in root's own space (the geometries' boxes on the children's transforms). */
function localBox(root: THREE.Object3D): THREE.Box3 {
  const box = new THREE.Box3(), b = new THREE.Box3();
  const walk = (o: THREE.Object3D, M: THREE.Matrix4) => {
    for (const c of o.children) {
      if (c.matrixAutoUpdate) c.updateMatrix();
      const cm = new THREE.Matrix4().multiplyMatrices(M, c.matrix), g = (c as THREE.Mesh).geometry;
      if (g) {
        if (!g.boundingBox) g.computeBoundingBox();
        box.union(b.copy(g.boundingBox!).applyMatrix4(cm));
      }
      walk(c, cm);
    }
  };
  walk(root, new THREE.Matrix4());
  return box;
}

/** The options of `headPart`: the poses that have the head (default all), the skin marks of the face (`SkinMarks`,
 *  from the face's `FaceDef.gpu.skin`), and the draw orders of the neck (default 2.2: under a top) and of the head
 *  (default 2.995: over the hair under it, 2.99, under the face, 3). */
export interface HeadPartOpts<P> {
  when?: (p: P) => boolean;
  marks?: SkinMarks;
  neck?: number;
  order?: number;
}

/** The state of a head: the head and the neck transforms. */
export interface HeadPartState { H: Xf; neck: Xf }

/** The handles of a figure instance's GPU head: its group, the ink hulls of its meshes (and of the meshes that the
 *  face and the hair add) with their widths for a line of 1, and the corners of its box (measured on the first draw,
 *  when all the parts have added their meshes). */
interface HeadGL { group: THREE.Group; hulls: [THREE.ShaderMaterial, number][]; box: V3[] | null }

/**
 * The head `def` as a part (`figure/part`): the neck (debug tag `neck`, layer 2) and the head (tag `head`, layer 3).
 * Canvas2D: `paintNeck2d`; `paintHead2d`, which gives the face's outline (`FACE_OUTLINE`). GPU: the sculpted head
 * (`addHead`) in a group on the head transform, its ink hulls 2 lines wide; it gives its group to the face and the hair
 * (`HEAD_MESHES`) and, on each draw, the nearest and farthest depth of its box (`HEAD_DEPTH`; the box of all the
 * meshes in the group at rest). The neck is a lathe grid (`GpuFrame.lathe`, hull 2 lines wide).
 */
export function headPart<P extends FigurePose>(def: HeadDef, o: HeadPartOpts<P> = {}): Part<P, HeadPartState | null> {
  const tag: PartTag = { part: 'head', side: 0, layer: 3 }, neckTag: PartTag = { part: 'neck', side: 0, layer: 2 }, N = def.neck;
  return {
    name: 'head',
    solve: (f: FigureSolve<P>) => (o.when && !o.when(f.p) ? null : { H: f.R.b.head, neck: f.R.b.neck }),
    pieces: (s) => (s ? [...(N ? [{ order: o.neck ?? 2.2, tag: neckTag, i: 0 }] : []), { order: o.order ?? 2.995, tag, i: 1 }] : []),
    paint2d: (c, k, s, piece, _f, d) => {
      if (!s) return;
      if (piece.i === 0) paintNeck2d(c, k, N!, s.neck);
      else d.ch.put(FACE_OUTLINE, paintHead2d(c, k, def.flat, s.H));
    },
    gpu: {
      build: ({ style, group, ch }): HeadGL => {
        const g = new THREE.Group();
        g.name = 'head';
        const m = addHead(def, g, 1, o.marks), hulls: [THREE.ShaderMaterial, number][] = [], seen = new Set<THREE.Object3D>();
        const add = () => g.traverse((x) => {
          const mesh = x as THREE.Mesh;
          if (!mesh.isMesh || seen.has(mesh)) return;
          seen.add(mesh);
          const mat = (mesh.material = sheetMat(mesh.material as THREE.Material, style));
          mesh.frustumCulled = false;
          if (mesh.name.endsWith('_hull')) hulls.push([mat, mat.uniforms.uW!.value as number]);
        });
        add();
        g.matrixAutoUpdate = false;
        g.visible = false;
        group.add(g);
        ch.put(HEAD_MESHES, { group: g, skin: m.skin, ink: def.gpu.skin.ink, add });
        return { group: g, hulls, box: null };
      },
      update: (hh, s, f) => {
        const h = hh as HeadGL, g = h.group;
        if (!h.box) {
          const bx = localBox(g), box: V3[] = [];
          for (const x of [bx.min.x, bx.max.x]) for (const y of [bx.min.y, bx.max.y]) for (const z of [bx.min.z, bx.max.z]) box.push([x, y, z]);
          h.box = box;
        }
        g.visible = false;
        if (!s) return;
        placeOn(g, s.H);
        const lwH = 2.0 * f.G;
        for (const [m, w] of h.hulls) m.uniforms.uW!.value = w * lwH;
        let near = -Infinity, far = Infinity;
        for (const c of h.box) {
          const z = s.H.apply(c)[2];
          near = Math.max(near, z);
          far = Math.min(far, z);
        }
        f.ch.put(HEAD_DEPTH, { near, far });
        if (!N) return;
        const back = N.gpu.back === undefined ? {} : { back: f.style.grey(N.gpu.back) };
        f.lathe('neck', N.lathe, s.neck, N.gpu.cols, N.gpu.rows, N.gpu.top, N.bottom,
          (_, yy) => f.tint(neckTag, garmentBytes(f.style, yy < N.shade.to ? N.shade.fill : N.fill)), { hull: 2, ...back });
      },
    },
  };
}
