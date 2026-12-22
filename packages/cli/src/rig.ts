// pve rig: work with the rig of a 2D figure through its board (`rigBoard` of @pve/engine/rig, a project module,
// default video/scenes/rig.ts). Subcommands: list, show, sweep, matrix, film, check, cost, diff, regress. See
// `pve help rig`.
import { existsSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import type { Page } from 'playwright-core';
import type { RigApi, RigCaptured, RigIssue, RigProbe, RigRegress, RigSpec, RigTile, RigValue } from '@pve/engine/rig';
import { addBoard, BOARD_T0 } from './board';
import { deadline, FRAME_MS, READY_MS, type PveWindow } from './browser';
import { fmtTime, table, UsageError } from './out';
import { decodePng, diffImages, encodePng, type Image } from './png';
import { sheet, type SheetTile, type StillOptions } from './render';

type RigWindow = PveWindow & { __pveRig?: RigApi; __pveRigCapture?: RigCaptured[] };

/** `idle`, `act:walk@0.4`: a pose name and its time (default 0). */
export function parseSpec(s: string, set: [string, RigValue][]): RigSpec {
  const [pose, t] = s.split('@');
  if (!pose) throw new UsageError(`'${s}': a pose is name or name@seconds`);
  const time = t === undefined ? 0 : Number(t);
  if (!Number.isFinite(time)) throw new UsageError(`'${s}': the time after @ is seconds`);
  return { pose, t: time, set };
}

/** A value of a setting: a number, else a named choice. */
const value = (v: string): RigValue => (v.trim() !== '' && Number.isFinite(Number(v)) ? Number(v) : v.trim());

/** `armR=1.2,hip.y=40,eyes=wide`: settings. */
export function parseSet(s: string | undefined): [string, RigValue][] {
  if (!s) return [];
  return s.split(',').filter(Boolean).map((kv) => {
    const [k, v] = kv.split('=');
    if (!k || !v) throw new UsageError(`--set takes key=value pairs separated by commas (got '${kv}')`);
    return [k.trim(), value(v)] as [string, RigValue];
  });
}

/** `armR=0..2:6` (from..to in count steps, default 6) or `eyes=open|wide|happy` (each value): a sweep of one setting. */
export function parseSweep(s: string): { key: string; values: RigValue[] } {
  const list = /^([\w.]+)=([^=]+\|[^=]+)$/.exec(s);
  if (list) return { key: list[1]!, values: list[2]!.split('|').filter(Boolean).map(value) };
  const m = /^([\w.]+)=(-?[\d.]+)\.\.(-?[\d.]+)(?::(\d+))?$/.exec(s);
  if (!m) throw new UsageError(`a sweep is key=from..to[:count] or key=a|b|c (got '${s}')`);
  const n = m[4] ? Number(m[4]) : 6, from = Number(m[2]), to = Number(m[3]);
  if (n < 2) throw new UsageError('a sweep needs at least 2 steps');
  return { key: m[1]!, values: Array.from({ length: n }, (_, i) => +(from + ((to - from) * i) / (n - 1)).toFixed(4)) };
}

const label = (s: RigSpec) => `${s.pose}@${s.t}${s.set?.length ? '  ' + s.set.map(([k, v]) => `${k}=${v}`).join(' ') : ''}`;

/** Load the board with `tiles` and return the page's rig API calls. */
async function board(page: Page, src: string, id: string, tiles: RigTile[]) {
  await addBoard(page, src, id, BOARD_T0, Math.max(1, tiles.length), { tiles });
  const ok = await page.evaluate(() => !!(window as unknown as RigWindow).__pveRig);
  if (!ok) throw new UsageError(`${src}: its default export is not a rigBoard() of @pve/engine/rig`);
}

/** The part of the frame a tile shows: the figure stands in the middle. */
const FIGURE_CROP: [number, number, number, number] = [600, 40, 720, 1040];
/** A focus tile fills the 1080 px square in the middle. */
const FOCUS_CROP: [number, number, number, number] = [420, 0, 1080, 1080];
/** A film tile is wider: the figure moves on the picture. */
const FILM_CROP: [number, number, number, number] = [360, 40, 1200, 1040];

export async function rigTiles(page: Page, src: string, id: string, tiles: RigTile[], labels: string[], cols: number, out: string, o: Omit<StillOptions, 'scale'>) {
  await board(page, src, id, tiles);
  const st: SheetTile[] = tiles.map((_, i) => ({ t: BOARD_T0 + i + 0.5, label: labels[i]! }));
  await sheet(page, st, cols, out, o, tiles.some((x) => x.focus?.length) ? FOCUS_CROP : FIGURE_CROP);
}

export async function rigList(page: Page, src: string, id: string) {
  await board(page, src, id, []);
  return page.evaluate(() => (window as unknown as RigWindow).__pveRig!.list());
}

export async function rigNumbers(page: Page, src: string, id: string, specs: RigSpec[]): Promise<RigProbe[]> {
  await board(page, src, id, []);
  return page.evaluate((ss) => ss.map((s) => (window as unknown as RigWindow).__pveRig!.numbers(s)), specs);
}

export async function rigCheck(page: Page, src: string, id: string, spec: RigSpec, to: number, step: number): Promise<RigIssue[]> {
  await board(page, src, id, []);
  return deadline(page.evaluate(({ s, to, step }) => (window as unknown as RigWindow).__pveRig!.check({ ...s, to, step }), { s: spec, to, step }), READY_MS, 'the rig check');
}

/** Render the frames at `times` with the capture on: the figures the scenes draw collect in the page. */
async function record(page: Page, times: number[], o: Omit<StillOptions, 'scale'>) {
  await page.evaluate(() => { (window as unknown as RigWindow).__pveRigCapture = []; });
  for (const t of times) {
    await deadline(page.evaluate(async ({ t, samples, shutter, fps }) => {
      const w = window as unknown as RigWindow, list = w.__pveRigCapture!, from = list.length;
      await w.__pve!.still(t, samples, shutter, fps);
      for (let i = from; i < list.length; i++) { list[i]!.frame = t; list[i]!.n = i - from; }
    }, { t, samples: o.samples, shutter: o.shutter, fps: o.fps }), FRAME_MS, `the frame at ${t} s`);
  }
}

const forget = (page: Page) => page.evaluate(() => { delete (window as unknown as RigWindow).__pveRigCapture; });

/** Render the frames at `times` with the capture on, then check every figure the scenes drew. */
export async function rigCaptured(page: Page, src: string, id: string, times: number[], o: Omit<StillOptions, 'scale'>) {
  await record(page, times, o);
  await board(page, src, id, []);
  const r = await page.evaluate(() => (window as unknown as RigWindow).__pveRig!.captured());
  await forget(page);
  return r;
}

/**
 * Render the frames at `times` with the capture on, then draw one figure of them on the board: a tile per frame, at
 * the place and size it has on the picture (relative to its first frame), the `onion` frames before it as bones, and
 * its faults ringed. Writes the sheet to `out`.
 */
export async function rigFilm(page: Page, src: string, id: string, times: number[], o: Omit<StillOptions, 'scale'>, f: { figure?: string; onion: number; bones: boolean; cols: number; out: string }) {
  await record(page, times, o);
  await board(page, src, id, times.map((_, i): RigTile => ({ pose: '', t: 0, film: i, overlay: f.bones })));
  const r = await page.evaluate((a) => (window as unknown as RigWindow).__pveRig!.film(a), { frames: times, figure: f.figure, onion: f.onion });
  await forget(page);
  await sheet(page, times.map((_, i) => ({ t: BOARD_T0 + i + 0.5, label: r.labels[i]! })), f.cols, f.out, o, FILM_CROP);
  return r;
}

export async function rigCost(page: Page, src: string, id: string, spec: RigSpec, scale: number, n: number, renderer?: string) {
  await board(page, src, id, []);
  return deadline(page.evaluate(({ s, scale, n, renderer }) => (window as unknown as RigWindow).__pveRig!.cost({ ...s, scale, n, ...(renderer ? { renderer } : {}) }), { s: spec, scale, n, renderer }), FRAME_MS * 4, 'the rig cost');
}

/** The faults of each pose at its own time (`RigApi.cells`): the board must be loaded. */
export function rigCells(page: Page, specs: RigSpec[]): Promise<RigIssue[][]> {
  return deadline(page.evaluate((ss) => (window as unknown as RigWindow).__pveRig!.cells(ss), specs), READY_MS, 'the rig cells');
}

/**
 * The matrix sheet: tile per pose x renderer (rows) and turn (columns), each with its faults ringed. Writes the sheet
 * to `out` and returns the faults of each tile.
 */
export async function rigMatrix(page: Page, src: string, id: string, tiles: RigTile[], cols: number, out: string, o: Omit<StillOptions, 'scale'>) {
  await board(page, src, id, tiles);
  const faults = await rigCells(page, tiles);
  const labels = tiles.map((tl, i) => `${label(tl)}${tl.renderer ? `  [${tl.renderer}]` : ''}  ${faults[i]!.length ? `${faults[i]!.length} fault(s)` : 'ok'}`);
  await sheet(page, tiles.map((_, i) => ({ t: BOARD_T0 + i + 0.5, label: labels[i]! })), cols, out, o, FIGURE_CROP);
  return faults;
}

/** A regression frame as it renders: the board tile in the figure crop (`FIGURE_CROP`), from the engine's final target. */
async function grabTile(page: Page, i: number): Promise<Image> {
  const b64 = await deadline(page.evaluate(async (t) => {
    const p = (window as unknown as PveWindow).__pve!;
    await p.still(t, 1, 0.5);
    const px = await p.engine.readPixelsAsync();
    let s = '';
    for (let k = 0; k < px.length; k += 0x8000) s += String.fromCharCode(...px.subarray(k, k + 0x8000));
    return btoa(s);
  }, BOARD_T0 + i + 0.5), FRAME_MS, `the regression frame ${i}`);
  // RGBA, bottom-up rows of the whole frame: crop and flip
  const all = Buffer.from(b64, 'base64'), W = 1920, H = all.length / (W * 4), [x0, y0, w, h] = FIGURE_CROP;
  const data = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++) {
    const src = (H - 1 - (y0 + y)) * W * 4 + x0 * 4;
    data.set(all.subarray(src, src + w * 4), y * w * 4);
  }
  return { width: w, height: h, data };
}

