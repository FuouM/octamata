// Teto's genes on the GPU: what grows in place of her drills (`TetoPose.geneHair`), the legs in place of hers
// (`geneLegs`) and the 偽 stamp (`geneStamp`) as geometry of her GPU figure, for `variantPart` of `variant.ts`. The
// shapes are those of the Canvas2D drawings of `genes.ts`, from the same numbers.
//   hair   cel-shaded meshes (extruded outlines, spheres, cylinders) with ink hulls, in a group on her head. A gene
//          grows at the root of a drill (`GENE_ROOT`), in the plane of its outward axis and the head's y, swung by
//          `geneSwing`; her right side mirrors her left. The meshes of a kind are made the first time a figure
//          instance shows it (the geometries once for all instances); a draw sets only transforms (the swing, the size,
//          the spin of the saw, the snip of the shears, the pump of the syringe, the flap of the wings). The cords (the
//          waveform, the ribbon, the power cord) and the spark are capsule impostors (`GpuFrame.cap`).
//   legs   capsule impostors in pelvis space (the chains of the Canvas2D legs, with their ink rims), and meshes for the
//          coil springs (pressed by a scale) and the wheels (the spokes turn).
//   stamp  a picture (`Picture`) of the stamp, painted once per figure instance, on a paper sticker that lies on her
//          hair shell (`SHELL_RINGS`) as the taped sticker lies on her mouth: it turns and hides with her head.
// All are depth-tested against her body. Nothing is painted or uploaded per draw.
import * as THREE from 'three';
import { Lathe, norm3, type V3, type Xf } from '@pve/engine/puppet';
import type { FigureStyle, RGB } from '@pve/engine/figure/style';
import { CAP_PART, CARD_FRAG, keyOrd, Picture, placeOn, sheetMat } from '@pve/engine/figure/gpu';
import { inkHull } from '@pve/engine/figure/head';
import { hairClipMat, type ClipLook } from '@pve/engine/figure/hair';
import type { GpuFrame } from '@pve/engine/figure/part';
import {
  BLADE_W, GENE_HIP, GENE_ROOT, HORN, HORN_RIDGES, SPRING, STAMP, STAMP_FAMILY, WHEEL, WING_FEATHERS, bladeSpine, geneSwing, paintStamp2d,
  plugPts, ribbonPts, spikePts, springCoil, tagameLegs, tentacles, type GeneHair, type GeneLegs, type Pt,
} from './genes';
import type { TetoPose } from './character';
import { SHELL_RINGS } from './hair';

// ---------- the looks ----------

/** The output calibration that the gene colours are made for: the sheet of the print (`StyleSpec.sheet` of the host's
 *  style). A unit test checks it against the print. */
export const GENE_SHEET = { ink: 0.0035, paper: 0.89 } as const;

/** A sheet grey v (0 ink .. 1 paper) as the linear colour of a piece (`GENE_SHEET`: `sheetMat` maps it back). */
function lin(v: number): number {
  const l = v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  return GENE_SHEET.ink + l * (GENE_SHEET.paper - GENE_SHEET.ink);
}
const grey = (v: number): RGB => [lin(v), lin(v), lin(v)];

/** The light of her pieces (as her boots and her sleeves), the cel step, the rim that turns ink (a wall seen edge-on). */
const LIGHT = [-0.35, 0.55, 0.76] as const, STEP = 0.22, RIM = 0.8;
const INK: RGB = [GENE_SHEET.ink, GENE_SHEET.ink, GENE_SHEET.ink];

/** The looks of the gene pieces by name: the red of her hair, ink, paper, the greys `tone<v>` of the drawings. */
function look(name: string): ClipLook {
  const L = { light: LIGHT, ink: INK, step: STEP, rim: RIM };
  if (name === 'red') return { ...L, lit: [0.84, 0.026, 0.055], shade: [0.5, 0.014, 0.03] };
  if (name === 'ink') return { ...L, lit: INK, shade: INK };
  if (name === 'paper') return { ...L, lit: grey(1), shade: grey(0.8) };
  const v = Number(name.slice(4));
  return { ...L, lit: grey(v), shade: grey(v * 0.7) };
}

/** The sheet materials of the looks, made once (they have no uniforms: every figure instance shares them). */
const MATS = new Map<string, THREE.ShaderMaterial>();
function mat(name: string, style: FigureStyle): THREE.ShaderMaterial {
  let m = MATS.get(name);
  if (!m) MATS.set(name, (m = sheetMat(hairClipMat(look(name)), style)));
  return m;
}

// ---------- the geometries (hair-local units: the root at the origin, +x outward, y down) ----------

