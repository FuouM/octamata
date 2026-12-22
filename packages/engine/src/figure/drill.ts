// A drill: a twin-tail wound as a helix ribbon (a ringlet, a drill curl), hung from a card on the head. The shape is
// data (`DrillShape`: the turns, the length, the radius and its taper, the bend of the springs, the light); the code
// is the same for every drill:
//   geometry  `drillGeom`: the ribbon in its own frame (the root at 0, the coil down +y, seen a little from above):
//             its segments with their rims, the side they show and the light on them. Open (`DrillPose.open`) the
//             coil unwinds and pitches toward the camera into a spiral that can fill the frame.
//   2D        `paintDrill2d`: the segments far to near, the near faces in the fill with a halftone on the faces away
//             from the light and a gloss along the lit ridge, the inside of the far turns in the hollow ink.
//   GPU       `drillFrag` (the ribbon's shader) and `putDrill` (the ribbon and its core on two `Surf`s, placed on
//             the card of the drill and pushed in depth in front of the head or behind the body).
//   solve     `solveDrills`: the drills of a pose on the head cards of `figure/body` (their anchors and front flags),
//             swung and bent by the lag of the springs; each gives its card (`drillCard`) and the root and the tip of
//             its coil in figure units (a scene can track them).
// The hair part (`figure/hair`) puts the drills on a figure.
import { clamp01, smooth, TAU } from '../util';
import { trace, type V3 } from '../puppet';
import type { Rig } from './body';
import { garmentCss, type GarmentInk } from './garment';
import { fan, inflate, type Surf } from './gpu';
import { lw, type Ink } from './ink';
import { dots, line, shape } from './paint2d';
import type { FigureStyle, RGB } from './style';

/** The pose of one drill. */
export interface DrillPose {
  /** Swing about the root (rad, + away from the face). */
  sway?: number;
  /** Length of the coil (1 at rest, more pulls the turns apart). */
  stretch?: number;
  /** Scale about the root (1 is its own size). */
  size?: number;
  /** The drill points up from its root. */
  flip?: boolean;
  /** 0..1: uncoil the helix and pitch it toward the camera, its turns widening into a spiral that fills the frame. */
  open?: number;
  /** Extra spin (rad) about the axis of the helix. */
  spin?: number;
  /** The hollow core of an open drill takes the fill, not the hollow ink. */
  redCore?: boolean;
  /** The centre of an open drill moved by [dx, dy] figure units (it stays on the screen while the figure moves). */
  offset?: [number, number];
}

/** The shape of a drill in its own units (the root at 0, +y down the coil). */
export interface DrillShape {
  /** The turns of the closed coil. */
  turns: number;
  /** The length of the closed coil. */
  length: number;
  /** The radius of the coil at the root, its taper (the exponent of 1 - s) and the radius left at the tip. */
  radius: number;
  taper: number;
  tip: number;
  /** The segments of the ribbon at under 0.5, under 1 and at 1 or more px a unit. */
  segments: readonly [number, number, number];
  /** The light (a direction in the drill's frame). */
  light: readonly [number, number, number];
  /** How far a bend of 1 moves the tip sideways (the trail of the springs). */
  bend: number;
  /** The open drill: the turns and the segments it adds, its length growth, the radius of its first turn and the
   *  factor by which each turn shrinks. */
  open: { turns: number; segments: number; length: number; radius: number; decay: number };
}

/** The inks of a drill on Canvas2D: the near faces and the crown cap, the inside of the far turns and the core, the
 *  gloss. The rims are the style's ink. */
export interface DrillLook {
  fill: GarmentInk;
  hollow: GarmentInk;
  gloss: GarmentInk;
}

/**
 * The helix of a drill in its own frame: the ribbon point `at(s, v)` (projected x, y and depth: the coil is seen a
 * little from above) and its segments with their rims, the side they show (`near`) and the light on them. `spin` turns
 * the coil about its axis, `bend` curves its axis sideways toward the tip, `px` (sheet px a unit) sets the segments.
 */
