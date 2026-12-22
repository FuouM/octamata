// A character: a body (`figure/body`: proportions, springs, the hooks of the hands and head cards), a style
// (`figure/style`) and an ordered list of parts (`figure/part`). `figure(spec)` puts it together.
//   solve    the rig of a pose (layers steadied over the motion, or layers solved before), the lag of the springs,
//            then each part in order: a part reads the volumes and the solve channels of the parts before it
//   paint2d  every piece of every part on Canvas2D, sorted by its draw order. Each piece goes through `rigPart` of
//            `@pve/engine/rig` with its debug tag, so `pve rig cost` times it and `pve rig --debug` tints it. A piece
//            that joins a depth-sorted pass draws in the pass of the piece that hosts it (`PartPiece.join`)
//   probe    the body's probe and the parts' additions
//   CharacterGL  the GPU painter of a character: figure instances (a three.js group each) between the cuts of a
//            `FigureLayer` (`figure/layer`); each part's `gpu` builds its meshes once per instance and updates them.
//            Held figures are placed again without a new build while their key stays; spare instances wait for
//            the next key (`reserve` makes them ahead)
// Space: figure space (`figure/proportions`).
import * as THREE from 'three';
import type { PaintLimb } from '../clothpaint';
import type { SortPiece } from '../depthsort';
import { capsule, type Lathe, type V3, type Xf } from '../puppet';
import { warmTarget } from '../gl';
import { debugColor, rigDebug, rigPart, rigStepEnd, rigStepStart, type RigParam, type RigProbe } from '../rig';
import { Body, type BodyOpts, type FigureMotion, type FigurePose, type LagChannel, type Layers } from './body';
import { angles, capsuleFrag, figureSort, FLAT_FRAG, gridHull, gridIndex, inkFrag, PLAIN_FRAG, quadIndex, rank, shader, Surf } from './gpu';
import { inkAt, lw, type Ink } from './ink';
import type { GpuFigures } from './layer';
import { Channels, type FigureSolve, type GpuFrame, type Paint2D, type Part, type PartPiece, type PartTag } from './part';
import type { Proportions } from './proportions';
import type { FigureStyle, RGB } from './style';
import type { Vol } from './volumes';

/** The input of `figure`. */
export interface CharacterSpec<P extends FigurePose, A extends object, K extends string> {
  proportions: Proportions;
  style: FigureStyle;
  /** The spring channels of the parts (`LagChannel`). */
  springs?: readonly LagChannel<K>[];
  /** The other hooks of the body (`BodyOpts`: the part data of an arm, the hands on the body, the head cards). */
  hooks?: Omit<BodyOpts<P, A, K>, 'springs'>;
  /** The parts, in solve order (also the order of their GPU builds and updates, and of pieces at one draw order). */
  parts: readonly Part<P, never, A, K>[];
}

/** A solved pose of a character: the solve of each part (its own `FigureSolve`, with the volumes before it), its
 *  state, and all draw pieces sorted by their draw order (see `PartPiece`). */
export interface CharacterSolve<P extends FigurePose, A extends object, K extends string> {
  f: FigureSolve<P, A, K>[];
  states: unknown[];
  pieces: { part: number; piece: PartPiece }[];
}

/** The options of `Character.solve`: a small figure (`coarse`: the parts may solve on coarser grids), and the draw
 *  layers solved before (`Body.steadyOf` of the same pose and motion: the solve then skips the steady). */
export interface SolveOpts {
  coarse?: boolean;
  layers?: Layers;
}

/** A character of a body, a style and parts (see the header). */
export class Character<P extends FigurePose = FigurePose, A extends object = object, K extends string = string> {
  readonly body: Body<P, A, K>;
  readonly style: FigureStyle;
  readonly parts: readonly Part<P, unknown, A, K>[];
  /** The pose fields of all parts, as `pve rig` settings. */
  readonly params: Readonly<Record<string, RigParam>>;

  constructor(spec: CharacterSpec<P, A, K>) {
    this.body = new Body<P, A, K>(spec.proportions, { ...spec.hooks, ...(spec.springs ? { springs: spec.springs } : {}) });
    this.style = spec.style;
    this.parts = spec.parts as readonly Part<P, unknown, A, K>[];
    this.params = Object.assign({}, ...this.parts.map((x) => x.params ?? {})) as Record<string, RigParam>;
  }

