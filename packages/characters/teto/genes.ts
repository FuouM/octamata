// The genes of Teto's variants. A variant is a set of genes: what her drills became, how large, which legs, which eyes
// and mouth, which mark. `express` turns genes into fields of a `TetoPose` (`character.ts`): the face, and the gene
// data `geneHair`, `geneLegs`, `geneStamp` that `variantPart` (`variant.ts`) draws.
//   genera      a genus (`GENERA`), and four sub-variants of it, each one step further (`variantAt`)
//   wild type   Teto as she is (`WILD`)
//   Canvas2D    `paintGeneHair2d`, `paintGeneLegs2d`, `paintStamp2d`
//   shapes      the numbers that Canvas2D and the GPU (`genesgl.ts`) share: the root of a hair gene (`GENE_ROOT`,
//               `geneSwing`), its cords (`spikePts`, `ribbonPts`, `plugPts`), the legs (`tagameLegs`, `SPRING`,
//               `springCoil`, `bladeSpine`, `WHEEL`, `tentacles`)
import type { FigureStyle } from '@pve/engine/figure/style';
import type { TetoPose } from './character';
import { capsule, type V3, type Xf } from '@pve/engine/puppet';
import type { Capsule } from '@pve/engine/drape';

/** A point of a 2D shape (x, y). */
export type Pt = [number, number];

export type Hair = 'drill' | 'hammer' | 'saw' | 'spike' | 'bun' | 'cube' | 'ribbon' | 'none' | 'smooth' | 'syringe' | 'scissor' | 'plug' | 'wing' | 'horn';
export type Legs = 'own' | 'tagame' | 'spring' | 'blade' | 'wheel' | 'tentacle';

export interface Genes {
  hair: Hair;
  /** The size of what is on her head (1 is her own drills). */
  size: number;
  /** Her drills point up (only for `drill`). */
  flip: boolean;
  legs: Legs;
  eyes: NonNullable<TetoPose['eyes']>;
  mouth: NonNullable<TetoPose['mouth']>;
  /** 偽: the counterfeit stamp on her hair. */
  stamp: boolean;
}

/** What grows in place of her drills (`TetoPose.geneHair`): the kind, its size (1 is her own drills), and `turn`
 *  (rad: the swing of a hammer, the spin of a saw). */
export interface GeneHair { kind: Exclude<Hair, 'drill' | 'smooth'>; size: number; turn: number }
/** The legs in place of hers (`TetoPose.geneLegs`): the kind, `turn` (rad), `snap` (0..1 closes the water-bug
 *  forelegs). */
export interface GeneLegs { kind: Exclude<Legs, 'own'>; turn: number; snap: number }

/** The wild type: Teto as she is. */
export const WILD: Genes = { hair: 'drill', size: 1, flip: false, legs: 'own', eyes: 'open', mouth: 'flat', stamp: false };

export interface Genus { id: string; name: string; base: Partial<Genes>; subs: [Partial<Genes>, Partial<Genes>, Partial<Genes>, Partial<Genes>] }

/** The genera of chorus 1. Each has four sub-variants: the same idea, pushed one step further on every beat. */
export const GENERA: Record<string, Genus> = Object.fromEntries(([
  ['donki', 'Donki', { hair: 'hammer', eyes: 'half' }, [{ size: 0.8 }, { size: 1.05 }, { size: 1.3, eyes: 'wince' }, { size: 1.6, mouth: 'shout' }]],
  ['saw', 'Noko', { hair: 'saw', eyes: 'wide' }, [{ size: 0.8 }, { size: 1.0, mouth: 'o' }, { size: 1.25 }, { size: 1.5, eyes: 'x', mouth: 'shout' }]],
  ['nise', 'Nise', { stamp: true, eyes: 'band', mouth: 'smile' }, [{ size: 1 }, { size: 0.8, mouth: 'taped' }, { size: 0.6 }, { hair: 'bun', size: 0.8, mouth: 'taped' }]],
  ['copy', 'Copy', { stamp: true, eyes: 'band', hair: 'cube', mouth: 'taped' }, [{ size: 1.3 }, { size: 1.0 }, { size: 0.7 }, { hair: 'none' }]],
  ['spike', 'Toge', { hair: 'spike', eyes: 'wide' }, [{ size: 0.8 }, { size: 1.0, mouth: 'o' }, { size: 1.3 }, { size: 1.6, mouth: 'shout' }]],
  ['bonnou', 'Bonnou', { eyes: 'wide', mouth: 'shout' }, [{ size: 1.1 }, { size: 1.3 }, { size: 1.5, eyes: 'happy' }, { size: 1.8 }]],
  ['tagame', 'Tagame', { legs: 'tagame', eyes: 'wide', mouth: 'shout' }, [{}, { hair: 'spike' }, { hair: 'saw' }, { size: 1.4, eyes: 'x' }]],
  ['spring', 'Bane', { legs: 'spring', eyes: 'happy', mouth: 'open' }, [{}, { hair: 'ribbon' }, { hair: 'drill', flip: true }, { hair: 'bun', eyes: 'dizzy' }]],
  ['flip', 'Sakasa', { flip: true, eyes: 'half' }, [{ size: 0.9 }, { size: 1.15, mouth: 'o' }, { size: 1.4 }, { size: 1.7, eyes: 'dizzy', mouth: 'o' }]],
  ['ribbon', 'Hodoke', { hair: 'ribbon', eyes: 'dream', mouth: 'frown' }, [{ size: 0.8 }, { size: 1.0 }, { size: 1.25, eyes: 'half' }, { size: 1.5, eyes: 'wince' }]],
  ['bun', 'Maru', { hair: 'bun', eyes: 'half', mouth: 'taped' }, [{ size: 1.3 }, { size: 1.0 }, { size: 0.7 }, { hair: 'none', eyes: 'happy' }]],
  ['cube', 'Kaku', { hair: 'cube', eyes: 'x' }, [{ size: 0.8 }, { size: 1.0, mouth: 'o' }, { size: 1.25, eyes: 'dizzy' }, { size: 1.5, mouth: 'shout' }]],
  ['smooth', 'Heikin', { hair: 'smooth', eyes: 'half', mouth: 'smile' }, [{}, { mouth: 'taped' }, { eyes: 'closed' }, { eyes: 'band', mouth: 'taped' }]],
  // Extended clinic & mechanical variants
  ['syringe', 'Chusha', { hair: 'syringe', eyes: 'half', mouth: 'smile' }, [{ size: 0.85 }, { size: 1.05, eyes: 'wide' }, { size: 1.25, mouth: 'open' }, { size: 1.45, eyes: 'happy', mouth: 'shout' }]],
  ['scissor', 'Hasami', { hair: 'scissor', eyes: 'half', mouth: 'smile' }, [{ size: 0.9 }, { size: 1.1 }, { size: 1.25, legs: 'blade' }, { size: 1.4, legs: 'blade', eyes: 'wide', mouth: 'shout' }]],
  ['plug', 'Koodo', { hair: 'plug', eyes: 'wide', mouth: 'o' }, [{ size: 0.9 }, { size: 1.1, eyes: 'dizzy' }, { size: 1.25, legs: 'wheel' }, { size: 1.4, legs: 'wheel', eyes: 'x', mouth: 'shout' }]],
  ['wing', 'Tsubasa', { hair: 'wing', eyes: 'dream', mouth: 'smile' }, [{ size: 0.9 }, { size: 1.15, eyes: 'open' }, { size: 1.35, eyes: 'happy' }, { size: 1.55, eyes: 'happy', mouth: 'open' }]],
  ['horn', 'Tsuno', { hair: 'horn', eyes: 'wide', mouth: 'smile' }, [{ size: 0.9 }, { size: 1.15, mouth: 'open' }, { size: 1.3, legs: 'tentacle' }, { size: 1.5, legs: 'tentacle', mouth: 'shout' }]],
  ['blade', 'Gisoku', { legs: 'blade', eyes: 'open', mouth: 'smile' }, [{}, { hair: 'spike', size: 1.1 }, { hair: 'syringe', size: 1.1 }, { hair: 'wing', size: 1.25, eyes: 'happy' }]],
] as [string, string, Partial<Genes>, Genus['subs']][]).map(([id, name, base, subs]) => [id, { id, name, base, subs }]));

