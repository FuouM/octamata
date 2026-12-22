// The footwear of a figure: a boot (or a shoe) as a definition (`BootDef`: the shaft, the foot, the sole, the straps
// with their buckles, the laces, the seams and the lugs, as numbers) and the code that is the same for every boot:
//   2D    `paintBoot2d` draws the boot in ankle space from its keyforms (a front view and a profile, morphed by how far
//         the toe points across the picture); `paintBootOn` puts it on the shin.
//   GPU   `makeBoot` lofts the shaft, the foot and the sole from their rings and adds the bands, the straps with their
//         buckles, the stitches, the laces and the lugs (cel-shaded meshes, colours of the definition's look);
//         `bootPiece` merges it for the figure layer (`flatten`, `outline`), `poseBoot` places it on the shin.
//   part  `footwearPart`: the boots as a part of a character (`figure/part`).
// The kinematics are the body's (`figure/body`): `bootFrame` (the shaft on the shin), `footFlex` (the foot turns at the
// ankle pivot), `footRoll` (the sole rolls level), `bootDrop` (the boot slides down the shin to the floor). The engine
// has no character's boot: a character gives its own definition, the mannequin a plain shoe (`plainShoe`).
// Ankle space: the origin at the ankle point (the top of the shaft), +y down to the sole, +z to the toe, +x to the
// left of the boot (`side` -1 the right boot, +1 the left; the buckles go on the outer side). The 2D art: x across the
// picture, the toe toward +x in the profile.
import * as THREE from 'three';
import { morph, norm3, sub3, type V3, type Xf } from '../puppet';
import { debugColor, rigDebug } from '../rig';
import type { BodyLeg, FigurePose } from './body';
import { bootFrame } from './body';
import { box, flatten, glf, outline, outlineMat, placeOn, tintPiece } from './gpu';
import type { Ink } from './ink';
import { line, rect, shape, stitch, within, type Q } from './paint2d';
import { sortCaps, type FigureSolve, type Part, type PartTag } from './part';
import type { Proportions } from './proportions';
import type { FigureStyle, RGB } from './style';

// ---------- the definition ----------

/** A ring of a lofted boot part (ankle space): its height, centre, half width (x) and half depth (z); `front` makes
 *  the front half deeper (a toe box). */
export interface BootRing { y: number; cx: number; cz: number; rx: number; rz: number; front?: number }

/** A thin band round a ring (a welt, a cuff rim, a seam): its height, how far it stands out, its segments; `dashed`
 *  leaves every other segment out (a stitch). */
export interface BootBand { ring: BootRing; h: number; lift: number; segs: number; dashed?: boolean }

/** A point of a 2D line whose x moves with the profile: x + kx * v (v 0 in the front view, 1 in the profile). */
export type BootPt = readonly [number, number] | readonly [number, number, number];

/** The look of the GPU boot: the leather (linear colours of a cel shade in three steps, and a rim where it turns away),
 *  the buckles (lit, shade), and the flat colours of the bands and stitches (sRGB hex). */
export interface BootLook {
  leather: { light: V3; base: RGB; mid: RGB; hi: RGB; rim: RGB; steps: readonly [number, number]; rimAt: number };
  metal: { light: V3; lit: RGB; shade: RGB; step: number };
  flat: { ink: number; paper: number; sheen: number; welt: number };
}