  /** Solve pose p at time t. With `motion`, the springs replay it and the draw layers are steadied over it. */
  solve(p: P, t = 0, motion?: FigureMotion<P>, o: SolveOpts = {}): CharacterSolve<P, A, K> {
    // `pve rig cost` times the steps: the rig, the steadied layers, the springs, then each part
    let t0 = rigStepStart();
    const R = this.body.rig(p);
    rigStepEnd('solve rig', t0);
    t0 = rigStepStart();
    if (o.layers) this.body.applyLayers(R, o.layers);
    else if (motion) this.body.steady(R, motion.t, (u) => motion.at(u).pose);
    rigStepEnd('solve layers', t0);
    t0 = rigStepStart();
    const lag = motion ? this.body.lag(motion) : this.body.still;
    rigStepEnd('solve springs', t0);
    const vols: Vol[] = [], fs: FigureSolve<P, A, K>[] = [], states: unknown[] = [], ch = new Channels();
    const pieces: { part: number; piece: PartPiece }[] = [];
    this.parts.forEach((part, i) => {
      const f: FigureSolve<P, A, K> = { body: this.body, R, p, lag, t: motion?.t ?? t, vols: vols.slice(), coarse: !!o.coarse, ch };
      const ts = rigStepStart();
      const s = part.solve(f);
      rigStepEnd(`solve ${part.name}`, ts);
      fs.push(f);
      states.push(s);
      for (const piece of part.pieces?.(s, f) ?? []) pieces.push({ part: i, piece });
      if (part.colliders) vols.push(...part.colliders(s, f));
    });
    pieces.sort((a, b) => a.piece.order - b.piece.order || (a.piece.sub ?? 0) - (b.piece.sub ?? 0) || a.part - b.part || a.piece.i - b.piece.i);
    return { f: fs, states, pieces };
  }

  /**
   * Paint a solve on Canvas2D with the feet at (x, y), `scale` px per unit. The halftone is a pattern on the device
   * grid: the paint samples it without smoothing. A piece that joins a pass with a host draws in the host's pass: the
   * pieces of one member (in draw order) as one painter, clipped to their capsules grown by the outline width and a
   * unit.
   */
  paint2d(c: CanvasRenderingContext2D, x: number, y: number, scale: number, S: CharacterSolve<P, A, K>) {
    const k = inkAt(this.style, scale);
    const hosts = new Set<string>();
    for (const { piece } of S.pieces) if (piece.host) hosts.add(piece.host);
    const joined = (piece: PartPiece) => !!piece.join && hosts.has(piece.join.pass);
    const one = (g: CanvasRenderingContext2D, part: number, piece: PartPiece) => {
      const pt = this.parts[part]!, t = piece.tag;
      rigPart(g, t.part, () => pt.paint2d!(g, k, S.states[part], piece, S.f[part]!, d), t);
    };
    const passes = new Map<string, Map<string, { sort: SortPiece[]; of: { part: number; piece: PartPiece }[] }>>();
    for (const e of S.pieces) {
      if (!joined(e.piece)) continue;
      const j = e.piece.join!;
      let ms = passes.get(j.pass);
      if (!ms) passes.set(j.pass, (ms = new Map()));
      let m = ms.get(j.member);
      if (!m) ms.set(j.member, (m = { sort: [], of: [] }));
      m.sort.push(...j.sort);
      m.of.push(e);
    }
    const pad = lw(k, this.style.lw) + 1, limbs = new Map<string, PaintLimb[]>();
    for (const [pass, ms] of passes) {
      limbs.set(pass, [...ms.values()].map((m): PaintLimb => ({ pieces: m.sort, pad, draw: (g) => { for (const e of m.of) one(g, e.part, e.piece); } })));
    }
    const d: Paint2D = { ch: new Channels(), members: (pass) => limbs.get(pass) ?? [] };
    c.save();
    c.translate(x, y);
    c.scale(scale, scale);
    c.lineJoin = 'round';
    c.lineCap = 'round';
    c.imageSmoothingEnabled = false;
    for (const { part, piece } of S.pieces) if (!joined(piece)) one(c, part, piece);
    c.restore();
  }