/** The genes of sub-variant `beat` (0..3) of a genus. */
export function variantAt(genus: string, beat: number): Genes {
  const g = GENERA[genus];
  if (!g) throw new Error(`igaku: no genus '${genus}'`);
  return { ...WILD, ...g.base, ...g.subs[Math.max(0, Math.min(3, beat))]! };
}

// ---------- the shapes (Canvas2D and GPU) ----------

/** Where a hair gene grows (head space, her left side; her right side mirrors x): the root on the side of the head
 *  shell, and the outward axis, angled back a little as her drills. */
export const GENE_ROOT = { at: [66, -928, -24] as V3, out: [0.92, 0, -0.38] as V3 };
/** The swing of a hair gene about its root (rad, toward +y): it moves with `turn`. */
export const geneSwing = (turn: number) => -0.2 - Math.sin(turn) * 0.35;

/** The waveform of `spike` (hair-local units: the root at the origin, +x outward, y down): a jagged line that jumps. */
export function spikePts(turn: number): Pt[] {
  const pts: Pt[] = [[0, 0]];
  for (let i = 1; i <= 9; i++) pts.push([i * 15, (i % 2 ? -1 : 1) * (14 + i * 6) * (1 + 0.3 * Math.sin(turn * 9 + i)) + i * 9]);
  return pts;
}
/** The undone coil of `ribbon` (hair-local units): a ribbon that hangs and waves. */
export function ribbonPts(turn: number): Pt[] {
  const pts: Pt[] = [];
  for (let i = 0; i <= 14; i++) pts.push([36 + Math.sin(i * 0.9 + turn * 3) * (10 + i * 2.2), -10 + i * 24]);
  return pts;
}
/** The power cord of `plug` (hair-local units): the plug hangs at its last point. */
export function plugPts(turn: number): Pt[] {
  const pts: Pt[] = [[0, 0]];
  for (let i = 1; i <= 10; i++) {
    const u = i / 10;
    pts.push([16 + i * 11, -10 + Math.sin(u * Math.PI * 3.5 + turn * 2.5) * 20 + i * 6]);
  }
  return pts;
}

/** A leg of a gene (pelvis space): its points, the radius at each, the side; `pincer`: a water-bug foreleg. */
export interface GeneLimb { pts: V3[]; w: number[]; pincer?: boolean; s: number }

/** The water-bug legs (pelvis space): two walking legs and a foreleg with a pincer a side, splayed in 3D. */
export function tagameLegs(snap: number): GeneLimb[] {
  const legs3: GeneLimb[] = [];
  for (const s of [-1, 1]) {
    legs3.push({ s, pts: [[s * 22, -480, -18], [s * 96, -300, -58], [s * 66, -70, -78], [s * 46, 0, -86]], w: [14, 11, 7, 1.5] });
    legs3.push({ s, pts: [[s * 40, -492, 0], [s * 188, -330, -8], [s * 182, -90, -10], [s * 168, 0, -12]], w: [13, 10, 6.5, 1.5] });
    const k: V3 = [s * (225 - 58 * snap), -520 - 40 * snap, 52 + 24 * snap];
    const f: V3 = [s * (290 - 160 * snap), -340 - 60 * snap, 98 + 38 * snap];
    legs3.push({ s, pts: [[s * 54, -500, 18], k, f], w: [13, 10, 8], pincer: true });
  }
  return legs3;
}