/**
 * Render the regression frames `regress` of the figure (`RigFigure.regress`, from `rigList`) and compare each with
 * `<dir>/<name>.png` (pass: max diff 0; a frame 1 level off in at most 2 pixels renders once more, as `pve golden`),
 * or write them (`approve`).
 */
export async function rigRegress(page: Page, src: string, id: string, regress: RigRegress[], dir: string, approve: boolean) {
  const tiles = regress.map((r): RigTile => ({
    pose: r.pose, t: r.t, set: [...(r.set ?? []), ...(r.yaw !== undefined ? [['yaw', r.yaw] as [string, RigValue]] : [])],
    ...(r.renderer ? { renderer: r.renderer } : {}), ...(r.debug ? { debug: r.debug } : {}),
  }));
  await board(page, src, id, tiles);
  if (approve) mkdirSync(dir, { recursive: true });
  const rows: { name: string; status: string; maxDiff: number; pixels: number }[] = [];
  for (const [i, r] of regress.entries()) {
    const img = await grabTile(page, i), file = path.join(dir, `${r.name}.png`);
    if (approve) {
      await Bun.write(file, encodePng(img));
      rows.push({ name: r.name, status: 'approved', maxDiff: 0, pixels: 0 });
    } else if (!existsSync(file)) rows.push({ name: r.name, status: 'MISSING', maxDiff: -1, pixels: -1 });
    else {
      const want = decodePng(await Bun.file(file).bytes());
      let d = diffImages(img, want);
      if (d.maxDiff === 1 && d.pixels <= 2) d = diffImages(await grabTile(page, i), want);
      rows.push({ name: r.name, status: d.maxDiff ? 'FAIL' : 'ok', maxDiff: d.maxDiff, pixels: d.pixels });
    }
  }
  return rows;
}