/** The numbers of a boot. */
export interface BootDef {
  /** The straps round the shaft, top to bottom: the height (ankle space), the radius of the 3D shaft there and the
   *  centre z of the strap, and the strap end past the buckle (the 2D length in a profile; > 0 gives the 3D tab). */
  straps: readonly { y: number; r: number; z: number; tail: number }[];
  /** The lace bars on the tongue (heights). */
  laces: readonly number[];
  /** The GPU boot. */
  gpu: {
    /** The shaft, top to bottom (open at the bottom: the foot closes it). */
    shaft: readonly BootRing[];
    cuff?: BootBand;
    /** A shine strip down the inner front of the shaft: its angle off the front (to the inner side), the radius, the
     *  middle height and the size of the strip. */
    sheen?: { angle: number; r: number; y: number; w: number; h: number; d: number };
    /** Stitches down both sides (x) and the back (z) of the shaft, every `step` from `from` to `to`. */
    stitches?: { x: number; back: number; from: number; to: number; step: number };
    /** The two seams of the tongue (x), their middle height, depth and length. */
    placket?: { x: number; y: number; z: number; h: number };
    /** The lace bars: their depth and width. */
    laceBar?: { z: number; w: number };
    /** The foot (vamp and toe box), top to bottom. It turns at the ankle pivot. */
    foot: readonly BootRing[];
    toeWelt?: BootBand;
    heelSeam?: BootBand;
    /** The sole (two rings: its top and its bottom). */
    sole: readonly BootRing[];
    welt?: BootBand;
    /** Lugs under the sole: rows (z, depth), columns (x), their height y and size; a lug outside the sole outline is
     *  left out (the outline: `width[1]` at the middle `mid`, down to `width[0]` at `half` units toward the heel or
     *  the toe). */
    lugs?: {
      rows: readonly (readonly [number, number])[]; cols: readonly number[]; y: number; w: number; h: number;
      mid: number; half: number; width: readonly [number, number];
    };
  };
  /** The Canvas2D boot (ankle space; mirrored for the other side of the picture). */
  flat: {
    /** The fill of the shaft, the foot, the sole and the straps. */
    fill: 'ink' | 'paper';
    shaft: readonly Q[];
    /** A shine strip inside the shaft (x toward the inner side) and its tone. */
    sheen?: { pts: readonly (readonly [number, number])[]; tone: number };
    /** The side stitches (x mirrored to both sides). */
    seams?: readonly (readonly [number, number])[];
    /** The rim of the shaft top. */
    cuff?: readonly BootPt[];
    /** The toe and the sole: the front view and the profile. */
    toe: readonly [readonly Q[], readonly Q[]];
    sole: readonly [readonly Q[], readonly Q[]];
    /** The back view: the heel seam (a stitch) and the top line of the heel counter. */
    heel?: { seam: readonly BootPt[]; counter: readonly BootPt[] };
    /** The tongue's two seams (x, from y to y) and the half width of a lace bar. */
    tongue?: { x: number; y: readonly [number, number]; bar: number };
    /** The stitch round the toe cap, the welt line over the sole, the line of the tread. */
    toeWelt?: readonly BootPt[];
    welt?: readonly BootPt[];
    tread?: readonly BootPt[];
    /** The half width of the shaft at the straps (their ends and the buckle place go by it). */
    strapX?: number;
  };
  look: BootLook;
}

// ---------- Canvas2D ----------

/** Below this profile (|side|) a boot seen from behind shows its back (the heel seam, the strap ends). */
const BACK_BELOW = 0.45;
/** Below this profile the tongue and the laces show. */
const TONGUE_BELOW = 0.65;

const ptsAt = (pts: readonly BootPt[], v: number): [number, number][] => pts.map((p) => [p[2] === undefined ? p[0] : p[0] + p[2] * v, p[1]]);

/**
 * The boot of `def` in ankle space, side `s` of the figure. `side` is the toe across the shaft on the picture (its
 * sign: the side of the toe, its size: the profile), `facing` the toe toward the camera. `flex` turns the foot about
 * the ankle pivot at height `pivotY` (rad, + toes down). The inks are the style's.
 */