/** The coil-spring legs (pelvis space): the leg's x, its socket from `sockTop` to `sockBot`, the coil down to `y1`
 *  (`turns` turns of radius `rad`, `n` segments). */
export const SPRING = { x: 46, sockTop: -505, sockBot: -402, y1: -68, turns: 7, n: 70, rad: 25 } as const;
/**
 * The coil of the spring leg on side s (pelvis space y, down): `top` under the socket (it moves with her) and `bot`,
 * where the foot stands on the floor (figure y 0). The coil is her suspension: her hips sink, it is pressed; they rise,
 * it stretches; past its reach (a jump) the foot leaves the floor. `dy`: how far the foot is from its rest (`SPRING.y1`).
 */
export function springCoil(X: Xf, s: number): { top: number; bot: number; dy: number } {
  const cx = s * SPRING.x, top = SPRING.sockBot + 16, rest = SPRING.y1 - top;
  const p = X.apply([cx, 0, 0]), floor = X.inv().apply([p[0], 0, p[2]]);
  const bot = top + Math.max(0.5 * rest, Math.min(1.1 * rest, rest + floor[1]));
  return { top, bot, dy: bot - SPRING.y1 };
}
/** The top of a socket leg (spring, blade, wheel; pelvis space): her hip joint, so that the socket stays inside the
 *  skirt's top (it ran at the leg's x from y -505 and poked out of the skirt there). */
export const GENE_HIP = { x: 34, y: -500 } as const;

/** The J-curved running blade of the leg at x `cx` on side s (pelvis space), flexed by `flex` units; its radii are
 *  `BLADE_W`. */
export function bladeSpine(cx: number, s: number, flex: number): V3[] {
  return [
    [cx, -316, -4],
    [cx + s * 4, -240, -34 - flex],
    [cx + s * 5, -148, -46 - flex],
    [cx + s * 4, -64, -22 - flex * 0.5],
    [cx + s * 3, -16, 12],
    [cx + s * 3, -6, 36],
  ];
}
export const BLADE_W = [13, 14, 12, 10, 9, 6.5];

/** The monowheel legs (pelvis space): the leg's x, the wheel's centre height, its radius, the inner radius. */
export const WHEEL = { x: 48, y: -64, r: 64, rin: 48 } as const;

/** The four tendrils (pelvis space): their points from the hips to the floor and the radius at each. Their sway grows in
 *  from the root over the first third, so their tops stay inside the skirt's top. */
export function tentacles(turn: number): { pts: V3[]; rads: number[] }[] {
  const roots: [number, number, number, number][] = [
    [-50, -0.65, 16, 0], [-20, -0.2, -24, 1.3], [20, 0.2, 22, 2.6], [50, 0.65, -18, 3.9],
  ];
  return roots.map(([rx, spread, rz, ph]) => {
    const pts: V3[] = [], rads: number[] = [];
    for (let i = 0; i <= 10; i++) {
      const u = i / 10, grow = Math.min(1, u * 3);
      const x = rx + spread * u * 105 + Math.sin(u * 4.5 + turn * 2.6 + ph) * (14 + u * 24) * grow;
      const z = rz + Math.cos(u * 3.8 + turn * 2.2 + ph) * (18 + u * 28) * grow;
      pts.push([x, -505 + u * 505, z]);
      rads.push(13 * (1 - 0.58 * u));
    }
    return { pts, rads };
  });
}

/** The ink rim of the gene legs (units): their colliders hold the cloth off it. */
const LEG_RIM = 3;
/** The skirts reach down to here (pelvis space, the tail's hem): a leg below it touches no cloth. */
const CLOTH_LOW = -250;
/** The colliders start under here (pelvis space): above it the skirts hug the hips under the peplum, and a leg's
 *  collider pushed their top rows out through it. */
const CLOTH_TOP = -470;

/**
 * The colliders of the gene legs (pelvis space, as `_variantgl.ts` draws them, their ink rim included): her skirts drape
 * over them as over her own legs. Only the pieces between the skirts' top (`CLOTH_TOP`) and their hem (`CLOTH_LOW`).
 */
export function geneLegCaps(l: GeneLegs): Capsule[] {
  const out: Capsule[] = [];
  const chain = (pts: readonly V3[], rads: readonly number[]) => {
    for (let i = 1; i < pts.length; i++) {
      let a = pts[i - 1]!, b = pts[i]!, ra = rads[i - 1]!, rb = rads[i]!;
      if (Math.min(a[1], b[1]) > CLOTH_LOW || Math.max(a[1], b[1]) < CLOTH_TOP) continue;
      // cut the piece at the skirts' top
      const cut = (p: V3, q: V3, rp: number, rq: number): [V3, number] => {
        const u = (CLOTH_TOP - p[1]) / (q[1] - p[1]);
        return [[p[0] + (q[0] - p[0]) * u, CLOTH_TOP, p[2] + (q[2] - p[2]) * u], rp + (rq - rp) * u];
      };
      if (a[1] < CLOTH_TOP) [a, ra] = cut(a, b, ra, rb);
      else if (b[1] < CLOTH_TOP) [b, rb] = cut(b, a, rb, ra);
      out.push({ a, b, r: ra + LEG_RIM, rb: rb + LEG_RIM, name: 'gene' });
    }
  };
  if (l.kind === 'tagame') for (const L of tagameLegs(l.snap)) chain(L.pts, L.w);
  else if (l.kind === 'tentacle') for (const t of tentacles(l.turn)) chain(t.pts, t.rads);
  else {
    for (const s of [-1, 1]) {
      if (l.kind === 'spring') {
        const cx = s * SPRING.x, { sockBot, rad } = SPRING;
        chain([[s * GENE_HIP.x, GENE_HIP.y, 0], [cx, sockBot, 0]], [23, 19]);
        chain([[cx, sockBot - 4, 0], [cx, sockBot + 14, 0]], [25, 24]);
        // the coil: a tube of 3.4 round a radius of `rad`
        chain([[cx, sockBot + 16, 0], [cx, CLOTH_LOW - 30, 0]], [rad + 3.4, rad + 3.4]);
      } else if (l.kind === 'blade') {
        const cx = s * 46;
        chain([[s * GENE_HIP.x, GENE_HIP.y, 0], [cx, -358, 2]], [23, 18]);
        chain([[cx, -360, 2], [cx, -314, -4]], [19, 15]);
        chain(bladeSpine(cx, s, Math.sin(l.turn * 3) * 5), BLADE_W);
      } else {
        const cx = s * WHEEL.x;
        chain([[s * GENE_HIP.x, GENE_HIP.y, 0], [cx, -240, 0]], [22, 15]);
      }
    }
  }
  return out;
}