  /** The probe of `pve rig`: the body's, with the parts' additions (their joints, bodies, ends and cloth). */
  probe(S: CharacterSolve<P, A, K>): RigProbe {
    const base = this.body.probe(S.f[0]?.R ?? this.body.rig({} as P), S.f[0]?.p);
    const pr: RigProbe = { ...base, joints: { ...base.joints }, layers: { ...base.layers } };
    this.parts.forEach((part, i) => {
      const add = part.probe?.(S.states[i], S.f[i]!);
      if (!add) return;
      Object.assign(pr.joints, add.joints ?? {});
      Object.assign(pr.layers!, add.layers ?? {});
      if (add.limbs) pr.limbs = [...(pr.limbs ?? []), ...add.limbs];
      if (add.bodies) pr.bodies = [...(pr.bodies ?? []), ...add.bodies];
      if (add.ends) pr.ends = [...(pr.ends ?? []), ...add.ends];
      if (add.soles) pr.soles = [...(pr.soles ?? []), ...add.soles];
      if (add.cloth) pr.cloth = [...(pr.cloth ?? []), ...add.cloth];
    });
    return pr;
  }
}

/** A character of a body, a style and parts. */
export function figure<P extends FigurePose, A extends object = object, K extends string = string>(spec: CharacterSpec<P, A, K>): Character<P, A, K> {
  return new Character<P, A, K>(spec);
}

/** The ink and fill of a piece on Canvas2D: one path of tapered capsules (a limb) stroked at twice the line width,
 *  then filled, so the limb has one outline with no kink at its joints. */
export function limb2d(c: CanvasRenderingContext2D, k: Ink, caps: readonly (readonly [V3, V3, number, number])[], fill: string) {
  c.beginPath();
  for (const [a, b, ra, rb] of caps) capsule(c, a, b, ra, rb);
  c.lineWidth = 2 * lw(k, k.style.lw);
  c.strokeStyle = k.style.ink;
  c.stroke();
  c.fillStyle = fill;
  c.fill();
}

// ---------------------------------------------------------------- GPU

/** The most capsule impostors of one figure instance. */
const CAPS = 640;

/** A figure instance on the GPU: its group, the cut it shows on, the frame it was placed in, its held key ('' when it
 *  holds none), the handles of the parts' own meshes, the channels of its build, the meshes of the helpers by key, the
 *  capsules of this draw, and whether its world matrices are out of date (`moved`: a draw placed or built it). */
interface Inst {
  group: THREE.Group;
  cut: number;
  stamp: number;
  key: string;
  handles: unknown[];
  ch: Channels;
  surfs: Map<string, Surf>;
  capMat: THREE.ShaderMaterial;
  caps: Surf;
  n: number;
  moved: boolean;
}

/** The options of `CharacterGL`: the device px a unit under which a figure is small (`GpuFrame.coarse`, the solve's
 *  `coarse`; default none), and the render order of a frame's first instance (`orderFrom`, default 1). three gives
 *  the groups inside an instance (its pieces) the render order 0: at 0 the first instance's own meshes (the helpers'
 *  surfaces) sort with all the pieces by rank and depth, at 1 after them. Either is the same picture on every page;
 *  a character keeps the one its approved pictures were made with. */
export interface CharacterGLOpts {
  coarse?: number;
  orderFrom?: number;
}

/** What `CharacterGL.draw` draws: a solve, or a solve made when the draw needs one (`coarse`: a small figure). */
export type CharacterDraw<P extends FigurePose, A extends object, K extends string> = CharacterSolve<P, A, K> | ((coarse: boolean) => CharacterSolve<P, A, K>);

/**
 * The GPU painter of a character (`GpuFigures` of `figure/layer`). `draw` places an instance on a cut of a
 * `FigureLayer` and sets its meshes; `render` draws the instances of one cut; `clear` ends the frame. The instances of
 * a frame draw in the order of their `draw` calls (the group's render order); within an instance the materials' ranks
 * and the surfaces' keys fix the order (`figureSort`).
 */