export function drillGeom(S: DrillShape, d: DrillPose, spin: number, bend: number, px: number) {
  const k = d.stretch ?? 1;
  const op = clamp01(d.open ?? 0);
  const op2 = op * op;
  const spinAll = spin + (d.spin ?? 0);
  // segments: fewer when the figure is small on the sheet, more turns and segments when opened
  const TURNS = S.turns + S.open.turns * op;
  const baseN = px < 0.5 ? S.segments[0] : px < 1 ? S.segments[1] : S.segments[2];
  const N = Math.round(baseN + op * S.open.segments);
  const LEN = S.length * k * (1 + op * S.open.length), PITCH = LEN / TURNS;
  // pitches from 0.2 rad (a hanging drill seen from the side) to pi/2 (down the axis of the open spiral)
  const TILT = 0.2 + (Math.PI * 0.5 - 0.2) * op, ca = Math.cos(TILT), sa = Math.sin(TILT);
  const LIGHT = S.light;
  // a plump cone closed; a logarithmic spiral funnel open
  const R = (s: number) => {
    const lip = 0.72 + 0.28 * smooth(s / 0.12);
    const r0 = (S.radius * Math.pow(1 - s, S.taper) + S.tip) * lip;
    if (op <= 0) return r0;
    const r1 = S.open.radius * Math.pow(S.open.decay, TURNS * s);
    return r0 + (r1 - r0) * op2;
  };
  // wide ribbon shingles that overlap the turn below and taper to the curled point
  const half = (s: number) => PITCH * 0.57 * (1 - 0.36 * s) * Math.min(1, (1 - s) / 0.08) * Math.min(1, 0.58 + s / 0.1);
  // a point of the ribbon: v = -1 its upper (inner) rim, 0 its ridge, 1 its flared outer (lower) rim
  const at = (s: number, v: number, inset = 1, yDrop = 0) => {
    const th = spinAll + TAU * TURNS * s;
    const radScale = v < 0 ? 0.86 + 0.14 * (1 + v) : 1 + 0.1 * v;
    // looking down the open cone, the ribbon flares out so each band stays wide and overlapping
    const radialOpen = 1 + v * 0.125 * op;
    const r = R(s) * inset * (radScale * (1 - op) + radialOpen * op);
    const x = r * Math.cos(th) + bend * S.bend * s * s * (1 - op);
    const y = -6 * (1 - op) + LEN * s + v * half(s) * (1 - op * 0.85) + yDrop * (1 - op);
    const z = r * Math.sin(th);
    return { p: [x, y * ca + z * sa] as [number, number], depth: -y * sa + z * ca };
  };
  const segs = Array.from({ length: N }, (_, i) => {
    const s0 = i / N, s1 = (i + 1) / N, sm = (s0 + s1) / 2, th = spinAll + TAU * TURNS * sm;
    const n = [Math.cos(th), 0.24, Math.sin(th)];
    const facing = n[1]! * -sa + n[2]! * ca;
    // open past 0.35, the outer face of every turn faces the camera
    const near = op > 0.35 ? true : facing > 0;
    const light = (n[0]! * LIGHT[0] + n[1]! * LIGHT[1] + n[2]! * LIGHT[2]) / Math.hypot(...n);
    // the inner turns that face away stay tucked inside and drop below the crown: a back view shows clean hair
    const inset = near ? 1 : 0.74;
    const yDrop = near ? 0 : PITCH * 0.62 * Math.max(0, 1 - sm / 0.45);
    const t0 = at(s0, -1, inset, yDrop), t1 = at(s1, -1, inset, yDrop);
    const m0 = at(s0, 0, inset, yDrop), m1 = at(s1, 0, inset, yDrop);
    const b0 = at(s0, 1, inset, yDrop), b1 = at(s1, 1, inset, yDrop);
    return { i, s0, s1, sm, facing, near, light, t0, t1, m0, m1, b0, b1, depth: (m0.depth + m1.depth) / 2 };
  });
  return { op, LEN, TURNS, ca, R, at, segs, half };
}

/**
 * The width of the gloss at place s of a drill with light l (2D line units; 0: no gloss). It runs to 0 at the light
 * line, so the gloss narrows and ends there as the drill spins (a gloss shown or hidden by whole segments flickers).
 * `sm` is the middle of the segment: the gloss stops short of the tip by whole segments.
 */
const glossW = (op: number, l: number, s: number, sm: number) => {
  const T = op > 0.35 ? 0.28 : 0.14;
  if (sm >= (op > 0.35 ? 0.85 : 0.9) || l <= T) return 0;
  return (1.3 + 3.4 * Math.min(1, (l - T) / 0.24)) * Math.min(1, (l - T) / 0.05) * (1 - 0.42 * s) * (1 + op * 1.4);
};
/** The light at the start and at the end of segment i: the mean with each neighbour. */
const endLight = (segs: readonly { light: number }[], i: number): [number, number] => {
  const l = segs[i]!.light;
  return [(l + (segs[i - 1]?.light ?? l)) / 2, (l + (segs[i + 1]?.light ?? l)) / 2];
};

/** The light under which a near face takes the halftone. */
const SHADE = -0.06;
/**
 * The part of segment `i` that takes the halftone: the place u0..u1 along it (0 at its start, 1 at its end) where the
 * light, linear between the segment's ends (the mean with each neighbour), is under `SHADE`, in steps of 1/64. A
 * segment shaded whole switches on and off as the drill spins: the shadow's edge then jumps a segment a frame.
 */
const shadeSpan = (segs: readonly { light: number }[], i: number): [number, number] => {
  const l = segs[i]!.light, l0 = (l + (segs[i - 1]?.light ?? l)) / 2, l1 = (l + (segs[i + 1]?.light ?? l)) / 2;
  if (l0 >= SHADE && l1 >= SHADE) return [0, 0];
  const q = (u: number) => Math.round(u * 64) / 64;
  if (l0 >= SHADE) return [q((l0 - SHADE) / (l0 - l1)), 1];
  if (l1 >= SHADE) return [0, q((SHADE - l0) / (l1 - l0))];
  return [0, 1];
};