// ---------- Canvas2D ----------

/** Trace the points as one open path (after a `beginPath`). */
function polyline(c: CanvasRenderingContext2D, pts: readonly (readonly number[])[]) {
  pts.forEach((p, i) => (i ? c.lineTo(p[0]!, p[1]!) : c.moveTo(p[0]!, p[1]!)));
}

/** Start a new path with a full circle of radius r about (x, y): fill or stroke it after. */
function circle(c: CanvasRenderingContext2D, x: number, y: number, r: number) {
  c.beginPath();
  c.arc(x, y, r, 0, Math.PI * 2);
}

/** A closed polygon through the points: filled with `fill`, then edged `lw` px in ink (no edge when lw is 0). */
function poly(c: CanvasRenderingContext2D, st: FigureStyle, pts: Pt[], fill: string, lw = 2.5) {
  c.beginPath();
  polyline(c, pts);
  c.closePath();
  c.fillStyle = fill; c.fill();
  if (lw > 0) { c.lineWidth = lw; c.strokeStyle = st.ink; c.stroke(); }
}

/** A box filled with `fill`, then edged `lw` px in ink. */
function inkRect(c: CanvasRenderingContext2D, st: FigureStyle, x: number, y: number, w: number, h: number, fill: string, lw: number) {
  c.fillStyle = fill; c.fillRect(x, y, w, h);
  c.lineWidth = lw; c.strokeStyle = st.ink; c.strokeRect(x, y, w, h);
}

/** A thick line with an ink edge (a ribbon, a wire). */
const cord = (c: CanvasRenderingContext2D, st: FigureStyle, pts: Pt[], w: number, col: string) => {
  for (const [lw, s] of [[w + 6, st.ink], [w, col]] as [number, string][]) {
    c.beginPath();
    polyline(c, pts);
    c.lineWidth = lw; c.strokeStyle = s; c.lineJoin = 'round'; c.lineCap = 'round'; c.stroke();
  }
};

