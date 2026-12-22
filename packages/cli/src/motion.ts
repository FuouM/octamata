// pve motion: see how one thing moves over a range of time. The page renders each frame of the range and reports its marks,
// metrics and cameras (as `pve probe`). From them:
// - list the things that move in the range (the camera, each marked object, each metric) and how far each channel travels,
// - draw the motion graph of the chosen things: one panel per channel with its value (left axis) and its rate of change
//   (d/dt, right axis), the clips, the bars, the switches of camera and the jumps (a step that stands out of its neighbours).
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import type { Page } from 'playwright-core';
import type { CamRecord, MarkWorld } from '@pve/engine/marks';
import { camStep, JUMP_FLOOR, jumps, mainCamera, nameMatcher, union, type FrameRecord } from './probe';

/** One quantity of a thing over the times: its value, its rate of change per second, and the frames where its step jumps. */
export interface Channel {
  name: string;
  unit: string;
  v: (number | null)[];
  vel: (number | null)[];
  jump: boolean[];
  /** `brk[i]`: no motion from i - 1 to i (a switch of camera): the graph lifts the pen */
  brk: boolean[];
  /** computed from other channels (speed, turn rate): it never jumps on its own and does not count as travel */
  derived: boolean;
}

/** A thing that can move: the selector that names it for `--of`, its channels and its events (switches of camera). */
export interface Track {
  of: string;
  channels: Channel[];
  events: { t: number; label: string }[];
}

/** The floors of a jump per unit: smaller steps are never jumps. */
const FLOOR: Record<string, number> = { m: JUMP_FLOOR.dpos, deg: JUMP_FLOOR.dturn, px: 1 };
/** The least range of a channel that counts as motion, per unit. */
const STILL: Record<string, number> = { m: 1e-3, deg: 0.01, px: 0.5, dir: 1e-3 };
const RAD = Math.PI / 180;

/** Central difference per second; one-sided at an end, a gap or a break (`brk[i]`: no motion from i - 1 to i). */
function velocity(t: readonly number[], v: readonly (number | null)[], brk: readonly boolean[]): (number | null)[] {
  return v.map((x, i) => {
    if (x === null) return null;
    const a = i > 0 && v[i - 1] !== null && !brk[i] ? i - 1 : i;
    const b = i + 1 < v.length && v[i + 1] !== null && !brk[i + 1] ? i + 1 : i;
    return a === b ? null : (v[b]! - v[a]!) / (t[b]! - t[a]!);
  });
}

function channel(name: string, unit: string, t: readonly number[], v: (number | null)[], brk: readonly boolean[], derived = false): Channel {
  const steps = v.map((x, i) => (i > 0 && x !== null && v[i - 1] !== null && !brk[i] ? x - v[i - 1]! : null));
  return { name, unit, v, vel: velocity(t, v, brk), jump: derived ? v.map(() => false) : jumps(steps, FLOOR[unit] ?? JUMP_FLOOR.metric), brk: [...brk], derived };
}

/** Angles that wrap at 360 made continuous: each value is moved by whole turns to the nearest of the one before. */
function unwrap(v: (number | null)[]): (number | null)[] {
  let prev: number | null = null;
  return v.map((x) => {
    if (x === null) return null;
    let y = x;
    if (prev !== null) y -= 360 * Math.round((y - prev) / 360);
    prev = y;
    return y;
  });
}