/** How a Canvas2D drill paints. `gpu` (0..1): how much it paints as the GPU ribbon (`drillFrag`), with `w` the line
 *  width of the GPU's rims (units of the drill's frame, times the ink factor): 0 the 2D look, 1 the GPU's (the dots
 *  hard on the device grid, the rims and the gloss as bands inside the ribbon, no outline of the fill). A 2D drill that
 *  takes the place of a GPU drill starts at 1. `funnel`: an opening drill shows its inside in the hollow ink in the
 *  gaps between its turns (else the ground shows there). */
export interface DrillPaint {
  gpu?: { k: number; w: number };
  funnel?: boolean;
}

/**
 * One drill on Canvas2D in its own frame (the root at 0, the coil down +y; mirror the context for a drill of the other
 * side). The inside of the opening funnel (`DrillPaint.funnel`), the crown cap while it is closed, the hollow core,
 * the ink core between the turns, then the segments far to near: the near faces in the fill with the halftone on the
 * faces away from the light and the gloss on the lit ridge, the rims, and a line across the ribbon where the coil
 * turns to or from the camera.
 */
export function paintDrill2d(c: CanvasRenderingContext2D, k: Ink, S: DrillShape, L: DrillLook, d: DrillPose, spin: number, bend: number, px: number, o: DrillPaint = {}) {
  const { op, LEN, TURNS, ca, R, at, segs, half } = drillGeom(S, d, spin, bend, px);
  const st = k.style, fill = garmentCss(st, L.fill), hollow = garmentCss(st, L.hollow), gloss = garmentCss(st, L.gloss);
  const front = (i: number) => segs[i]?.near ?? false;
  const kg = o.gpu ? clamp01(o.gpu.k) : 0;
  const shade = kg > 0 ? st.hardDots(c) : dots(c, k);
  // the inside of the funnel as it opens: the cone through the ridges, from each turn to the next, in the hollow ink
  // (it grows from the axis, so it shows only in the gaps that open between the turns)
  if (o.funnel && op > 0) {
    const kS = smooth(op / 0.35), dT = 1 / TURNS, n = segs.length;
    c.beginPath();
    for (let i = 0; i < n && (i + 1) / n + dT <= 1; i++) {
      const s0 = i / n, s1 = (i + 1) / n;
      const a0 = at(s0, 0, kS).p, a1 = at(s1, 0, kS).p, b1 = at(s1 + dT, 0, kS).p, b0 = at(s0 + dT, 0, kS).p;
      c.moveTo(a0[0], a0[1]);
      c.lineTo(a1[0], a1[1]);
      c.lineTo(b1[0], b1[1]);
      c.lineTo(b0[0], b0[1]);
      c.closePath();
    }
    c.fillStyle = hollow;
    c.fill();
  }
  // the crown cap while closed. It keeps its size and opens from its middle: a dark hole grows until only the rim
  // of the cap stays, and that rim is the top turn of the funnel
  if (op < 0.35) {
    const kH = smooth(op / 0.35);
    const capR = R(0.08) * 0.92, ry = 0.36 + 0.64 * op;
    c.save();
    c.beginPath();
    c.ellipse(0, 4 * ca, capR, capR * ry, 0, 0, TAU);
    c.fillStyle = fill;
    c.fill();
    c.lineWidth = lw(k, 2.1);
    c.strokeStyle = st.ink;
    c.stroke();
    if (kH > 0) {
      c.beginPath();
      c.ellipse(0, 4 * ca, capR * kH, capR * ry * kH, 0, 0, TAU);
      c.fillStyle = hollow;
      c.fill();
      c.stroke();
    }
    c.restore();
  }
  // the hollow core: inside the lower turns when closed, the throat of the funnel past op 0.25
  if (op > 0.25) {
    const kCore = smooth((op - 0.25) / 0.22);
    c.save();
    c.beginPath();
    c.ellipse(0, 0, R(0.02) * 0.96 * kCore, R(0.02) * (0.36 + 0.64 * op) * 0.96 * kCore, 0, 0, TAU);
    c.fillStyle = d.redCore ? fill : hollow;
    c.fill();
    c.restore();
  }
  if (op < 0.4) {
    const core: [number, number][] = [];
    for (const side of [-1, 1]) {
      for (let j = 0; j <= 14; j++) {
        const s = side < 0 ? 0.24 + 0.72 * (j / 14) : 0.96 - 0.72 * (j / 14);
        const y = -6 + LEN * s;
        core.push([side * 0.58 * R(s) + bend * S.bend * s * s, y * ca]);
      }
    }
    shape(c, k, core, hollow, 0);
  }
  // the pieces far to near: whole segments in the 2D look. As the GPU's (its depth test is per pixel), each segment
  // splits at its ridge into an upper half (rim to ridge) and a lower half, each at its own depth: `kg` moves the
  // depth of a half from its segment's to its own
  const mean = (...q: { depth: number }[]) => q.reduce((s, x) => s + x.depth, 0) / q.length;
  const pieces = kg > 0
    ? segs.flatMap((g) => [
        { g, h: 0, depth: g.depth + (mean(g.t0, g.t1, g.m0, g.m1) - g.depth) * kg },
        { g, h: 1, depth: g.depth + (mean(g.m0, g.m1, g.b0, g.b1) - g.depth) * kg },
      ])
    : segs.map((g) => ({ g, h: -1, depth: g.depth }));
  for (const { g, h } of pieces.sort((a, b) => a.depth - b.depth)) {
    const up = h !== 1, down = h !== 0;
    const poly = h < 0 ? [g.t0.p, g.t1.p, g.m1.p, g.b1.p, g.b0.p, g.m0.p] : h === 0 ? [g.t0.p, g.t1.p, g.m1.p, g.m0.p] : [g.m0.p, g.m1.p, g.b1.p, g.b0.p];
    const near = g.near;
    // the far half of the first turn stays in the fill (the crown wraps round); deeper hollows take the hollow ink
    const col = near || g.sm < 0.14 ? fill : hollow;
    c.beginPath();
    trace(c, poly.map(([x, y]) => [x, y, 1]));
    c.fillStyle = col;
    c.fill();
    if (kg < 1) {
      c.lineWidth = lw(k, 1.2) * (1 - kg);
      c.strokeStyle = col;
      c.stroke();
    }
    // the halftone on the shadowed underside of a turn (seen from the side), on the part of the segment whose light
    // is under the line (`shadeSpan`), as the GPU's
    if (near && op < 0.6) {
      const [u0, u1] = shadeSpan(segs, g.i);
      if (u1 > u0) {
        const at = (a: [number, number], b: [number, number], u: number): [number, number, number] => [a[0] + (b[0] - a[0]) * u, a[1] + (b[1] - a[1]) * u, 1];
        const side = h < 0 ? [[g.t0.p, g.t1.p], [g.m0.p, g.m1.p], [g.b0.p, g.b1.p]] : h === 0 ? [[g.t0.p, g.t1.p], [g.m0.p, g.m1.p]] : [[g.m0.p, g.m1.p], [g.b0.p, g.b1.p]];
        const pts = [...side.map(([a, b]) => at(a!, b!, u0)), ...side.reverse().map(([a, b]) => at(a!, b!, u1))];
        c.beginPath();
        trace(c, pts);
        c.fillStyle = shade;
        c.fill();
      }
    }
    // the GPU's bands: rim coordinate v0 to v1 on one side of the ridge (-1 the upper rim, 0 the ridge, 1 the lower
    // rim), linear between the vertices of the segment as the GPU interpolates it, and `ext` units on past the rim.
    // Each is a stroke along its middle (round caps: the bands of two segments join with no seam)
    const hf = half(g.sm);
    const band = (v0: number, v1: number, colour: string, ext = 0) => {
      v0 = Math.max(-1, v0);
      v1 = Math.min(1, v1);
      if (v1 <= v0) return;
      const vc = (v0 + v1) / 2, upper = vc < 0;
      const on = (e: { p: [number, number] }, m: { p: [number, number] }): [number, number] => {
        const u = Math.abs(vc);
        return [m.p[0] + (e.p[0] - m.p[0]) * u, m.p[1] + (e.p[1] - m.p[1]) * u];
      };
      const e0 = upper ? g.t0 : g.b0, e1 = upper ? g.t1 : g.b1;
      const a0 = on(e0, g.m0), a1 = on(e1, g.m1);
      // the band's width across its middle line: the part (v1 - v0) of the side, measured square to the line; `ext`
      // widens it toward the rim (n: the unit normal of the line on the rim's side)
      const dx = a1[0] - a0[0], dy = a1[1] - a0[1], dl = Math.hypot(dx, dy) || 1;
      const qx = (e0.p[0] - g.m0.p[0] + e1.p[0] - g.m1.p[0]) / 2, qy = (e0.p[1] - g.m0.p[1] + e1.p[1] - g.m1.p[1]) / 2;
      const cross = qx * dy - qy * dx, sg = cross < 0 ? -1 : 1, nx = (dy / dl) * sg, ny = (-dx / dl) * sg;
      const sx = (nx * ext) / 2, sy = (ny * ext) / 2;
      c.lineWidth = ((v1 - v0) * Math.abs(cross)) / dl + ext;
      c.strokeStyle = colour;
      // as the GPU: the band stays inside this half of the ribbon. Round caps close the joins between the segments,
      // and the clip cuts what they spill past the ribbon (butt caps left gaps at the joins: the outline flickered)
      if (kg > 0) {
        c.save();
        c.beginPath();
        c.moveTo(e0.p[0], e0.p[1]);
        c.lineTo(e1.p[0], e1.p[1]);
        c.lineTo(g.m1.p[0], g.m1.p[1]);
        c.lineTo(g.m0.p[0], g.m0.p[1]);
        c.closePath();
        c.clip();
      }
      c.beginPath();
      c.moveTo(a0[0] + sx, a0[1] + sy);
      c.lineTo(a1[0] + sx, a1[1] + sy);
      c.stroke();
      if (kg > 0) c.restore();
    };
    // the gloss along the lit ridge: a strip whose width runs from its start to its end (`glossW`). The normal at each
    // end is square to the ridge there, so the strips of two segments meet with no gap
    if (up && near) {
      const [l0, l1] = endLight(segs, g.i);
      const w0 = glossW(op, l0, g.s0, g.sm), w1 = glossW(op, l1, g.s1, g.sm);
      if (w0 > 0 || w1 > 0) {
        const edge = (s: number, w: number): [[number, number, number], [number, number, number]] => {
          const p = at(s, -0.32).p, a = at(s - 1e-3, -0.32).p, b = at(s + 1e-3, -0.32).p;
          const dx = b[0] - a[0], dy = b[1] - a[1], dl = Math.hypot(dx, dy) || 1, r = lw(k, w) / 2;
          return [[p[0] - (dy / dl) * r, p[1] + (dx / dl) * r, 1], [p[0] + (dy / dl) * r, p[1] - (dx / dl) * r, 1]];
        };
        const [p0, q0] = edge(g.s0, w0), [p1, q1] = edge(g.s1, w1);
        c.beginPath();
        trace(c, [p0, p1, q1, q0]);
        c.fillStyle = gloss;
        c.fill();
      }
    }
    // as the GPU's: a turn that faces away has no rims; past open 0.35 it shows its outer face, and as the GPU's look
    // gives way its rims grow in (open 0.35..0.6) to the full 2D line
    const rk = o.gpu && g.facing <= 0 ? smooth((op - 0.35) / 0.25) : 1;
    if (near && rk > 0) {
      const wt = 2.1 * (1 + op * 0.3) * rk, wb = 2.5 * (1 + op * 0.3) * rk;
      // the GPU's rims lie inside the ribbon; toward the 2D look they narrow to the inner half of the 2D line
      if (kg > 0) {
        const gw = lw(k, o.gpu!.w) * rk;
        if (up) band(-1, -1 + (gw * kg + (lw(k, wt) / 2) * (1 - kg)) / hf, st.ink);
        if (down) band(1 - (gw * kg + (lw(k, wb) / 2) * (1 - kg)) / hf, 1, st.ink);
      }
      if (kg < 1) {
        if (up) line(c, k, [g.t0.p, g.t1.p], wt * (1 - kg));
        if (down) line(c, k, [g.b0.p, g.b1.p], wb * (1 - kg));
      }
    }
    if (op < 0.35) {
      const across = (a: typeof g.t0, m: typeof g.t0, b: typeof g.t0) => (h < 0 ? [a.p, m.p, b.p] : h === 0 ? [a.p, m.p] : [m.p, b.p]);
      // as the GPU: an ink band 1.2 G deep inside the segment's end, across the half; it eases into the 2D line
      const endBand = (e0: typeof g.t0, m0: typeof g.t0, b0: typeof g.t0, e1: typeof g.t0, m1: typeof g.t0, b1: typeof g.t0) => {
        const ef = Math.min(0.5, lw(k, 1.2) / (Math.hypot(m1.p[0] - m0.p[0], m1.p[1] - m0.p[1]) || 1));
        const mix = (a: typeof g.t0, b: typeof g.t0): [number, number] => [a.p[0] + (b.p[0] - a.p[0]) * ef, a.p[1] + (b.p[1] - a.p[1]) * ef];
        const P = h < 0 ? [e0, m0, b0] : h === 0 ? [e0, m0] : [m0, b0], Q = h < 0 ? [e1, m1, b1] : h === 0 ? [e1, m1] : [m1, b1];
        c.beginPath();
        P.forEach((p, i) => (i ? c.lineTo(p.p[0], p.p[1]) : c.moveTo(p.p[0], p.p[1])));
        for (let i = Q.length - 1; i >= 0; i--) { const q = mix(P[i]!, Q[i]!); c.lineTo(q[0], q[1]); }
        c.closePath();
        c.fillStyle = st.ink;
        c.fill();
      };
      if (front(g.i) !== front(g.i - 1) || g.i === 0) {
        if (kg > 0) endBand(g.t0, g.m0, g.b0, g.t1, g.m1, g.b1);
        if (kg < 1) line(c, k, across(g.t0, g.m0, g.b0), 2.4 * (1 - kg));
      }
      if (front(g.i) !== front(g.i + 1)) {
        if (kg > 0) endBand(g.t1, g.m1, g.b1, g.t0, g.m0, g.b0);
        if (kg < 1) line(c, k, across(g.t1, g.m1, g.b1), 2.4 * (1 - kg));
      }
    }
  }
}