/** What grew in place of a drill, her left one, at its root (origin), pointing to +x. `turn` moves it (rad). */
function headPart(c: CanvasRenderingContext2D, st: FigureStyle, hair: GeneHair['kind'], turn: number) {
  if (hair === 'hammer') {
    poly(c, st, [[-4, -8], [30, -14], [30, 6], [-4, 8]], st.tone(0.5));
    poly(c, st, [[26, -58], [112, -66], [118, 54], [30, 50]], st.ink);
    poly(c, st, [[104, -60], [112, -66], [118, 54], [110, 50]], st.tone(0.3), 0);
    for (const x of [44, 90]) { c.fillStyle = st.paper; c.fillRect(x, -58, 5, 108); }
    c.fillStyle = st.accent;
    c.fillRect(56, -20, 28, 28);
  } else if (hair === 'saw') {
    // a saw blade on an axle; it turns
    c.save();
    c.translate(66, -4);
    c.rotate(turn * 6);
    const pts: Pt[] = [];
    for (let i = 0; i < 28; i++) { const a = (i / 28) * Math.PI * 2, r = i % 2 ? 66 : 50; pts.push([Math.cos(a + (i % 2 ? 0.1 : 0)) * r, Math.sin(a + (i % 2 ? 0.1 : 0)) * r]); }
    poly(c, st, pts, st.tone(0.6), 3);
    circle(c, 0, 0, 30); c.lineWidth = 2; c.stroke();
    circle(c, 0, 0, 13); c.fillStyle = st.accent; c.fill(); c.lineWidth = 3; c.stroke();
    c.restore();
  } else if (hair === 'spike') {
    cord(c, st, spikePts(turn), 11, st.accent);
  } else if (hair === 'bun') {
    circle(c, 50, -10, 44); c.fillStyle = st.accent; c.fill(); c.lineWidth = 3; c.strokeStyle = st.ink; c.stroke();
    c.beginPath(); c.arc(50, -10, 30, -2.4, -1.2); c.lineWidth = 5; c.strokeStyle = st.paper; c.stroke();
  } else if (hair === 'cube') {
    // blocks, smaller toward the tip
    let x = 22, y = -40;
    for (const s of [70, 54, 40, 28, 18]) {
      inkRect(c, st, x, y, s, s, st.accent, 3);
      c.fillStyle = st.ink; c.fillRect(x + s * 0.62, y, s * 0.38, s);
      x += s * 0.3; y += s * 0.86;
    }
  } else if (hair === 'ribbon') {
    cord(c, st, ribbonPts(turn), 20, st.accent);
    circle(c, 30, -8, 20); c.fillStyle = st.accent; c.fill(); c.lineWidth = 3; c.strokeStyle = st.ink; c.stroke();
  } else if (hair === 'none') {
    // the stump that pruning left
    poly(c, st, [[-2, -12], [20, -16], [24, 8], [-2, 10]], st.accent);
    c.fillStyle = st.ink; c.fillRect(20, -16, 5, 25);
  } else if (hair === 'syringe') {
    // oversized clinic syringe: glass barrel, pumping crimson serum, plunger, sharp needle
    const pump = 0.5 + 0.5 * Math.sin(turn * 3.5);
    c.save();
    c.rotate(0.28);
    // plunger rod & thumb flange (near head)
    poly(c, st, [[-4, -22], [4, -22], [4, 22], [-4, 22]], st.ink, 2);
    poly(c, st, [[4, -6], [28 + pump * 26, -6], [28 + pump * 26, 6], [4, 6]], st.tone(0.75), 2.2);
    // barrel flange
    poly(c, st, [[24, -26], [32, -26], [32, 26], [24, 26]], st.paper, 2.5);
    // glass barrel
    poly(c, st, [[32, -19], [112, -19], [112, 19], [32, 19]], st.paper, 2.8);
    // crimson serum inside barrel
    const serumX = 36 + pump * 26;
    poly(c, st, [[serumX, -15], [110, -15], [110, 15], [serumX, 15]], st.accent, 0);
    // rubber piston stopper
    poly(c, st, [[serumX - 10, -16], [serumX + 2, -16], [serumX + 2, 16], [serumX - 10, 16]], st.ink, 0);
    // graduation ticks
    c.strokeStyle = st.ink; c.lineWidth = 2;
    for (let i = 0; i < 5; i++) {
      const x = 46 + i * 14;
      c.beginPath(); c.moveTo(x, -19); c.lineTo(x, i % 2 ? -10 : -6); c.stroke();
    }
    // hub & gleaming sharp needle
    poly(c, st, [[112, -10], [126, -7], [126, 7], [112, 10]], st.ink, 2);
    poly(c, st, [[126, -3], [174, 0], [126, 3]], st.paper, 2.2);
    c.restore();
  } else if (hair === 'scissor') {
    // giant surgical shears snipping with `turn`
    const open = 0.14 + 0.24 * Math.abs(Math.sin(turn * 3));
    c.save();
    c.translate(36, -6);
    for (const dir of [-1, 1]) {
      c.save();
      c.rotate(dir * open);
      // finger ring handle
      c.beginPath(); c.ellipse(-22, dir * 18, 18, 12, dir * 0.2, 0, Math.PI * 2);
      c.lineWidth = 8; c.strokeStyle = st.ink; c.stroke();
      c.lineWidth = 4; c.strokeStyle = st.paper; c.stroke();
      // gleaming surgical blade
      poly(c, st, [[-6, -dir * 4], [110, -dir * 2], [94, dir * 14], [-6, dir * 10]], dir < 0 ? st.paper : st.tone(0.68), 2.8);
      c.restore();
    }
    // red pivot screw
    circle(c, 0, 0, 9); c.fillStyle = st.accent; c.fill(); c.lineWidth = 2.6; c.strokeStyle = st.ink; c.stroke();
    c.restore();
  } else if (hair === 'plug') {
    // coiled black power cord ending in a two-prong electrical plug with red sparks
    const pts = plugPts(turn);
    cord(c, st, pts, 11, st.ink);
    const tip = pts[pts.length - 1]!;
    c.save();
    c.translate(tip[0], tip[1]);
    c.rotate(0.45 + 0.15 * Math.sin(turn * 4));
    poly(c, st, [[-6, -15], [22, -18], [26, 18], [-6, 15]], st.accent, 2.8);
    poly(c, st, [[26, -11], [46, -11], [46, -5], [26, -5]], st.paper, 2.2);
    poly(c, st, [[26, 5], [46, 5], [46, 11], [26, 11]], st.paper, 2.2);
    // crisp crackling red spark
    const sp = Math.sin(turn * 11) > -0.2 ? 1 : 0.4;
    c.beginPath();
    c.moveTo(48, 0); c.lineTo(58 + 8 * sp, -12 * sp); c.lineTo(54, -2); c.lineTo(68 + 8 * sp, 8 * sp);
    c.lineWidth = 3.2; c.strokeStyle = st.accent; c.stroke();
    c.restore();
  } else if (hair === 'wing') {
    // layered crimson & bone-paper origami angel wings flapping gently
    const flap = Math.sin(turn * 2.5) * 0.14;
    c.save();
    c.rotate(-0.35 + flap);
    for (const [len, y, w, col] of WING_FEATHERS) {
      poly(c, st, [[0, 0], [len * 0.55, y - w * 0.65], [len, y], [len * 0.6, y + w * 0.55], [4, 10]], col === 'red' ? st.accent : st.paper, 2.6);
      c.beginPath(); c.moveTo(10, 4); c.lineTo(len * 0.82, y); c.lineWidth = 1.4; c.strokeStyle = st.ink; c.stroke();
    }
    c.restore();
  } else if (hair === 'horn') {
    // curved ribbed crimson demon horn sweeping upward and outward
    c.save();
    c.rotate(-0.55);
    poly(c, st, HORN, st.accent, 3);
    // crisp ink ridge rings along the horn
    for (const [x0, y0, x1, y1] of HORN_RIDGES) {
      c.beginPath(); c.moveTo(x0, y0); c.lineTo(x1, y1); c.lineWidth = 3; c.strokeStyle = st.ink; c.stroke();
    }
    c.restore();
  }
}