export function paintBoot2d(c: CanvasRenderingContext2D, k: Ink, def: BootDef, s: number, side: number, facing: number, flex: number, pivotY: number) {
  const F = def.flat, st = k.style, fill = F.fill === 'ink' ? st.ink : st.paper;
  const v = Math.abs(side), inS = -s, back = facing < -0.15;
  // the vamp, the toe and the sole turn about the ankle pivot. The shaft stays on the shin.
  const foot = (draw: () => void) => {
    c.save();
    c.translate(0, pivotY);
    c.rotate(flex);
    c.translate(0, -pivotY);
    draw();
    c.restore();
  };
  const toe = [{ at: 0, pts: F.toe[0] as Q[] }, { at: 1, pts: F.toe[1] as Q[] }];
  const sole = [{ at: 0, pts: F.sole[0] as Q[] }, { at: 1, pts: F.sole[1] as Q[] }];
  c.save();
  if (side < 0) c.scale(-1, 1);
  shape(c, k, F.shaft, fill);
  if (F.sheen) within(c, F.shaft, F.sheen.pts.map(([x, y]) => [-inS * x, y]), st.tone(F.sheen.tone));
  if (F.seams) {
    stitch(c, k, F.seams.map(([x, y]) => [-x, y]), st.paper, [1.2, 3.2], 1.2);
    stitch(c, k, F.seams, st.paper, [1.2, 3.2], 1.2);
  }
  if (F.cuff) line(c, k, ptsAt(F.cuff, v), 1.3, st.paper);
  foot(() => shape(c, k, morph(toe, v), fill));
  const X = F.strapX ?? 0;
  if (back && v < BACK_BELOW) {
    // the back view: the heel seam and the top of the heel counter (no buckles)
    if (F.heel) {
      stitch(c, k, ptsAt(F.heel.seam, v), st.paper, [1.2, 3.2], 1.25);
      line(c, k, ptsAt(F.heel.counter, v), 1.3, st.paper);
    }
    foot(() => {
      shape(c, k, morph(sole, v), fill);
      if (F.welt) line(c, k, ptsAt(F.welt, v), 1.3, st.paper);
    });
    // the ends of the straps round the back
    for (const { y } of def.straps) {
      line(c, k, [[-X, y - 5], [X, y - 5]], 1.1, st.tone(0.42));
      line(c, k, [[-X, y + 5], [X, y + 5]], 1.1, st.tone(0.42));
    }
  } else {
    // the front, the 3/4 view and the side: the tongue and the lace bars, the toe cap stitch, the sole, the straps
    if (F.tongue && v < TONGUE_BELOW) {
      const { x, y, bar } = F.tongue;
      line(c, k, [[-x, y[0]], [-x, y[1]]], 1.0, st.tone(0.4));
      line(c, k, [[x, y[0]], [x, y[1]]], 1.0, st.tone(0.4));
      for (const ly of def.laces) line(c, k, [[-bar, ly], [bar, ly]], 1.3, st.paper);
    }
    foot(() => {
      if (F.toeWelt) stitch(c, k, ptsAt(F.toeWelt, v), st.paper, [1.3, 3.2], 1.2);
      shape(c, k, morph(sole, v), fill);
      if (F.welt) line(c, k, ptsAt(F.welt, v), 1.3, st.paper);
      if (F.tread) line(c, k, ptsAt(F.tread, v), 1.0, st.tone(0.42));
    });
    for (const { y, tail } of def.straps) {
      // the strap round the shaft (its end past the buckle shows in a profile), its stitch, the buckle and its prong
      const x1 = X + tail * v;
      const strap: Q[] = [[-X, y - 6, 1], [x1, y - 6.5, 1], [x1 + 1, y + 6, 1], [-X - 1, y + 6.5, 1]];
      shape(c, k, strap, fill, 1.6);
      stitch(c, k, [[-X + 3, y - 3.8], [x1 - 3, y - 4.4]], st.paper, [1.2, 3], 1.1);
      const b = -inS * (X - 4) * (1 - v) + (X - 6) * v;
      shape(c, k, rect(b - 5.0, y - 7.4, b + 5.0, y + 7.4), st.paper, 1.5);
      shape(c, k, rect(b - 2.0, y - 4.2, b + 2.0, y + 4.2), st.ink, 0);
      line(c, k, [[b - 2.0, y], [b + 2.6, y]], 1.25, st.paper);
    }
  }
  c.restore();
}

/**
 * The boot of `def` on a shin: at the ankle point `A`, slid `drop` units down the shaft, turned with the shaft frame
 * `X` (`bootFrame`) on the picture, the toe across the shaft by the frame's +z, the foot flexed by `flex` (scaled by the
 * profile: a boot seen from the front shows no flex).
 */
export function paintBootOn(c: CanvasRenderingContext2D, k: Ink, def: BootDef, s: number, A: V3, X: Xf, flex: number, pivotY: number, drop: number) {
  c.save();
  // the shaft on the shin: the in-plane angle of the frame's +y
  const ey = X.dir([0, 1, 0]), ez = X.dir([0, 0, 1]), r = Math.atan2(-ey[0], ey[1]);
  c.translate(A[0] + ey[0] * drop, A[1] + ey[1] * drop);
  c.rotate(r);
  // the toe across the shaft on the picture: its sign is the side of the art, its size the profile
  const across = ez[0] * Math.cos(r) + ez[1] * Math.sin(r);
  paintBoot2d(c, k, def, s, across, ez[2], flex * Math.abs(across), pivotY);
  c.restore();
}