// ---------- the drills of a pose ----------

/** The drills of a figure (`HairDef.drills` of `figure/hair`): a pair hung from head cards, her right one mirrored. */
export interface DrillsDef {
  shape: DrillShape;
  /** The anchor of the left drill (head space; the right one is mirrored). The body hangs the head cards `drillR` and
   *  `drillL` there (`hairCards` of `figure/hair`). */
  at: V3;
  /** The swing of a drill at rest (rad, + away from the face), and the turn it takes about its axis with no head turn. */
  tilt: number;
  spin: number;
  /** The mood (`HairParams.drillMood`): its part of the swing (+ perk up and splay), and of the length (- droop). */
  mood: { tilt: number; stretch: number };
  /** The spring channels that swing the drills: the head's x, y (units) and roll (rad) lag. */
  lag?: { x: string; y: string; roll: string };
  /** The swing from the lag: x times its lag, plus roll times its lag, at most `max` rad; `stretch` per unit of y lag. */
  swing: { x: number; roll: number; max: number; stretch: number };
  /** Canvas2D: the inks. */
  flat: DrillLook;
  /** GPU: the ink of the rims and the lines, the gloss (sheet bytes), the line width of the rims (units). */
  gpu: { line: RGB; gloss: RGB; w: number };
}

/** A drill of a solved pose. */
export interface DrillState {
  s: -1 | 1;
  /** Its pose, the stretch of the springs and the mood in it. */
  d: DrillPose;
  /** Its anchor (figure space), its screen angle, the swing of the springs, the foreshortening of its axis. */
  at: V3;
  ang: number;
  rot: number;
  len: number;
  /** It draws over the head (the front flag of its head card). */
  front: boolean;
  /** The turn of the coil about its axis (the head's turn) and the bend of its axis. */
  spin: number;
  bend: number;
  /** The root and the tip of its coil (figure units, through the transforms of its card). */
  root: [number, number];
  tip: [number, number];
}