const GEOS = new Map<string, THREE.BufferGeometry>();
function geo(key: string, make: () => THREE.BufferGeometry): THREE.BufferGeometry {
  let g = GEOS.get(key);
  if (!g) GEOS.set(key, (g = make()));
  return g;
}

/** An outline extruded `depth` units, centred on z = 0 (bevelled by `bevel` units when given). */
function extrude(pts: readonly Pt[], depth: number, bevel = 0, hole?: readonly Pt[]): THREE.BufferGeometry {
  const sh = new THREE.Shape(pts.map(([x, y]) => new THREE.Vector2(x, y)));
  if (hole) sh.holes.push(new THREE.Path(hole.map(([x, y]) => new THREE.Vector2(x, y))));
  const g = new THREE.ExtrudeGeometry(sh, bevel > 0
    ? { depth, bevelEnabled: true, bevelThickness: bevel, bevelSize: bevel, bevelSegments: 2, curveSegments: 16 }
    : { depth, bevelEnabled: false, curveSegments: 16 });
  return g.translate(0, 0, -depth / 2);
}
const rect = (x: number, y: number, w: number, h: number): Pt[] => [[x, y], [x + w, y], [x + w, y + h], [x, y + h]];
/** A line from a to b, `w` units wide, as an outline. */
function bar(a: Pt, b: Pt, w: number): Pt[] {
  const dx = b[0] - a[0], dy = b[1] - a[1], L = Math.hypot(dx, dy), nx = (-dy / L) * w / 2, ny = (dx / L) * w / 2;
  return [[a[0] + nx, a[1] + ny], [b[0] + nx, b[1] + ny], [b[0] - nx, b[1] - ny], [a[0] - nx, a[1] - ny]];
}
const ring = (r: number, n = 40): Pt[] => Array.from({ length: n }, (_, i) => [Math.cos((i / n) * Math.PI * 2) * r, Math.sin((i / n) * Math.PI * 2) * r]);
/** A cylinder along x from x0 (radius r0) to x1 (radius r1). */
const cylX = (r0: number, r1: number, x0: number, x1: number, seg = 18) =>
  new THREE.CylinderGeometry(r1, r0, x1 - x0, seg).rotateZ(-Math.PI / 2).translate((x0 + x1) / 2, 0, 0);
/** A cylinder along z (a disc `depth` thick). */
const cylZ = (r: number, depth: number) => new THREE.CylinderGeometry(r, r, depth, 20).rotateX(Math.PI / 2);

// ---------- one figure instance ----------

/** A kind of hair gene on one side: its meshes, and what a draw moves. */
interface HairKind { root: THREE.Group; pose: (h: GeneHair) => void }

/** The gene meshes of one figure instance. */
export interface GenesGL {
  style: FigureStyle;
  /** The ink hulls (their materials and widths for a line of 1): their own materials, set on each draw. */
  hulls: [THREE.ShaderMaterial, number][];
  /** The hair: a group on the head, the kinds made so far for each side ([right, left]). */
  hair: THREE.Group;
  kinds: Map<string, [HairKind, HairKind]>;
  /** The legs' meshes: a group on the pelvis, the coils and the wheels of each side (made on first use). */
  legs: THREE.Group;
  coils: [THREE.Mesh, THREE.Mesh] | null;
  wheels: [THREE.Group, THREE.Group] | null;
  stamp: { pic: Picture; root: THREE.Group } | null;
}

/** A mesh of the instance in a look, with an ink hull `hull` lines wide (none at 0). */
function mesh(G: GenesGL, g: THREE.BufferGeometry, name: string, key: string, hull: number): THREE.Mesh {
  const m = new THREE.Mesh(g, mat(name, G.style));
  m.frustumCulled = false;
  m.userData.ord = keyOrd(key);
  if (hull > 0) {
    inkHull(m, hull, INK);
    const h = m.children[m.children.length - 1] as THREE.Mesh, hm = sheetMat(h.material as THREE.Material, G.style);
    h.material = hm;
    h.frustumCulled = false;
    h.userData.ord = keyOrd(`${key}_hull`);
    G.hulls.push([hm, hull]);
  }
  return m;
}

/** Build the gene meshes of a figure instance into its group (`PartGpu.build`). */
export function buildGenes(style: FigureStyle, group: THREE.Group): GenesGL {
  const hair = new THREE.Group(), legs = new THREE.Group();
  for (const g of [hair, legs]) {
    g.matrixAutoUpdate = false;
    g.visible = false;
    group.add(g);
  }
  return { style, hulls: [], hair, kinds: new Map(), legs, coils: null, wheels: null, stamp: null };
}