/** The camera of the picture (`main`) or the camera with this id. */
function camTrack(frames: readonly FrameRecord[], which: 'main' | number): Track | null {
  const list = frames.map((f) => (which === 'main' ? mainCamera(f.cams) : f.cams.find((c) => c.id === which) ?? null));
  const first = list.find((c): c is CamRecord => !!c);
  if (!first) return null;
  const t = frames.map((f) => f.t);
  const brk = list.map((c, i) => i > 0 && !!c && !!list[i - 1] && (c.id !== list[i - 1]!.id || c.kind !== list[i - 1]!.kind));
  const g = (f: (c: CamRecord) => number) => list.map((c) => (c ? f(c) : null));
  const rate = (k: 'dpos' | 'dturn') => list.map((c, i) => {
    if (!c) return null;
    const a = i > 0 && list[i - 1] && !brk[i] ? i - 1 : i;
    const b = i + 1 < list.length && list[i + 1] && !brk[i + 1] ? i + 1 : i;
    return a === b ? null : camStep(list[a]!, list[b]!)[k] / (t[b]! - t[a]!);
  });
  return {
    of: which === 'main' ? 'cam' : `cam:${which}`,
    channels: [
      channel('x', 'm', t, g((c) => c.pos[0]), brk),
      channel('y', 'm', t, g((c) => c.pos[1]), brk),
      channel('z', 'm', t, g((c) => c.pos[2]), brk),
      channel('yaw', 'deg', t, unwrap(g((c) => c.yaw)), brk),
      channel('pitch', 'deg', t, g((c) => c.pitch), brk),
      channel('roll', 'deg', t, unwrap(g((c) => c.roll)), brk),
      // the view direction as a unit vector: smooth where yaw and roll are not (a camera that looks straight up or down)
      channel('fx', 'dir', t, g((c) => -Math.sin(c.yaw * RAD) * Math.cos(c.pitch * RAD)), brk),
      channel('fy', 'dir', t, g((c) => Math.sin(c.pitch * RAD)), brk),
      channel('fz', 'dir', t, g((c) => -Math.cos(c.yaw * RAD) * Math.cos(c.pitch * RAD)), brk),
      channel('lens', first.kind === 'ortho' ? 'm' : 'deg', t, g((c) => c.lens), brk),
      channel('speed', 'm/s', t, rate('dpos'), brk, true),
      channel('turn', 'deg/s', t, rate('dturn'), brk, true),
    ],
    events: brk.flatMap((b, i) => (b ? [{ t: t[i]!, label: `cam #${list[i]!.id} ${list[i]!.clip}` }] : [])),
  };
}

/**
 * The box of the marks that match a name or glob: centre, width and height in frame px. A 3D object (`markObject`) also gives its
 * pose in the world: pivot wx, wy, wz (m), yaw, pitch, roll (deg) and dist (m, from the camera), on the frames where the glob
 * matches that one mark only.
 */
function markTrack(frames: readonly FrameRecord[], glob: string): Track | null {
  const match = nameMatcher(glob);
  const hits = frames.map((f) => f.marks.filter((m) => match(m.name)));
  const boxes = hits.map((ms) => union(ms));
  if (!boxes.some(Boolean)) return null;
  const t = frames.map((f) => f.t), brk = frames.map(() => false);
  const g = (f: (b: [number, number, number, number]) => number) => boxes.map((b) => (b ? f(b) : null));
  const poses = hits.map((ms) => (ms.length === 1 ? ms[0]!.world ?? null : null));
  const p = (f: (w: MarkWorld) => number) => poses.map((w) => (w ? f(w) : null));
  return {
    of: `mark:${glob}`,
    channels: [
      channel('cx', 'px', t, g((b) => b[0] + b[2] / 2), brk),
      channel('cy', 'px', t, g((b) => b[1] + b[3] / 2), brk),
      channel('w', 'px', t, g((b) => b[2]), brk),
      channel('h', 'px', t, g((b) => b[3]), brk),
      ...(poses.some(Boolean)
        ? [
            channel('wx', 'm', t, p((w) => w.pos[0]), brk),
            channel('wy', 'm', t, p((w) => w.pos[1]), brk),
            channel('wz', 'm', t, p((w) => w.pos[2]), brk),
            channel('yaw', 'deg', t, unwrap(p((w) => w.yaw)), brk),
            channel('pitch', 'deg', t, p((w) => w.pitch), brk),
            channel('roll', 'deg', t, unwrap(p((w) => w.roll)), brk),
            channel('dist', 'm', t, p((w) => w.dist), brk),
          ]
        : []),
    ],
    events: [],
  };
}

const AXES = ['x', 'y', 'z', 'w'];