// ---------------------------------------------------------------- printing

const f1 = (v: number) => v.toFixed(1);

/** Faults of one kind at one place in a row (gaps under 0.1 s) as one run: its time span, count and worst value. */
function runs(issues: (RigIssue & { clip?: string; n?: number })[]) {
  const out: { first: RigIssue & { clip?: string; n?: number }; t1: number; count: number; worst: RigIssue }[] = [];
  const open = new Map<string, (typeof out)[number]>();
  for (const i of issues) {
    const key = `${i.clip ?? ''}#${i.n ?? ''}|${i.kind}|${i.where.split(' ')[0]}`;
    const r = open.get(key);
    if (r && i.t - r.t1 < 0.1) {
      r.t1 = i.t;
      r.count++;
      if (i.value > r.worst.value) r.worst = i;
      continue;
    }
    const nr = { first: i, t1: i.t, count: 1, worst: i };
    out.push(nr);
    open.set(key, nr);
  }
  return out;
}

/** The jumps of one figure at one time as one fault: the joints that moved most, worst first. */
function fold(issues: (RigIssue & { clip?: string; n?: number })[]) {
  const out: (RigIssue & { clip?: string; n?: number })[] = [];
  const at = new Map<string, (RigIssue & { clip?: string; n?: number })[]>();
  for (const i of issues) {
    if (i.kind !== 'jump') { out.push(i); continue; }
    const k = `${i.clip ?? ''}#${i.n ?? ''}@${i.t}`;
    if (!at.has(k)) at.set(k, []);
    at.get(k)!.push(i);
  }
  for (const g of at.values()) {
    g.sort((a, b) => b.value - a.value);
    const rest = g.length - 3;
    out.push({ ...g[0]!, where: g.slice(0, 3).map((i) => `${i.where} ${i.value.toFixed(0)}`).join(', ') + (rest > 0 ? ` +${rest}` : '') });
  }
  return out.sort((a, b) => a.t - b.t);
}