/** The head card names of the drills: her right one, her left one. */
export const DRILL_CARDS = ['drillR', 'drillL'] as const;

/**
 * The drills of a pose on the head cards of rig R (`DRILL_CARDS`): each hangs from its card, swung by the pose and
 * the mood, swung and bent by the lag of the springs, its coil turned with the head.
 */
export function solveDrills(D: DrillsDef, R: Rig, p: { drillR?: DrillPose; drillL?: DrillPose; drillMood?: number }, lag: Readonly<Record<string, number>>): DrillState[] {
  const b = R.b, mood = p.drillMood ?? 0;
  const H = b.head, hx = H.dir([1, 0, 0]), headTurn = Math.atan2(hx[2], hx[0]);
  const lx = D.lag ? lag[D.lag.x] ?? 0 : 0, ly = D.lag ? lag[D.lag.y] ?? 0 : 0, lr = D.lag ? lag[D.lag.roll] ?? 0 : 0;
  return ([-1, 1] as const).map((s): DrillState => {
    const d = (s < 0 ? p.drillR : p.drillL) ?? {};
    const card = R.cards.find((c) => c.name === DRILL_CARDS[s < 0 ? 0 : 1]);
    if (!card) throw new Error(`figure/drill: the body has no head card '${DRILL_CARDS[s < 0 ? 0 : 1]}' (hairCards of figure/hair)`);
    const tilt = D.tilt + (d.sway ?? 0) + D.mood.tilt * mood;
    const at = card.at;
    const axis = H.dir([s * Math.sin(tilt), Math.cos(tilt), 0]);
    const ang = Math.atan2(axis[0], axis[1]) * s;
    const len = Math.max(0.6, Math.hypot(axis[0], axis[1]));
    // the lag of the springs swings the drill and bends its axis: the tip trails the motion of the head
    const rot = Math.max(-D.swing.max, Math.min(D.swing.max, D.swing.x * lx + D.swing.roll * lr));
    const stretch = (d.stretch ?? 1) * (1 + D.swing.stretch * ly) * (1 - D.mood.stretch * mood);
    const dd = { ...d, stretch: Math.max(0.6, stretch) }, bend = -0.5 * rot * s;
    // the tip of the coil through the transforms of the card
    const sz = dd.size ?? 1, st = dd.stretch;
    const px = bend * D.shape.bend * sz, py = D.shape.length * st * sz * len * (dd.flip ? -1 : 1);
    const ca = Math.cos(-ang), sa = Math.sin(-ang), qx = (px * ca - py * sa) * (s < 0 ? -1 : 1), qy = px * sa + py * ca;
    const cr = Math.cos(rot * 0.5), sr = Math.sin(rot * 0.5);
    return {
      s, d: dd, at, ang, rot, len, front: card.front, spin: D.spin + s * headTurn, bend,
      root: [at[0], at[1]], tip: [at[0] + qx * cr - qy * sr, at[1] + qx * sr + qy * cr],
    };
  });
}