/** The feathers of `wing` (hair-local units): length, the y of the tip, the width, the ink. */
export const WING_FEATHERS: readonly [number, number, number, 'red' | 'paper'][] = [
  [152, -32, 26, 'red'], [134, 4, 24, 'paper'], [110, 36, 22, 'red'], [82, 62, 19, 'paper'], [56, 80, 16, 'red'],
];
/** The outline of `horn` and its ridge lines (hair-local units, before its turn of -0.55 rad). */
export const HORN: Pt[] = [[0, 14], [38, 12], [78, 0], [116, -26], [138, -62], [108, -42], [70, -24], [30, -16], [0, -14]];
export const HORN_RIDGES: readonly [number, number, number, number][] = [[24, -15, 28, 13], [52, -21, 58, 7], [80, -29, 88, -7], [104, -40, 112, -23]];

/** What grows in place of her drills (figure space, the head transform H) in style `st`: the sides whose root is in
 *  front of the head's middle (`front`), or the others. */
export function paintGeneHair2d(c: CanvasRenderingContext2D, st: FigureStyle, h: GeneHair, H: Xf, front: boolean) {
  const hc = H.apply([0, -900, 0]), R = GENE_ROOT.at, O = GENE_ROOT.out;
  // Mount each variant part on the true left/right sides of the head shell, angled slightly back like her drills
  const sides = ([-1, 1] as const)
    .map((s) => {
      const at = H.apply([s * R[0], R[1], R[2]]);
      const out = H.dir([s * O[0], O[1], O[2]]);
      return { s, at, out, isFront: at[2] > hc[2] + 4 };
    })
    .filter((item) => item.isFront === front)
    .sort((a, b) => a.at[2] - b.at[2]);
  for (const { at, out } of sides) {
    c.save();
    c.translate(at[0], at[1]);
    const sx = out[0] < 0 ? -1 : 1;
    // True foreshortening along the 3D outward axis (never collapses completely to 0)
    const horiz = Math.max(0.26, Math.hypot(out[0], out[1]));
    const ang = Math.atan2(out[1], Math.abs(out[0]));
    c.rotate(ang * sx);
    c.scale(sx * horiz * h.size, h.size);
    c.rotate(geneSwing(h.turn));
    headPart(c, st, h.kind, h.turn);
    c.restore();
  }
}

/** A 3D tapered chain of capsules with one unified ink outline. */
const chain3 = (c: CanvasRenderingContext2D, st: FigureStyle, pts: V3[], rads: number[], fill: string, lw = 2.6) => {
  c.beginPath();
  for (let i = 0; i + 1 < pts.length; i++) capsule(c, pts[i]!, pts[i + 1]!, rads[i]!, rads[i + 1]!);
  c.lineWidth = lw * 2; c.strokeStyle = st.ink; c.lineJoin = 'round'; c.stroke();
  c.fillStyle = fill; c.fill();
};
const sideOrder = (X: Xf) => ([-1, 1] as const).slice().sort((a, b) => X.apply([a * 46, -260, 0])[2] - X.apply([b * 46, -260, 0])[2]);

