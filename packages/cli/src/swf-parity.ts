// pve swf parity: compares the pve players with Adobe Flash Player, tick by tick. The frames of Flash Player come from
// `pve swf oracle` (out/swf-oracle/<movie>/); the pve frames come from the movie page renderers at stage size, in a
// pve page that runs swfkit/parity. Writes the differences as JSON lines and a sheet of the worst ticks.
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ORACLE_FILE, oracleDir, playRange, type SwfDoc, type SwfOracle } from 'swfkit/format';
import { withPage } from './browser';
import { CliError } from './out';
import { servedId, type Project } from './project';
import { SWF_DIR } from './swf';
import type * as Parity from 'swfkit/parity';

/** Ticks per page call (a call reports progress). */
const CHUNK = 200;
/** The page module, by its dev-server URL: it runs in the browser, so the CLI cannot import it statically. swfkit is a
 *  linked package outside the repository; Vite serves it under /@fs/ (its folder is in the fs.allow of the app). */
const MODULE = `/@fs/${encodeURI(realpathSync(fileURLToPath(import.meta.resolve('swfkit/parity'))).replaceAll('\\', '/'))}`;
type Mod = typeof Parity;

export interface ParityResult {
  movie: string;
  renderer: 'gpu' | '2d';
  ticks: number;
  missing: number;
  /** Ticks whose wrong pixels are more than `share` of the compared pixels. */
  wrong: number[];
  mean: number;
  worst: Parity.TickDiff[];
  /** The boxes [x, y, w, h] (stage px) that the comparison left out. */
  masks: Parity.Mask[];
  sheet: string;
  json: string;
  /** The rows of the ticks (also in `json`). */
  rows: Parity.TickDiff[];
}

/** The masks of a movie in `video/swf/<movie>.parity.json` (`{ "masks": [[x, y, w, h], ...] }`, stage px): parts that pve does not draw as Flash Player does on purpose. */
export function parityMasks(p: Project, movie: string): Parity.Mask[] {
  const file = path.join(p.dir, 'video/swf', `${movie}.parity.json`);
  if (!existsSync(file)) return [];
  const j = JSON.parse(readFileSync(file, 'utf8')) as { masks?: unknown };
  const ok = Array.isArray(j.masks) && j.masks.every((m) => Array.isArray(m) && m.length === 4 && m.every((v) => typeof v === 'number' && Number.isFinite(v)));
  if (!ok) throw new CliError({ rule: 'swf', file: path.relative(p.dir, file), message: 'masks must be a list of [x, y, w, h] in stage px' });
  return j.masks as Parity.Mask[];
}

/** The change of a parity run against an earlier record of the same movie and renderer, over the ticks that both have. */
export interface ParityDelta {
  against: string;
  ticks: number;
  /** Ticks whose mean or share of wrong pixels changed. */
  changed: number;
  /** Ticks that got worse (mean or wrong share up), and that got better. */
  worse: number[];
  better: number[];
  /** Ticks over the share now and not before, and the reverse. */
  newWrong: number[];
  fixed: number[];
  /** Mean of the tick means, now minus before. */
  meanDelta: number;
}

/** The rows of a parity record (a .jsonl of an earlier run). Read it before a run that can write the same file. */
export function readParity(file: string): Parity.TickDiff[] {
  if (!existsSync(file)) throw new CliError({ rule: 'swf', message: `--against: no file ${file}` });
  return readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as Parity.TickDiff);
}

/** Compares the rows of a run with the rows `before` of the record `file`. */
export function parityDelta(rows: Parity.TickDiff[], before: Parity.TickDiff[], file: string, share: number): ParityDelta {
  const old = new Map(before.filter((r) => !r.missing).map((r) => [r.tick, r]));
  const both = rows.filter((r) => !r.missing && old.has(r.tick));
  const d: ParityDelta = { against: file, ticks: both.length, changed: 0, worse: [], better: [], newWrong: [], fixed: [], meanDelta: 0 };
  let sumNew = 0, sumOld = 0;
  for (const r of both) {
    const b = old.get(r.tick)!;
    sumNew += r.mean;
    sumOld += b.mean;
    if (r.mean !== b.mean || r.bad !== b.bad) d.changed++;
    if (r.mean > b.mean + 1e-9 || r.bad > b.bad + 1e-12) d.worse.push(r.tick);
    else if (r.mean < b.mean - 1e-9 || r.bad < b.bad - 1e-12) d.better.push(r.tick);
    if (r.bad > share && b.bad <= share) d.newWrong.push(r.tick);
    if (r.bad <= share && b.bad > share) d.fixed.push(r.tick);
  }
  d.meanDelta = both.length ? (sumNew - sumOld) / both.length : 0;
  return d;
}

/**
 * Compares the ticks `from`..`to` (every `step`; default: all ticks of the oracle), or the ticks `ticks`, of movie
 * `movie` of project `p`. A tick is wrong when more than `share` of its pixels differ by more than the edge tolerance.
 * The sheet shows the `worst` ticks with the most wrong pixels, one per run of wrong ticks (with `ticks`: those ticks),
 * whole or the part `crop` (stage px) `zoom` times bigger. The comparison leaves out the pixels in the boxes `masks`
 * (stage px), and the sheet marks them.
 */