/** The card of a drill: the transform from its own frame (`drillGeom`) to figure units. */
export function drillCard(dr: DrillState): DOMMatrix {
  const op = clamp01(dr.d.open ?? 0), sz = dr.d.size ?? 1;
  const [ox, oy] = dr.d.offset ?? [0, 0];
  const m = new DOMMatrix().translateSelf(dr.at[0] + ox, dr.at[1] + oy).rotateSelf((dr.rot * 0.5 * (1 - op) * 180) / Math.PI);
  if (dr.s < 0) m.scaleSelf(-1, 1);
  m.rotateSelf((-dr.ang * (1 - op) * 180) / Math.PI);
  if (dr.d.flip) m.scaleSelf(1, -1);
  return m.scaleSelf(sz, sz * (dr.len + (1 - dr.len) * op));
}

/** A drill smaller than this (its `size`) is left out. */
export const DRILL_MIN = 0.001;

/** A drill on Canvas2D in figure space, on its card (`paintDrill2d`). `scale`: the sheet px a unit of the figure. */
export function paintDrillOn2d(c: CanvasRenderingContext2D, k: Ink, D: DrillsDef, dr: DrillState, scale: number) {
  const op = clamp01(dr.d.open ?? 0), sz = dr.d.size ?? 1;
  const [ox, oy] = dr.d.offset ?? [0, 0];
  c.save();
  c.translate(dr.at[0] + ox, dr.at[1] + oy);
  c.rotate(dr.rot * 0.5 * (1 - op));
  if (dr.s < 0) c.scale(-1, 1);
  c.rotate(-dr.ang * (1 - op));
  if (dr.d.flip) c.scale(1, -1);
  c.scale(sz, sz * (dr.len + (1 - dr.len) * op));
  paintDrill2d(c, k, D.shape, D.flat, dr.d, dr.spin, dr.bend, scale * sz);
  c.restore();
}