// ---------- GPU ----------

const vec3 = (v: readonly number[]) => `vec3(${v.map(glf).join(', ')})`;

/** The cel shader of the leather: view-space light, three steps and a rim where the surface turns away, so that
 *  boots that overlap stay apart in a side view. No scene lights. */
function leatherMat(L: BootLook['leather']): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    side: THREE.DoubleSide,
    vertexShader: `
      varying vec3 vN;
      void main() {
        vN = normalize(normalMatrix * normal);
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: `
      varying vec3 vN;
      void main() {
        // the normal toward the camera on back faces and under a negative scale
        vec3 n = gl_FrontFacing ? normalize(vN) : -normalize(vN);
        vec3 L = normalize(${vec3(L.light)});
        float ndl = dot(n, L);
        float rim = 1.0 - abs(n.z);
        vec3 base = ${vec3(L.base)};
        vec3 mid  = ${vec3(L.mid)};
        vec3 hi   = ${vec3(L.hi)};
        vec3 rimC = ${vec3(L.rim)};
        vec3 col = base;
        if (ndl > ${glf(L.steps[0])}) col = hi;
        else if (ndl > ${glf(L.steps[1])}) col = mid;
        if (rim > ${glf(L.rimAt)}) col = max(col, rimC);
        gl_FragColor = vec4(col, 1.0);
      }
    `,
  });
}

/** The cel shader of the buckles: two steps, so their front and their sides read apart. */
function metalMat(M: BootLook['metal']): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    side: THREE.DoubleSide,
    vertexShader: `
      varying vec3 vN;
      void main() {
        vN = normalize(normalMatrix * normal);
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: `
      varying vec3 vN;
      void main() {
        vec3 n = gl_FrontFacing ? normalize(vN) : -normalize(vN);
        vec3 L = normalize(${vec3(M.light)});
        float ndl = dot(n, L);
        vec3 lit = ${vec3(M.lit)};
        vec3 shd = ${vec3(M.shade)};
        gl_FragColor = vec4(ndl > ${glf(M.step)} ? lit : shd, 1.0);
      }
    `,
  });
}