/** The meshes of hair gene `kind` for one side (`s`: the key of its meshes). */
function makeKind(G: GenesGL, kind: GeneHair['kind'], s: number): HairKind {
  const root = new THREE.Group(), k = (n: string) => `gene|${kind}|${s}|${n}`;
  let pose: HairKind['pose'] = () => {};
  const add = (parent: THREE.Object3D, g: THREE.BufferGeometry, name: string, key: string, hull: number) => {
    const m = mesh(G, g, name, k(key), hull);
    parent.add(m);
    return m;
  };
  if (kind === 'hammer') {
    add(root, geo('hammer.handle', () => extrude([[-4, -8], [30, -14], [30, 6], [-4, 8]], 14)), 'tone0.5', 'handle', 0.8);
    add(root, geo('hammer.head', () => extrude([[26, -58], [112, -66], [118, 54], [30, 50]], 56)), 'ink', 'head', 1);
    add(root, geo('hammer.edge', () => extrude([[104, -60], [112, -66], [118, 54], [110, 50]], 57)), 'tone0.3', 'edge', 0);
    for (const x of [44, 90]) add(root, geo(`hammer.band${x}`, () => extrude(rect(x, -58, 5, 108), 57.5)), 'paper', `band${x}`, 0);
    add(root, geo('hammer.mark', () => extrude(rect(56, -20, 28, 28), 58)), 'red', 'mark', 0);
  } else if (kind === 'saw') {
    const spin = new THREE.Group();
    spin.position.set(66, -4, 0);
    root.add(spin);
    add(spin, geo('saw.blade', () => {
      const pts: Pt[] = [];
      for (let i = 0; i < 28; i++) { const a = (i / 28) * Math.PI * 2, r = i % 2 ? 66 : 50; pts.push([Math.cos(a + (i % 2 ? 0.1 : 0)) * r, Math.sin(a + (i % 2 ? 0.1 : 0)) * r]); }
      return extrude(pts, 6);
    }), 'tone0.6', 'blade', 0.8);
    add(spin, geo('saw.ring', () => extrude(ring(31), 7, 0, ring(29))), 'ink', 'ring', 0);
    add(spin, geo('saw.hub', () => cylZ(13, 12)), 'red', 'hub', 0.8);
    pose = (h) => { spin.rotation.z = h.turn * 6; };
  } else if (kind === 'bun') {
    add(root, geo('bun.ball', () => new THREE.SphereGeometry(44, 24, 16).translate(50, -10, 0)), 'red', 'ball', 1);
    add(root, geo('bun.gloss', () => new THREE.TorusGeometry(30, 2.5, 6, 12, 1.2).rotateZ(-2.4).translate(50, -10, 33)), 'paper', 'gloss', 0);
  } else if (kind === 'cube') {
    // blocks, smaller toward the tip, as the Canvas2D draws them: a red tile with its right side in ink, each a thin
    // slab one step in front of the one before (the boxes crossed each other where they overlap and broke up)
    let x = 22, y = -40;
    [70, 54, 40, 28, 18].forEach((c, i) => {
      const bx = x, by = y, z = i * 9;
      add(root, geo(`cube.${c}`, () => extrude(rect(bx, by, c, c), 8).translate(0, 0, z)), 'red', `block${c}`, 0.8);
      add(root, geo(`cube.side${c}`, () => extrude(rect(bx + c * 0.62, by, c * 0.38, c), 8.5).translate(0, 0, z)), 'ink', `side${c}`, 0);
      x += c * 0.3; y += c * 0.86;
    });
  } else if (kind === 'ribbon') {
    add(root, geo('ribbon.knot', () => new THREE.SphereGeometry(20, 20, 14).translate(30, -8, 0)), 'red', 'knot', 1);
  } else if (kind === 'none') {
    add(root, geo('none.stump', () => cylX(11, 11, -2, 22)), 'red', 'stump', 1);
    add(root, geo('none.cut', () => cylX(12, 12, 20, 25)), 'ink', 'cut', 0);
  } else if (kind === 'syringe') {
    const tilt = new THREE.Group();
    tilt.rotation.z = 0.28;
    root.add(tilt);
    add(tilt, geo('syringe.thumb', () => cylX(22, 22, -4, 4)), 'ink', 'thumb', 1);
    const rod = add(tilt, geo('syringe.rod', () => cylX(6, 6, 0, 1)), 'tone0.75', 'rod', 0.6);
    rod.position.x = 4;
    add(tilt, geo('syringe.flange', () => cylX(26, 26, 24, 32)), 'paper', 'flange', 1);
    add(tilt, geo('syringe.barrel', () => cylX(19, 19, 32, 112)), 'paper', 'barrel', 1);
    const serum = add(tilt, geo('syringe.serum', () => cylX(19.4, 19.4, 0, 1)), 'red', 'serum', 0);
    const stopper = add(tilt, geo('syringe.stopper', () => cylX(19.6, 19.6, -10, 2)), 'ink', 'stopper', 0);
    for (let i = 0; i < 5; i++) {
      const x = 46 + i * 14;
      add(tilt, geo(`syringe.tick${i}`, () => cylX(19.8, 19.8, x - 1, x + 1)), 'ink', `tick${i}`, 0);
    }
    add(tilt, geo('syringe.hub', () => cylX(10, 7, 112, 126)), 'ink', 'hub', 1);
    add(tilt, geo('syringe.needle', () => cylX(3, 0.3, 126, 174)), 'paper', 'needle', 0.5);
    pose = (h) => {
      const pump = 0.5 + 0.5 * Math.sin(h.turn * 3.5), serumX = 36 + pump * 26;
      rod.scale.x = 24 + pump * 26;
      serum.position.x = serumX;
      serum.scale.x = 110 - serumX;
      stopper.position.x = serumX;
    };
  } else if (kind === 'scissor') {
    const pivot = new THREE.Group();
    pivot.position.set(36, -6, 0);
    root.add(pivot);
    const blades = ([-1, 1] as const).map((dir) => {
      const b = new THREE.Group();
      b.position.z = dir * 3;
      pivot.add(b);
      add(b, geo(`scissor.ring${dir}`, () => new THREE.TorusGeometry(15, 3.5, 8, 28).scale(1.2, 0.8, 1).rotateZ(dir * 0.2).translate(-22, dir * 18, 0)), 'paper', `ring${dir}`, 1);
      add(b, geo(`scissor.blade${dir}`, () => extrude([[-6, -dir * 4], [110, -dir * 2], [94, dir * 14], [-6, dir * 10]], 4)), dir < 0 ? 'paper' : 'tone0.68', `blade${dir}`, 0.6);
      return { b, dir };
    });
    add(pivot, geo('scissor.pivot', () => cylZ(9, 14)), 'red', 'pivot', 0.8);
    pose = (h) => {
      const open = 0.14 + 0.24 * Math.abs(Math.sin(h.turn * 3));
      for (const { b, dir } of blades) b.rotation.z = dir * open;
    };
  } else if (kind === 'plug') {
    const head = new THREE.Group();
    root.add(head);
    add(head, geo('plug.body', () => extrude([[-6, -15], [22, -18], [26, 18], [-6, 15]], 22)), 'red', 'body', 1);
    for (const y of [-8, 8]) add(head, geo(`plug.prong${y}`, () => new THREE.BoxGeometry(20, 6, 4).translate(36, y, 0)), 'paper', `prong${y}`, 0.5);
    pose = (h) => {
      const pts = plugPts(h.turn), tip = pts[pts.length - 1]!;
      head.position.set(tip[0], tip[1], 0);
      head.rotation.z = 0.45 + 0.15 * Math.sin(h.turn * 4);
    };
  } else if (kind === 'wing') {
    const flap = new THREE.Group();
    root.add(flap);
    WING_FEATHERS.forEach(([len, y, w, col], i) => {
      const z = (i - 2) * 1.6;
      add(flap, geo(`wing.feather${i}`, () => extrude([[0, 0], [len * 0.55, y - w * 0.65], [len, y], [len * 0.6, y + w * 0.55], [4, 10]], 4).translate(0, 0, z)), col, `feather${i}`, 0.6);
      add(flap, geo(`wing.spine${i}`, () => extrude(bar([10, 4], [len * 0.82, y], 1.4), 5).translate(0, 0, z)), 'ink', `spine${i}`, 0);
    });
    pose = (h) => { flap.rotation.z = -0.35 + Math.sin(h.turn * 2.5) * 0.14; };
  } else if (kind === 'horn') {
    add(root, geo('horn.body', () => extrude(HORN, 18, 4).rotateZ(-0.55)), 'red', 'body', 1);
    HORN_RIDGES.forEach(([x0, y0, x1, y1], i) => add(root, geo(`horn.ridge${i}`, () => extrude(bar([x0, y0], [x1, y1], 3), 30).rotateZ(-0.55)), 'ink', `ridge${i}`, 0));
  }
  return { root, pose };
}