// ---------- GPU ----------

/**
 * The shader of a drill's ribbon (`shader` of `figure/gpu`). aux.x the rim coordinate v (-1..1), aux.y the ribbon's
 * half width (local units), aux.z the shade flags (1 near, 4 gloss) plus 8 x 64 u1, aux.w the line width (local
 * units); aux2.x the place along the segment (0 at its start, 1 at its end), aux2.y the end lines (1 at the start, 2
 * at the end: where the coil turns between the near and the far side) plus 4 x 64 u0, aux2.z the half width of an
 * end line along the segment (a part of it), aux2.w the half width of the gloss (local units). The halftone covers
 * the place u0..u1 (`shadeSpan`). The lines take `line`, the gloss `gloss`.
 */
export const drillFrag = (style: FigureStyle, g: { line: RGB; gloss: RGB }) => /* glsl */ `
in vec3 vTint;
in vec4 vAux;
in vec4 vAux2;
out vec4 fragColor;
${style.glsl.dots}
void main() {
  float fz = floor(vAux.z + 0.5), fy = floor(vAux2.y + 0.5);
  float f = mod(fz, 8.0), e = mod(fy, 4.0), u1 = floor(fz / 8.0) / 64.0, u0 = floor(fy / 4.0) / 64.0;
  bool near = mod(f, 2.0) > 0.5, gloss = floor(f / 4.0) > 0.5;
  vec3 col = vTint;
  if (near) {
    float rim = (1.0 - abs(vAux.x)) * vAux.y;
    if (vAux2.x >= u0 && vAux2.x < u1 && dotAt(gl_FragCoord.xy)) col = ${vec(g.line)};
    if (gloss && abs(vAux.x + 0.32) * vAux.y < vAux2.w) col = ${vec(g.gloss)};
    if (rim < vAux.w) col = ${vec(g.line)};
  }
  if ((mod(e, 2.0) > 0.5 && vAux2.x < vAux2.z) || (e > 1.5 && vAux2.x > 1.0 - vAux2.z)) col = ${vec(g.line)};
  fragColor = vec4(col, 1.0);
}`;
/** A GLSL vec3 literal. */
const vec = (v: readonly number[]) => `vec3(${v.map((x) => (Number.isInteger(x) ? x.toFixed(1) : String(x))).join(', ')})`;

/** The most segments of a drill on the GPU, and the vertices of its ribbon and of its core. */
export const DRILL_SEGS = 512;
export const DRILL_VERTS = DRILL_SEGS * 6;
export const DRILL_CORE_VERTS = 30 + 48;

/** The indices of a drill's ribbon (6 vertices a segment: its upper rim, its ridge, its lower rim at both ends). */
export const drillIndex = (): number[] => {
  const o: number[] = [];
  for (let i = 0; i < DRILL_SEGS; i++) { const b0 = i * 6; o.push(b0, b0 + 1, b0 + 3, b0, b0 + 3, b0 + 2, b0 + 2, b0 + 3, b0 + 5, b0 + 2, b0 + 5, b0 + 4); }
  return o;
};
/** A drill's core (a strip of 15 points down one side and back up the other: 0..29), its cap (a fan of 24 points
 *  with its rim: 30..77). */
export const drillCoreIndex = (): number[] => {
  const idx: number[] = [];
  for (let i = 0; i < 14; i++) idx.push(i, i + 1, 28 - i, i, 28 - i, 29 - i);
  return [...idx, ...fan(24).map((v) => v + 30)];
};

/** Where a drill goes in depth: a front drill in front of `near`, a drill behind the head behind `far`. */
export interface DrillDepth { near: number; far: number }

/**
 * A drill on the GPU: its ribbon on `s` (`drillIndex`, the material of `drillFrag`) and, under the coils as the 2D
 * paints them first, its crown cap with its line (closed) and the ink core between the turns on `core`
 * (`drillCoreIndex`, a flat tint). `scale` is the sheet px a unit of the figure, `G` its ink factor; `fill`, `hollow`
 * and `ink` the tints (sheet bytes). A front drill moves toward the camera until it is in front of `depth.near`, a
 * drill behind the head away until it is behind `depth.far`. Returns the nearest depth of the drill as placed.
 */