/** The metrics that match a name or glob: one track per clip and name, one channel per component. */
function metricTracks(frames: readonly FrameRecord[], glob: string): Track[] {
  const match = nameMatcher(glob);
  const keys = [...new Set(frames.flatMap((f) => f.metrics.filter((m) => match(m.name)).map((m) => `${m.clip}:${m.name}`)))];
  const t = frames.map((f) => f.t), brk = frames.map(() => false);
  return keys.map((key) => {
    const list = frames.map((f) => f.metrics.find((m) => `${m.clip}:${m.name}` === key));
    const n = Math.max(...list.map((m) => m?.v.length ?? 0));
    const name = key.slice(key.indexOf(':') + 1);
    return {
      of: `metric:${name}`,
      channels: Array.from({ length: n }, (_, k) => channel(n === 1 ? 'value' : AXES[k] ?? `v${k}`, '', t, list.map((m) => m?.v[k] ?? null), brk)),
      events: [],
    };
  });
}

/**
 * The tracks of one selector: `cam` (the camera of the picture), `cam:<id>`, `mark:<name|glob>`, `metric:<name|glob>`, or a bare
 * name or glob (the marks, else the metrics).
 */
export function selectTracks(frames: readonly FrameRecord[], sel: string): Track[] {
  if (sel === 'cam') return [camTrack(frames, 'main')].filter((x): x is Track => !!x);
  if (sel.startsWith('cam:')) return [camTrack(frames, Number(sel.slice(4)))].filter((x): x is Track => !!x);
  if (sel.startsWith('mark:')) return [markTrack(frames, sel.slice(5))].filter((x): x is Track => !!x);
  if (sel.startsWith('metric:')) return metricTracks(frames, sel.slice(7));
  const m = markTrack(frames, sel);
  return m ? [m] : metricTracks(frames, sel);
}

/** One thing of the range: how many frames show it, how many times its camera switches, and how far each of its channels travels (max - min). */
export interface Candidate {
  of: string;
  frames: number;
  switches: number;
  moves: { channel: string; unit: string; range: number }[];
}

/** Every thing of the frames that `--of` can name, with the channels that move. */
export function candidates(frames: readonly FrameRecord[]): Candidate[] {
  const ids = [...new Set(frames.flatMap((f) => f.cams.filter((c) => c.kind !== 'quad' && c.kind !== 'other').map((c) => c.id)))];
  const sels = [
    'cam',
    ...(ids.length > 1 ? ids.map((id) => `cam:${id}`) : []),
    ...[...new Set(frames.flatMap((f) => f.marks.map((m) => m.name)))].sort().map((n) => `mark:${n}`),
    ...[...new Set(frames.flatMap((f) => f.metrics.map((m) => m.name)))].sort().map((n) => `metric:${n}`),
  ];
  return sels.flatMap((sel) => selectTracks(frames, sel)).map((tr) => ({
    of: tr.of,
    frames: tr.channels[0]!.v.filter((x) => x !== null).length,
    switches: tr.events.length,
    moves: tr.channels.filter((c) => !c.derived).flatMap((c) => {
      const vs = c.v.filter((x): x is number => x !== null);
      const range = vs.length ? Math.max(...vs) - Math.min(...vs) : 0;
      return range > (STILL[c.unit] ?? 1e-9) ? [{ channel: c.name, unit: c.unit, range }] : [];
    }),
  }));
}

/** The numbers of one channel for the text report. */
export interface ChannelSummary {
  min: number;
  max: number;
  /** the largest |d/dt| and its time */
  peak: number;
  peakAt: number;
  jumps: number[];
}

export function summarize(t: readonly number[], c: Channel): ChannelSummary | null {
  const vs = c.v.filter((x): x is number => x !== null);
  if (!vs.length) return null;
  let peak = 0, peakAt = t[0]!;
  c.vel.forEach((v, i) => { if (v !== null && Math.abs(v) > Math.abs(peak)) { peak = v; peakAt = t[i]!; } });
  return { min: Math.min(...vs), max: Math.max(...vs), peak, peakAt, jumps: t.filter((_, i) => c.jump[i]) };
}