export function formatIssues(all: (RigIssue & { clip?: string; n?: number })[]): string {
  if (!all.length) return 'ok  no faults';
  const issues = fold(all);
  const rs = runs(issues);
  const fig = issues[0]!.clip !== undefined;
  const rows = rs.map((r) => [
    r.count > 1 ? `${fmtTime(r.first.t)}..${fmtTime(r.t1)}` : fmtTime(r.first.t), String(r.count),
    ...(fig ? [`${r.first.clip}#${r.first.n}`] : []), r.first.kind, r.first.where, f1(r.worst.value), f1(r.worst.limit), r.worst.note,
  ]);
  const head = ['time', 'n', ...(fig ? ['figure'] : []), 'kind', 'where', 'worst', 'limit', 'note (worst)'];
  const counts = new Map<string, number>();
  for (const r of rs) counts.set(r.first.kind, (counts.get(r.first.kind) ?? 0) + 1);
  return `${table(rows, head)}\n${rs.length} fault run${rs.length === 1 ? '' : 's'} (${issues.length} samples): ${[...counts].map(([k, v]) => `${k} ${v}`).join(', ')}`;
}

export function formatDiff(a: RigSpec, b: RigSpec, pa: RigProbe, pb: RigProbe): string {
  const rows: string[][] = [];
  for (const [n, ja] of Object.entries(pa.joints)) {
    const jb = pb.joints[n];
    if (!jb) { rows.push([n, 'only in A', '', '', '']); continue; }
    const d = [jb[0] - ja[0], jb[1] - ja[1], jb[2] - ja[2]];
    const L = Math.hypot(d[0]!, d[1]!, d[2]!);
    if (L >= 0.05) rows.push([n, f1(d[0]!), f1(d[1]!), f1(d[2]!), f1(L)]);
  }
  for (const n of Object.keys(pb.joints)) if (!pa.joints[n]) rows.push([n, 'only in B', '', '', '']);
  rows.sort((r, s) => Number(s[4] || 0) - Number(r[4] || 0));
  const lay = Object.keys({ ...pa.layers, ...pb.layers }).filter((k) => pa.layers?.[k] !== pb.layers?.[k]).map((k) => `${k} ${pa.layers?.[k]} -> ${pb.layers?.[k]}`);
  return `A ${label(a)}\nB ${label(b)}\n${rows.length ? table(rows, ['joint', 'dx', 'dy', 'dz', 'moved']) : '  no joint moved'}${lay.length ? `\n  layers: ${lay.join('  ')}` : ''}`;
}

export function specLabel(s: RigSpec) {
  return label(s);
}