export class CharacterGL<P extends FigurePose = FigurePose, A extends object = object, K extends string = string> implements GpuFigures {
  private scene = new THREE.Scene();
  private cam = new THREE.OrthographicCamera(0, 1, 1, 0, 0, 20000);
  private flat = rank(shader(FLAT_FRAG, THREE.DoubleSide), 1);
  private plains = new Map<string, THREE.ShaderMaterial>();
  private hullMat: THREE.ShaderMaterial;
  private insts: Inst[] = [];
  private used = 0;
  /** Held instances by their key (`draw`'s `hold`), and spare instances for the next key. */
  private held = new Map<string, Inst>();
  private spare: Inst[] = [];
  /** The frame now (`clear` steps it), and the place of the next instance in its draw order. */
  private frame = 1;
  private order: number;
  private orderFrom: number;
  private coarseBelow: number;
  /** Whether the next `render` makes the programs of every mesh (`warm`). */
  private warming = false;

  constructor(readonly ch: Character<P, A, K>, private renderer: THREE.WebGLRenderer, o: CharacterGLOpts = {}) {
    // `render` updates the world matrices of the instances that a draw moved, once: three would update every
    // instance in the scene (also the hidden ones) on each render, that is once per cut
    this.scene.matrixWorldAutoUpdate = false;
    this.cam.position.set(0, 0, 10000);
    this.hullMat = rank(shader(inkFrag(ch.style), THREE.BackSide), 2);
    this.coarseBelow = o.coarse ?? 0;
    this.orderFrom = this.order = o.orderFrom ?? 1;
  }

  /** A new instance in the scene (hidden), the parts' meshes built. */
  private make(): Inst {
    const st = this.ch.style;
    const parts = this.ch.parts.map((p) => p.gpu?.caps ?? '').filter((g) => g).join(' else ');
    const capMat = rank(shader(capsuleFrag(st, parts), THREE.DoubleSide, { uG: { value: 1 }, uLv: { value: 1 }, uAccent: { value: new THREE.Color(...st.bytes.accent) } }), 12);
    const caps = new Surf(CAPS * 4, quadIndex(CAPS), capMat, null, 'caps');
    const group = new THREE.Group();
    group.matrixAutoUpdate = false;
    group.visible = false;
    group.add(...caps.meshes);
    this.scene.add(group);
    const f: Inst = { group, cut: -1, stamp: 0, key: '', handles: [], ch: new Channels(), surfs: new Map(), capMat, caps, n: 0, moved: true };
    f.handles = this.ch.parts.map((p) => p.gpu?.build?.({ style: st, group, ch: f.ch }));
    return f;
  }

  private surf(f: Inst, key: string, n: number, index: () => number[], mat: THREE.Material, hull: boolean): Surf {
    let s = f.surfs.get(key);
    if (!s || s.n < n) {
      if (s) f.group.remove(...s.meshes);
      s = new Surf(n, index(), mat, hull ? this.hullMat : null, key);
      f.surfs.set(key, s);
      f.group.add(...s.meshes);
    }
    s.mesh.material = mat;
    s.show(true);
    return s;
  }

  /** The two-sided material of a lathe whose inside shows in `back`. */
  private plain(back: RGB): THREE.ShaderMaterial {
    const key = back.join(',');
    let m = this.plains.get(key);
    if (!m) this.plains.set(key, (m = rank(shader(PLAIN_FRAG, THREE.DoubleSide, { uBack: { value: new THREE.Color(...back) } }), 0)));
    return m;
  }

  /** Make spare instances until `n` instances can be held: a crowd that comes on one frame then takes built
   *  instances instead of building them on that frame. */
  reserve(n: number) {
    while (this.held.size + this.spare.length < n) {
      const f = this.make();
      this.scene.remove(f.group);
      this.spare.push(f);
    }
  }

  /** At the next `render`, make the programs of every mesh of the instances built so far ready, also of the hidden
   *  ones (a face card, a prop that no pose showed yet): draw one figure, call this, then composite once at load,
   *  and no later pose stalls a frame on a compile. */
  warm() {
    this.warming = true;
  }