/**
 * One lane of the song's analysed audio (generated/features.json, written by Lyric-Sync: pve does no audio analysis):
 * an envelope (0..1 at the features' fps) or the onsets of a stem ([time s, strength 0..1]). Drawn at its own resolution,
 * under the same time axis as the motion channels.
 */
export interface AudioLane { label: string; kind: 'env' | 'pitch' | 'onset'; pts: [number, number][] }

/** The song features as the CLI reads them: any envelope and onset key (the keys depend on the song's stems). */
export interface FeatureData { fps: number; envelopes: Record<string, number[] | undefined>; onsets: Record<string, [number, number][] | undefined> }

/**
 * The audio lanes of one selector in [t0, t1]: `env:<name|glob>`, `onset:<name|glob>`, or `stems` (every onset list, then
 * every stem envelope). Null when the selector is not an audio selector; an empty list when it names nothing.
 */
export function audioLanes(f: FeatureData, sel: string, t0: number, t1: number): AudioLane[] | null {
  const env = (name: string): AudioLane => {
    const a = f.envelopes[name] ?? [];
    const i0 = Math.max(0, Math.floor(t0 * f.fps)), i1 = Math.min(a.length - 1, Math.ceil(t1 * f.fps));
    const pts: [number, number][] = [];
    for (let i = i0; i <= i1; i++) pts.push([i / f.fps, a[i]!]);
    // a `*_pitch` envelope is a pitch contour (0 = no note): drawn as note dots, not as a filled level
    return { label: `env:${name}`, kind: name.endsWith('_pitch') ? 'pitch' : 'env', pts };
  };
  const onset = (name: string): AudioLane => ({ label: `onset:${name}`, kind: 'onset', pts: (f.onsets[name] ?? []).filter(([t]) => t >= t0 && t <= t1) });
  const envKeys = Object.keys(f.envelopes).filter((k) => f.envelopes[k]), onsetKeys = Object.keys(f.onsets).filter((k) => f.onsets[k]);
  if (sel === 'stems') return [...onsetKeys.map(onset), ...envKeys.filter((k) => !['rms', 'low', 'mid', 'high'].includes(k)).map(env)];
  if (sel.startsWith('env:')) { const m = nameMatcher(sel.slice(4)); return envKeys.filter(m).map(env); }
  if (sel.startsWith('onset:')) { const m = nameMatcher(sel.slice(6)); return onsetKeys.filter(m).map(onset); }
  return null;
}

/** What each audio lane does in a range, for the list of `pve motion <range>`: an envelope's mean and peak, an onset count. */
export function audioSummary(lane: AudioLane): string {
  if (lane.kind === 'onset') return `${lane.pts.length} onsets${lane.pts.length ? `, strongest ${+Math.max(...lane.pts.map(([, s]) => s)).toFixed(2)}` : ''}`;
  const v = lane.pts.map(([, x]) => x);
  if (lane.kind === 'pitch') { const on = v.filter((x) => x > 0); return on.length ? `voiced ${Math.round((100 * on.length) / v.length)} %, ${Math.min(...on).toFixed(2)} .. ${Math.max(...on).toFixed(2)}` : 'no notes'; }
  return v.length ? `mean ${(v.reduce((a, b) => a + b, 0) / v.length).toFixed(2)}, peak ${Math.max(...v).toFixed(2)}` : 'empty';
}

/** What the graph draws: the times, one panel per channel, and the song around them. */
export interface GraphSpec {
  title: string;
  t: number[];
  /** a panel is a motion channel (v, vel, jump, brk at the times t) or an audio lane (`audio`, at its own times) */
  panels: { label: string; unit: string; v: (number | null)[]; vel: (number | null)[]; jump: boolean[]; brk: boolean[]; audio?: Omit<AudioLane, 'label'> }[];
  events: { t: number; label: string }[];
  clips: { id: string; start: number; end: number }[];
  /** bar lines: the time and the bar number (1 = the first downbeat) */
  bars: { t: number; n: number }[];
  beats: number[];
}