/** The frame of a hair gene's side s at rest (head space): the root, the outward axis, y down, mirrored for s = -1. */
const SIDE: [THREE.Matrix4, THREE.Matrix4] = (() => {
  const e1 = new THREE.Vector3(...GENE_ROOT.out).normalize(), e2 = new THREE.Vector3(0, 1, 0), e3 = e1.clone().cross(e2);
  const left = new THREE.Matrix4().makeBasis(e1, e2, e3).setPosition(...GENE_ROOT.at);
  return [new THREE.Matrix4().makeScale(-1, 1, 1).multiply(left), left];
})();

const tmpM = new THREE.Matrix4(), tmpR = new THREE.Matrix4(), tmpV = new THREE.Vector3();

/** A point of hair-local space (matrix M to head space) in figure space. */
function headPt(H: Xf, M: THREE.Matrix4, x: number, y: number): V3 {
  tmpV.set(x, y, 0).applyMatrix4(M);
  return H.apply([tmpV.x, tmpV.y, tmpV.z]);
}

/** A cord through hair-local points: capsules of radius w/2 with an ink rim of `ink` units. */
function cord(f: GpuFrame, H: Xf, M: THREE.Matrix4, pts: readonly Pt[], w: number, fill: RGB, ink: number) {
  let a = headPt(H, M, pts[0]![0], pts[0]![1]);
  for (let i = 1; i < pts.length; i++) {
    const b = headPt(H, M, pts[i]![0], pts[i]![1]);
    f.cap(a, b, w / 2, w / 2, fill, ink);
    a = b;
  }
}