  /**
   * Add a figure on cut `cut`: feet at (x, y), `scale` px per unit, through the canvas transform `m` (canvas units to
   * device px) of the context it was drawn on. `S`: its solve, or a function that solves it (called only when the
   * draw builds). With `hold` (a key that names the figure's whole build: the pose, the motion, the scale), an
   * instance built under the same key and the same turn and scale of `m` is placed again without a new build (a
   * figure on twos that only moves).
   */
  draw(m: DOMMatrix, x: number, y: number, scale: number, S: CharacterDraw<P, A, K>, cut: number, hold?: string) {
    const M = m.translate(x, y).scale(scale, scale), k = Math.sqrt(Math.abs(M.a * M.d - M.b * M.c));
    let f: Inst;
    const place = () => {
      f.cut = cut;
      f.stamp = this.frame;
      f.group.renderOrder = this.order++;
      f.group.matrix.set(M.a, M.c, 0, M.e, M.b, M.d, 0, M.f, 0, 0, k, 0, 0, 0, 0, 1);
      f.group.matrixWorldNeedsUpdate = true;
      f.moved = true;
    };
    if (hold !== undefined) {
      const key = `${hold}|${M.a}|${M.b}|${M.c}|${M.d}`, h = this.held.get(key);
      if (h) {
        f = h;
        place();
        return;
      }
      // a spare waits outside the scene (three updates the matrices of everything in it on each render)
      const s = this.spare.pop();
      if (s) this.scene.add(s.group);
      f = s ?? this.make();
      place();
      f.key = key;
      this.held.set(key, f);
    } else {
      f = this.insts[this.used] ?? this.make();
      if (this.used === this.insts.length) this.insts.push(f);
      this.used++;
      place();
    }
    for (const s of f.surfs.values()) s.show(false);
    const st = this.ch.style, coarse = k < this.coarseBelow;
    const sol = typeof S === 'function' ? S(coarse) : S;
    const G = inkAt(st, scale).g, lv = st.dotLevel(scale) / 8, ink = lw(inkAt(st, scale), st.lw);
    f.capMat.uniforms.uG!.value = G;
    f.capMat.uniforms.uLv!.value = lv;
    f.n = 0;
    const mode = rigDebug();
    const NO = [0, 0, 0, 0] as const;
    const quad = (o: V3, ex: readonly number[], ey: readonly number[], x0: number, x1: number, y0: number, y1: number, z0: number, z1: number,
      c: RGB, a2: readonly number[], a3: readonly number[], dz: number, part: number) => {
      if (f.n >= CAPS) return;
      const caps = f.caps, v0 = f.n * 4;
      f.n++;
      const corners = [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
      for (let i = 0; i < 4; i++) {
        const cx = corners[i]![0]!, cy = corners[i]![1]!, v = v0 + i;
        caps.p(v, o[0] + ex[0]! * cx + ey[0]! * cy, o[1] + ex[1]! * cx + ey[1]! * cy, cy <= y0 ? z0 : z1);
        caps.c(v, c);
        caps.a(v, cx, cy, dz, part);
        caps.a(v, a2[0]!, a2[1]!, a2[2]!, a2[3]!, caps.aux2);
        caps.a(v, a3[0]!, a3[1]!, a3[2]!, a3[3]!, caps.aux3);
      }
    };
    const cap = (a: V3, b: V3, ra: number, rb: number, fill: RGB, w = ink, o: { part?: number; n?: readonly number[]; p?: readonly number[] } = {}) => {
      let dx = b[0] - a[0], dy = b[1] - a[1];
      const L = Math.hypot(dx, dy);
      if (L > 1e-6) { dx /= L; dy /= L; } else { dx = 0; dy = 1; }
      const R = Math.max(ra, rb) + w + 2.5 * G + 1, dz = L > 0.5 ? b[2] - a[2] : 0, Lz = L > 0.5 ? L : 1;
      quad(a, o.n ?? [-dy, dx], [dx, dy], -R, R, -R, L + R, a[2] - (dz * R) / Lz, a[2] + (dz * (L + R)) / Lz, fill, [ra, rb, L, w], o.p ?? NO, dz, o.part ?? 0);
    };
    const frame: GpuFrame = {
      style: st, G, lv, px: k, scale, coarse, at: { m, x, y, scale }, ch: new Channels(),
      tint: (tag: PartTag, base: RGB) => (mode ? debugColor(tag, mode) : base),
      cap: (a, b, ra, rb, fill, w, o) => cap(a, b, ra, rb, fill, w === undefined ? ink : w * G, o),
      line: (pts, w, col, lift = 0) => {
        if (w * G * scale < 0.6) return;
        for (let i = 0; i + 1 < pts.length; i++) {
          const a = pts[i]!, b = pts[i + 1]!;
          cap([a[0], a[1], a[2] + lift], [b[0], b[1], b[2] + lift], (w * G) / 2, (w * G) / 2, col, 0);
        }
      },
      lathe: (key: string, L: Lathe, X: Xf, cols: number, rows0: number, top: number, bottom: number, fill: (phi: number, y: number) => RGB, o = {}) => {
        // a small figure takes every other column (and both of a pair that marks a seam) and half the rows: a surface
        // of its own, as its grid differs
        const all = angles(cols);
        const phis = coarse
          ? all.filter((ph, i) => i % 2 === 0 || i === all.length - 1 || ph - all[i - 1]! < 0.01 || (all[i + 1] ?? Infinity) - ph < 0.01)
          : all;
        const rows = coarse ? Math.max(3, Math.ceil(rows0 / 2) + 1) : rows0, nc = phis.length;
        const s = this.surf(f, coarse ? `${key}~` : key, nc * rows, () => gridIndex(nc, rows), o.back ? this.plain(o.back) : this.flat, true);
        for (let i = 0; i < nc; i++) {
          const phi = phis[i]!;
          for (let j = 0; j < rows; j++) {
            const yy = top + ((bottom - top) * j) / (rows - 1), v = j * nc + i, q = X.apply(L.local(phi, yy));
            s.p(v, q[0], q[1], q[2]);
            s.c(v, fill(phi, yy));
          }
        }
        gridHull(s, X, phis, rows, o.hull === undefined ? ink : o.hull * G);
        s.done();
      },
      surf: (key, n, index, mat = this.flat, hull = false) => this.surf(f, key, n, index, mat, hull),
    };
    this.ch.parts.forEach((p, i) => {
      const ts = rigStepStart();
      p.gpu?.update(f.handles[i], sol.states[i] as never, frame);
      if (p.gpu) rigStepEnd(`build ${p.name}`, ts);
    });
    f.caps.done(f.n * 6);
  }

  render(target: THREE.WebGLRenderTarget, cut: number) {
    const r = target.texture.image as { width: number; height: number }, cam = this.cam;
    if (cam.right !== r.width || cam.top !== r.height) {
      cam.right = r.width;
      cam.top = r.height;
      cam.updateProjectionMatrix();
    }
    const show = (f: Inst) => {
      f.group.visible = f.stamp === this.frame && f.cut === cut;
      if (f.group.visible && f.moved) {
        f.group.updateMatrixWorld();
        f.moved = false;
      }
    };
    this.insts.forEach(show);
    this.held.forEach(show);
    const gl = this.renderer;
    if (this.warming) {
      // every mesh drawn once into 1 px, the hidden ones too, with no frustum test (a hidden mesh has no place yet):
      // `compile` only starts a program, and the GPU links it at its first draw. The 1 px target has the colour space
      // of `target`, so the programs are the same
      this.warming = false;
      const hidden: THREE.Object3D[] = [], culled: THREE.Object3D[] = [];
      this.scene.traverse((o) => {
        if (o.frustumCulled) {
          culled.push(o);
          o.frustumCulled = false;
        }
        if (o.visible) return;
        hidden.push(o);
        o.visible = true;
      });
      gl.setRenderTarget(warmTarget());
      gl.compile(this.scene, cam);
      gl.render(this.scene, cam);
      for (const o of hidden) o.visible = false;
      for (const o of culled) o.frustumCulled = true;
    }
    gl.setRenderTarget(target);
    gl.clear(false, true, true);
    gl.setOpaqueSort(figureSort);
    gl.render(this.scene, cam);
    gl.setOpaqueSort(null);
  }

  /** End the frame: hide every instance, and give the held instances that this frame did not place to the spares. */
  clear() {
    for (const f of this.insts) f.group.visible = false;
    for (const [key, f] of this.held) {
      f.group.visible = false;
      if (f.stamp !== this.frame) {
        this.held.delete(key);
        f.key = '';
        this.scene.remove(f.group);
        this.spare.push(f);
      }
    }
    this.used = 0;
    this.order = this.orderFrom;
    this.frame++;
  }
}