/** The legs in place of hers (figure space, the pelvis transform X) in style `st`, depth-sorted back to front. */
export function paintGeneLegs2d(c: CanvasRenderingContext2D, st: FigureStyle, l: GeneLegs, X: Xf) {
  const { turn, snap } = l;
  if (l.kind === 'tagame') {
    // Real 3D water-bug legs splayed in (x, y, z) and depth-sorted back to front
    const projected = tagameLegs(snap).map((L) => {
      const pts = L.pts.map((q) => X.apply(q));
      const z = pts.reduce((sum, q) => sum + q[2], 0) / pts.length;
      return { ...L, pts, z };
    }).sort((a, b) => a.z - b.z);
    for (const L of projected) {
      chain3(c, st, L.pts, L.w, st.ink, 2.8);
      for (let i = 1; i + 1 < L.pts.length; i++) {
        const q = L.pts[i]!;
        circle(c, q[0], q[1], L.w[i]! * 0.82); c.lineWidth = 3.5; c.strokeStyle = st.accent; c.stroke();
      }
      if (L.pincer) {
        const k = L.pts[1]!, f = L.pts[2]!;
        const ang = Math.atan2(f[1] - k[1], f[0] - k[0]), open = 0.55 * (1 - snap) + 0.06;
        for (const [side, len, hook] of [[-1, 68, 1], [1, 56, 0]] as [number, number, number][]) {
          const a = ang + side * open, ex = f[0] + Math.cos(a) * len, ey = f[1] + Math.sin(a) * len;
          const nx = -Math.sin(a) * 7.5, ny = Math.cos(a) * 7.5;
          const tip: Pt = hook ? [ex - Math.cos(a + side * 1.6) * 15, ey - Math.sin(a + side * 1.6) * 15] : [ex, ey];
          poly(c, st, [[f[0] + nx, f[1] + ny], [ex, ey], tip, [f[0] - nx, f[1] - ny]], st.ink, 2.8);
          if (!hook) for (let i = 1; i < 4; i++) {
            const u = i / 4, x = f[0] + (ex - f[0]) * u, y = f[1] + (ey - f[1]) * u;
            poly(c, st, [[x + nx * 0.6, y + ny * 0.6], [x - nx * side * 1.3 + Math.cos(a) * 6, y - ny * side * 1.3 + Math.sin(a) * 6], [x + Math.cos(a) * 8, y + Math.sin(a) * 8]], st.accent, 0);
          }
        }
      }
    }
  } else if (l.kind === 'spring') {
    // Real 3D helical coil springs + central telescoping damper rod + 3D hydraulic boot pads: the coil is her
    // suspension, its foot on the floor (`springCoil`)
    for (const s of sideOrder(X)) {
      const cx = s * SPRING.x;
      const sockTop = SPRING.sockTop, sockBot = SPRING.sockBot;
      // 1. 3D upper thigh & prosthetic socket collar
      const tA = X.apply([cx, sockTop, 0]), tB = X.apply([cx, sockBot, 0]);
      chain3(c, st, [tA, tB], [23, 19], s < 0 ? st.ink : st.paper, 2.6);
      const colA = X.apply([cx, sockBot - 4, 0]), colB = X.apply([cx, sockBot + 14, 0]);
      chain3(c, st, [colA, colB], [25, 24], st.tone(0.5), 2.4);
      if (s < 0) {
        const rA = X.apply([cx - 20, sockBot - 16, 12]), rB = X.apply([cx + 20, sockBot - 16, 12]);
        c.beginPath(); c.moveTo(rA[0], rA[1]); c.lineTo(rB[0], rB[1]); c.lineWidth = 7; c.strokeStyle = st.accent; c.stroke();
      }
      // 2. True 3D helical coil segments + central hydraulic damper depth-sorted together
      const k = springCoil(X, s), y1 = k.bot, dy = k.dy;
      const span = k.bot - k.top, topY = k.top;
      const turns = SPRING.turns, N = SPRING.n, rad = SPRING.rad;
      const rodZ = X.apply([cx, (topY + y1) / 2, 0])[2];
      type Item = { z: number; draw: () => void };
      const items: Item[] = [{
        z: rodZ,
        draw: () => {
          const p0 = X.apply([cx, sockBot + 12, 0]), p1 = X.apply([cx, topY + (SPRING.y1 - topY) * 0.55, 0]), p2 = X.apply([cx, y1 + 4, 0]);
          chain3(c, st, [p0, p1], [9, 9], st.ink, 2.0);
          chain3(c, st, [p1, p2], [5.5, 5.5], st.paper, 1.8);
        },
      }];
      const helixPt = (i: number) => {
        const u = i / N, th = u * turns * Math.PI * 2;
        return X.apply([cx + rad * Math.cos(th), topY + u * span, rad * Math.sin(th)]);
      };
      let prev = helixPt(0);
      for (let i = 1; i <= N; i++) {
        const curr = helixPt(i);
        const a = prev, b = curr, zm = (a[2] + b[2]) / 2, front = zm >= rodZ;
        items.push({
          z: zm,
          draw: () => {
            c.beginPath(); c.moveTo(a[0], a[1]); c.lineTo(b[0], b[1]);
            c.lineCap = 'round';
            c.lineWidth = 11.5; c.strokeStyle = st.ink; c.stroke();
            c.lineWidth = 6.8; c.strokeStyle = front ? st.tone(0.76) : st.tone(0.32); c.stroke();
            if (front) { c.lineWidth = 2.1; c.strokeStyle = st.paper; c.stroke(); }
          },
        });
        prev = curr;
      }
      items.sort((a, b) => a.z - b.z).forEach((it) => it.draw());
      // 3. 3D hydraulic foot pad (extends in +z toward toes, -z toward heel!)
      const aYoke = X.apply([cx, y1, 0]), aBot = X.apply([cx, -24 + dy, 6]);
      chain3(c, st, [aYoke, aBot], [22, 24], st.ink, 2.4);
      const heel = X.apply([cx, -14 + dy, -22]), toe = X.apply([cx, -14 + dy, 42]);
      chain3(c, st, [heel, toe], [15, 16], st.ink, 2.6);
      const f0 = X.apply([cx - 14, -44 + dy, 18]), f1 = X.apply([cx + 14, -44 + dy, 18]);
      c.beginPath(); c.moveTo(f0[0], f0[1]); c.lineTo(f1[0], f1[1]); c.lineWidth = 6; c.strokeStyle = st.accent; c.stroke();
    }
  } else if (l.kind === 'blade') {
    // Real 3D Cheetah J-curved cybernetic running blades: straight athletic line in front, sweeping J-curve in 3/4 & side!
    const flex = Math.sin(turn * 3) * 5;
    for (const s of sideOrder(X)) {
      const cx = s * 46;
      // 1. 3D upper thigh & mechanical knee housing
      const tA = X.apply([cx, -505, 0]), tB = X.apply([cx, -358, 2]);
      chain3(c, st, [tA, tB], [23, 18], s < 0 ? st.ink : st.paper, 2.6);
      const kA = X.apply([cx, -360, 2]), kB = X.apply([cx, -314, -4]);
      chain3(c, st, [kA, kB], [19, 15], st.tone(0.48), 2.4);
      const kn = X.apply([cx, -338, 8]);
      circle(c, kn[0], kn[1], 8.5); c.fillStyle = st.ink; c.fill();
      circle(c, kn[0], kn[1], 4.5); c.fillStyle = st.accent; c.fill();
      // 2. 3D J-curved blade spine (sweeps back to z=-44 at mid-calf, then curves forward to z=+32 at forefoot!)
      const spine = bladeSpine(cx, s, flex).map((q) => X.apply(q));
      chain3(c, st, spine, BLADE_W, st.ink, 2.6);
      // metallic paper inner bevel + crimson outer racing stripe
      c.beginPath();
      polyline(c, spine);
      c.lineWidth = 5.5; c.strokeStyle = st.paper; c.lineCap = 'round'; c.stroke();
      c.lineWidth = 2.6; c.strokeStyle = st.accent; c.stroke();
      // rubber forefoot tread pad
      const padA = X.apply([cx + s * 3, -4, 12]), padB = X.apply([cx + s * 3, -4, 42]);
      chain3(c, st, [padA, padB], [6, 5.5], st.ink, 2.0);
    }
  } else if (l.kind === 'wheel') {
    // Real 3D motorized monowheel skate legs: tire tread in front view, full spinning 6-spoke wheel in 3/4 & side!
    for (const s of sideOrder(X)) {
      const cx = s * WHEEL.x;
      // 1. 3D thigh & fork strut
      chain3(c, st, [X.apply([cx, -505, 0]), X.apply([cx, -240, 0])], [22, 15], s < 0 ? st.ink : st.paper, 2.6);
      chain3(c, st, [X.apply([cx, -246, 0]), X.apply([cx, -64, 0])], [16, 12], st.tone(0.55), 2.4);
      // 2. 3D spinning spoked wheel in the y-z plane (radius 64, tire half-width 14)
      const wy = WHEEL.y, wr = WHEEL.r, rin = WHEEL.rin, segs = 24;
      const ringPts = (r: number, xOff: number): Pt[] =>
        Array.from({ length: segs }, (_, i) => {
          const a = (i / segs) * Math.PI * 2;
          const q = X.apply([cx + xOff, wy + Math.sin(a) * r, Math.cos(a) * r]);
          return [q[0], q[1]];
        });
      const sideFace = Math.abs(X.dir([1, 0, 0])[2]); // 0 in front view, 1 in side view
      if (sideFace < 0.25) {
        // Front/back view: tire tread cylinder + side caliper
        const top = X.apply([cx, wy - wr + 14, 0]), bot = X.apply([cx, wy + wr - 14, 0]);
        chain3(c, st, [top, bot], [18, 18], st.ink, 2.6);
        c.beginPath(); c.moveTo(top[0], top[1]); c.lineTo(bot[0], bot[1]);
        c.lineWidth = 4; c.strokeStyle = st.tone(0.45); c.setLineDash([7, 7]); c.stroke(); c.setLineDash([]);
      } else {
        // 3/4 & side view: full 3D tire rim + spinning 6 spokes + red hub
        poly(c, st, ringPts(wr, 0), st.ink, 2.6);
        poly(c, st, ringPts(rin, 0), st.paper, 2.4);
        const hub = X.apply([cx, wy, 0]);
        for (let i = 0; i < 6; i++) {
          const a = (i / 6) * Math.PI * 2 + turn * 5;
          const rim = X.apply([cx, wy + Math.sin(a) * rin, Math.cos(a) * rin]);
          c.beginPath(); c.moveTo(hub[0], hub[1]); c.lineTo(rim[0], rim[1]);
          c.lineWidth = 3.8; c.strokeStyle = st.ink; c.stroke();
        }
        circle(c, hub[0], hub[1], 12); c.fillStyle = st.accent; c.fill(); c.lineWidth = 2.6; c.strokeStyle = st.ink; c.stroke();
      }
      // red brake caliper at the top of the wheel
      const calA = X.apply([cx, wy - wr + 2, -16]), calB = X.apply([cx, wy - wr + 2, 16]);
      chain3(c, st, [calA, calB], [11, 11], st.accent, 2.2);
    }
  } else {
    // Real 3D writhing crimson bio-mechanical tendrils curving in (x, y, z), depth-sorted back to front
    const tendrils = tentacles(turn).map(({ pts, rads }) => {
      const fp = pts.map((q) => X.apply(q));
      const z = fp.reduce((sum, q) => sum + q[2], 0) / fp.length;
      return { pts: fp, rads, z };
    }).sort((a, b) => a.z - b.z);
    for (const tnd of tendrils) {
      chain3(c, st, tnd.pts, tnd.rads, st.accent, 2.8);
      for (let i = 2; i <= 8; i += 2) {
        const q = tnd.pts[i]!;
        circle(c, q[0], q[1], 4.5); c.fillStyle = st.paper; c.fill(); c.lineWidth = 1.6; c.strokeStyle = st.ink; c.stroke();
      }
    }
  }
}