export function putDrill(s: Surf, core: Surf, D: DrillsDef, dr: DrillState, scale: number, G: number, col: { fill: RGB; hollow: RGB; ink: RGB }, depth: DrillDepth): number {
  const sz = dr.d.size ?? 1, g = drillGeom(D.shape, dr.d, dr.spin, dr.bend, scale * sz), C = drillCard(dr);
  const N = Math.min(g.segs.length, DRILL_SEGS), lwD = (D.gpu.w * G) / sz;
  let zLo = Infinity, zHi = -Infinity;
  const xy = (p: readonly number[]): [number, number] => [C.a * p[0]! + C.c * p[1]! + C.e, C.b * p[0]! + C.d * p[1]! + C.f];
  const put = (v: number, pt: { p: [number, number]; depth: number }, rim: number, half: number, flags: number, c: RGB, a2: readonly number[]) => {
    const z = dr.at[2] + pt.depth * sz, q = xy(pt.p);
    zLo = Math.min(zLo, z);
    zHi = Math.max(zHi, z);
    s.p(v, q[0], q[1], z);
    s.c(v, c);
    s.a(v, rim, half, flags, lwD);
    s.a(v, a2[0]!, a2[1]!, a2[2]!, a2[3]!, s.aux2);
  };
  const op = g.op, near = (i: number) => g.segs[i]?.near ?? false;
  for (let i = 0; i < N; i++) {
    const sg = g.segs[i]!, hf = g.half(sg.sm);
    const [u0, u1] = sg.near && op < 0.6 ? shadeSpan(g.segs, i) : [0, 0];
    const [l0, l1] = endLight(g.segs, i);
    const gw0 = sg.near ? (glossW(op, l0, sg.s0, sg.sm) * G) / 2 : 0, gw1 = sg.near ? (glossW(op, l1, sg.s1, sg.sm) * G) / 2 : 0;
    const flags = (sg.near ? 1 : 0) + (gw0 > 0 || gw1 > 0 ? 4 : 0) + 8 * Math.round(u1 * 64);
    const c = sg.near || sg.sm < 0.14 ? col.fill : col.hollow;
    // a line across the ribbon where the coil turns to or from the camera (2.4 wide, its half on this segment); the
    // half width of the gloss at each end (`glossW`)
    const ends = op < 0.35 ? (near(i) !== near(i - 1) || i === 0 ? 1 : 0) + (near(i) !== near(i + 1) ? 2 : 0) : 0;
    const ef = Math.min(0.5, (1.2 * G) / (Math.hypot(sg.m1.p[0] - sg.m0.p[0], sg.m1.p[1] - sg.m0.p[1]) || 1));
    const ey = ends + 4 * Math.round(u0 * 64);
    const a0 = [0, ey, ef, gw0], a1 = [1, ey, ef, gw1];
    put(i * 6, sg.t0, -1, hf, flags, c, a0); put(i * 6 + 1, sg.t1, -1, hf, flags, c, a1);
    put(i * 6 + 2, sg.m0, 0, hf, flags, c, a0); put(i * 6 + 3, sg.m1, 0, hf, flags, c, a1);
    put(i * 6 + 4, sg.b0, 1, hf, flags, c, a0); put(i * 6 + 5, sg.b1, 1, hf, flags, c, a1);
  }
  // under the coils: the ink core between the turns (14 + 1 points down each side), the crown cap with its line
  const zc = zLo - 0.5;
  for (let j = 0; j < 30; j++) {
    const side = j < 15 ? -1 : 1, k = j < 15 ? j : j - 15, sc = side < 0 ? 0.24 + 0.72 * (k / 14) : 0.96 - 0.72 * (k / 14);
    const q = op < 0.4 ? xy([side * 0.58 * g.R(sc) + dr.bend * D.shape.bend * sc * sc, (-6 + g.LEN * sc) * g.ca]) : xy([0, 0]);
    core.p(j, q[0], q[1], zc);
    core.c(j, col.hollow);
  }
  const capK = 1 - smooth(op / 0.35), capR = op < 0.35 ? g.R(0.08) * 0.92 * capK : 0, capRy = capR * (0.36 + 0.64 * op);
  const capPts: [number, number][] = [];
  for (let j = 0; j < 24; j++) capPts.push(xy([capR * Math.cos((TAU * j) / 24), 4 * g.ca + capRy * Math.sin((TAU * j) / 24)]));
  const capRim = capR > 0 ? inflate(capPts, 1.05 * G * sz) : capPts, capFill = capR > 0 ? inflate(capPts, -1.05 * G * sz) : capPts;
  for (let j = 0; j < 24; j++) {
    core.p(30 + j, capFill[j]![0], capFill[j]![1], zc - 0.5); core.c(30 + j, col.fill);
    core.p(54 + j, capRim[j]![0], capRim[j]![1], zc - 1); core.c(54 + j, col.ink);
  }
  const dz = dr.front ? Math.max(0, depth.near - (zLo - 1.5)) : Math.min(0, depth.far - 1 - zHi);
  if (dz) {
    for (let i = 2; i < N * 18; i += 3) s.pos[i] += dz;
    for (let i = 2; i < DRILL_CORE_VERTS * 3; i += 3) core.pos[i] += dz;
  }
  s.done(N * 12);
  core.done();
  return zHi + dz;
}

/** The place of a drill's tag on a figure: the side, over the head (layer 3) or behind all (layer 0). */
export const drillTag = (dr: DrillState) => ({ part: 'drill', side: dr.s, layer: dr.front ? 3 : 0 }) as const;