function poseHair(G: GenesGL, h: GeneHair, H: Xf, f: GpuFrame) {
  let pair = G.kinds.get(h.kind);
  if (!pair) {
    pair = [makeKind(G, h.kind, -1), makeKind(G, h.kind, 1)];
    for (const side of pair) {
      side.root.matrixAutoUpdate = false;
      G.hair.add(side.root);
    }
    G.kinds.set(h.kind, pair);
  }
  for (const [k, p] of G.kinds) for (const side of p) side.root.visible = k === h.kind;
  placeOn(G.hair, H);
  const st = f.style, red = st.bytes.accent, sz = h.size;
  pair.forEach((side, i) => {
    const M = side.root.matrix.copy(SIDE[i]!).multiply(tmpM.makeScale(sz, sz, sz)).multiply(tmpR.makeRotationZ(geneSwing(h.turn)));
    side.root.matrixWorldNeedsUpdate = true;
    side.pose(h);
    if (h.kind === 'spike') cord(f, H, M, spikePts(h.turn), 11 * sz, red, 3 * sz);
    else if (h.kind === 'ribbon') cord(f, H, M, ribbonPts(h.turn), 20 * sz, red, 3 * sz);
    else if (h.kind === 'plug') {
      const pts = plugPts(h.turn), tip = pts[pts.length - 1]!;
      cord(f, H, M, pts, 11 * sz, st.bytes.ink, 3 * sz);
      // the spark at the plug's prongs
      const P = tmpM.copy(M).multiply(tmpR.makeTranslation(tip[0], tip[1], 0)).multiply(new THREE.Matrix4().makeRotationZ(0.45 + 0.15 * Math.sin(h.turn * 4)));
      const sp = Math.sin(h.turn * 11) > -0.2 ? 1 : 0.4;
      cord(f, H, P, [[48, 0], [58 + 8 * sp, -12 * sp], [54, -2], [68 + 8 * sp, 8 * sp]], 3.2 * sz, red, 0);
    }
  });
}

/** A chain of tapered capsules through pelvis-space points: fill, an ink rim of `lw` units. */
function chain(f: GpuFrame, X: Xf, pts: readonly V3[], rads: readonly number[], fill: RGB, lw: number) {
  let a = X.apply(pts[0]!);
  for (let i = 1; i < pts.length; i++) {
    const b = X.apply(pts[i]!);
    f.cap(a, b, rads[i - 1]!, rads[i]!, fill, lw);
    a = b;
  }
}
/** A disc of radius r at figure point q, `lift` units toward the camera, with an ink rim of `lw` units. */
function disc(f: GpuFrame, q: V3, r: number, lift: number, fill: RGB, lw: number) {
  const a: V3 = [q[0], q[1], q[2] + lift];
  f.cap(a, [a[0], a[1] + 1, a[2]], r, r, fill, lw, { part: CAP_PART.ellipse });
}
/** A line of figure points a..b, `w` units wide, `lift` units toward the camera, without ink. */
function stroke(f: GpuFrame, a: V3, b: V3, w: number, lift: number, fill: RGB) {
  f.cap([a[0], a[1], a[2] + lift], [b[0], b[1], b[2] + lift], w / 2, w / 2, fill, 0);
}