export async function swfParity(p: Project, movie: string, o: {
  renderer: 'gpu' | '2d'; from?: number; to?: number; step: number; share: number; worst: number; ticks?: number[];
  crop?: [number, number, number, number]; zoom?: number; masks: Parity.Mask[];
}): Promise<ParityResult> {
  const oracleFile = path.join(p.dir, oracleDir(movie), ORACLE_FILE);
  if (!existsSync(oracleFile)) throw new CliError({ rule: 'swf', message: `no Flash Player frames of ${movie}: run pve swf oracle first` });
  if (!existsSync(path.join(p.dir, SWF_DIR, movie, 'movie.json'))) throw new CliError({ rule: 'swf', message: `no movie folder ${SWF_DIR}/${movie}` });
  const rec = JSON.parse(readFileSync(oracleFile, 'utf8')) as SwfOracle;
  // an AS3 movie: Flash recorded the root frame of each tick; compare with the pve tick of that root frame
  const doc = JSON.parse(readFileSync(path.join(p.dir, SWF_DIR, movie, 'movie.json'), 'utf8')) as SwfDoc;
  const start = playRange(doc).from;
  const align: Record<number, number> = {};
  for (const f of rec.frames) if (f.frame > 0 && f.frame - 1 - start !== f.tick) align[f.tick] = f.frame - 1 - start;
  const from = Math.max(o.from ?? rec.from, rec.from), to = Math.min(o.to ?? rec.to, rec.to);
  const ticks = o.ticks ?? Array.from({ length: Math.floor((to - from) / o.step) + 1 }, (_, i) => from + i * o.step);
  const base = `/projects/${p.id}`;
  const out = path.join(p.dir, 'out/swf-parity');
  mkdirSync(out, { recursive: true });
  return withPage(servedId(p), { only: 'none' }, async (page) => {
    await page.evaluate(async ([url, m, or, r, a, k]) => {
      await ((await import(/* @vite-ignore */ url)) as Mod).open(m, or, r, a, k);
    }, [MODULE, `${base}/${SWF_DIR}/${movie}/`, `${base}/${oracleDir(movie)}/`, o.renderer, align, o.masks] as const);
    const rows: Parity.TickDiff[] = [];
    for (let i = 0; i < ticks.length; i += CHUNK) {
      const part = ticks.slice(i, i + CHUNK);
      rows.push(...await page.evaluate(async ([url, t]) => ((await import(/* @vite-ignore */ url)) as Mod).compare(t), [MODULE, part] as const));
      if (ticks.length > CHUNK) console.error(`parity ${movie}: ${Math.min(i + CHUNK, ticks.length)} / ${ticks.length}`);
    }
    const seen = rows.filter((r) => !r.missing);
    const wrongRows = seen.filter((r) => r.bad > o.share);
    // the worst tick of each run of wrong ticks, then the worst runs first
    const runs: Parity.TickDiff[] = [];
    let prev = -Infinity;
    for (const r of wrongRows) {
      const last = runs[runs.length - 1];
      if (last && r.tick - prev <= o.step * 3) { if (r.bad > last.bad) runs[runs.length - 1] = r; } else runs.push(r);
      prev = r.tick;
    }
    const worst = [...runs].sort((a, b) => b.bad - a.bad).slice(0, o.worst).sort((a, b) => a.tick - b.tick);
    const shown = o.ticks ? o.ticks.slice(0, o.worst) : worst.map((w) => w.tick);
    const sheetFile = path.join(out, `${movie}-${o.renderer}.png`);
    if (shown.length) {
      const png = await page.evaluate(async ([url, t, c, z]) => ((await import(/* @vite-ignore */ url)) as Mod).sheet(t, c, z), [MODULE, shown, o.crop, o.zoom ?? 1] as const);
      writeFileSync(sheetFile, Buffer.from(png.slice(png.indexOf(',') + 1), 'base64'));
    }
    // with explicit ticks, the pve frames too (<movie>-<renderer>-<tick>.png), to read their pixels
    for (const t of o.ticks ?? []) {
      const png = await page.evaluate(async ([url, k]) => ((await import(/* @vite-ignore */ url)) as Mod).frame(k), [MODULE, t] as const);
      writeFileSync(path.join(out, `${movie}-${o.renderer}-${t}.png`), Buffer.from(png.slice(png.indexOf(',') + 1), 'base64'));
    }
    // a run of chosen ticks writes its own file: it never replaces the record of a whole run (a baseline, a sweep)
    const jsonFile = path.join(out, `${movie}-${o.renderer}${o.ticks ? '.ticks' : ''}.jsonl`);
    writeFileSync(jsonFile, rows.map((r) => JSON.stringify(r)).join('\n') + '\n');
    await page.evaluate(async (url) => ((await import(/* @vite-ignore */ url)) as Mod).close(), MODULE);
    return {
      movie, renderer: o.renderer, ticks: seen.length, missing: rows.length - seen.length, wrong: wrongRows.map((r) => r.tick),
      mean: seen.reduce((n, r) => n + r.mean, 0) / Math.max(1, seen.length), worst, masks: o.masks, sheet: shown.length ? sheetFile : '', json: jsonFile, rows,
    };
  });
}