/** Draws the motion graph on the page (a 2D canvas, so the labels have real fonts) and writes the PNG to `out`. */
export async function drawGraph(page: Page, spec: GraphSpec, out: string): Promise<void> {
  const dataUrl: string = await page.evaluate((s) => {
    const W = 1600, L = 150, R = 90, top = 64, ph = s.panels.length > 6 ? 110 : 150, gap = 16, bottom = 52;
    const H = top + s.panels.length * (ph + gap) + bottom;
    const cv = document.createElement('canvas');
    cv.width = W; cv.height = H;
    const c = cv.getContext('2d')!;
    c.fillStyle = '#1b1b1b'; c.fillRect(0, 0, W, H);
    const t0 = s.t[0]!, t1 = s.t[s.t.length - 1]!;
    const X = (t: number) => L + ((t - t0) / Math.max(1e-9, t1 - t0)) * (W - L - R);
    const fmt = (v: number) => (v !== 0 && (Math.abs(v) >= 1e4 || Math.abs(v) < 1e-3) ? v.toExponential(1) : String(+v.toPrecision(4)));
    const fmtT = (t: number) => { const ms = Math.round(t * 1000); return `${Math.floor(ms / 60000)}:${String(Math.floor(ms / 1000) % 60).padStart(2, '0')}.${String(ms % 1000).padStart(3, '0')}`; };
    const ticks = (lo: number, hi: number, n: number) => {
      const span = hi - lo, raw = span / n, p = Math.pow(10, Math.floor(Math.log10(raw)));
      const step = [1, 2, 5, 10].map((k) => k * p).find((x) => span / x <= n) ?? 10 * p;
      const out: number[] = [];
      for (let v = Math.ceil(lo / step) * step; v <= hi + step * 1e-6; v += step) out.push(Math.abs(v) < step * 1e-9 ? 0 : v);
      return out;
    };
    const plotTop = top, plotBottom = H - bottom;
    // header: title and legend
    c.font = 'bold 15px sans-serif'; c.fillStyle = '#eee'; c.fillText(s.title, 12, 22);
    c.font = '12px sans-serif';
    const legend: [string, string][] = [['#5ec8ff', 'value (left axis)'], ['#f0a640', 'd/dt per second (right axis)'], ['#ff4d4d', 'jump'], ['#c77dff', 'camera switch']];
    let lx = W - R;
    for (const [col, txt] of legend.reverse()) { lx -= c.measureText(txt).width + 34; c.fillStyle = col; c.fillRect(lx, 14, 18, 3); c.fillStyle = '#bbb'; c.fillText(txt, lx + 22, 20); }
    // clips: alternate shades behind every panel, names in the top band
    s.clips.forEach((cl, i) => {
      const a = Math.max(L, X(Math.max(cl.start, t0))), b = Math.min(W - R, X(Math.min(cl.end, t1)));
      if (b <= a) return;
      if (i % 2) { c.fillStyle = 'rgba(255,255,255,0.035)'; c.fillRect(a, plotTop - 22, b - a, plotBottom - plotTop + 22); }
      c.strokeStyle = '#666'; c.setLineDash([]); c.beginPath(); c.moveTo(Math.round(a) + 0.5, plotTop - 22); c.lineTo(Math.round(a) + 0.5, plotBottom); c.stroke();
      c.save(); c.beginPath(); c.rect(a, plotTop - 22, b - a, 18); c.clip();
      c.fillStyle = '#ddd'; c.font = '12px monospace'; c.fillText(cl.id, a + 4, plotTop - 9); c.restore();
    });
    // beats and bars across all panels
    const pxPerBeat = s.beats.length > 1 ? (W - L - R) / s.beats.length : 0;
    if (pxPerBeat > 6) for (const b of s.beats) { c.strokeStyle = 'rgba(255,255,255,0.06)'; c.beginPath(); c.moveTo(Math.round(X(b)) + 0.5, plotTop); c.lineTo(Math.round(X(b)) + 0.5, plotBottom); c.stroke(); }
    for (const b of s.bars) { c.strokeStyle = 'rgba(255,255,255,0.16)'; c.beginPath(); c.moveTo(Math.round(X(b.t)) + 0.5, plotTop); c.lineTo(Math.round(X(b.t)) + 0.5, plotBottom); c.stroke(); }
    // panels
    s.panels.forEach((p, k) => {
      const y0 = top + k * (ph + gap), y1 = y0 + ph;
      c.strokeStyle = '#555'; c.setLineDash([]); c.strokeRect(L + 0.5, y0 + 0.5, W - L - R, ph);
      const vs = p.v.filter((x): x is number => x !== null);
      c.fillStyle = '#eee'; c.font = 'bold 13px sans-serif'; c.fillText(p.label, 8, y0 + 16);
      c.fillStyle = '#999'; c.font = '11px sans-serif'; c.fillText(p.unit || '(no unit)', 8, y0 + 31);
      if (p.audio) {
        // an audio lane: 0..1 on the left axis; an envelope as a filled curve, onsets as stems as tall as their strength
        const YA = (v: number) => y1 - 4 - v * (ph - 8);
        c.font = '11px monospace'; c.textAlign = 'right';
        for (const v of [0, 0.5, 1]) { c.fillStyle = '#5ec8ff'; c.fillText(String(v), L - 6, YA(v) + 4); c.strokeStyle = 'rgba(94,200,255,0.12)'; c.beginPath(); c.moveTo(L, Math.round(YA(v)) + 0.5); c.lineTo(W - R, Math.round(YA(v)) + 0.5); c.stroke(); }
        c.textAlign = 'left';
        c.save(); c.beginPath(); c.rect(L, y0, W - L - R, ph); c.clip();
        const pts = p.audio.pts;
        if (p.audio.kind === 'env' && pts.length) {
          c.fillStyle = 'rgba(94,200,255,0.28)'; c.beginPath(); c.moveTo(X(pts[0]![0]), YA(0));
          for (const [t, v] of pts) c.lineTo(X(t), YA(v));
          c.lineTo(X(pts[pts.length - 1]![0]), YA(0)); c.closePath(); c.fill();
          c.strokeStyle = '#5ec8ff'; c.lineWidth = 1.5; c.beginPath(); pts.forEach(([t, v], i) => (i ? c.lineTo(X(t), YA(v)) : c.moveTo(X(t), YA(v)))); c.stroke(); c.lineWidth = 1;
        } else if (p.audio.kind === 'pitch') {
          c.fillStyle = '#7dffb0'; for (const [t, v] of pts) if (v > 0) c.fillRect(X(t) - 1.5, YA(v) - 1.5, 3, 3);
        } else {
          for (const [t, v] of pts) { c.strokeStyle = '#f0a640'; c.lineWidth = 2; c.beginPath(); c.moveTo(X(t), YA(0)); c.lineTo(X(t), YA(v)); c.stroke(); c.fillStyle = '#f0a640'; c.fillRect(X(t) - 2, YA(v) - 2, 4, 4); }
          c.lineWidth = 1;
        }
        if (!pts.length) { c.fillStyle = '#999'; c.fillText(p.audio.kind === 'onset' ? 'no onsets here' : 'no envelope here', L + 8, y0 + 20); }
        c.restore();
        return;
      }
      if (!vs.length) { c.fillStyle = '#f55'; c.fillText('not present', L + 8, y0 + 20); return; }
      let lo = Math.min(...vs), hi = Math.max(...vs);
      if (hi - lo < 1e-9 * Math.max(1, Math.abs(hi))) { const d = Math.max(1e-3, Math.abs(hi) * 0.05); lo -= d; hi += d; }
      const padv = (hi - lo) * 0.08; lo -= padv; hi += padv;
      const Y = (v: number) => y1 - ((v - lo) / (hi - lo)) * ph;
      const ve = p.vel.filter((x): x is number => x !== null).map(Math.abs);
      const vmax = Math.max(1e-9, ...ve) * 1.08;
      const YV = (v: number) => y0 + ph / 2 - (v / vmax) * (ph / 2);
      c.font = '11px monospace';
      for (const v of ticks(lo, hi, 4)) {
        c.strokeStyle = 'rgba(94,200,255,0.12)'; c.beginPath(); c.moveTo(L, Math.round(Y(v)) + 0.5); c.lineTo(W - R, Math.round(Y(v)) + 0.5); c.stroke();
        c.fillStyle = '#5ec8ff'; c.textAlign = 'right'; c.fillText(fmt(v), L - 6, Y(v) + 4);
      }
      for (const v of ticks(-vmax, vmax, 4)) { c.fillStyle = '#f0a640'; c.textAlign = 'left'; c.fillText(fmt(v), W - R + 6, YV(v) + 4); }
      c.textAlign = 'left';
      // absent samples
      p.v.forEach((x, i) => {
        if (x !== null) return;
        const a = X(i > 0 ? (s.t[i - 1]! + s.t[i]!) / 2 : s.t[i]!), b = X(i + 1 < s.t.length ? (s.t[i]! + s.t[i + 1]!) / 2 : s.t[i]!);
        c.fillStyle = 'rgba(255,80,80,0.10)'; c.fillRect(a, y0 + 1, Math.max(1, b - a), ph - 1);
      });
      c.save(); c.beginPath(); c.rect(L, y0, W - L - R, ph); c.clip();
      // velocity: zero line, then the curve
      c.strokeStyle = 'rgba(240,166,64,0.35)'; c.setLineDash([4, 4]); c.beginPath(); c.moveTo(L, YV(0)); c.lineTo(W - R, YV(0)); c.stroke(); c.setLineDash([]);
      const line = (vals: (number | null)[], f: (v: number) => number, col: string, w: number) => {
        c.strokeStyle = col; c.lineWidth = w; c.beginPath();
        let pen = false;
        vals.forEach((v, i) => { if (v === null) { pen = false; return; } if (pen && !p.brk[i]) c.lineTo(X(s.t[i]!), f(v)); else c.moveTo(X(s.t[i]!), f(v)); pen = true; });
        c.stroke(); c.lineWidth = 1;
      };
      line(p.vel, YV, '#f0a640', 1.25);
      line(p.v, Y, '#5ec8ff', 2);
      if (s.t.length <= 160) { c.fillStyle = '#5ec8ff'; p.v.forEach((v, i) => { if (v !== null) c.fillRect(X(s.t[i]!) - 1.5, Y(v) - 1.5, 3, 3); }); }
      p.jump.forEach((j, i) => {
        if (!j || p.v[i] === null) return;
        c.strokeStyle = '#ff4d4d'; c.lineWidth = 2; c.beginPath(); c.arc(X(s.t[i]!), Y(p.v[i]!), 5, 0, Math.PI * 2); c.stroke(); c.lineWidth = 1;
      });
      c.restore();
    });
    // camera switches and other events across all panels
    for (const e of s.events) {
      const x = Math.round(X(e.t)) + 0.5;
      c.strokeStyle = '#c77dff'; c.setLineDash([6, 4]); c.beginPath(); c.moveTo(x, plotTop - 22); c.lineTo(x, plotBottom); c.stroke(); c.setLineDash([]);
      c.fillStyle = '#c77dff'; c.font = '11px monospace'; c.fillText(e.label, x + 3, plotBottom + 46);
    }
    // time axis and bar numbers
    c.font = '11px monospace'; c.fillStyle = '#ccc'; c.textAlign = 'center';
    const span = t1 - t0;
    if (span > 0) for (const t of ticks(t0, t1, 8)) { c.fillRect(Math.round(X(t)), plotBottom, 1, 5); c.fillText(fmtT(t), X(t), plotBottom + 17); }
    let lastX = -1e9;
    c.fillStyle = '#999';
    for (const b of s.bars) { const x = X(b.t); if (x - lastX < 34) continue; c.fillText(`bar ${b.n}`, x, plotBottom + 32); lastX = x; }
    c.textAlign = 'left';
    return cv.toDataURL('image/png');
  }, spec);
  mkdirSync(path.dirname(out), { recursive: true });
  await Bun.write(out, Buffer.from(dataUrl.split(',')[1]!, 'base64'));
}