function poseLegs(G: GenesGL, l: GeneLegs, X: Xf, f: GpuFrame) {
  const st = f.style, ink = st.bytes.ink, paper = st.bytes.paper, red = st.bytes.accent, tone = (v: number) => st.grey(v);
  const { turn, snap } = l;
  if (l.kind === 'tagame') {
    for (const L of tagameLegs(snap)) {
      chain(f, X, L.pts, L.w, ink, 2.8);
      // a red ring on each joint
      for (let i = 1; i + 1 < L.pts.length; i++) {
        const q = X.apply(L.pts[i]!), r = L.w[i]! * 0.82;
        disc(f, q, r + 1.75, L.w[i]! + 1, red, 0);
        disc(f, q, r - 1.75, L.w[i]! + 1.5, ink, 0);
      }
      if (!L.pincer) continue;
      // the pincer: two blades from the foreleg's end, open by `snap`, the long one hooked, the short one toothed
      const k = L.pts[1]!, e = L.pts[2]!, ang = Math.atan2(e[1] - k[1], e[0] - k[0]), open = 0.55 * (1 - snap) + 0.06;
      for (const [side, len, hook] of [[-1, 68, 1], [1, 56, 0]] as [number, number, number][]) {
        const a = ang + side * open, ex: V3 = [e[0] + Math.cos(a) * len, e[1] + Math.sin(a) * len, e[2]];
        f.cap(X.apply(e), X.apply(ex), 7.5, 2, ink, 2.8);
        if (hook) {
          f.cap(X.apply(ex), X.apply([ex[0] - Math.cos(a + side * 1.6) * 15, ex[1] - Math.sin(a + side * 1.6) * 15, e[2]]), 2, 1, ink, 2.8);
        } else {
          for (let i = 1; i < 4; i++) {
            const u = i / 4, x = e[0] + (ex[0] - e[0]) * u, y = e[1] + (ex[1] - e[1]) * u;
            const nx = -Math.sin(a) * 7.5, ny = Math.cos(a) * 7.5;
            stroke(f, X.apply([x, y, e[2]]), X.apply([x - nx * side * 1.3 + Math.cos(a) * 6, y - ny * side * 1.3 + Math.sin(a) * 6, e[2]]), 4, 8, red);
          }
        }
      }
    }
  } else if (l.kind === 'spring') {
    if (!G.coils) {
      G.coils = ([-1, 1] as const).map((s) => {
        const c = mesh(G, geo(`spring.coil${s}`, () => {
          const { sockBot, y1, turns, n, rad } = SPRING, y0 = sockBot + 16, cx = s * SPRING.x, pts: THREE.Vector3[] = [];
          for (let i = 0; i <= n; i++) {
            const u = i / n, th = u * turns * Math.PI * 2;
            pts.push(new THREE.Vector3(cx + rad * Math.cos(th), y0 + u * (y1 - y0), rad * Math.sin(th)));
          }
          return new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), n * 3, 3.4, 6);
        }), 'tone0.76', `gene|spring|coil${s}`, 0.9);
        G.legs.add(c);
        return c;
      }) as [THREE.Mesh, THREE.Mesh];
    }
    // the coil is her suspension: its top moves with her, its foot stands on the floor (`springCoil`); the damper
    // telescopes, its body from the socket and its rod from the foot
    const coils = ([-1, 1] as const).map((s) => springCoil(X, s));
    G.coils.forEach((c, i) => {
      const k = coils[i]!, sc = (k.bot - k.top) / (SPRING.y1 - k.top);
      c.visible = true;
      c.scale.y = sc;
      c.position.y = k.top * (1 - sc);
    });
    placeOn(G.legs, X);
    ([-1, 1] as const).forEach((s, i) => {
      const cx = s * SPRING.x, { sockBot } = SPRING, hip: V3 = [s * GENE_HIP.x, GENE_HIP.y, 0], { top, bot, dy } = coils[i]!;
      chain(f, X, [hip, [cx, sockBot, 0]], [23, 19], s < 0 ? ink : paper, 2.6);
      chain(f, X, [[cx, sockBot - 4, 0], [cx, sockBot + 14, 0]], [25, 24], tone(0.5), 2.4);
      if (s < 0) stroke(f, X.apply([cx - 20, sockBot - 16, 12]), X.apply([cx + 20, sockBot - 16, 12]), 7, 14, red);
      const rest = SPRING.y1 - top;
      chain(f, X, [[cx, sockBot + 12, 0], [cx, top + rest * 0.55, 0]], [9, 9], ink, 2.0);
      chain(f, X, [[cx, bot - rest * 0.6, 0], [cx, bot + 4, 0]], [5.5, 5.5], paper, 1.8);
      chain(f, X, [[cx, bot, 0], [cx, -24 + dy, 6]], [22, 24], ink, 2.4);
      chain(f, X, [[cx, -14 + dy, -22], [cx, -14 + dy, 42]], [15, 16], ink, 2.6);
      stroke(f, X.apply([cx - 14, -44 + dy, 18]), X.apply([cx + 14, -44 + dy, 18]), 6, 14, red);
    });
  } else if (l.kind === 'blade') {
    const flex = Math.sin(turn * 3) * 5;
    for (const s of [-1, 1]) {
      const cx = s * 46;
      chain(f, X, [[s * GENE_HIP.x, GENE_HIP.y, 0], [cx, -358, 2]], [23, 18], s < 0 ? ink : paper, 2.6);
      chain(f, X, [[cx, -360, 2], [cx, -314, -4]], [19, 15], tone(0.48), 2.4);
      const kn = X.apply([cx, -338, 8]);
      disc(f, kn, 8.5, 12, ink, 0);
      disc(f, kn, 4.5, 12.5, red, 0);
      const spine = bladeSpine(cx, s, flex);
      chain(f, X, spine, BLADE_W, ink, 2.6);
      // the paper bevel and the red stripe on its front
      for (let i = 1; i < spine.length; i++) {
        const a = X.apply(spine[i - 1]!), b = X.apply(spine[i]!), lift = Math.min(BLADE_W[i - 1]!, BLADE_W[i]!);
        stroke(f, a, b, 5.5, lift, paper);
        stroke(f, a, b, 2.6, lift + 0.5, red);
      }
      chain(f, X, [[cx + s * 3, -4, 12], [cx + s * 3, -4, 42]], [6, 5.5], ink, 2.0);
    }
  } else if (l.kind === 'wheel') {
    if (!G.wheels) {
      G.wheels = ([-1, 1] as const).map((s) => {
        const w = new THREE.Group(), spokes = new THREE.Group(), k = (n: string) => `gene|wheel${s}|${n}`;
        w.position.set(s * WHEEL.x, WHEEL.y, 0);
        w.add(mesh(G, geo('wheel.tire', () => new THREE.CylinderGeometry(WHEEL.r, WHEEL.r, 28, 40).rotateZ(Math.PI / 2)), 'ink', k('tire'), 1));
        w.add(mesh(G, geo('wheel.face', () => new THREE.CylinderGeometry(WHEEL.rin, WHEEL.rin, 29, 32).rotateZ(Math.PI / 2)), 'paper', k('face'), 0));
        for (let i = 0; i < 6; i++) {
          spokes.add(mesh(G, geo(`wheel.spoke${i}`, () => new THREE.BoxGeometry(29.6, 3.8, WHEEL.rin).translate(0, 0, WHEEL.rin / 2).rotateX(-(i / 6) * Math.PI * 2)), 'ink', k(`spoke${i}`), 0));
        }
        w.add(spokes);
        w.add(mesh(G, geo('wheel.hub', () => new THREE.CylinderGeometry(12, 12, 30.5, 16).rotateZ(Math.PI / 2)), 'red', k('hub'), 0.8));
        G.legs.add(w);
        return w;
      }) as [THREE.Group, THREE.Group];
    }
    for (const w of G.wheels) {
      w.visible = true;
      w.children[2]!.rotation.x = -turn * 5;
    }
    placeOn(G.legs, X);
    for (const s of [-1, 1]) {
      const cx = s * WHEEL.x;
      chain(f, X, [[s * GENE_HIP.x, GENE_HIP.y, 0], [cx, -240, 0]], [22, 15], s < 0 ? ink : paper, 2.6);
      chain(f, X, [[cx, -246, 0], [cx, -64, 0]], [16, 12], tone(0.55), 2.4);
      chain(f, X, [[cx, WHEEL.y - WHEEL.r + 2, -16], [cx, WHEEL.y - WHEEL.r + 2, 16]], [11, 11], red, 2.2);
    }
  } else {
    for (const t of tentacles(turn)) {
      chain(f, X, t.pts, t.rads, red, 2.8);
      for (let i = 2; i <= 8; i += 2) disc(f, X.apply(t.pts[i]!), 4.5, t.rads[i]! + 1, paper, 1.6);
    }
  }
}