/** Where the 偽 stamp sits (head space): its middle and its radius. */
export const STAMP = { at: [-34, -936] as Pt, r: 30 };

/** The font family of the 偽 stamp: the host loads it (igaku: its serif face). */
export const STAMP_FAMILY = 'IgSerif';

/** 偽: the counterfeit stamp on her hair (head space), in style `st`. */
export function paintStamp2d(c: CanvasRenderingContext2D, st: FigureStyle) {
  c.save();
  c.translate(STAMP.at[0], STAMP.at[1]);
  c.rotate(-0.3);
  c.lineWidth = 4;
  c.strokeStyle = st.ink;
  c.fillStyle = st.paper;
  circle(c, 0, 0, STAMP.r); c.fill(); c.stroke();
  c.font = `900 40px ${STAMP_FAMILY}`;
  c.textAlign = 'center';
  c.textBaseline = 'middle';
  c.fillStyle = st.ink;
  c.fillText('偽', 0, 2);
  c.restore();
}

/**
 * The fields of a pose that a set of genes makes: the face, the drills (or the plain hair, or none), and the gene
 * data that `variantPart` draws. `turn` moves what can move (the swing of a hammer, the spin of a saw); `snap` 0..1
 * closes the water-bug forelegs.
 */
export function express(g: Genes, o: { turn?: number; snap?: number } = {}): TetoPose {
  const turn = o.turn ?? 0, snap = o.snap ?? 0;
  const p: TetoPose = { eyes: g.eyes, mouth: g.mouth };
  if (g.hair === 'drill') {
    p.drillL = { size: g.size, flip: g.flip };
    p.drillR = { size: g.size, flip: g.flip };
  } else if (g.hair === 'smooth') {
    // the average: straight-cut bangs, no drills, no ahoge
    p.hide = { ...p.hide, drills: true };
    p.plain = true;
  } else {
    p.hide = { ...p.hide, drills: true };
    p.geneHair = { kind: g.hair, size: g.size, turn };
  }
  if (g.legs !== 'own') {
    p.hide = { ...p.hide, legs: true };
    p.geneLegs = { kind: g.legs, turn, snap };
  }
  if (g.stamp) p.geneStamp = true;
  return p;
}