/** A closed lofted tube through elliptical rings (the front half of a ring deepened by its `front`). */
function loftRings(rings: readonly BootRing[], segs = 24, capTop = true, capBot = true): THREE.BufferGeometry {
  const nR = rings.length;
  const pos: number[] = [];
  const idx: number[] = [];
  for (let j = 0; j < nR; j++) {
    const r = rings[j]!;
    const fe = r.front ?? 0;
    for (let k = 0; k < segs; k++) {
      const a = (k / segs) * Math.PI * 2;
      const sx = Math.sin(a), cz = Math.cos(a);
      const rz = cz > 0 ? r.rz + fe : r.rz;
      pos.push(r.cx + sx * r.rx, r.y, r.cz + cz * rz);
    }
  }
  for (let j = 0; j + 1 < nR; j++) {
    for (let k = 0; k < segs; k++) {
      const k1 = (k + 1) % segs;
      const a = j * segs + k, b = j * segs + k1;
      const c = (j + 1) * segs + k1, d = (j + 1) * segs + k;
      idx.push(a, d, c, a, c, b);
    }
  }
  if (capTop) {
    const ci = pos.length / 3;
    pos.push(rings[0]!.cx, rings[0]!.y, rings[0]!.cz);
    for (let k = 0; k < segs; k++) idx.push(ci, k, (k + 1) % segs);
  }
  if (capBot) {
    const last = (nR - 1) * segs;
    const ci = pos.length / 3;
    pos.push(rings[nR - 1]!.cx, rings[nR - 1]!.y, rings[nR - 1]!.cz);
    for (let k = 0; k < segs; k++) idx.push(ci, last + ((k + 1) % segs), last + k);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

/** A thin ribbon round a ring (a welt, a cuff rim, a stitch line). */
function bandRing(b: BootBand): THREE.BufferGeometry {
  const { ring: r, h, lift, segs, dashed = false } = b;
  const pos: number[] = [];
  const idx: number[] = [];
  const fe = r.front ?? 0;
  const rx = r.rx + lift, rzB = r.rz + lift, rzF = r.rz + fe + lift;
  const y0 = r.y - h * 0.5, y1 = r.y + h * 0.5;
  for (let k = 0; k < segs; k++) {
    if (dashed && k % 2 === 1) continue;
    const a0 = (k / segs) * Math.PI * 2;
    const a1 = ((k + (dashed ? 0.55 : 1)) / segs) * Math.PI * 2;
    const pt = (a: number, y: number): [number, number, number] => {
      const sx = Math.sin(a), cz = Math.cos(a);
      return [r.cx + sx * rx, y, r.cz + cz * (cz > 0 ? rzF : rzB)];
    };
    const base = pos.length / 3;
    pos.push(...pt(a0, y0), ...pt(a1, y0), ...pt(a1, y1), ...pt(a0, y1));
    idx.push(base, base + 3, base + 2, base, base + 2, base + 1);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

/**
 * The boot of `def` (`side` -1 the right boot, +1 the left) in ankle space (+y down, +z to the toe), as cel-shaded
 * meshes with no outline (`bootPiece` adds it). The vamp, the toe and the sole are in the child group `foot`: its
 * origin is the ankle pivot (`pivot`, `Proportions.foot.pivot`) and its meshes are moved by -pivot, so its rotation
 * turns the foot about the pivot. For an ankle flex k (`footFlex`, + toes down) set foot.rotation.x = -k: three's
 * rotation.x = θ moves +z toward -y, which is up in y-down space.
 */
export function makeBoot(def: BootDef, side: -1 | 1, pivot: V3): THREE.Group {
  const G = def.gpu, look = def.look;
  const root = new THREE.Group();
  root.name = side < 0 ? 'boot3dR' : 'boot3dL';
  const foot = new THREE.Group();
  foot.name = 'foot';
  foot.position.set(pivot[0], pivot[1], pivot[2]);
  root.add(foot);
  const onFoot = (m: THREE.Mesh) => {
    m.position.sub(foot.position);
    foot.add(m);
  };

  const inkMat = leatherMat(look.leather);
  const darkMat = new THREE.MeshBasicMaterial({ color: look.flat.ink, side: THREE.DoubleSide });
  const paperMat = new THREE.MeshBasicMaterial({ color: look.flat.paper, side: THREE.DoubleSide });
  const buckleMat = metalMat(look.metal);
  const sheenMat = new THREE.MeshBasicMaterial({ color: look.flat.sheen, side: THREE.DoubleSide });
  const weltMat = new THREE.MeshBasicMaterial({ color: look.flat.welt, side: THREE.DoubleSide });

  // 1. the shaft, its cuff rim, its shine strip, its stitches, the tongue's seams and the lace bars
  root.add(new THREE.Mesh(loftRings(G.shaft, 24, true, false), inkMat));
  if (G.cuff) root.add(new THREE.Mesh(bandRing(G.cuff), paperMat));
  if (G.sheen) {
    const sh = G.sheen, a = -side * sh.angle;
    const strip = box(Math.sin(a) * sh.r, sh.y, Math.cos(a) * sh.r, sh.w, sh.h, sh.d, sheenMat);
    strip.rotation.y = a;
    root.add(strip);
  }
  if (G.stitches) {
    const S = G.stitches;
    for (let y = S.from; y <= S.to; y += S.step) {
      root.add(box(-S.x, y, 0, 1.0, 3.2, 1.4, paperMat));
      root.add(box(S.x, y, 0, 1.0, 3.2, 1.4, paperMat));
      root.add(box(0, y, -S.back, 1.4, 3.2, 1.0, paperMat));
    }
  }
  if (G.placket) {
    const P = G.placket;
    root.add(box(-P.x, P.y, P.z, 1.1, P.h, 1.0, sheenMat));
    root.add(box(P.x, P.y, P.z, 1.1, P.h, 1.0, sheenMat));
  }
  if (G.laceBar) for (const ly of def.laces) root.add(box(0, ly, G.laceBar.z, G.laceBar.w, 1.8, 1.4, paperMat));

  // 2. the foot: the vamp and the toe box, the toe cap stitch, the heel seam
  onFoot(new THREE.Mesh(loftRings(G.foot, 28, false, true), inkMat));
  if (G.toeWelt) onFoot(new THREE.Mesh(bandRing(G.toeWelt), paperMat));
  if (G.heelSeam) onFoot(new THREE.Mesh(bandRing(G.heelSeam), sheenMat));

  // 3. the sole and its welt stripe
  onFoot(new THREE.Mesh(loftRings(G.sole, 28, true, true), inkMat));
  if (G.welt) onFoot(new THREE.Mesh(bandRing(G.welt), weltMat));

  // 4. the lugs: a grid of blocks in aligned columns, so the front, the back and the side show the teeth
  if (G.lugs) {
    const L = G.lugs;
    for (const [z, d] of L.rows) {
      const u = (z - L.mid) / L.half;
      const halfW = Math.max(L.width[0], L.width[1] * Math.sqrt(Math.max(0.2, 1 - u * u * 0.85)));
      for (const x of L.cols) {
        if (Math.abs(x) + 4 > halfW + 4) continue;
        onFoot(box(x, L.y, z, L.w, L.h, d, inkMat));
      }
    }
  }

  // 5. the straps round the shaft, each with a buckle on the outer side (a hollow frame, a prong, a dark backing);
  // a strap with a tail has its end sticking out past the buckle
  for (const { y, r, z: cz, tail } of def.straps) {
    const strapRings: BootRing[] = [
      { y: y - 6.2, cx: 0, cz, rx: r + 2.4, rz: r + 2.4 },
      { y: y + 6.2, cx: 0, cz, rx: r + 2.4, rz: r + 2.4 },
    ];
    root.add(new THREE.Mesh(loftRings(strapRings, 24, true, true), inkMat));
    // its stitch along the top and its lower edge
    root.add(new THREE.Mesh(bandRing({ ring: { y: y - 4.0, cx: 0, cz, rx: r + 2.4, rz: r + 2.4 }, h: 1.2, lift: 0.35, segs: 32, dashed: true }), paperMat));
    root.add(new THREE.Mesh(bandRing({ ring: { y: y + 5.8, cx: 0, cz, rx: r + 2.4, rz: r + 2.4 }, h: 1.0, lift: 0.3, segs: 24 }), sheenMat));

    const bx = side * (r + 3.8);
    const bz = cz + 5;
    // the frame: four bars round a hollow
    root.add(box(bx, y - 6.2, bz, 3.8, 2.8, 12.0, buckleMat));
    root.add(box(bx, y + 6.2, bz, 3.8, 2.8, 12.0, buckleMat));
    root.add(box(bx, y, bz - 4.8, 3.8, 15.2, 2.8, buckleMat));
    root.add(box(bx, y, bz + 4.8, 3.8, 15.2, 2.8, buckleMat));
    // the prong, the dark backing in the hollow
    root.add(box(bx + side * 0.4, y, bz + 1.0, 3.4, 2.0, 5.5, buckleMat));
    root.add(box(bx - side * 1.0, y, bz, 2.0, 9.6, 6.8, darkMat));
    if (tail > 0) {
      root.add(box(bx - side * 0.8, y, bz + 11, 2.8, 10.5, 12, inkMat));
      root.add(box(bx + side * 0.7, y - 3.2, bz + 11, 0.8, 1.2, 9, paperMat));
    }
  }

  return root;
}

/**
 * The boot of `def` for a figure layer (`figure/gpu`): `makeBoot` with the foot merged on its own (it turns at the
 * ankle), then the shaft, each into the sheet materials of `style` (`flatten`) with the ink hull `hull` (`outline`)
 * on its cel-shaded meshes. Returns the boot (hidden, its matrix set by `poseBoot`) and its foot.
 */
export function bootPiece(def: BootDef, side: -1 | 1, pivot: V3, style: FigureStyle, hull: readonly [THREE.ShaderMaterial, THREE.ShaderMaterial]): { boot: THREE.Group; foot: THREE.Object3D } {
  const lines = (g: THREE.Object3D) => {
    for (const { mesh, cel } of flatten(g, style)) if (cel) outline(mesh, hull);
  };
  const boot = makeBoot(def, side, pivot), foot = boot.getObjectByName('foot')!;
  foot.removeFromParent();
  lines(foot);
  lines(boot);
  boot.matrixAutoUpdate = false;
  boot.visible = false;
  boot.add(foot);
  return { boot, foot };
}

/** Place a boot of `bootPiece` on its shin: the shaft frame `X` (`bootFrame`), slid `drop` units down it (`bootDrop`),
 *  the foot flexed at the ankle (`footFlex`) and rolled level across a standing sole (`footRoll`; Euler XYZ: the roll
 *  first). */
export function poseBoot(boot: THREE.Object3D, foot: THREE.Object3D, X: Xf, drop: number, flex: number, roll: number) {
  placeOn(boot, X, drop);
  foot.rotation.set(-flex, 0, roll);
}

// ---------- the part ----------

/** A boot of a solved pose: its side, the knee and the ankle point, the shaft frame, the slide, the flex and the
 *  roll. */
export interface BootState { s: -1 | 1; K: V3; A: V3; X: Xf; drop: number; flex: number; roll: number }

/** The options of `footwearPart`: the poses that wear the boots (default all), the poses whose boots Canvas2D draws
 *  (default `when`), whether the 2D boot slides down the shin (`bootDrop`; default true; false: it stands on the ankle
 *  point), and a depth-sorted pass that the 2D boot joins (`PartPiece.join`: the member `leg<side>`, one capsule from
 *  the ankle point `length` units on along the shin, radius `r`). */
export interface FootwearPartOpts<P> {
  when?: (p: P) => boolean;
  flatWhen?: (p: P) => boolean;
  flatDrop?: boolean;
  join?: { pass: string; length: number; r: number };
}

/**
 * The boots of `def` as a part (`figure/part`) of a body of proportions `P`, one on each leg of the rig. Each boot
 * draws right after its leg (the leg pieces of order 1 + 0.01 i). Canvas2D: `paintBootOn`; GPU: `bootPiece` and
 * `poseBoot` (slid down the shin), with their ink hull 2 lines wide. Its debug tag: part `boot`, the leg's side,
 * layer 1.
 */
export function footwearPart<P extends FigurePose>(def: BootDef, P: Proportions, o: FootwearPartOpts<P> = {}): Part<P, BootState[]> {
  const tagOf = (b: BootState): PartTag => ({ part: 'boot', side: b.s, layer: 1 });
  const pivot = P.foot.pivot, J = o.join;
  return {
    name: 'boot',
    solve: (f: FigureSolve<P>) => {
      if (o.when && !o.when(f.p)) return [];
      return f.R.legs.map((l: BodyLeg) => ({
        s: l.s, K: l.l.b, A: l.l.c, X: bootFrame(l), drop: f.body.bootDrop(l), flex: f.body.footFlex(l), roll: f.body.footRoll(l),
      }));
    },
    pieces: (st, f) => (o.flatWhen && !o.flatWhen(f.p) ? [] : st.map((b, i) => {
      if (!J) return { order: 1 + 0.01 * i, tag: tagOf(b), i };
      const d = norm3(sub3(b.A, b.K)), foot: V3 = [b.A[0] + d[0] * J.length, b.A[1] + d[1] * J.length, b.A[2] + d[2] * J.length];
      return { order: 1 + 0.01 * i, tag: tagOf(b), i, join: { pass: J.pass, member: `leg${b.s}`, sort: sortCaps(b.A, foot, J.r, J.r, 1) } };
    })),
    paint2d: (c, k, st, piece) => {
      const b = st[piece.i]!;
      paintBootOn(c, k, def, b.s, b.A, b.X, b.flex, pivot[1], o.flatDrop === false ? 0 : b.drop);
    },
    gpu: {
      build: ({ style, group }) => {
        const hull: [THREE.ShaderMaterial, THREE.ShaderMaterial] = [outlineMat(1, style), outlineMat(-1, style)];
        const boots = ([-1, 1] as const).map((side) => bootPiece(def, side, pivot, style, hull));
        for (const b of boots) group.add(b.boot);
        return { hull, boots };
      },
      update: (h, st, f) => {
        const { hull, boots } = h as { hull: [THREE.ShaderMaterial, THREE.ShaderMaterial]; boots: { boot: THREE.Group; foot: THREE.Object3D }[] };
        const mode = rigDebug();
        hull[0].uniforms.uW!.value = 2.0 * f.G;
        hull[1].uniforms.uW!.value = -2.0 * f.G;
        for (const b of boots) b.boot.visible = false;
        for (const b of st) {
          const g = boots[b.s < 0 ? 0 : 1]!;
          poseBoot(g.boot, g.foot, b.X, b.drop, b.flex, b.roll);
          tintPiece(g.boot, mode ? debugColor(tagOf(b), mode) : null);
        }
      },
    },
  };
}

// ---------- the plain shoe ----------

/** The 2D teeth of a lugged sole (ankle space, from x1 back to x0): `n` teeth between `y` (the sole's bottom) and
 *  `y - h`, each `w[0]` wide at the bottom and `w[1]` at the top, raised `gap[2]` over the arch from `gap[0]` to
 *  `gap[1]`. Corners sharp. */
export function lugTeeth(x0: number, x1: number, n: number, y: number, h: number, w: readonly [number, number], gap?: readonly [number, number, number]): Q[] {
  const o: Q[] = [];
  for (let i = n - 1; i >= 0; i--) {
    const x = x0 + ((x1 - x0) * (i + 0.5)) / n;
    const arch = gap && x > gap[0] && x < gap[1] ? -gap[2] : 0;
    o.push([x + w[0], y + arch, 1], [x + w[1], y - h + arch, 1], [x - w[1], y - h + arch, 1], [x - w[0], y + arch, 1]);
  }
  return o;
}

/**
 * A plain low shoe for a foot of the proportions `foot` (`Proportions.foot`: the ankle point at the pivot's height
 * or above it, the sole `boot` units under the ankle point, the heel, the toe and the half width of the sole): a
 * short collar, a rounded toe box, a thin sole with a welt line; no straps, no laces. Paper with ink outlines, in the
 * look `look`.
 */
export function plainShoe(foot: Proportions['foot'], look: BootLook): BootDef {
  const B = foot.boot, { heel, toe, half } = foot.sole, mid = (heel + toe) / 2, len = (toe - heel) / 2;
  const sy = 0.88 * B, collar = 0.75 * half;
  const ring = (y: number, f: number, fz: number, front = 0): BootRing => ({ y, cx: 0, cz: mid * fz, rx: half * f, rz: len * fz, front });
  const pts = (q: [number, number, 0 | 1][]): Q[] => q.map(([x, y, c]) => (c ? [x, y, 1] : [x, y]));
  return {
    straps: [],
    laces: [],
    gpu: {
      shaft: [{ y: 0, cx: 0, cz: 0, rx: collar, rz: collar }, { y: 0.3 * B, cx: 0, cz: 0, rx: collar * 1.02, rz: collar * 1.02 }],
      foot: [ring(0.2 * B, 0.8, 0.35), ring(0.5 * B, 0.95, 0.7), ring(0.75 * B, 1, 0.92), ring(sy, 1, 1)],
      sole: [ring(sy, 1.04, 1.02), ring(B, 1.04, 1.02)],
      welt: { ring: ring(0.94 * B, 1.04, 1.02), h: 0.02 * B, lift: 0.3, segs: 32 },
    },
    flat: {
      fill: 'paper',
      shaft: pts([[-collar, 0, 1], [collar, 0, 1], [collar, 0.3 * B, 0], [-collar, 0.3 * B, 0]]),
      toe: [
        pts([[-collar, 0.2 * B, 0], [-half, 0.6 * B, 0], [-half, sy, 1], [half, sy, 1], [half, 0.6 * B, 0], [collar, 0.2 * B, 0]]),
        pts([[heel * 0.8, 0.2 * B, 0], [heel, 0.6 * B, 0], [heel, sy, 1], [toe, sy, 1], [toe * 0.92, 0.55 * B, 0], [collar, 0.2 * B, 0]]),
      ],
      sole: [
        pts([[-half * 1.04, sy, 1], [half * 1.04, sy, 1], [half * 1.04, B, 1], [-half * 1.04, B, 1]]),
        pts([[heel * 1.02, sy, 1], [toe * 1.02, sy, 1], [toe * 1.02, B, 1], [heel * 1.02, B, 1]]),
      ],
      welt: [[-half, 0.94 * B], [half, 0.94 * B, toe - half]],
    },
    look,
  };
}