/** The box of the stamp's picture (head space: x, y, w, h) and its px a unit. */
const STAMP_BOX = [STAMP.at[0] - 36, STAMP.at[1] - 36, 72, 72] as const, STAMP_PX = 3;
const STAMP_FONT = `900 40px ${STAMP_FAMILY}`;
/** The hair shell that the stamp touches (head space), how far off it it lies (units: over the bangs), how much its
 *  sides bend back toward the head (as the mouth's taped sticker), and its vertices a side. */
const STAMP_ON = new Lathe(SHELL_RINGS.map((r) => ({ y: r.y, a: r.rx, b: r.rz, z: r.z0 })));
const STAMP_LIFT = 7, STAMP_CURVE = -0.004, STAMP_N = 7;

/**
 * The stamp's sticker (head space): a square of paper, flat as the mouth's taped sticker, that touches her hair
 * shell at the stamp's point (`STAMP.at`, its plane the shell's tangent plane there) and bends a little round it. Its
 * uv are the coordinates of its picture. Made once.
 */
const STAMP_GEO = (() => {
  const [cx, cy] = STAMP.at, phi = STAMP_ON.phiOf(cx, cy), e = 0.5;
  const c = STAMP_ON.local(phi, cy, STAMP_LIFT), L = (p: number, y: number) => STAMP_ON.local(p, y, STAMP_LIFT);
  const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
  const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  // round the ring (+x in a front view), the shell's normal (out of the head), down the picture (+y)
  const t1 = norm3(sub(L(phi + e / 40, cy), L(phi - e / 40, cy)));
  let n = norm3(cross(t1, sub(L(phi, cy + e), L(phi, cy - e))));
  if (n[2] < 0) n = [-n[0], -n[1], -n[2]];
  let t2 = norm3(cross(n, t1));
  if (t2[1] < 0) t2 = [-t2[0], -t2[1], -t2[2]];
  const pos: number[] = [], uv: number[] = [], ix: number[] = [];
  for (let j = 0; j < STAMP_N; j++) {
    for (let i = 0; i < STAMP_N; i++) {
      const u = i / (STAMP_N - 1), w = j / (STAMP_N - 1), x = (u - 0.5) * STAMP_BOX[2], y = (w - 0.5) * STAMP_BOX[3];
      const k = STAMP_CURVE * (x * x + y * y);
      pos.push(c[0] + t1[0] * x + t2[0] * y + n[0] * k, c[1] + t1[1] * x + t2[1] * y + n[1] * k, c[2] + t1[2] * x + t2[2] * y + n[2] * k);
      uv.push(u, w);
      if (i + 1 < STAMP_N && j + 1 < STAMP_N) {
        const a = j * STAMP_N + i, b = a + 1, d = a + STAMP_N;
        ix.push(a, b, d + 1, a, d + 1, d);
      }
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(ix);
  return g;
})();
/** The sticker's picture on its uv (`CARD_FRAG` reads them as aux.xy). */
const STAMP_VERT = /* glsl */ `
out vec4 vAux;
void main() {
  vAux = vec4(uv, 0.0, 0.0);
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}`;

function poseStamp(G: GenesGL, H: Xf) {
  if (!G.stamp) {
    const pic = new Picture(), root = new THREE.Group();
    root.matrixAutoUpdate = false;
    const m = new THREE.Mesh(STAMP_GEO, new THREE.ShaderMaterial({
      glslVersion: THREE.GLSL3, side: THREE.DoubleSide, uniforms: { uPic: { value: pic.tex } }, vertexShader: STAMP_VERT, fragmentShader: CARD_FRAG,
    }));
    m.frustumCulled = false;
    m.userData.ord = keyOrd('gene|stamp');
    root.add(m);
    G.hair.parent!.add(root);
    G.stamp = { pic, root };
  }
  // painted again only once the stamp's font has come
  G.stamp.pic.paint(STAMP_BOX, STAMP_PX, `stamp|${document.fonts.check(STAMP_FONT)}`, (g) => {
    g.imageSmoothingEnabled = false;
    paintStamp2d(g, G.style);
  });
  placeOn(G.stamp.root, H);
}

/**
 * Set the gene meshes of a figure instance for one draw (`PartGpu.update`): the hair gene on the head H (when the pose
 * hides her drills and gives no `hair` of its own), the legs on the pelvis X (when it hides her legs and gives no
 * `under`), the stamp.
 */
export function poseGenes(G: GenesGL, p: TetoPose, H: Xf, X: Xf, f: GpuFrame) {
  G.hair.visible = false;
  if (G.stamp) G.stamp.root.visible = false;
  G.legs.visible = false;
  for (const c of G.coils ?? []) c.visible = false;
  for (const w of G.wheels ?? []) w.visible = false;
  if (p.geneHair && p.hide?.drills && !p.hair) poseHair(G, p.geneHair, H, f);
  if (p.geneLegs && p.hide?.legs && !p.under) poseLegs(G, p.geneLegs, X, f);
  if (p.geneStamp) poseStamp(G, H);
  // after the poses: a kind made on this draw adds its hulls
  const lw = 2.0 * f.G;
  for (const [m, w] of G.hulls) m.uniforms.uW!.value = w * lw;
}
