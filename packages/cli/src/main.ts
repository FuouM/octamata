#!/usr/bin/env bun
// pve: the command line of the editor (DESIGN 8.2). Exit 0 = success, 1 = error, 2 = usage error.
// Every command except init works on one project: --project <id|path>, else PVE_PROJECT, else the folder
// (or the nearest folder above it) that has video/video.json.
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, watch, writeFileSync } from 'node:fs';
import path from 'node:path';
import { parseArgs, type ParseArgsOptionsConfig } from 'node:util';
import { runBench } from './bench';
import { angleOf, readServe, ROOT, serveMatches, useReviewAngle, withPage, type FigureCallInfo, type ServeState } from './browser';
import { chromeId } from './chrome';
import { addBoard, BOARD_T0, renderBoard } from './board';
import { checkProject } from './check';
import { importAup } from './aup';
import { importMovie, readSwfNames, swfCli, swfInit } from './swf';
import { swfAudio } from 'swfkit/node/audio';
import { load, swfInfo, VIDEO_CRF } from 'swfkit/node/import';
import { swfProbe } from './swf-probe';
import { swfShots } from './swf-shots';
import { swfEject } from './swf-eject';
import { swfOracle } from './swf-oracle';
import { parityDelta, parityMasks, readParity, swfParity } from './swf-parity';
import { fetchAssets, MANIFEST_FILE, packAssets, readManifest } from './assets';
import { initProject } from './init';
import { at } from './locate';
import { CliError, EXIT, fmtBarBeat, fmtCounts, fmtProblem, fmtTime, table, UsageError } from './out';
import { find, focusOutline, formatFind, formatOutline, outline } from './outline';
import { appendRecords, gitState, machine } from './records';
import { clipAt, expandTimes, findProject, openProject, openView, servedId, SONG_FILE, timeOf, transitionTimes, type Project, type ProjectRef } from './project';
import { listProjects, PROJECTS } from '@pve/core/projects';
import { renderName } from '@pve/core';
import { runPerf } from './perf';
import { formatLive, liveAngle, runLive } from './live';
import { encodeVideo, parseSamples, probeEncoder, readManifest as readRenderManifest, renderFrames, renderRecord, sheet, stills, type SegmentCodec, type SheetTile } from './render';
import { jobSettings } from './renderjob';
import { segmentSignatures } from '@pve/core/versions';
import { camStep, cropStrip, frameState, framesAt, judgeSyllable, jumps, JUMP_FLOOR, mainCamera, lyricTargets, marksAt, nameMatcher, union, type LyricCheck, type Rect } from './probe';
import { audioLanes, audioSummary, candidates, drawGraph, selectTracks, summarize, type FeatureData, type Track } from './motion';
import type { CamRecord } from '@pve/engine/marks';
import { newScene } from './scene';
import { doctor } from './doctor';
import { formatNotes, noteRows, readProjectNotes, resolveNote } from './notes';
import { formatGate, porcelain, runGate, type GateOptions, type GateResult, type GoldenMode } from './gate';
import { commitMessage, commitPatch, commitPaths } from './commit';
import { cues, languages, render, type Format } from './subs';
import { SUB_FORMATS } from 'lyricsync/formats';
import { probeVideo, replaceFirstFrame } from './first-frame';
import { framesSheet } from './frames';
import { CLEAN_KINDS, cleanItems, DEFAULT_KINDS, recycle } from './clean';
import { publish } from './publish';
import { changedDocs, lintDocs, writeDossier } from './docs';
import { KIT_FILE, kitIndex } from './kit';
import { engineIndex, INDEX_FILE, readIndex, REPO } from './engine-index';
import { findDupes, formatDupe, IGNORE_FILE, IGNORE_MARK, MIN_SCORE } from './dupes';
import { findJob, listJobs, logPath, MAX_WAIT_S, startJob, tailLog, waitJob, type WaitResult } from './jobs';
import { CHAT_DIR, clearRoom, formatMessage, openRoom, readMessages, roomStatus, sendMessage, takeUnread, waitUnread, type ChatMsg } from './chat';
import { decodePng, diffImages, diffPicture, encodePng, type Image, type ImageDiff } from './png';
import { figureChanges, figureLine, figurePx, figureTag, readRecord, recordFile, type FigureRecord } from './figures';
import { findCulprit, runOrder } from './order';
import { runNan } from './nan';
import { runServe, servePages, startServe, stopServe, vram } from './serve';
import { changedClips, runDeterminism, seededTimes } from './determinism';
import { GOLDEN_PROJECT, runGolden } from './golden';
import { verifyExport } from './verify-export';
import type { Subtitles } from '../../../app/src/subtitles';
import { formatDiff, formatIssues, parseSet, parseSpec, parseSweep, rigCaptured, rigCheck, rigCost, rigFilm, rigList, rigMatrix, rigNumbers, rigRegress, rigTiles, specLabel } from './rig';
import type { RigApi, RigDebug, RigSpec, RigTile, RigValue } from '@pve/engine/rig';
import type { Page } from 'playwright-core';

interface Args {
  positionals: string[];
  values: Record<string, string | boolean | (string | boolean)[] | undefined>;
}

/** One option of a command: its parseArgs type and the line of the help text. */
interface Opt {
  type: 'string' | 'boolean';
  short?: string;
  desc: string;
}
type Opts = Record<string, Opt>;

interface Command {
  /** Arguments after the command name, for the usage text. */
  args: string;
  /** What the command does, in short. The options carry their own text. */
  summary: string;
  options?: Opts;
  /** Take the arguments as they are, with no option parsing (`job` passes them on to another command). The options are for the help text only. */
  raw?: boolean;
  /**
   * A review command: it shows pictures and compares no stored pixels, so it runs on the fast ANGLE backend of the platform
   * (REVIEW_ANGLE: gl on Windows) unless PVE_ANGLE names one. A function decides per call (rig regress compares stored pixels).
   */
  review?: boolean | ((a: Args) => boolean);
  run(a: Args): Promise<number>;
}

const sOpt = (desc: string): Opt => ({ type: 'string', desc });
const bOpt = (desc: string): Opt => ({ type: 'boolean', desc });
const PROJECT_OPT: Opts = { project: { type: 'string', short: 'p', desc: 'project id or folder (default: PVE_PROJECT, else the folder with video/video.json at or above the current folder)' } };
const JSON_OPT: Opts = { json: bOpt('print JSON') };
const SAMPLE_OPT: Opts = {
  samples: sOpt('sub-frames per frame (motion blur): a whole number, or auto (adaptive until the error is under --tol; default 1)'),
  'min-samples': sOpt('--samples auto: fewest sub-frames (default 4)'),
  'max-samples': sOpt('--samples auto: most sub-frames (default 324)'),
  tol: sOpt('--samples auto: stop when the estimated error is under this many 8-bit levels (default 3)'),
  refine: sOpt('--samples auto: tiles (decide per 32 px tile, default) or frame (for the whole frame)'),
  shutter: sOpt('shutter open time as a part of one frame (default 0.5)'),
  scale: sOpt('output scale, a whole number (default 1: 1920x1080; 2: 3840x2160)'),
};
const PRECISION_OPT: Opts = { precision: sOpt('half (16-bit HDR targets, as the renders; default) or float (32-bit: free of the 16-bit blend rounding of the GPU, for pixel compares; docs/ENGINE.md)') };
const CONSOLE_OPT: Opts = { console: bOpt('print every console line of the page (console.log, info, debug) with the time of the frame it rendered: diagnostics of a scene need no console.warn') };
/** --console: the pages of this command print their console lines (browser.ts listen). */
const useConsole = (a: Args) => { if (a.values.console === true) process.env.PVE_CONSOLE = '1'; };
const projectOf = (a: Args) => (typeof a.values.project === 'string' ? a.values.project : undefined);
const print = (value: unknown) => console.log(JSON.stringify(value, null, 2));

/** String option or its default. */
function str(a: Args, key: string, def: string): string {
  const v = a.values[key];
  return typeof v === 'string' ? v : def;
}

/** Number option or its default. A value that is not a number is a usage error. */
function num(a: Args, key: string, def: number): number {
  const v = a.values[key];
  if (typeof v !== 'string') return def;
  const n = Number(v);
  if (v.trim() === '' || !Number.isFinite(n)) throw new UsageError(`--${key} takes a number (got '${v}')`);
  return n;
}

/** --samples/--shutter/--scale. */
function sampling(a: Args, defSamples: string) {
  const refine = str(a, 'refine', 'tiles');
  if (refine !== 'tiles' && refine !== 'frame') throw new UsageError('--refine takes tiles or frame');
  let samples;
  try {
    samples = parseSamples(str(a, 'samples', defSamples), { min: num(a, 'min-samples', 4), max: num(a, 'max-samples', 324), tol: num(a, 'tol', 3), refine });
  } catch (e) {
    throw new UsageError(e instanceof Error ? e.message : String(e));
  }
  const scale = num(a, 'scale', 1);
  if (!Number.isInteger(scale) || scale < 1) throw new UsageError('--scale takes a whole number of at least 1');
  return { samples, shutter: num(a, 'shutter', 0.5), scale };
}

/** `01:24.320  verse  13.2`: the label of a frame on a sheet. */
function frameLabel(p: Project, t: number): string {
  return `${fmtTime(t)}  ${clipAt(p, t)?.id ?? '-'}  ${fmtBarBeat(p.timing, t)}`;
}

/** `@hook1` -> `hook1`, `verse_1+chorus_1` stays: a file or folder name from expressions or clip ids. */
const slug = (s: string) => s.replace(/[^A-Za-z0-9_.+-]+/g, '').replace(/^\.+/, '') || 'range';

/** The clips that the frames at `times` show (the page loads only these: faster). Undefined when none or many. */
function onlyOf(p: Project, times: number[]): string | undefined {
  const ids = [...new Set(times.map((t) => clipAt(p, t)?.id).filter(Boolean) as string[])];
  return ids.length > 0 && ids.length <= 4 ? ids.join(',') : undefined;
}

/** `--precision`: half (default) or float. */
function hdrOf(a: Args): 'half' | 'float' {
  const precision = str(a, 'precision', 'half');
  if (precision !== 'half' && precision !== 'float') throw new UsageError('--precision takes half or float');
  return precision;
}

/** `01-24-320`: a time for a file name. */
const fileTime = (t: number) => fmtTime(t).replace(/[:.]/g, '-');
/** The PNG file of the still at `t` in `dir`. */
const stillFile = (dir: string, t: number) => path.join(dir, `still_${fileTime(t)}.png`);

/** A scene file under the project folder: its absolute path and its path from the repository root (the dev server path without the slash). */
function resolveBoardFile(p: Project, file: string): { abs: string; rel: string } {
  const abs = path.resolve(p.dir, file);
  const rel = path.relative(ROOT, abs).split(path.sep).join('/');
  if (rel.startsWith('..') || !existsSync(abs)) throw new UsageError(`${file}: no such file under ${path.relative(process.cwd(), p.dir)}`);
  return { abs, rel };
}

/** The --crop option: x,y,w,h in 1920 x 1080 px. */
function cropRect(s: string): [number, number, number, number] {
  const [x, y, w, h, ...rest] = s.split(',').map(Number);
  if (rest.length || [x, y, w, h].some((v) => !Number.isFinite(v)) || !(w! > 0) || !(h! > 0)) throw new UsageError('--crop takes x,y,w,h in 1920x1080 px');
  return [x!, y!, w!, h!];
}

/** The --mask option of swf parity: boxes x,y,w,h in stage px, with `;` between two boxes. */
function maskRects(s: string): [number, number, number, number][] {
  return s.split(';').map((box) => {
    const [x, y, w, h, ...rest] = box.split(',').map((v) => (v.trim() === '' ? NaN : Number(v)));
    if (rest.length || [x, y, w, h].some((v) => !Number.isFinite(v)) || !(w! > 0) || !(h! > 0)) throw new UsageError('parity: --mask takes x,y,w,h in stage px, with ; between two boxes');
    return [x!, y!, w!, h!];
  });
}

/** Prints the log of a waited job and returns its exit code. A job that still runs: the last `tail` lines, EXIT.running. */
function reportJob(r: WaitResult & { file?: boolean }, tail: number, untilFile?: string): number {
  const secs = ((Date.now() - r.job.start) / 1000).toFixed(1);
  const lines = r.log.trimEnd().split('\n');
  if (r.file) {
    console.log(lines.slice(-tail).join('\n'));
    console.log(`job ${r.job.id}: ${path.relative(process.cwd(), untilFile!)} is ready after ${secs} s (the job still runs, pid ${r.job.pid})`);
    return EXIT.ok;
  }
  if (r.code === undefined && !r.lost) {
    console.log(lines.slice(-tail).join('\n'));
    console.log(`job ${r.job.id}: still running after ${secs} s (pid ${r.job.pid})`);
    return EXIT.running;
  }
  console.log(lines.join('\n'));
  if (r.lost) {
    console.log(`job ${r.job.id}: the process ended without an exit code (killed or crashed) after ${secs} s`);
    return EXIT.error;
  }
  console.log(`job ${r.job.id}: exit ${r.code} after ${secs} s`);
  return r.code!;
}

/**
 * Calls `fn` 150 ms after the last change of a file in `dirs` (not a temporary file), one call at a time (a change during a call
 * calls it once more after it), until the process is killed.
 */
async function watchSources(dirs: string[], fn: (why: string) => Promise<void>): Promise<never> {
  let timer: NodeJS.Timeout | undefined;
  let running = false, again: string | null = null;
  const rerun = async (why: string) => {
    if (running) { again = why; return; }
    running = true;
    let next: string | null = why;
    while (next !== null) {
      again = null;
      await fn(next);
      next = again;
    }
    running = false;
  };
  const roots = dirs.filter((d) => existsSync(d));
  for (const root of roots) {
    watch(root, { recursive: true }, (_event, file) => {
      if (!file || /(\.part|\.tmp|~)$/.test(String(file)) || /(^|[\\/])(out|node_modules)[\\/]/.test(String(file))) return;
      clearTimeout(timer);
      const rel = path.relative(ROOT, path.join(root, String(file))).replaceAll('\\', '/');
      timer = setTimeout(() => void rerun(`changed ${rel}`), 150);
    });
  }
  console.error(`watching ${roots.map((d) => path.relative(ROOT, d).replaceAll('\\', '/')).join(', ')} (Ctrl-C stops)`);
  return new Promise<never>(() => {});
}

/** One tile of `still --note`: the time of a note, the part of the frame to show and the area to outline. */
interface NoteTile { id: string; t: number; crop?: [number, number, number, number]; box?: [number, number, number, number] }

/**
 * The notes that `sel` names (comma-separated ids, note file ids such as `e866` for each note of video/notes/e866.md, or globs), each
 * with the area of the note and `pad` px of frame around it (clamped to the frame). A note with a point only shows 480x270 px around it.
 */
function noteTiles(p: Project, sel: string, pad: number): NoteTile[] {
  const all = readProjectNotes(p);
  const picks = sel.split(',').map((s) => s.trim()).filter(Boolean);
  const notes = all.filter((n) => picks.some((s) => (s.includes('*') ? nameMatcher(s)(n.id) : n.id === s || n.id.startsWith(`${s}#`))));
  if (!notes.length) throw new CliError({ rule: 'note', message: `no note matches '${sel}'`, fix: `pve notes --all lists the ids (${all.map((n) => n.id).slice(0, 12).join(', ') || 'no notes'})` });
  const clamp = (x: number, y: number, w: number, h: number): [number, number, number, number] => {
    const cw = Math.min(1920, Math.max(32, w)), ch = Math.min(1080, Math.max(18, h));
    return [Math.round(Math.max(0, Math.min(1920 - cw, x))), Math.round(Math.max(0, Math.min(1080 - ch, y))), Math.round(cw), Math.round(ch)];
  };
  return [...notes].sort((x, y) => x.t - y.t).map((n): NoteTile => {
    if (n.rect) {
      const [x, y, w, h] = n.rect;
      return { id: n.id, t: n.t, crop: clamp(x - pad, y - pad, w + 2 * pad, h + 2 * pad), box: n.rect };
    }
    if (n.at) return { id: n.id, t: n.t, crop: clamp(n.at[0] - 240, n.at[1] - 135, 480, 270), box: [n.at[0] - 12, n.at[1] - 12, 24, 24] };
    return { id: n.id, t: n.t };
  });
}

/** Compares two pictures for `diff` and `seam`: ok when the mean channel diff is at most `tol`, and the line that says so. */
function diffLine(a: Image, b: Image, tol: number, figures = false): { ok: boolean; line: string; d: ImageDiff } {
  const d = diffImages(a, b, figures);
  const ok = d.meanDiff <= tol;
  const of = figures ? (d.mask ? `, over the ${d.mask} px of the figures` : ', no figure in either picture') : '';
  return { ok, d, line: `mean ${d.meanDiff.toFixed(4)} (tol ${tol}${of})  max ${d.maxDiff}  differing ${d.pixels} px${d.box ? `  box ${d.box[0]},${d.box[1]}-${d.box[2]},${d.box[3]}` : ''}${ok ? '  ok' : '  FAIL'}` };
}

/**
 * `pve diff <folderA> <folderB>`: compares the PNG files of the same name. Prints one line per pair (or JSON lines) and a total, and
 * writes a sheet of the differing boxes. Returns the exit code: an error when a pair differs or a file is in one folder only.
 */
function diffFolders(dirA: string, dirB: string, o: { tol: number; figures: boolean; json: boolean; sheet?: string }): number {
  const pngs = (d: string) => new Set(readdirSync(d).filter((f) => f.toLowerCase().endsWith('.png') && !f.endsWith('.diff.png')));
  const inA = pngs(dirA), inB = pngs(dirB);
  const names = [...new Set([...inA, ...inB])].sort();
  const tiles: Image[] = [];
  let failed = 0;
  for (const name of names) {
    if (!inA.has(name) || !inB.has(name)) {
      failed++;
      const where = inA.has(name) ? dirA : dirB;
      console.log(o.json ? JSON.stringify({ file: name, only: path.relative(process.cwd(), where) }) : `${name}  only in ${path.relative(process.cwd(), where)}  FAIL`);
      continue;
    }
    const imA = decodePng(readFileSync(path.join(dirA, name))), imB = decodePng(readFileSync(path.join(dirB, name)));
    const { ok, line, d } = diffLine(imA, imB, o.tol, o.figures);
    if (!ok) {
      failed++;
      if (o.sheet && d.box) tiles.push(cropImage(diffPicture(imA, imB), d.box));
    }
    console.log(o.json ? JSON.stringify({ file: name, ok, meanDiff: d.meanDiff, maxDiff: d.maxDiff, pixels: d.pixels, box: d.box }) : `${name}  ${line}`);
  }
  if (o.sheet && tiles.length) {
    writeFileSync(o.sheet, encodePng(tileSheet(tiles, 480, 270, 3)));
    console.error(`${path.relative(process.cwd(), o.sheet)}  (${tiles.length} tiles)`);
  }
  if (!o.json) console.log(`${failed ? 'FAIL' : 'ok'}  ${names.length} files, ${failed} differ or are in one folder only`);
  return failed ? EXIT.error : EXIT.ok;
}

/** The box [x0, y0, x1, y1] (inclusive) of `img`, with 16 px around it (clamped to the picture). */
function cropImage(img: Image, box: [number, number, number, number]): Image {
  const x0 = Math.max(0, box[0] - 16), y0 = Math.max(0, box[1] - 16), x1 = Math.min(img.width - 1, box[2] + 16), y1 = Math.min(img.height - 1, box[3] + 16);
  const w = x1 - x0 + 1, h = y1 - y0 + 1;
  const data = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++) data.set(img.data.subarray(((y0 + y) * img.width + x0) * 4, ((y0 + y) * img.width + x1 + 1) * 4), y * w * 4);
  return { width: w, height: h, data };
}

/** A grid of `cols` cells of `cw` x `ch` px with 4 px gaps: each picture fitted into its cell (nearest pixel), on dark grey. */
function tileSheet(imgs: Image[], cw: number, ch: number, cols: number): Image {
  const gap = 4, c = Math.min(cols, imgs.length), rows = Math.ceil(imgs.length / c);
  const width = c * (cw + gap) + gap, height = rows * (ch + gap) + gap;
  const data = new Uint8Array(width * height * 4);
  for (let i = 0; i < data.length; i += 4) { data[i] = data[i + 1] = data[i + 2] = 34; data[i + 3] = 255; }
  imgs.forEach((img, k) => {
    const s = Math.min(cw / img.width, ch / img.height);
    const w = Math.max(1, Math.floor(img.width * s)), h = Math.max(1, Math.floor(img.height * s));
    const ox = gap + (k % c) * (cw + gap), oy = gap + Math.floor(k / c) * (ch + gap);
    for (let y = 0; y < h; y++) {
      const sy = Math.min(img.height - 1, Math.floor(y / s));
      for (let x = 0; x < w; x++) {
        const si = (sy * img.width + Math.min(img.width - 1, Math.floor(x / s))) * 4, di = ((oy + y) * width + ox + x) * 4;
        data.set(img.data.subarray(si, si + 4), di);
      }
    }
  });
  return { width, height, data };
}

/**
 * The clips of --clips or --changed (determinism, order --seed), with their ranges; undefined without either. Uses the same rule
 * as the determinism run, so `pve order --seed` finds the times that the run printed.
 */
async function clipSelection(project: string, a: Args): Promise<{ ids: string[]; ranges: [number, number][] } | undefined> {
  if (typeof a.values.clips !== 'string' && a.values.changed !== true) return undefined;
  const p = await openProject(project);
  const ids = typeof a.values.clips === 'string' ? a.values.clips.split(',').map((s) => s.trim()).filter(Boolean) : changedClips(p);
  const unknown = ids.filter((id) => !p.resolved.clips.some((c) => c.id === id));
  if (unknown.length) throw new UsageError(`no clip ${unknown.join(', ')}. Clips: ${p.resolved.clips.map((c) => c.id).join(', ')}`);
  const picked = p.resolved.clips.filter((c) => ids.includes(c.id));
  return { ids: picked.map((c) => c.id), ranges: picked.map((c) => [c.start, c.end]) };
}

/** One `pve check` run: prints the report and returns the number of errors. `compact`: one JSON line. */
async function runCheck(ref: ProjectRef, json: boolean, compact: boolean): Promise<number> {
  const t0 = performance.now();
  const r = await checkProject(ref);
  const ms = Math.round(performance.now() - t0);
  const errors = r.problems.filter((p) => p.severity === 'error').length;
  if (json) {
    const report = { project: ref.id, ok: errors === 0, clips: r.project?.resolved.clips.length ?? null, sceneFiles: r.sceneFiles, problems: r.problems, ms };
    if (compact) console.log(JSON.stringify(report));
    else print(report);
  } else {
    for (const p of r.problems) console.log(fmtProblem(p));
    const clips = r.project ? `${r.project.resolved.clips.length} clips, ` : '';
    console.log(`${errors ? 'FAIL' : 'ok'}  ${ref.id}: ${clips}${r.sceneFiles} scene files, ${fmtCounts(r.problems)} (${ms} ms)`);
  }
  return errors;
}

/** One line of `serve start` and `serve status`. */
function serveLine(s: ServeState): string {
  return `render server pid ${s.pid}: ${s.url}, Chrome ${s.cdp} (${s.angle}, ${s.chrome ?? 'chrome'}), since ${s.since}, stops after ${s.idleMin} min idle${s.owner ? ` or when pid ${s.owner} ends` : ''}`;
}

/** --golden, --skip, --only, --quick and --keep-going of `gate` and `commit`. */
function gateOptions(a: Args): GateOptions {
  const golden = str(a, 'golden', 'auto');
  if (golden !== 'auto' && golden !== 'always' && golden !== 'never') throw new UsageError('--golden takes auto, always or never');
  const mode: GoldenMode = golden;
  const skip = str(a, 'skip', '').split(',').map((s) => s.trim()).filter(Boolean);
  if (a.values.quick) {
    if (!skip.includes('test')) skip.push('test');
    if (!skip.includes('golden')) skip.push('golden');
  }
  const onlyRaw = str(a, 'only', '').split(',').map((s) => s.trim()).filter(Boolean);
  const only = onlyRaw.length ? onlyRaw : undefined;
  const known = ['typecheck', 'check', 'test', 'golden', 'determinism'];
  const badSkip = skip.filter((s) => !known.includes(s) && !s.startsWith('typecheck:'));
  if (badSkip.length) throw new UsageError(`--skip takes ${known.join(', ')} (got ${badSkip.join(', ')})`);
  if (only) {
    const badOnly = only.filter((s) => !known.includes(s) && !s.startsWith('typecheck:'));
    if (badOnly.length) throw new UsageError(`--only takes ${known.join(', ')} (got ${badOnly.join(', ')})`);
  }
  return { golden: mode, failFast: a.values['keep-going'] !== true, skip, only, determinism: a.values.determinism === true };
}

/** The project of `gate` and `commit`, or null with --no-project (work outside a project: engine, app, CLI, docs). */
function gateProject(a: Args): ProjectRef | null {
  if (a.values['no-project'] !== true) return findProject(projectOf(a));
  if (projectOf(a)) throw new UsageError('give -p or --no-project, not both');
  return null;
}

/** The options of `gate` that `commit` passes on to its gate. */
const GATE_OPT: Opts = {
  golden: sOpt('auto (default: when the work tree changes the engine, pdoom_original or tests/golden), always or never'),
  skip: sOpt('leave these steps out: typecheck (or one typecheck:<project>), check, test, golden'),
  only: sOpt('run only these steps (names as --skip)'),
  quick: bOpt('skip test and golden'),
  determinism: bOpt('add the step determinism: pve determinism --changed (the clips that the changes of the work tree can touch)'),
};
/** --no-project of `gate` and `commit`. */
const NO_PROJECT_OPT: Opts = { 'no-project': bOpt('work outside a project (the engine, the app, the CLI, docs): no check step and no determinism step; commit takes --paths only') };

const COMMANDS: Record<string, Command> = {
  init: {
    args: '<song folder>',
    summary: 'make projects/<id>/ from a finished Lyric-Sync song folder (copied without lyricsync/), with a storyboard video.json (one clip per section)',
    async run({ positionals }) {
      if (positionals.length !== 1) throw new UsageError('init takes one song folder');
      const r = await initProject(positionals[0]!, PROJECTS);
      console.log(`${r.copied ? 'copied the song to' : 'using'} projects/${r.id}/`);
      console.log(`wrote projects/${r.id}/video/video.json (${r.video.clips.length} storyboard clips) and video/treatment.md`);
      for (const c of r.video.clips) console.log(`  ${c.id.padEnd(24)} ${fmtTime(c.start)}  ${fmtTime(c.end)}  ${c.brief ?? ''}`);
      console.log(`next: pve outline -p ${r.id}`);
      return EXIT.ok;
    },
  },
  aup: {
    args: '<file.aup>',
    summary: 'read an AviUtl project (ExEdit) and write video/assets/timeline.json: fps, size, sections, sprite placements with their sheet grids, lyric texts. The sprite PNG files must be in video/assets/. Stops with a list when an object has a script or effect that the reader does not know. See docs/AVIUTL.md',
    options: { ...PROJECT_OPT, skip: sOpt('leave out the objects of these image files (a.bmp,b.png)') },
    async run(a) {
      if (a.positionals.length !== 1) throw new UsageError('aup takes one .aup file');
      const ref = findProject(projectOf(a), undefined, undefined, SONG_FILE);
      const skip = str(a, 'skip', '').split(',').map((s) => s.trim()).filter(Boolean);
      const { out, timeline: t } = await importAup(ref, a.positionals[0]!, skip);
      console.log(JSON.stringify({
        out: path.relative(ROOT, out).replaceAll('\\', '/'), source: t.source, fps: t.fps, size: t.size, frames: t.frames,
        sections: t.sections.length, sprites: t.sprites.length, spriteFiles: new Set(t.sprites.map((s) => s.file)).size,
        texts: t.texts.length, groups: t.groups.length, buffers: t.buffers.length, audio: t.audio.length, skipped: t.skipped,
      }));
      return EXIT.ok;
    },
  },
  swf: {
    args: 'init <file.swf> | info <file.swf> | import <file.swf> | audio <file.swf> <out.wav> | probe <time|a..b>... | symbols | shots | eject <clip> | oracle <file.swf> | parity <movie>',
    summary: 'read a Flash movie as data: no ActionScript runs and the engine never sees the SWF. init: make projects/<id>/ from the movie: a song folder (the sound stream as the mix, a fixed beat grid at --bpm, no lyrics), the movie folder and one clip that plays it (scene swf, at the movie frame rate). Run Lyric-Sync beatsync on the mix after it for tracked beats and audio features. info: print a JSON summary (stage, fps, frames, characters, sound, the frames to play, the frame scripts read statically). import: write the movie folder video/assets/swf/<name>/ (movie.json, PNG bitmaps, stream.mp3) for the engine player (@pve/engine/swf). audio: write the streamed sound so that it starts at frame --from (default: the first frame to play). probe: the display list of the swf clip at song times as JSON lines, without a browser: depth path (root/12/3), character, kind, name, symbol name, box on the 1920x1080 frame, mask, alpha, filters, fill colours, the text of static text (--depth n opens sprites n levels deep, --step s for ranges). symbols: a contact sheet of the symbols (40 a page, --kinds, --page, --tick) to name them in video/swf/<movie>.names.json. shots: the shots of the one swf clip (cuts where most objects change); --write makes one clip per shot. eject <clip>: write video/scenes/<clip>.ts, a scene that rebuilds the clip from the symbol library with keyframe tracks (plain code to edit), and point the clip at it. oracle <file.swf>: play the movie with the NPAPI Flash plugin in Pale Moon (--browser/PVE_FLASH_BROWSER, --plugins/PVE_FLASH_PLUGINS, outside pve) and write the stage of each tick --from..--to (every --step ticks; every frame still plays) as out/swf-oracle/<name>/<tick>.png with oracle.json; the movie page (swf.html) shows them next to the pve frame. parity <movie>: compare the pve frames with the oracle frames tick by tick (out/swf-parity/: JSON lines and a sheet of the worst ticks; use the --step of the capture). See docs/SWF.md',
    options: {
      ...PROJECT_OPT,
      id: sOpt('init: the project id (default: the file name in lower case)'),
      bpm: sOpt('init: the tempo of the fixed beat grid (default 120)'),
      'first-downbeat': sOpt('init: seconds of bar 1 (default 0)'),
      name: sOpt('import, oracle: the movie folder name (default: the file name in lower case)'),
      from: sOpt('audio, init: the 0-based root frame where the video and the audio start (default: the first frame to play). oracle, parity: the first tick (default 0)'),
      depth: sOpt('probe: how many levels of sprites to open (default: all)'),
      step: sOpt('probe: seconds between the times of a range (default 1). oracle: ticks between captured ticks (default 1; every frame still plays). parity: ticks between compared ticks (default 1)'),
      movie: sOpt('symbols: the movie folder (default: the movie of the first swf clip)'),
      kinds: sOpt('symbols: the kinds to show, a list of sprite,shape,morph,text (default all four)'),
      page: sOpt('symbols: the page, 0-based (default 0; 40 tiles a page)'),
      tick: sOpt("symbols: the tick of each sprite's own timeline (default 0)"),
      sheet: sOpt('symbols: PNG file (default <project>/out/swf/<movie>-symbols-<page>.png)'),
      share: sOpt('shots: a frame is a cut when less than this part of the objects stays (default 0.4). parity: a tick is wrong when more than this part of its pixels differ (default 0.002)'),
      'min-frames': sOpt('shots: the shortest shot in frames (default 8)'),
      write: bOpt('shots: replace the one swf clip of video.json with one clip per shot'),
      force: bOpt('eject: write over an existing scene file'),
      'video-crf': sOpt('init, import: VP9 quality of embedded video (default 36; lower: better and larger)'),
      to: sOpt('init: the last root frame to play (0-based; with --from it replaces the detected play range). oracle, parity: the last tick (default: the last frame to play)'),
      renderer: sOpt('parity: gpu (default) or 2d'),
      against: sOpt('parity: an earlier record (a .jsonl of parity) or a folder of them (<movie>-<renderer>.jsonl): print the change per movie (ticks changed, worse, better, newly wrong, fixed, mean delta) and exit 1 when a tick got worse'),
      at: sOpt('probe: x,y in 1920x1080 px: only the objects whose box holds this point, the top one first'),
      shapes: bOpt('probe: add the contours of each shape: fill or line style (solid #rrggbb, gradient, bitmap id) and box in the shape\'s own px'),
      worst: sOpt('parity: ticks on the sheet of the worst ticks (default 8)'),
      ticks: sOpt('parity: a comma list of ticks to compare and show on the sheet (replaces --from/--to/--step)'),
      crop: sOpt('parity: x,y,w,h in stage px: the sheet shows only this part'),
      zoom: sOpt('parity: whole-number zoom of the sheet tiles (default 1)'),
      mask: sOpt('parity: x,y,w,h in stage px: the comparison leaves out this box, and the sheet marks it. Put ; between two boxes (in quotes). Default: the masks of video/swf/<movie>.parity.json ({"masks": [[x,y,w,h]]})'),
      browser: sOpt('oracle: the browser program with NPAPI plugins (Pale Moon: Palemoon.exe; default: env PVE_FLASH_BROWSER)'),
      plugins: sOpt('oracle: the folder of the Flash plugin NPSWF64_*.dll (default: env PVE_FLASH_PLUGINS)'),
      quality: sOpt('oracle: the quality of Flash Player: low, medium, high or best (default high, as the pve renderers draw)'),
      frames: sOpt('init: the frames of the video (default: to - from + 1; more holds the root on --to while its clips play)'),
      ...SAMPLE_OPT,
    },
    async run(a) {
      const [sub, file, out] = a.positionals;
      if (sub === 'init' && file && a.positionals.length === 2) {
        const range = { ...(a.values.from !== undefined ? { from: num(a, 'from', 0) } : {}), ...(a.values.to !== undefined ? { to: num(a, 'to', 0) } : {}), ...(a.values.frames !== undefined ? { frames: num(a, 'frames', 1) } : {}) };
        const r = await swfCli(() => swfInit(file, PROJECTS, { id: a.values.id as string | undefined, bpm: num(a, 'bpm', 120), firstDownbeat: num(a, 'first-downbeat', 0), crf: num(a, 'video-crf', VIDEO_CRF), range }));
        console.log(JSON.stringify({
          project: `projects/${r.id}`, frames: [r.from, r.to], seconds: r.seconds, bitmaps: r.movie.bitmaps, videos: r.movie.videos,
          ...(r.video ? { video: 'the movie shows embedded video: those parts are pixels, not editable art' } : {}),
          sound: { streams: r.audio.streams, events: r.audio.events }, warnings: [...r.movie.doc.warnings, ...r.audio.warnings],
          next: `bun run pve still -p ${r.id} 1 10 30 --sheet projects/${r.id}/out/first.png`,
        }));
        return EXIT.ok;
      }
      if (sub === 'probe' && a.positionals.length >= 2) {
        const p = await openProject(projectOf(a));
        const times = expandTimes(p, a.positionals.slice(1), num(a, 'step', 1), 600);
        let at: [number, number] | undefined;
        if (typeof a.values.at === 'string') {
          const v = a.values.at.split(',').map(Number);
          if (v.length !== 2 || v.some((x) => !Number.isFinite(x))) throw new UsageError('probe: --at takes x,y in 1920x1080 px');
          at = [v[0]!, v[1]!];
        }
        const rows = swfProbe(p, times, { maxDepth: a.values.depth === undefined ? Infinity : num(a, 'depth', 1), ...(at ? { at } : {}), shapes: a.values.shapes === true });
        for (const row of rows) console.log(JSON.stringify(row));
        return EXIT.ok;
      }
      if (sub === 'symbols' && a.positionals.length === 1) {
        const p = await openProject(projectOf(a));
        const movie = str(a, 'movie', String(p.resolved.clips.find((c) => c.scene === 'swf')?.params?.movie ?? ''));
        if (!movie) throw new UsageError('symbols: the project has no swf clip; pass --movie');
        const page = num(a, 'page', 0);
        const params = { movie, page, tick: num(a, 'tick', 0), kinds: str(a, 'kinds', 'sprite,shape,morph,text'), names: readSwfNames(p.dir, movie) };
        const o = { ...sampling(a, '1'), fps: p.resolved.fps };
        const file = path.resolve(str(a, 'sheet', path.join(p.dir, 'out/swf', `${movie}-symbols-${page}.png`)));
        mkdirSync(path.dirname(file), { recursive: true });
        const info = await withPage(servedId(p), { scale: o.scale, only: 'none' }, async (page) => {
          // an engine module: Vite serves it under /@fs/ (the repository is in its fs.allow), as it serves @pve/engine
          await addBoard(page, `/@fs/${encodeURI(ROOT.replaceAll('\\', '/'))}/packages/engine/src/swf/symbols.ts`, `swf-symbols-${movie}`, BOARD_T0, 1, params);
          await stills(page, [{ t: BOARD_T0 + 0.5, file }], o);
          return page.evaluate(() => Reflect.get(globalThis, '__pveSwfSymbols') as { total: number; page: number; shown: number[] });
        });
        console.log(JSON.stringify({ sheet: path.relative(ROOT, file).replaceAll('\\', '/'), page: info.page, pages: Math.ceil(info.total / 40), symbols: info.total, shown: info.shown }));
        return EXIT.ok;
      }
      if (sub === 'shots' && a.positionals.length === 1) {
        const p = await openProject(projectOf(a));
        const shots = swfShots(p, { share: num(a, 'share', 0.4), minFrames: num(a, 'min-frames', 8), write: a.values.write === true });
        for (const s of shots) console.log(JSON.stringify(s));
        if (a.values.write === true) console.log(`wrote video/video.json: ${shots.length} clips`);
        return EXIT.ok;
      }
      if (sub === 'eject' && file && a.positionals.length === 2) {
        const p = await openProject(projectOf(a));
        const r = swfEject(p, file, a.values.force === true);
        console.log(JSON.stringify({ scene: path.relative(ROOT, r.file).replaceAll('\\', '/'), layers: r.layers, frames: r.frames, clip: file, ...(r.video ? { video: 'a layer is embedded video: pixels, its picture cannot change' } : {}) }));
        return EXIT.ok;
      }
      if (sub === 'info' && file && a.positionals.length === 2) {
        console.log(JSON.stringify(await swfCli(() => swfInfo(file)), null, 1));
        return EXIT.ok;
      }
      if (sub === 'import' && file && a.positionals.length === 2) {
        const ref = findProject(projectOf(a), undefined, undefined, SONG_FILE);
        const name = str(a, 'name', path.basename(file, path.extname(file)).toLowerCase().replace(/[^a-z0-9_-]+/g, '_'));
        const r = await swfCli(() => importMovie(ref, file, name, num(a, 'video-crf', VIDEO_CRF)));
        console.log(JSON.stringify({
          out: path.relative(ROOT, r.dir).replaceAll('\\', '/'), stage: [r.doc.stage.width / 20, r.doc.stage.height / 20], fps: r.doc.fps,
          frames: r.doc.root.frames.length, characters: Object.keys(r.doc.characters).length, bitmaps: r.bitmaps, videos: r.videos, bytes: r.bytes,
          stream: !!r.doc.stream, sound: r.sound, ...(r.doc.video ? { video: true } : {}), warnings: r.doc.warnings,
        }));
        return EXIT.ok;
      }
      if (sub === 'audio' && file && out && a.positionals.length === 3) {
        const from = a.values.from === undefined ? undefined : num(a, 'from', 0);
        const r = await swfCli(() => swfAudio(load(file).movie, out, from));
        console.log(JSON.stringify({ out: path.relative(ROOT, r.out).replaceAll('\\', '/'), fromFrame: r.from, frames: r.frames, streams: r.streams, events: r.events, warnings: r.warnings }));
        return EXIT.ok;
      }
      if (sub === 'oracle' && file && a.positionals.length === 2) {
        const ref = findProject(projectOf(a), undefined, undefined, SONG_FILE);
        const name = str(a, 'name', path.basename(file, path.extname(file)).toLowerCase().replace(/[^a-z0-9_-]+/g, '_'));
        const browser = str(a, 'browser', process.env.PVE_FLASH_BROWSER ?? '');
        const plugins = str(a, 'plugins', process.env.PVE_FLASH_PLUGINS ?? '');
        if (!browser || !plugins) throw new UsageError('oracle: name the browser with --browser or PVE_FLASH_BROWSER and the Flash plugin folder with --plugins or PVE_FLASH_PLUGINS');
        const r = await swfCli(() => swfOracle(ref, file, name, {
          browser, plugins, ...(a.values.from !== undefined ? { from: num(a, 'from', 0) } : {}), ...(a.values.to !== undefined ? { to: num(a, 'to', 0) } : {}),
          ...(a.values.step !== undefined ? { step: num(a, 'step', 1) } : {}), ...(a.values.quality !== undefined ? { quality: str(a, 'quality', 'high') } : {}),
        }));
        console.log(JSON.stringify({
          out: path.relative(ROOT, r.dir).replaceAll('\\', '/'), ticks: [r.record.from, r.record.to], frames: r.record.frames.length,
          missing: r.missing.length ? r.missing : undefined, late: r.late,
          next: 'cd app && bunx --bun vite, then open /swf.html and pick View: Side by side',
        }));
        return r.missing.length ? EXIT.error : EXIT.ok;
      }
      if (sub === 'parity' && file) {
        const p = await openProject(projectOf(a));
        const renderer = str(a, 'renderer', 'gpu');
        if (renderer !== 'gpu' && renderer !== '2d') throw new UsageError('parity: --renderer is gpu or 2d');
        const movies = a.positionals.slice(1).flatMap((m) => m.split(',')).map((m) => m.trim()).filter(Boolean);
        const against = typeof a.values.against === 'string' ? path.resolve(a.values.against) : undefined;
        const againstDir = against && existsSync(against) && statSync(against).isDirectory();
        if (against && movies.length > 1 && !againstDir) throw new UsageError('parity: with more than one movie, --against takes a folder (<folder>/<movie>-<renderer>.jsonl)');
        const share = num(a, 'share', 0.002);
        const rel = (f: string) => path.relative(ROOT, f).replaceAll('\\', '/');
        let failed = false;
        for (const movie of movies) {
          const baseFile = against && (againstDir ? path.join(against, `${movie}-${renderer}.jsonl`) : against);
          const base = baseFile ? readParity(baseFile) : undefined;
          const r = await swfParity(p, movie, {
            renderer, step: num(a, 'step', 1), share, worst: num(a, 'worst', 8),
            ...(a.values.from !== undefined ? { from: num(a, 'from', 0) } : {}), ...(a.values.to !== undefined ? { to: num(a, 'to', 0) } : {}),
            ...(a.values.ticks !== undefined ? { ticks: str(a, 'ticks', '').split(',').map(Number) } : {}),
            ...(a.values.crop !== undefined ? { crop: str(a, 'crop', '').split(',').map(Number) as [number, number, number, number] } : {}),
            zoom: num(a, 'zoom', 1), masks: a.values.mask !== undefined ? maskRects(str(a, 'mask', '')) : parityMasks(p, movie),
          });
          const delta = base && baseFile ? parityDelta(r.rows, base, baseFile, share) : undefined;
          console.log(JSON.stringify({
            movie: r.movie, renderer: r.renderer, ticks: r.ticks, missing: r.missing, wrong: r.wrong.length, mean: +r.mean.toFixed(3),
            worst: r.worst.map((w) => ({ tick: w.tick, bad: +(w.bad * 100).toFixed(2), box: w.box })), ...(r.masks.length ? { masks: r.masks } : {}), sheet: r.sheet ? rel(r.sheet) : undefined, json: rel(r.json),
            ...(delta ? { against: { file: rel(delta.against), ticks: delta.ticks, changed: delta.changed, worse: delta.worse.length, better: delta.better.length, newWrong: delta.newWrong, fixed: delta.fixed, meanDelta: +delta.meanDelta.toFixed(4), worseTicks: delta.worse.slice(0, 20) } } : {}),
          }));
          // against a baseline, a regression fails (the wrong ticks of the baseline are known); alone, any wrong tick fails
          failed ||= delta ? delta.worse.length > 0 || delta.newWrong.length > 0 : r.wrong.length > 0;
        }
        return failed ? EXIT.error : EXIT.ok;
      }
      throw new UsageError('swf takes init <file.swf>, info <file.swf>, import <file.swf>, audio <file.swf> <out>, probe <times>, symbols, shots, eject <clip>, oracle <file.swf> or parity <movie>');
    },
  },
  assets: {
    args: 'pack | fetch',
    summary: 'the files of video/assets/ are assets of the GitHub release <id>-assets, not git files. video/assets.json lists them (path, SHA-256, size). pack: write the manifest from the local folder and print the gh release upload command (not run). fetch: download the missing or changed files with gh and check each SHA-256. pve check also compares the local files with the manifest',
    options: PROJECT_OPT,
    async run(a) {
      const sub = a.positionals[0];
      if (a.positionals.length !== 1 || (sub !== 'pack' && sub !== 'fetch')) throw new UsageError('assets takes pack or fetch');
      const ref = findProject(projectOf(a), undefined, undefined, SONG_FILE);
      if (sub === 'pack') {
        const r = packAssets(ref);
        const bytes = r.manifest.assets.reduce((n, x) => n + x.size, 0);
        console.log(JSON.stringify({ manifest: `projects/${ref.id}/${MANIFEST_FILE}`, release: r.manifest.release, files: r.manifest.assets.length, bytes }));
        console.log(`upload (not run): ${r.upload}`);
        console.log(`if the release does not exist yet: gh release create ${r.manifest.release} --title "${ref.id} assets" --notes "Video assets of ${ref.id}. Fetch with: pve assets fetch -p ${ref.id}"`);
      } else {
        const r = await fetchAssets(ref);
        console.log(JSON.stringify({ release: readManifest(ref).release, present: r.present, fetched: r.fetched.length }));
      }
      return EXIT.ok;
    },
  },
  check: {
    args: '',
    summary: 'validate and lint: inputs, video.json, expressions, overlaps, cuts off the beat, scene files, banned calls, missing features',
    options: { ...PROJECT_OPT, ...JSON_OPT, watch: bOpt('check again 150 ms after each change in video/ or user_input/ until Ctrl-C (one JSON line per run with --json)') },
    async run(a) {
      const ref = findProject(projectOf(a));
      const json = a.values.json === true;
      if (!a.values.watch) return (await runCheck(ref, json, false)) ? EXIT.error : EXIT.ok;
      // --watch: check again 150 ms after the last change in video/ or user_input/, until the process is killed
      await runCheck(ref, json, true);
      return watchSources(['video', 'user_input'].map((d) => path.join(ref.dir, d)), async (why) => {
        if (!json) console.log(`\n${new Date().toTimeString().slice(0, 8)}  ${why}`);
        await runCheck(ref, json, true);
      });
    },
  },
  outline: {
    args: '[clip...]',
    summary: 'the resolved edit and the song: clips, markers, sections, lyric lines, notes, with times and bar.beat; clip ids show only those clips and what is inside them',
    options: { ...PROJECT_OPT, ...JSON_OPT },
    async run(a) {
      const p = await openProject(projectOf(a));
      let o = outline(p);
      if (a.positionals.length) {
        try { o = focusOutline(o, a.positionals); } catch (e) { throw new UsageError(e instanceof Error ? e.message : String(e)); }
      }
      const notes = noteRows(p, readProjectNotes(p).filter((n) => !n.resolved && (!a.positionals.length || o.clips.some((c) => n.t >= c.start && n.t < c.end))));
      if (a.values.json) print({ ...o, notes });
      else console.log(`${formatOutline(o)}\n\nopen notes (${notes.length})\n${notes.length ? formatNotes(notes) : '  none'}`);
      return EXIT.ok;
    },
  },
  find: {
    args: '<text>',
    summary: 'lyric lines, words, syllables, sections, markers and clips that match, each with a time expression',
    options: { ...PROJECT_OPT, ...JSON_OPT },
    async run(a) {
      if (a.positionals.length === 0) throw new UsageError('find needs the text to look for');
      const hits = find(await openView(projectOf(a)), a.positionals.join(' '));
      if (a.values.json) print(hits);
      else console.log(formatFind(hits));
      return hits.length ? EXIT.ok : EXIT.error;
    },
  },
  kit: {
    args: '',
    summary: `write ${KIT_FILE}: an index of the scene modules (purpose, exports with file:line and doc, importers). Agents read it instead of searching the modules`,
    options: { ...PROJECT_OPT, check: bOpt(`exit 1 when ${KIT_FILE} is out of date; write nothing`) },
    async run(a) {
      const ref = findProject(projectOf(a));
      const file = path.join(ref.dir, KIT_FILE);
      const text = kitIndex(ref);
      const old = existsSync(file) ? readFileSync(file, 'utf8').replaceAll('\r\n', '\n') : undefined;
      if (a.values.check) {
        console.log(old === text ? `ok  ${KIT_FILE} is up to date` : `stale  ${KIT_FILE}: run pve kit -p ${ref.id}`);
        return old === text ? EXIT.ok : EXIT.error;
      }
      writeFileSync(file, text);
      console.log(`${old === text ? 'unchanged' : 'wrote'}  ${path.relative(process.cwd(), file).replaceAll('\\', '/')} (${text.split('\n').length} lines)`);
      return EXIT.ok;
    },
  },
  index: {
    args: '',
    summary: `write ${INDEX_FILE}: an index of the public API of the engine (module, kind, signature, file:line and doc of each export). Agents read it before they write a helper in a scene`,
    options: { check: bOpt(`exit 1 when ${INDEX_FILE} is out of date; write nothing`) },
    async run(a) {
      const file = path.join(REPO, INDEX_FILE);
      const text = engineIndex();
      const old = readIndex();
      if (a.values.check) {
        console.log(old === text ? `ok  ${INDEX_FILE} is up to date` : `stale  ${INDEX_FILE}: run pve index`);
        return old === text ? EXIT.ok : EXIT.error;
      }
      writeFileSync(file, text);
      console.log(`${old === text ? 'unchanged' : 'wrote'}  ${INDEX_FILE} (${text.split('\n').length} lines)`);
      return EXIT.ok;
    },
  },
  dupes: {
    args: '',
    summary: `project code that probably repeats an engine export: top-level functions, classes, values and GLSL functions of video/**/*.ts with the same or a close body or name as an export. One line per finding: project file:line, symbol, engine module, export and file:line, score, reason. Best score first. A "${IGNORE_MARK}" comment on the line of the symbol or on the line before, or an entry in ${IGNORE_FILE} (symbol, file.ts or file.ts:symbol, relative to video/), leaves a symbol out. Exit 0 also with findings`,
    options: {
      ...PROJECT_OPT, ...JSON_OPT,
      min: sOpt(`lowest score 0..1 (default ${MIN_SCORE})`),
      top: sOpt('print at most this many findings (default: all)'),
      all: bOpt(`also show the symbols that a "${IGNORE_MARK}" mark or ${IGNORE_FILE} leaves out`),
    },
    async run(a) {
      const ref = findProject(projectOf(a));
      const found = findDupes(ref, { min: num(a, 'min', MIN_SCORE), all: a.values.all === true });
      const shown = found.slice(0, num(a, 'top', found.length));
      if (a.values.json) print(shown);
      else {
        for (const f of shown) console.log(formatDupe(f));
        console.log(`${found.length} finding${found.length === 1 ? '' : 's'} in ${ref.id}${shown.length < found.length ? ` (${shown.length} shown)` : ''}. Import the engine export, or mark the symbol // ${IGNORE_MARK} <reason>. The engine API: ${INDEX_FILE}`);
      }
      return EXIT.ok;
    },
  },
  at: {
    args: '<where> [; <where>...]',
    summary: 'locate anything, one JSON object per line: bar 111, bar 111.3, beat 250, f5665, 1:34.4, line 38, syl 38.5, @marker, any time expression, a range a..b, or lyric text in romaji, Japanese or English. Gives time, frame, bar.beat, beat offset, section, clip, line and syllable with its glyph and phrase. Works on a song folder without video.json',
    options: {
      ...PROJECT_OPT,
      syl: bOpt('add the syllables, glyph units and phrases with times'),
      frames: bOpt('with --syl: times as frames'),
      max: sOpt('most hits of a text query (default 20; add #n to the text to pick one)'),
    },
    async run(a) {
      if (!a.positionals.length) throw new UsageError('at needs a place, for example: bar 111');
      const v = await openView(projectOf(a));
      const o = { syl: a.values.syl === true, frames: a.values.frames === true, max: num(a, 'max', 20) };
      let failed = false;
      for (const query of a.positionals.join(' ').split(';').map((s) => s.trim()).filter(Boolean)) {
        try {
          for (const rec of at(v, query, o)) console.log(JSON.stringify(rec));
        } catch (e) {
          if (!(e instanceof CliError)) throw e;
          failed = true;
          console.log(JSON.stringify({ q: query, error: e.problem.message, fix: e.problem.fix }));
        }
      }
      return failed ? EXIT.error : EXIT.ok;
    },
  },
  scene: {
    args: 'new <name>',
    summary: 'write video/scenes/<name>.ts from the scene template (it renders as it is)',
    options: PROJECT_OPT,
    async run(a) {
      const [sub, name, ...rest] = a.positionals;
      if (sub !== 'new' || !name || rest.length) throw new UsageError('use: pve scene new <name>');
      const ref = findProject(projectOf(a));
      const file = newScene(ref, name);
      console.log(`wrote ${path.join(path.relative(process.cwd(), ref.dir), file)}`);
      console.log(`next: set "scene": "${name}" on a clip in video/video.json, then pve check`);
      return EXIT.ok;
    },
  },
  still: {
    args: '<time|from..to...> | --transition <id> | --note <id...>',
    summary: 'PNG stills at times (seconds or expressions: @marker, lyric:text, clip:id.start, bar:12+2b, f433) or over ranges from..to (at most 240 stills), across an Over transition, or at review notes',
    review: true,
    options: {
      ...PROJECT_OPT, ...SAMPLE_OPT, ...PRECISION_OPT, ...CONSOLE_OPT,
      note: sOpt('review notes (pve notes lists them): ids, a note file id (e866: each of its notes) or globs, comma-separated. One still per note at its time, and a sheet (default <out>/notes_<ids>.png) with a tile per note: the area of the note with --pad px around it, outlined in red'),
      pad: sOpt('with --note: px of the frame around the area of a note (default 64)'),
      before: sOpt('a folder of earlier stills (such as a copy of out/stills): compare each still with the file of the same name there, print the diff line, and write <still>.diff.png (the difference in red). Exit 1 when a still differs'),
      watch: bOpt('after the stills, render them again each time a file of the project video/, the engine or the app changes, until the process is killed (run it as a job: pve job still ... --watch)'),
      out: sOpt('folder of the PNG files (default <project>/out/stills)'),
      step: sOpt('seconds between the stills of a range (default 0.1)'),
      transition: sOpt('also n stills (--count) from the start to the end of this Over transition'),
      count: sOpt('stills of --transition (default 6)'),
      sheet: sOpt('also stitch the stills into a labeled contact sheet grid, this PNG file'),
      cols: sOpt('columns of the sheet (default: the number of stills up to 4, else 2)'),
      crop: sOpt('x,y,w,h in 1920x1080 px: each sheet tile shows that part of the frame, zoomed in whole pixels (makes a sheet, default <out>/sheet_<first time>.png)'),
      figures: bOpt('the figures alone (the scene runs, its picture is not used; the figures it drew are drawn again clean: no post, no grain, one sample) on a transparent ground: still_<time>.figures.png; sheet tiles over a grey checker. docs/ENGINE.md "The figure pass"'),
    },
    async run(a) {
      const tr = typeof a.values.transition === 'string' ? a.values.transition : undefined;
      const noteSel = typeof a.values.note === 'string' ? a.values.note : undefined;
      if (!a.positionals.length && !tr && !noteSel) throw new UsageError('still needs at least one time (or --transition <id>, or --note <id>)');
      useConsole(a);
      const once = async (): Promise<boolean> => {
        const p = await openProject(projectOf(a));
        const o = { ...sampling(a, '1'), fps: p.resolved.fps };
        const step = num(a, 'step', 0.1);
        if (!(step > 0)) throw new UsageError('--step takes a positive number of seconds');
        const dir = path.resolve(str(a, 'out', path.join(p.dir, 'out/stills')));
        const notes = noteSel ? noteTiles(p, noteSel, num(a, 'pad', 64)) : [];
        const times = [...expandTimes(p, a.positionals, step, 240), ...(tr ? transitionTimes(p, tr, num(a, 'count', 6)) : []), ...notes.map((n) => n.t)];
        const figures = a.values.figures === true;
        const items = times.map((t) => ({ t, file: figures ? stillFile(dir, t).replace(/\.png$/, '.figures.png') : stillFile(dir, t) }));
        const crop = typeof a.values.crop === 'string' ? cropRect(a.values.crop) : undefined;
        // a default sheet is named by its first time, so two runs at other times do not write the same file
        const sheetFile = typeof a.values.sheet === 'string' ? path.resolve(a.values.sheet) : crop ? path.join(dir, `sheet_${fileTime(times[0]!)}.png`) : notes.length ? path.join(dir, `notes_${slug(noteSel!)}.png`) : undefined;
        const cols = num(a, 'cols', notes.length ? Math.min(3, times.length) : times.length <= 4 ? times.length : 2);
        const precision = hdrOf(a);
        // a figure still also gets its record (the figures drawn, the pixels shown), so an empty still says why
        const figs: FigureCallInfo[][] = [];
        let recs: FigureRecord[] = [];
        const counts = await withPage(servedId(p), { scale: o.scale, only: onlyOf(p, times), hdr: precision, figures, warm: true }, async (page) => {
          const c = await stills(page, items, o, figs);
          if (figures) {
            recs = items.map((it, i) => ({ t: it.t, figures: figs[i]!, px: figurePx(it.file) }));
            recs.forEach((r, i) => writeFileSync(recordFile(items[i]!.file), JSON.stringify(r) + '\n'));
          }
          if (sheetFile) {
            const first = times.length - notes.length;
            const tiles: SheetTile[] = times.map((t, i) => {
              const tag = figures ? figureTag(recs[i]!) : '';
              const n = i >= first ? notes[i - first]! : undefined;
              return { t, label: (n ? `${n.id}  ` : '') + frameLabel(p, t) + (tag ? `  ${tag}` : ''), ...(n?.crop ? { crop: n.crop } : {}), ...(n?.box ? { box: n.box } : {}) };
            });
            await sheet(page, tiles, cols, sheetFile, o, crop, figures);
          }
          return c;
        });
        let same = true;
        const before = typeof a.values.before === 'string' ? path.resolve(a.values.before) : undefined;
        items.forEach((it, i) => {
          let cmp = '';
          if (before) {
            const old = path.join(before, path.basename(it.file));
            if (!existsSync(old)) cmp = `  before: no ${path.relative(process.cwd(), old)}`;
            else {
              const imA = decodePng(readFileSync(old)), imB = decodePng(readFileSync(it.file));
              const { ok, line } = diffLine(imA, imB, 0, figures);
              same &&= ok;
              const diffFile = it.file.replace(/\.png$/, '.diff.png');
              if (!ok) writeFileSync(diffFile, encodePng(diffPicture(imA, imB)));
              cmp = `  before: ${line}${ok ? '' : `  ${path.relative(process.cwd(), diffFile)}`}`;
            }
          }
          console.log(`${path.relative(process.cwd(), it.file)}  ${frameLabel(p, it.t)}  ${counts[i]} sub-frame${counts[i] === 1 ? '' : 's'}${figures ? `  ${figureLine(recs[i]!)}` : ''}${cmp}`);
        });
        if (sheetFile) console.log(`${path.relative(process.cwd(), sheetFile)}  (${times.length} tiles)`);
        return same;
      };
      if (!a.values.watch) return (await once()) ? EXIT.ok : EXIT.error;
      const ref = findProject(projectOf(a));
      await once().catch((e) => console.log(`FAIL  ${e instanceof Error ? e.message : e}`));
      await watchSources([path.join(ref.dir, 'video'), path.join(ROOT, 'packages/engine/src'), path.join(ROOT, 'app/src')], async (why) => {
        console.log(`\n${new Date().toTimeString().slice(0, 8)}  ${why}`);
        await once().catch((e) => console.log(`FAIL  ${e instanceof Error ? e.message : e}`));
      });
      return EXIT.ok;
    },
  },
  board: {
    review: true,
    args: '<scene-file>',
    summary: 'one PNG of a scene file under the project folder that video.json does not name (e.g. video/scenes/script-board.ts), an exploratory board: type specimen, layout sketch, contact board of candidates. The scene is added to the page as a one-second clip long after the song. --video makes an MP4 of a board that moves (a lab that compares settings in motion)',
    options: {
      ...PROJECT_OPT, ...SAMPLE_OPT,
      out: sOpt('PNG file (default <project>/out/boards/<file>.png)'),
      at: sOpt('seconds into the scene, from 0 to under 1 (default 0.5); with --sheet: a,b,c, one tile each'),
      sheet: sOpt('one labeled contact sheet PNG with a tile for each --at time (a scene that shows another candidate at each time)'),
      cols: sOpt('columns of the sheet (default: the tiles up to 3)'),
      video: sOpt('an MP4 file of the scene from 0 s to --seconds, without sound, at the frame rate of the project (the frames are PNG stills in <file>.frames while it renders)'),
      seconds: sOpt('with --video: the length of the scene and of the file (default 4)'),
    },
    async run(a) {
      const file = a.positionals[0];
      if (!file || a.positionals.length > 1) throw new UsageError('board takes one scene file under the project folder');
      const p = await openProject(projectOf(a));
      const { abs, rel } = resolveBoardFile(p, file);
      const o = { ...sampling(a, '1'), fps: p.resolved.fps };
      const id = slug(path.basename(abs, path.extname(abs)));
      if (typeof a.values.video === 'string') {
        const seconds = num(a, 'seconds', 4), fps = o.fps, n = Math.round(seconds * fps);
        if (!(n >= 1)) throw new UsageError('--seconds takes a length over 0');
        const video = path.resolve(a.values.video), dir = `${video}.frames`;
        const items = Array.from({ length: n }, (_, i) => ({ t: BOARD_T0 + i / fps, file: path.join(dir, `f${String(i).padStart(5, '0')}.png`) }));
        await withPage(servedId(p), { scale: o.scale, only: 'none' }, async (page) => {
          await addBoard(page, `/${rel}`, id, BOARD_T0, seconds);
          await stills(page, items, o);
        });
        // sRGB frames: convert with the BT.709 matrix and tag the stream, as the export does
        const ff = Bun.spawnSync([
          'ffmpeg', '-y', '-hide_banner', '-loglevel', 'error', '-framerate', String(fps), '-i', path.join(dir, 'f%05d.png'),
          '-vf', 'scale=out_color_matrix=bt709,setparams=color_primaries=bt709:color_trc=bt709', '-pix_fmt', 'yuv420p',
          '-color_primaries', 'bt709', '-color_trc', 'bt709', '-colorspace', 'bt709', '-color_range', 'tv',
          '-c:v', 'libx264', '-preset', 'slow', '-crf', '14', '-movflags', '+faststart', video,
        ], { stdout: 'ignore', stderr: 'pipe' });
        if (ff.exitCode !== 0) throw new CliError({ rule: 'board', message: `ffmpeg failed (exit ${ff.exitCode}): ${ff.stderr.toString().trim()}. The frames are in ${path.relative(process.cwd(), dir)}` });
        rmSync(dir, { recursive: true });
        console.log(`${path.relative(process.cwd(), video)}  ${n} frames, ${seconds} s at ${fps} fps`);
        return EXIT.ok;
      }
      if (typeof a.values.sheet === 'string') {
        const ats = str(a, 'at', '0.5').split(',').map(Number);
        if (ats.some((v) => !(v >= 0 && v < 1))) throw new UsageError('--at takes times from 0 to under 1 (the board is a one-second clip), separated by commas');
        const sheetFile = path.resolve(a.values.sheet);
        const tiles: SheetTile[] = ats.map((at, i) => ({ t: BOARD_T0 + at, label: `${i + 1}  --at ${at}` }));
        await withPage(servedId(p), { scale: o.scale, only: 'none' }, async (page) => {
          await addBoard(page, `/${rel}`, id);
          await sheet(page, tiles, num(a, 'cols', Math.min(3, tiles.length)), sheetFile, o);
        });
        console.log(`${path.relative(process.cwd(), sheetFile)}  (${tiles.length} tiles)`);
        return EXIT.ok;
      }
      const out = path.resolve(str(a, 'out', path.join(p.dir, 'out/boards', `${id}.png`)));
      const count = await withPage(servedId(p), { scale: o.scale, only: 'none' }, (page) => renderBoard(page, `/${rel}`, id, out, num(a, 'at', 0.5), o));
      console.log(`${path.relative(process.cwd(), out)}  ${count} sub-frame${count === 1 ? '' : 's'}`);
      return EXIT.ok;
    },
  },
  props: {
    review: true,
    args: '<props-file> [model...]',
    summary: 'a contact sheet of the models of a scene module: one row per model, one tile per view (front, back, side, top, wire) under a neutral studio light on a grid, each labelled with its size in metres and its triangles. The file exports a PropTable through propBoard() of @pve/engine/props as its default scene (see docs/ENGINE.md)',
    options: {
      ...PROJECT_OPT, ...SAMPLE_OPT,
      sheet: sOpt('PNG file (default <project>/out/props/<file>.png)'),
      views: sOpt('views to show, a list of front,back,side,top,wire (default all)'),
      cols: sOpt('columns of the sheet (default: the number of views)'),
      crop: sOpt('x,y,w,h in frame px (1920 x 1080): each tile is that part of the frame, zoomed in whole pixels'),
    },
    async run(a) {
      const [file, ...names] = a.positionals;
      if (!file) throw new UsageError('props takes a scene module under the project folder, then model names (default all)');
      const p = await openProject(projectOf(a));
      const { abs, rel } = resolveBoardFile(p, file);
      const o = { ...sampling(a, '1'), fps: p.resolved.fps };
      const id = slug(path.basename(abs, path.extname(abs)));
      const params: Record<string, unknown> = {};
      if (names.length) params.names = names;
      if (typeof a.values.views === 'string') params.views = a.values.views.split(',').map((s) => s.trim());
      const crop = typeof a.values.crop === 'string' ? cropRect(a.values.crop) : undefined;
      const sheetFile = path.resolve(str(a, 'sheet', path.join(p.dir, 'out/props', `${id}.png`)));
      await withPage(servedId(p), { scale: o.scale, only: 'none' }, async (page) => {
        // the board clip is long enough for any table; tile k is second k of it
        await addBoard(page, `/${rel}`, id, BOARD_T0, 1000, params);
        // the global that propBoard() of @pve/engine/props writes (PROPS_GLOBAL there)
        const info = await page.evaluate(() => Reflect.get(globalThis, '__pveProps') as { views: string[]; models: { name: string; tris: number; size: number[] }[] } | undefined);
        if (!info) throw new UsageError(`${file}: its default export is not a propBoard() of @pve/engine/props`);
        const V = info.views.length;
        const tiles: SheetTile[] = info.models.flatMap((m, i) => info.views.map((v, j) => ({
          t: BOARD_T0 + i * V + j + 0.5,
          label: `${m.name}  ${v}  ${m.size.map((s) => s.toFixed(3)).join(' x ')} m  ${Math.round(m.tris)} tris`,
        })));
        await sheet(page, tiles, num(a, 'cols', V), sheetFile, o, crop);
        for (const m of info.models) console.log(`${m.name.padEnd(16)} ${m.size.map((s) => s.toFixed(3)).join(' x ')} m  ${Math.round(m.tris)} tris`);
      });
      console.log(path.relative(process.cwd(), sheetFile));
      return EXIT.ok;
    },
  },
  rig: {
    // regress compares with approved PNGs made on the default backend
    review: (a) => a.positionals[0] !== 'regress',
    args: '<list|show|sweep|matrix|film|check|cost|diff|regress> [pose[@t]...]',
    summary: 'the rig of a 2D figure, through its board (a project module whose default export is rigBoard() of @pve/engine/rig; default video/scenes/rig.ts). list: poses, settings, renderers and regression frames. show <pose[@t]...>: one tile each, bones, joints, body volumes, cloth grids (cloth that cuts a body as red dots) and layers drawn over the figure. sweep <pose[@t]> <key=a..b[:n] | key=a|b|c>: one tile per value. matrix <pose[@t]...> [--turns n] [--renderers a,b]: one sheet of poses x renderers (rows) x turns (columns: yaw 0, 4/n, ... wrapped to -2..2), the faults of each cell at its time ringed and counted. show, sweep and matrix work on the figure alone, outside the video: --set changes any setting (numbers or named choices such as eyes=wide), --focus <joints> zooms each tile on a part (a face, the hands), --renderer picks a renderer of the figure, --debug side|layer|part tints each draw piece by its tag. film --range a..b: the figure as the scenes of the video draw it, one tile per frame, at its place and size on the picture, the frames before it as bones (--onion n) and its faults ringed. check <pose[@t]> [--to t] or check --range a..b: the faults (over-stretched limb, bone length, hand in the body, sole under the ground, joint jump, planted sole that slides, layer flicker, cloth that cuts into a limb) of a pose over time, or of every figure the scenes of the video draw (rigCapture). A step where the whole figure switches (a cut of the shot, or a pose switch where a third of the joints or more jump in two limbs or more) gives no jump and no slide: the check counts these steps on a summary line (--json: switches). cost <pose[@t]>: ms of the draw, JS and raster, and of the parts in rigPart. diff <a> <b>: how far each joint moved. regress [--approve]: render the regression frames that the figure declares (RigFigure.regress) and compare each with <project>/video/rig/approved/<board>/<name>.png (max diff 0; exit 1 on a failure), or write them (--approve). Approve and compare on the same GPU backend (run regress without PVE_ANGLE, as pve golden)',
    options: {
      ...PROJECT_OPT, ...JSON_OPT,
      rig: sOpt('the board module (default video/scenes/rig.ts)'),
      set: sOpt('settings for every pose: key=v,key=v (numbers or named choices; pve rig list names them)'),
      clean: bOpt('show/sweep/film: the figure alone, without the bones and joints (film: default; matrix: always)'),
      bones: bOpt('film: draw the bones, joints and body volumes over the figure'),
      focus: sOpt('show/sweep: joints to zoom on, such as head or wristR,wristL (pve rig show <pose> names the joints)'),
      pad: sOpt('show/sweep with --focus: units around the joints (default 120)'),
      sheet: sOpt('show/sweep/matrix/film: PNG file (default <project>/out/rig/<sub>.png)'),
      cols: sOpt('show/sweep/film: columns of the sheet (default: the tiles up to 6)'),
      renderer: sOpt('show/sweep: the renderer of the figure (pve rig list names them; default the first)'),
      renderers: sOpt('matrix: renderers, a row each per pose: such as 2d,gpu (default the first)'),
      turns: sOpt('matrix: turns in a row (default 1: the pose\'s own yaw; 8: yaw 0, 0.5, ... 2, -1.5, ... -0.5)'),
      debug: sOpt('show/sweep/matrix: tint each draw piece by its side, its draw layer or its part (side|layer|part)'),
      approve: bOpt('regress: write the approved PNGs instead of comparing'),
      to: sOpt('check: sample the pose from its @t to this time (default @t + 2)'),
      step: sOpt('check/film: seconds between samples (default 1/24 for a pose; with --range one frame)'),
      range: sOpt('check/film: from..to of the video: the figures the scenes draw (default step: one frame)'),
      figure: sOpt('film: the figure to follow, clip#n (default: the one in most frames; the output lists them)'),
      onion: sOpt('film: frames before each tile drawn as bones (default 2)'),
      scale: sOpt('cost: px per unit of the figure (default 0.8)'),
      n: sOpt('cost: draws to average (default 10)'),
    },
    async run(a) {
      const [sub, ...rest] = a.positionals;
      const subs = ['list', 'show', 'sweep', 'matrix', 'film', 'check', 'cost', 'diff', 'regress'];
      if (!sub || !subs.includes(sub)) throw new UsageError(`rig takes a subcommand: ${subs.join(', ')}`);
      const p = await openProject(projectOf(a));
      const { abs, rel } = resolveBoardFile(p, str(a, 'rig', 'video/scenes/rig.ts'));
      const src = `/${rel}`, id = `rig-${slug(path.basename(abs, path.extname(abs)))}`;
      const set = parseSet(typeof a.values.set === 'string' ? a.values.set : undefined);
      const o = { samples: 1, shutter: 0.5, scale: 1, fps: p.resolved.fps };
      const json = a.values.json === true;
      const outFile = (name: string) => path.resolve(str(a, 'sheet', path.join(p.dir, 'out/rig', `${slug(name)}.png`)));
      const page = <T>(fn: (pg: Page) => Promise<T>, only = 'none') => withPage(servedId(p), { scale: 1, only }, fn);
      if (sub === 'list') {
        const info = await page((pg) => rigList(pg, src, id));
        if (json) print(info);
        else {
          console.log(`height ${info.height} units\nposes: ${info.poses.join(', ')}\nrenderers: ${info.renderers.join(', ') || '(one)'}\nregression frames: ${info.regress.map((r) => r.name).join(', ') || 'none'}`);
          console.log(table(Object.entries(info.params).map(([k, v]) => [k, 'choices' in v ? v.choices.join(' | ') : `${v.min}..${v.max}`, v.doc]), ['setting', 'values', 'what']));
          const tun = Object.entries(info.tunables ?? {}).flatMap(([n, o]) => Object.entries(o).filter(([, v]) => typeof v === 'number').map(([k, v]) => [`${n}.${k}`, String(v)]));
          if (tun.length) console.log(`tunables (--set NAME.key=v, sweep NAME.key=a..b):\n${table(tun, ['tunable', 'value'])}`);
        }
        return EXIT.ok;
      }
      const debug = typeof a.values.debug === 'string' ? a.values.debug : undefined;
      if (debug !== undefined && debug !== 'side' && debug !== 'layer' && debug !== 'part') throw new UsageError('--debug takes side, layer or part');
      const look = { ...(debug ? { debug: debug as RigDebug } : {}), ...(typeof a.values.renderer === 'string' ? { renderer: a.values.renderer } : {}) };
      if (sub === 'matrix') {
        if (!rest.length) throw new UsageError('rig matrix takes poses: name or name@seconds');
        const turns = num(a, 'turns', 1), rs = typeof a.values.renderers === 'string' ? a.values.renderers.split(',').map((s) => s.trim()).filter(Boolean) : [undefined];
        if (!Number.isInteger(turns) || turns < 1) throw new UsageError('--turns takes a whole number of 1 or more');
        // yaw k * 4 / n, wrapped to -2..2: 0 front, 1 side, 2 back, -1 the other side
        const yaws = turns === 1 ? [undefined] : Array.from({ length: turns }, (_, k) => { const y = (k * 4) / turns; return +(y > 2 ? y - 4 : y).toFixed(4); });
        const tiles: RigTile[] = rest.flatMap((s) => rs.flatMap((r) => yaws.map((yaw): RigTile => {
          const spec = parseSpec(s, set);
          return { ...spec, set: [...set, ...(yaw === undefined ? [] : [['yaw', yaw] as [string, RigValue]])], faults: true, ...(r ? { renderer: r } : {}), ...(debug ? { debug: debug as RigDebug } : {}) };
        })));
        const out = outFile(`matrix_${rest.join('_')}${set.length ? `_${set.map(([k, v]) => `${k}=${v}`).join('_')}` : ''}`);
        mkdirSync(path.dirname(out), { recursive: true });
        const faults = await page((pg) => rigMatrix(pg, src, id, tiles, yaws.length, out, o));
        if (json) print(tiles.map((tl, i) => ({ tile: tl, faults: faults[i] })));
        else console.log(`${tiles.length} cells, ${faults.filter((f) => f.length).length} with faults (${faults.reduce((k, f) => k + f.length, 0)} faults)\n${path.relative(process.cwd(), out)}`);
        return EXIT.ok;
      }
      if (sub === 'regress') {
        const info = await page((pg) => rigList(pg, src, id));
        if (!info.regress.length) throw new UsageError(`${rel}: the figure declares no regression frames (RigFigure.regress)`);
        const dir = path.join(p.dir, 'video/rig/approved', path.basename(abs, path.extname(abs)));
        const approve = a.values.approve === true;
        const rows = await page((pg) => rigRegress(pg, src, id, info.regress, dir, approve));
        if (json) print(rows);
        else {
          console.log(table(rows.map((r) => [r.name, r.status, r.maxDiff < 0 ? '-' : String(r.maxDiff), r.pixels < 0 ? '-' : String(r.pixels)]), ['frame', 'status', 'max diff', 'px']));
          console.log(`${path.relative(process.cwd(), dir)}: ${approve ? `${rows.length} approved` : rows.every((r) => r.status === 'ok') ? 'regress: pass' : 'regress: FAIL'}`);
        }
        return approve || rows.every((r) => r.status === 'ok') ? EXIT.ok : EXIT.error;
      }
      if (sub === 'show' || sub === 'sweep') {
        let specs: RigSpec[];
        if (sub === 'show') {
          if (!rest.length) throw new UsageError('rig show takes poses: name or name@seconds');
          specs = rest.map((s) => parseSpec(s, set));
        } else {
          if (rest.length !== 2) throw new UsageError('rig sweep takes a pose and a sweep: idle@0 armR=0..2:6 or idle eyes=open|wide');
          const base = parseSpec(rest[0]!, set), sw = parseSweep(rest[1]!);
          specs = sw.values.map((v) => ({ ...base, set: [...set, [sw.key, v] as [string, RigValue]] }));
        }
        const focus = typeof a.values.focus === 'string' ? a.values.focus.split(',').map((s) => s.trim()).filter(Boolean) : undefined;
        const tiles: RigTile[] = specs.map((s) => ({ ...s, ...look, overlay: a.values.clean !== true, ...(focus ? { focus, pad: num(a, 'pad', 120) } : {}) }));
        const out = outFile(sub === 'show' ? `show_${rest.join('_')}` : `sweep_${rest.join('_')}`);
        mkdirSync(path.dirname(out), { recursive: true });
        const nums = await page(async (pg) => {
          await rigTiles(pg, src, id, tiles, specs.map(specLabel), num(a, 'cols', Math.min(6, tiles.length)), out, o);
          return json ? pg.evaluate((ss) => ss.map((s) => (window as unknown as { __pveRig: RigApi }).__pveRig.numbers(s)), specs) : null;
        });
        if (nums) print(specs.map((s, i) => ({ spec: s, probe: nums[i] })));
        console.log(path.relative(process.cwd(), out));
        return EXIT.ok;
      }
      if (sub === 'film') {
        if (typeof a.values.range !== 'string') throw new UsageError('rig film takes --range from..to');
        const times = expandTimes(p, [a.values.range], num(a, 'step', 1 / p.resolved.fps));
        const out = outFile(`film_${a.values.range}`);
        mkdirSync(path.dirname(out), { recursive: true });
        const f = {
          ...(typeof a.values.figure === 'string' ? { figure: a.values.figure } : {}),
          onion: num(a, 'onion', 2), bones: a.values.bones === true, cols: num(a, 'cols', Math.min(6, times.length)), out,
        };
        const r = await page((pg) => rigFilm(pg, src, id, times, o, f), onlyOf(p, times) ?? '');
        if (json) print(r);
        else {
          console.log(`${r.track}: ${times.length} frames, ${r.faults} fault(s)${r.tracks.length > 1 ? `  (figures: ${r.tracks.map((x) => `${x.name} ${x.frames}`).join(', ')})` : ''}`);
          console.log(path.relative(process.cwd(), out));
        }
        return EXIT.ok;
      }
      if (sub === 'check') {
        if (typeof a.values.range === 'string') {
          const step = num(a, 'step', 1 / p.resolved.fps);
          const times = expandTimes(p, [a.values.range], step);
          const r = await page((pg) => rigCaptured(pg, src, id, times, o), onlyOf(p, times) ?? '');
          if (json) print(r);
          else {
            const by = (w: string) => r.switches.filter((s) => s.why === w).length;
            console.log(`${r.figures} figure track(s) on ${r.frames} frames\n${formatIssues(r.issues)}`);
            console.log(`${r.switches.length} whole-figure switch step(s) skipped for jump and slide (cut ${by('cut')}, pose ${by('pose')})`);
          }
          return r.issues.length ? EXIT.error : EXIT.ok;
        }
        if (rest.length !== 1) throw new UsageError('rig check takes one pose (name@t), or --range from..to');
        const spec = parseSpec(rest[0]!, set);
        const issues = await page((pg) => rigCheck(pg, src, id, spec, num(a, 'to', spec.t + 2), num(a, 'step', 1 / 24)));
        if (json) print(issues);
        else console.log(`${specLabel(spec)} .. ${num(a, 'to', spec.t + 2)}\n${formatIssues(issues)}`);
        return issues.length ? EXIT.error : EXIT.ok;
      }
      if (sub === 'cost') {
        if (rest.length !== 1) throw new UsageError('rig cost takes one pose (name@t)');
        const spec = parseSpec(rest[0]!, set), scale = num(a, 'scale', 0.8);
        const r = await page((pg) => rigCost(pg, src, id, spec, scale, num(a, 'n', 10), typeof a.values.renderer === 'string' ? a.values.renderer : undefined));
        if (json) print(r);
        else {
          console.log(`${specLabel(spec)} at ${scale} px/unit: ${r.total.toFixed(2)} ms (draw call ${r.js.toFixed(2)}, raster and GPU ${r.raster.toFixed(2)})`);
          const parts = Object.entries(r.parts).sort((x, y) => y[1] - x[1]);
          if (parts.length) console.log(table(parts.map(([k, v]) => [k, v.toFixed(2)]), ['part', 'ms']));
        }
        return EXIT.ok;
      }
      if (rest.length !== 2) throw new UsageError('rig diff takes two poses (name@t)');
      const [sa, sb] = [parseSpec(rest[0]!, set), parseSpec(rest[1]!, set)];
      const [pa, pb] = await page((pg) => rigNumbers(pg, src, id, [sa, sb]));
      if (json) print({ a: pa, b: pb });
      else console.log(formatDiff(sa, sb, pa!, pb!));
      return EXIT.ok;
    },
  },
  subs: {
    args: '',
    summary: 'the subtitles of the project for YouTube, with the highlight of the player (sung now: yellow, sung before: white, to come: grey; every change is its own cue): <project>/out/subs/<id>.<lang>.<format>, one file per language, upload each as its own track. en: the English words or phrases. ja (a song with a lyric map): two rows, romaji above Japanese. Reads <project>/site/subtitles.json (generates it if missing)',
    options: {
      ...PROJECT_OPT,
      lang: sOpt('languages, such as en,ja (default: all)'),
      format: sOpt('ttml (default), srt, ass, ytt (YouTube timed text, srv3), a list, or all'),
      out: sOpt('folder (default <project>/out/subs)'),
    },
    async run(a) {
      if (a.positionals.length) throw new UsageError('subs takes no arguments');
      const p = await openProject(projectOf(a));
      const ref = { dir: p.dir, id: p.id };
      const file = path.join(ref.dir, 'site/subtitles.json');
      if (!existsSync(file)) {
        console.log(`${path.relative(process.cwd(), file)} is missing; generating site data...`);
        const r = Bun.spawnSync(['bun', 'app/scripts/site-data.ts', ref.id, '--keep-audio'], { cwd: ROOT, stdout: 'pipe', stderr: 'pipe' });
        if (!existsSync(file)) {
          throw new CliError({ rule: 'subs', message: `${path.relative(process.cwd(), file)} does not exist and could not be generated:\n${r.stderr.toString().trim()}`, fix: 'run bun app/scripts/site-data.ts <project>' });
        }
      }
      const subs = JSON.parse(readFileSync(file, 'utf8')) as Subtitles;
      const have = languages(subs);
      const langs = str(a, 'lang', have.join(',')).split(',').map((s) => s.trim()).filter(Boolean);
      const bad = langs.filter((l) => !have.includes(l));
      if (bad.length) throw new UsageError(`no ${bad.join(', ')} subtitles in this project (languages: ${have.join(', ') || 'none'})`);
      const rawFmt = str(a, 'format', 'ttml');
      const fmts = (rawFmt === 'all' ? [...SUB_FORMATS] : rawFmt.split(',').map((s) => s.trim()).filter(Boolean)) as Format[];
      for (const fmt of fmts) {
        if (!(SUB_FORMATS as readonly string[]).includes(fmt)) throw new UsageError(`--format is ttml, srt, ass, ytt or all (got '${fmt}')`);
      }
      const dir = path.resolve(str(a, 'out', path.join(ref.dir, 'out/subs')));
      mkdirSync(dir, { recursive: true });
      for (const format of fmts) {
        for (const lang of langs) {
          const cs = cues(subs, lang, p.resolved.duration);
          const out = path.join(dir, `${ref.id}.${lang}.${format}`);
          writeFileSync(out, render(cs, format, lang));
          console.log(`${path.relative(process.cwd(), out)}  ${cs.length} cues  ${fmtTime(cs[0]?.start ?? 0)} - ${fmtTime(cs[cs.length - 1]?.end ?? 0)}`);
        }
      }
      return EXIT.ok;
    },
  },
  look: {
    review: true,
    args: '[clip...|clips|cuts|from..to...] | --transition <id>',
    summary: 'contact sheet of real frames with time, clip and bar.beat on each tile: the whole song, the named clips, `clips` (one tile per clip), `cuts` (both sides of every cut), times and ranges from..to (a time gives one tile, a range gives tiles spread over it), or an Over transition',
    options: {
      ...PROJECT_OPT, ...SAMPLE_OPT,
      n: sOpt('tiles for the song, each named clip, each range or the transition (default 12; with `clips`: 1)'),
      step: sOpt('seconds between the tiles of a range (instead of --n)'),
      transition: sOpt('--n tiles across this Over transition'),
      cols: sOpt('columns (default 4)'),
      out: sOpt('PNG file (default <project>/out/look/<label>.png)'),
    },
    async run(a) {
      const p = await openProject(projectOf(a));
      const o = { ...sampling(a, '1'), fps: p.resolved.fps };
      const keyword = a.positionals.length === 1 ? a.positionals[0] : undefined;
      const n = num(a, 'n', keyword === 'clips' ? 1 : 12), cols = num(a, 'cols', 4);
      const clips = p.resolved.clips;
      const dt = 1 / p.resolved.fps;
      const tr = typeof a.values.transition === 'string' ? a.values.transition : undefined;
      const perClip = (list: typeof clips) => list.flatMap((c) => Array.from({ length: n }, (_, i) => c.start + ((i + 0.5) * c.dur) / n).map((t, i) => ({ t, label: frameLabel(p, t), head: i === 0 })));
      let tiles: SheetTile[];
      let label: string;
      let only: string | undefined;
      if (keyword === 'cuts') {
        // per cut: a quarter second before, the last frame before, the first frame after, a quarter second after
        tiles = clips.slice(1).flatMap((c) => [c.start - 0.25, c.start - dt, c.start, c.start + 0.25].map((t, i) => ({ t, label: frameLabel(p, t), head: i === 0 })));
        label = 'cuts';
      } else if (keyword === 'clips') {
        tiles = perClip(clips);
        label = 'clips';
      } else if (tr || a.positionals.some((x) => x.includes('..') || !clips.some((c) => c.id === x))) {
        const step = a.values.step === undefined ? undefined : num(a, 'step', 0);
        if (step !== undefined && !(step > 0)) throw new UsageError('--step takes a positive number of seconds');
        const times = [...expandTimes(p, a.positionals, step ?? { n }, 240), ...(tr ? transitionTimes(p, tr, n) : [])];
        tiles = times.map((t) => ({ t, label: frameLabel(p, t) }));
        label = tr ? `transition-${tr}` : a.positionals.join('+');
        only = onlyOf(p, times);
      } else if (a.positionals.length) {
        const unknown = a.positionals.filter((id) => !clips.some((c) => c.id === id));
        if (unknown.length) throw new UsageError(`no clip ${unknown.join(', ')}. Clips: ${clips.map((c) => c.id).join(', ')}`);
        tiles = perClip(a.positionals.map((id) => clips.find((x) => x.id === id)!));
        label = a.positionals.join('+');
        only = a.positionals.join(',');
      } else {
        const d = p.resolved.duration;
        tiles = Array.from({ length: n }, (_, i) => ((i + 0.5) * d) / n).map((t) => ({ t, label: frameLabel(p, t) }));
        label = 'song';
      }
      const out = path.resolve(str(a, 'out', path.join(p.dir, `out/look/${slug(label)}.png`)));
      await withPage(servedId(p), { scale: o.scale, only, warm: true }, (page) => sheet(page, tiles, cols, out, o));
      console.log(`${path.relative(process.cwd(), out)}  (${tiles.length} tiles)`);
      return EXIT.ok;
    },
  },
  probe: {
    review: true,
    args: '<time|from..to...> | --lyrics <clip...>',
    summary: 'named objects (scenes call mark from @pve/engine/marks): list them at times, track one, or crop a fixed box; check that sung syllables are on screen; report cameras and metrics per frame',
    options: {
      ...PROJECT_OPT, ...SAMPLE_OPT, ...JSON_OPT, ...CONSOLE_OPT,
      target: { type: 'string', short: 't', desc: 'mark name or glob to track (box, move, zoomed crop strip); with --metrics: the metric names to show' },
      rect: sOpt('x,y,w,h in frame px: crop this fixed box instead'),
      pad: sOpt('px around the box in the crop strip (default 24)'),
      zoom: sOpt('zoom of the crop strip (default 2)'),
      step: sOpt('seconds between the times of a range (default one frame)'),
      lyrics: bOpt('the arguments are clip ids: check that every sung syllable of them is marked on screen'),
      out: sOpt('PNG of the crop strip (default <project>/out/probe/<target>_<time>.png)'),
      cams: bOpt('the true camera of the picture on each frame (position, yaw/pitch/roll, lens) and its step from the frame before'),
      'all-cams': bOpt('as --cams, for every camera that drew'),
      metrics: bOpt('the values that scenes report (metric from @pve/engine/marks)'),
      jumps: bOpt('with --cams/--metrics: only the frames where a step stands out of its neighbours (a cut, a pop, a jerk)'),
    },
    async run(a) {
      useConsole(a);
      const p = await openProject(projectOf(a));
      const o = { ...sampling(a, '1'), fps: p.resolved.fps };
      if (!a.positionals.length) throw new UsageError(a.values.lyrics ? 'probe --lyrics needs clip ids' : 'probe needs at least one time (or from..to)');
      const clips = p.resolved.clips;

      if (a.values.lyrics) {
        const unknown = a.positionals.filter((id) => !clips.some((c) => c.id === id));
        if (unknown.length) throw new UsageError(`no clip ${unknown.join(', ')}. Clips: ${clips.map((c) => c.id).join(', ')}`);
        let ghost = 0, noFrame = 0;
        const items = a.positionals.flatMap((id) => {
          const c = clips.find((x) => x.id === id)!;
          const got = lyricTargets(p, c.start, c.end);
          ghost += got.ghost;
          noFrame += got.noFrame;
          return got.sung.map((s) => ({ ...s, clip: id }));
        });
        const ms = await withPage(servedId(p), { scale: o.scale, only: a.positionals.join(','), warm: true }, (page) => marksAt(page, items.map((s) => s.t), o));
        const checks: LyricCheck[] = items.map((s, i) => ({ t: s.t, clip: s.clip, syl: s.syl, word: s.word, state: judgeSyllable(ms[i]!, s.syl, s.word) }));
        const bad = checks.filter((c) => c.state !== 'shown');
        if (a.values.json) print(checks);
        else {
          if (bad.length) console.log(table(bad.map((c) => [fmtTime(c.t), c.clip, fmtBarBeat(p.timing, c.t), c.syl, c.word, c.state]), ['time', 'clip', 'bar', 'syl', 'word', 'state']));
          const skipped = [ghost ? `${ghost} sync-only` : '', noFrame ? `${noFrame} with no frame in the clip` : ''].filter(Boolean);
          console.log(`${bad.length ? 'FAIL' : 'ok'}  ${checks.length - bad.length}/${checks.length} sung syllables marked on screen${skipped.length ? ` (not checked: ${skipped.join(', ')})` : ''}`);
        }
        return bad.length ? EXIT.error : EXIT.ok;
      }

      const step = num(a, 'step', 1 / p.resolved.fps);
      if (!(step > 0)) throw new UsageError('--step takes a positive number of seconds');
      const times = expandTimes(p, a.positionals, step);
      const only = onlyOf(p, times);

      if (a.values.cams || a.values['all-cams'] || a.values.metrics) {
        const wantCams = !!(a.values.cams || a.values['all-cams']);
        const frames = await withPage(servedId(p), { scale: o.scale, only, warm: true }, (page) => framesAt(page, times, o, wantCams));
        const onlyJumps = a.values.jumps === true;
        const f3 = (v: number) => v.toFixed(3), f2 = (v: number) => v.toFixed(2);
        const report: unknown[] = [];
        let flagged = 0;
        if (wantCams) {
          // the series: the camera of the picture, and with --all-cams every camera by its id
          const series = new Map<string, (CamRecord | null | undefined)[]>();
          series.set('main', frames.map((f) => mainCamera(f.cams)));
          if (a.values['all-cams']) {
            const ids = [...new Set(frames.flatMap((f) => f.cams.filter((c) => c.kind !== 'quad').map((c) => c.id)))];
            for (const id of ids) series.set(`cam${id}`, frames.map((f) => f.cams.find((c) => c.id === id)));
          }
          for (const [name, list] of series) {
            const steps = list.map((c, i) => { const prev = list[i - 1]; return c && prev ? camStep(prev, c) : null; });
            const flags = (['dpos', 'dturn', 'droll', 'dlens'] as const).map((k) => jumps(steps.map((s) => (s ? s[k] : null)), JUMP_FLOOR[k]));
            const rows = list.map((c, i) => {
              const s = steps[i];
              // across a switch of camera the place and the lens of the two cameras do not compare (an orthographic camera stands anywhere on its axis)
              const why = [...(['pos', 'turn', 'roll', 'lens'] as const).filter((n, k) => flags[k]![i] && !(s?.switched && (n === 'pos' || n === 'lens'))), ...(s?.switched ? ['switch'] : [])];
              return { t: frames[i]!.t, cam: c, step: s, jump: why };
            });
            const shown = onlyJumps ? rows.filter((r) => r.jump.length) : rows;
            flagged += rows.filter((r) => r.jump.length).length;
            report.push({ series: name, rows: shown });
            if (a.values.json) continue;
            console.log(`${name}  (${rows.filter((r) => r.jump.length).length} jumps in ${rows.length} frames)`);
            if (shown.length) console.log(table(shown.map((r) => [
              fmtTime(r.t), r.cam ? `${r.cam.clip} #${r.cam.id} ${r.cam.kind}` : '-',
              ...(r.cam ? [...r.cam.pos.map(f2), f2(r.cam.yaw), f2(r.cam.pitch), f2(r.cam.roll), r.cam.kind === 'persp' ? `${f2(r.cam.lens)}deg` : `${f2(r.cam.lens)}m`, f2(r.cam.persp)] : ['', '', '', '', '', '', '', '']),
              r.step ? f3(r.step.dpos) : '', r.step ? f3(r.step.dturn) : '', r.step ? `${f2(100 * r.step.dlens)}%` : '', r.jump.join(','),
            ]), ['time', 'camera', 'x', 'y', 'z', 'yaw', 'pitch', 'roll', 'lens', 'persp', 'dpos m', 'dturn deg', 'dlens', 'jump']));
          }
        }
        if (a.values.metrics) {
          const match = typeof a.values.target === 'string' ? nameMatcher(a.values.target) : () => true;
          const names = [...new Set(frames.flatMap((f) => f.metrics.filter((m) => match(m.name)).map((m) => `${m.clip}:${m.name}`)))];
          for (const key of names) {
            const list = frames.map((f) => f.metrics.find((m) => `${m.clip}:${m.name}` === key));
            const steps = list.map((m, i) => { const prev = list[i - 1]; return m && prev && m.v.length === prev.v.length ? Math.hypot(...m.v.map((v, k) => v - prev.v[k]!)) : null; });
            const flags = jumps(steps, JUMP_FLOOR.metric);
            const rows = list.map((m, i) => ({ t: frames[i]!.t, v: m ? m.v : null, step: steps[i], jump: flags[i]! }));
            const shown = onlyJumps ? rows.filter((r) => r.jump) : rows;
            flagged += rows.filter((r) => r.jump).length;
            report.push({ metric: key, rows: shown });
            if (a.values.json) continue;
            console.log(`${key}  (${rows.filter((r) => r.jump).length} jumps in ${rows.length} frames)`);
            if (shown.length) console.log(table(shown.map((r) => [fmtTime(r.t), r.v ? r.v.map((v) => v.toPrecision(6)).join(' ') : '-', r.step === null ? '' : r.step.toPrecision(4), r.jump ? 'JUMP' : '']), ['time', 'value', 'step', 'jump']));
          }
          if (!names.length && !a.values.json) console.log('no metrics: no scene called metric() in these frames');
        }
        if (a.values.json) print(report);
        else if (onlyJumps) console.log(`${flagged} jumps`);
        return EXIT.ok;
      }
      const target = typeof a.values.target === 'string' ? a.values.target : undefined;
      const fixed = typeof a.values.rect === 'string' ? a.values.rect.split(',').map(Number) : undefined;
      if (fixed && (fixed.length !== 4 || fixed.some((v) => !Number.isFinite(v)))) throw new UsageError('--rect takes x,y,w,h in frame px');
      const pad = num(a, 'pad', 24), zoom = num(a, 'zoom', 2);

      await withPage(servedId(p), { scale: o.scale, only, warm: true }, async (page) => {
        const ms = await marksAt(page, times, o);
        if (!target && !fixed) {
          // list every mark of each time
          if (a.values.json) { print(times.map((t, i) => ({ t, marks: ms[i] }))); return; }
          times.forEach((t, i) => {
            console.log(`${frameLabel(p, t)}  (${ms[i]!.length} marks)`);
            // marks come in the order the scenes call mark(): a scene marks a thing as it draws it, so a later mark lies over an earlier one
            if (ms[i]!.length) console.log(table(ms[i]!.map((m, k) => [String(k), m.name, m.clip, ...[m.x, m.y, m.w, m.h].map((v) => v.toFixed(1)), frameState([m.x, m.y, m.w, m.h])]), ['order', 'name', 'entry', 'x', 'y', 'w', 'h', 'frame']));
          });
          return;
        }
        const match = target ? nameMatcher(target) : () => false;
        const boxes = ms.map((list) => (fixed ? (fixed as Rect) : union(list.filter((m) => match(m.name)))));
        const rows = times.map((t, i) => {
          const b = boxes[i], prev = boxes[i - 1];
          return { t, box: b, n: fixed ? null : ms[i]!.filter((m) => match(m.name)).length, dx: b && prev ? b[0] - prev[0] : null, dy: b && prev ? b[1] - prev[1] : null };
        });
        // one crop size for the strip: the union of every box, padded, clamped to the frame
        const all = boxes.filter(Boolean) as Rect[];
        const tiles = times.map((t, i) => {
          const b = boxes[i];
          if (!b) return { t, rect: null, label: frameLabel(p, t) };
          const w = Math.min(1920, Math.max(...all.map((r) => r[2])) + 2 * pad), h = Math.min(1080, Math.max(...all.map((r) => r[3])) + 2 * pad);
          const x = Math.max(0, Math.min(1920 - w, b[0] + b[2] / 2 - w / 2)), y = Math.max(0, Math.min(1080 - h, b[1] + b[3] / 2 - h / 2));
          return { t, rect: [x, y, w, h] as Rect, label: frameLabel(p, t) };
        });
        const out = path.resolve(str(a, 'out', path.join(p.dir, `out/probe/${slug(target ?? 'rect')}_${fileTime(times[0]!)}.png`)));
        await cropStrip(page, tiles, zoom, out, o);
        if (a.values.json) print({ out, rows });
        else {
          console.log(table(rows.map((r) => [fmtTime(r.t), clipAt(p, r.t)?.id ?? '-', r.n === null ? '' : String(r.n), ...(r.box ? r.box.map((v) => v.toFixed(1)) : ['-', '-', '-', '-']), r.dx === null ? '' : r.dx.toFixed(1), r.dy === null ? '' : r.dy.toFixed(1), r.box ? frameState(r.box) : 'none']), ['time', 'clip', 'n', 'x', 'y', 'w', 'h', 'dx', 'dy', 'frame']));
          console.log(path.relative(process.cwd(), out));
        }
      });
      return EXIT.ok;
    },
  },
  motion: {
    review: true,
    args: '<from..to...>',
    summary: 'motion graphs: render each frame of a range and draw how one thing moves, under the music. Without --of: list the things that move in the range (the camera of the picture, each camera, each marked object, each metric) and what each stem of the song does there. With --of: one PNG with a panel per channel: the value (left axis), its rate of change per second (right axis), the clips, the bars, camera switches and jumps (a step that stands out of its neighbours); audio lanes (env:, onset:, stems) on the same time axis. Read the PNG to judge easing, overshoot, stops and pops, and whether the picture moves with the music',
    options: {
      ...PROJECT_OPT, ...SAMPLE_OPT, ...JSON_OPT,
      of: sOpt('the things to graph, comma-separated: cam (the camera of the picture), cam:<id>, mark:<name|glob>, metric:<name|glob>, a bare name or glob (marks, else metrics); and the song (generated/features.json): env:<name|glob> (an envelope), onset:<name|glob> (an onset list), stems (every onset list and stem envelope). Audio alone renders no frames. Without --of: list the things that move'),
      channels: sOpt('only these channels, comma-separated (cam: x,y,z,yaw,pitch,roll,fx,fy,fz,lens,speed,turn; mark: cx,cy,w,h, and for a 3D object (markObject) wx,wy,wz,yaw,pitch,roll,dist; metric: value or x,y,z,w)'),
      step: sOpt('seconds between the times (default one frame; at most 600 times)'),
      all: bOpt('the list also shows the things that do not move'),
      out: sOpt('PNG of the graph (default <project>/out/motion/<of>_<time>.png)'),
    },
    async run(a) {
      const p = await openProject(projectOf(a));
      const o = { ...sampling(a, '1'), fps: p.resolved.fps };
      if (!a.positionals.some((x) => x.includes('..'))) throw new UsageError('motion needs a range: from..to (both ends can be expressions)');
      const step = num(a, 'step', 1 / p.resolved.fps);
      if (!(step > 0)) throw new UsageError('--step takes a positive number of seconds');
      const times = expandTimes(p, a.positionals, step, 600);
      const sels = str(a, 'of', '').split(',').map((s) => s.trim()).filter(Boolean);
      const t0 = times[0]!, t1 = times[times.length - 1]!;
      // audio selectors read generated/features.json (no frames needed); the others read the rendered frames
      const feats = p.song.features as unknown as FeatureData;
      const lanesOf = (sel: string) => audioLanes(feats, sel, t0, t1);
      const audioSels = sels.filter((s) => lanesOf(s) !== null), frameSels = sels.filter((s) => lanesOf(s) === null);
      const lanes = audioSels.flatMap((sel) => {
        const found = lanesOf(sel)!;
        if (!found.length) throw new CliError({ rule: 'motion', message: `'${sel}' names no envelope or onset list of this song`, fix: `envelopes: ${Object.keys(feats.envelopes).join(', ')}; onsets: ${Object.keys(feats.onsets).join(', ')}` });
        return found;
      });
      const wantCams = !sels.length || frameSels.some((s) => s === 'cam' || s.startsWith('cam:'));
      const range = `${fmtTime(t0)}..${fmtTime(t1)}`;
      const unitOf = (u: string) => (u ? ` ${u}` : '');
      const pick = str(a, 'channels', '').split(',').map((s) => s.trim()).filter(Boolean);
      const out = path.resolve(str(a, 'out', path.join(p.dir, `out/motion/${slug(sels.join('+'))}_${fileTime(t0)}.png`)));
      // one page renders the frames and then draws the graph
      const { frames, tracks } = await withPage(servedId(p), { scale: o.scale, only: onlyOf(p, times), warm: true }, async (page) => {
        const frames = sels.length && !frameSels.length ? [] : await framesAt(page, times, o, wantCams);
        if (!sels.length) return { frames, tracks: [] as Track[] };
        const tracks: Track[] = frameSels.flatMap((sel) => {
          const found = selectTracks(frames, sel);
          if (!found.length) {
            const known = candidates(frames).map((c) => c.of);
            throw new CliError({ rule: 'motion', message: `'${sel}' is not in ${range}`, fix: known.length ? `use one of: ${known.slice(0, 20).join(', ')}${known.length > 20 ? ', …' : ''} (pve motion <range> lists them; env:<name>, onset:<name> and stems graph the song's audio)` : 'no camera, mark or metric in these frames' });
          }
          return found;
        });
        const panels = tracks.flatMap((tr) => tr.channels.filter((c) => !pick.length || pick.includes(c.name)).map((c) => ({ tr, c })));
        if (!panels.length && !lanes.length) throw new UsageError(`--channels: none of ${pick.join(', ')} in ${tracks.map((tr) => `${tr.of} (${tr.channels.map((c) => c.name).join(',')})`).join('; ')}`);
        const { downbeats, beats } = p.timing;
        await drawGraph(page, {
          title: `${p.id}  ${sels.join(', ')}  ${range}  (${times.length} frames, step ${+step.toFixed(4)} s)`,
          t: times,
          panels: [
            ...lanes.map((l) => ({ label: l.label, unit: l.kind === 'onset' ? 'onsets' : l.kind === 'pitch' ? 'pitch 0..1 (0 = no note)' : 'envelope 0..1', v: [], vel: [], jump: [], brk: [], audio: { kind: l.kind, pts: l.pts } })),
            ...panels.map(({ tr, c }) => ({ label: tracks.length > 1 || lanes.length ? `${tr.of} ${c.name}` : c.name, unit: c.unit, v: c.v, vel: c.vel, jump: c.jump, brk: c.brk })),
          ],
          events: tracks.flatMap((tr) => tr.events),
          clips: p.resolved.clips.filter((c) => c.end > t0 && c.start < t1).map((c) => ({ id: c.id, start: c.start, end: c.end })),
          bars: downbeats.flatMap((t, i) => (t >= t0 && t <= t1 ? [{ t, n: i + 1 }] : [])),
          beats: beats.filter((t) => t >= t0 && t <= t1),
        }, out);
        return { frames, tracks };
      });

      if (!sels.length) {
        const list = candidates(frames);
        const shown = a.values.all ? list : list.filter((c) => c.moves.length);
        const audio = lanesOf('stems')!;
        if (a.values.json) { print({ times: times.length, step, things: shown, audio: audio.map((l) => ({ of: l.label, summary: audioSummary(l) })) }); return EXIT.ok; }
        console.log(`${range}: ${times.length} frames, step ${+step.toFixed(4)} s`);
        if (shown.length) console.log(table(shown.map((c) => [c.of, `${c.frames}/${times.length}`, c.switches ? String(c.switches) : '', c.moves.length ? c.moves.map((m) => `${m.channel} ${+m.range.toPrecision(3)}${unitOf(m.unit)}`).join(', ') : 'still']), ['--of', 'frames', 'switches', 'travel (max - min, across switches)']));
        const still = list.length - list.filter((c) => c.moves.length).length;
        if (!list.length) console.log('nothing to graph: no camera rendered, and no scene called mark() or metric() in these frames');
        else if (still && !a.values.all) console.log(`${still} things do not move (--all lists them)`);
        if (audio.length) console.log(`the song in this range (generated/features.json):\n${table(audio.map((l) => [l.label, audioSummary(l)]), ['--of', 'activity'])}`);
        return EXIT.ok;
      }
      if (a.values.json) {
        print({ out, t: times, audio: lanes.map((l) => ({ of: l.label, kind: l.kind, summary: audioSummary(l), pts: l.pts })), tracks: tracks.map((tr) => ({ of: tr.of, events: tr.events, channels: tr.channels.filter((c) => !pick.length || pick.includes(c.name)).map((c) => ({ ...c, summary: summarize(times, c) })) })) });
        return EXIT.ok;
      }
      for (const l of lanes) console.log(`${l.label}  ${audioSummary(l)}`);
      for (const tr of tracks) {
        console.log(`${tr.of}${tr.events.length ? `  (${tr.events.length} camera switches: ${tr.events.map((e) => `${fmtTime(e.t)} ${e.label}`).join(', ')})` : ''}`);
        console.log(table(tr.channels.filter((c) => !pick.length || pick.includes(c.name)).map((c) => {
          const s = summarize(times, c);
          if (!s) return [c.name, c.unit, 'not present', '', '', ''];
          const f = (v: number) => String(+v.toPrecision(4));
          return [c.name, c.unit, `${f(s.min)} .. ${f(s.max)}`, `${f(s.peak)}${unitOf(c.unit)}/s`, fmtTime(s.peakAt), s.jumps.length ? `${s.jumps.length}: ${s.jumps.slice(0, 4).map(fmtTime).join(' ')}${s.jumps.length > 4 ? ' …' : ''}` : ''];
        }), ['channel', 'unit', 'min .. max', 'peak d/dt', 'at', 'jumps']));
      }
      console.log(path.relative(process.cwd(), out));
      return EXIT.ok;
    },
  },
  bench: {
    args: '[clip...|effect...]',
    summary: `GPU benchmarks: every effect and clip, or the named clips and effects; prints scene cost against the ${(1000 / 60).toFixed(1)} ms preview budget; appends to out/bench/results.jsonl (local), or with --record to the tracked bench/results.jsonl`,
    options: {
      ...PROJECT_OPT,
      compare: sOpt('compare with the records of this commit (or `last`: the newest earlier run) of the same machine, scale and project; marks changes over 10 % and over the spread'),
      n: sOpt('measured frames per benchmark (default 30)'),
      'no-scenes': bOpt('effects only: no scene benchmarks'),
      scale: sOpt('output scale (default 1; the budget table shows at scale 1 only)'),
      dry: bOpt('print the results, append nothing'),
      out: sOpt('JSONL file to append to (default out/bench/results.jsonl; with --record bench/results.jsonl)'),
      record: bOpt('a reference run: append to the tracked bench/results.jsonl (one run at the end of each phase, and the entry of a new effect)'),
      board: sOpt('file,file[#Class]: also benchmark scene files that video.json does not name (as pve board; each exported scene class, or the named one), and only those when no other name is given'),
    },
    async run(a) {
      const p = await openProject(projectOf(a));
      // --board: scene files under the project folder that video.json does not name (as `pve board`), benchmarked as scene.<file name>
      const boards = typeof a.values.board === 'string' ? a.values.board.split(',').flatMap((file) => {
        const [cleanPath, exp] = file.trim().split('#');
        const { abs, rel } = resolveBoardFile(p, cleanPath!);
        if (exp) {
          return [{ src: `/${rel}#${exp}`, id: slug(exp) }];
        }
        const content = readFileSync(abs, 'utf8');
        const classes = [...content.matchAll(/export\s+class\s+([A-Za-z0-9_]+)\s+extends/g)].map((m) => m[1]!);
        if (classes.length) {
          return classes.map((c) => ({ src: `/${rel}#${c}`, id: slug(c) }));
        }
        return [{ src: `/${rel}`, id: slug(path.basename(abs, path.extname(abs))) }];
      }) : [];
      await runBench({
        project: servedId(p),
        names: a.positionals,
        clipIds: p.resolved.clips.map((c) => c.id),
        n: num(a, 'n', 30),
        scenes: !a.values['no-scenes'],
        scale: num(a, 'scale', 1),
        dry: a.values.dry === true,
        compareRef: typeof a.values.compare === 'string' ? a.values.compare : undefined,
        out: typeof a.values.out === 'string' ? path.resolve(a.values.out) : undefined,
        record: a.values.record === true,
        boards,
      });
      // (a scene over the budget is not an error: the table says OVER BUDGET, the agent decides)
      return EXIT.ok;
    },
  },
  perf: {
    args: '[clip...]',
    summary: 'real-time playback: plays the clips (all without names) one frame per animation frame, as the live preview does, with the software 2D canvas of every headless render; prints the CPU time of each render, the interval between frames, frames that missed a display refresh and the fps reached',
    options: {
      ...PROJECT_OPT, ...JSON_OPT,
      from: sOpt('start: seconds or a time expression (bar:12)'),
      to: sOpt('end: seconds or a time expression'),
      step: sOpt('play every n-th frame (default 1)'),
      profile: bOpt('add the functions with the most CPU self time per clip, and with the most total time (with their callees)'),
      top: sOpt('with --profile: the number of functions in each list (default 15 self, 30 total)'),
      'gpu-canvas': bOpt('the GPU 2D canvas of the live preview instead of the software canvas, to compare'),
      draws: bOpt('add, per frame, the render calls, the draw calls (and those into shadow maps) and the program lookups of three by cause (lightsStateVersion: the set of lights changed between two renders; instancing: one material drew a mesh and an instanced mesh in turn). Also lists the programs that a frame of the walk compiled or used for the first time (the GPU links a program at its first draw), each with its material and the source files of the call: warm these at load. The counters cost time: do not read times from such a run'),
      frames: bOpt('list every frame'),
      slow: sOpt('list only the frames whose CPU time or interval is at least this many ms'),
    },
    async run(a) {
      const p = await openProject(projectOf(a));
      const all = p.resolved.clips;
      const unknown = a.positionals.filter((id) => !all.some((c) => c.id === id));
      if (unknown.length) throw new UsageError(`no clip ${unknown.join(', ')}. Clips: ${all.map((c) => c.id).join(', ')}`);
      const fromTime = a.values.from !== undefined ? timeOf(p, str(a, 'from', '0')) : undefined;
      const toTime = a.values.to !== undefined ? timeOf(p, str(a, 'to', 'end')) : undefined;
      const selected = a.positionals.length ? all.filter((c) => a.positionals.includes(c.id)) : all;
      const clips = selected.map((c) => {
        const s = fromTime !== undefined ? Math.max(c.start, fromTime) : c.start;
        const e = toTime !== undefined ? Math.min(c.end, toTime) : c.end;
        return { id: c.id, start: s, end: e };
      }).filter((c) => c.end > c.start);
      if (!clips.length) throw new UsageError(`no clip active in range ${fromTime ?? 0}..${toTime ?? 'end'}`);
      const showFrames = a.values.frames === true || a.values.slow !== undefined;
      const res = await runPerf({
        project: servedId(p), clips, fps: p.resolved.fps, step: num(a, 'step', 1),
        profile: a.values.profile === true, gpuCanvas: a.values['gpu-canvas'] === true, draws: a.values.draws === true,
        frames: showFrames, ...(a.values.top !== undefined ? { top: num(a, 'top', 15) } : {}),
      });
      if (a.values.json) print(res);
      else {
        const f = (s: { median: number; p90: number; max: number }) => `${s.median.toFixed(1)} / ${s.p90.toFixed(1)} / ${s.max.toFixed(1)}`;
        console.log(table(res.rows.map((r) => [r.clip, String(r.frames), r.fps.toFixed(1), String(r.missed), f(r.cpu), f(r.interval), r.worst.map(([t, ms, tag]) => `${fmtTime(t)} ${ms}${tag ? ` (${tag})` : ''}`).join(', ')]), ['clip', 'frames', 'fps', 'missed', 'cpu med/p90/max', 'interval med/p90/max', 'longest intervals']));
        console.log(`ms; display refresh ${res.refreshMs} ms (${(1000 / res.refreshMs).toFixed(0)} Hz); missed: an interval over 1.5 refreshes`);
        if (showFrames) {
          const slowThreshold = a.values.slow !== undefined ? (typeof a.values.slow === 'string' && a.values.slow !== '' ? Number(a.values.slow) : 1.5 * res.refreshMs) : 0;
          for (const r of res.rows) {
            if (!r.detail) continue;
            const filtered = r.detail.filter((d) => d.cpu >= slowThreshold || d.interval >= slowThreshold || slowThreshold === 0);
            if (filtered.length) {
              console.log(`\n${r.clip}: frames${slowThreshold > 0 ? ` >= ${slowThreshold} ms` : ''} (${filtered.length} frames)`);
              console.log(table(filtered.map((d) => [
                String(d.n),
                fmtTime(d.t),
                d.cpu.toFixed(1),
                d.interval.toFixed(1),
                d.cpu > 1.5 * res.refreshMs ? 'SLOW' : d.missed ? 'MISSED' : 'OK',
                d.tag ?? '',
              ]), ['frame', 'time', 'cpu ms', 'interval ms', 'status', 'tag']));
            }
          }
        }
        for (const r of res.rows) if (r.counts) console.log(`\n${r.clip}: per frame ${r.counts.renders} renders, ${r.counts.draws} draws (${r.counts.shadowDraws} into shadow maps); program lookups: ${r.counts.lookups.map(([k, n]) => `${k} ${n}`).join(', ') || 'none'}${r.counts.compiled.map((c) => `\n  compiled in the walk at ${c}`).join('')}${r.counts.linked.map((c) => `\n  first used in the walk at ${c}`).join('')}`);
        for (const r of res.rows) if (r.hot) console.log(`\n${r.clip}: CPU self time (ms, whole walk)\n${table(r.hot.map(([fn, file, ms]) => [ms.toFixed(1), fn, file]), ['ms', 'function', 'where'])}`);
        for (const r of res.rows) if (r.total) console.log(`\n${r.clip}: CPU total time, with callees (ms, whole walk)\n${table(r.total.map(([fn, file, ms]) => [ms.toFixed(1), fn, file]), ['ms', 'function', 'where'])}`);
      }
      return EXIT.ok;
    },
  },
  live: {
    args: '[time...]',
    summary: 'the cost of the studio as a person sees it: loads the studio page (every clip, timeline, transport, panes) in a headed Chrome with the GPU 2D canvas, plays from each time (default: the start of each clip) and prints the profile of its performance pane (fps, frame time, JS of the render, WebGL GPU time, JS self and total time; saved to <project>/out/perf/). Use it when the studio plays slower than pve perf says',
    options: {
      ...PROJECT_OPT, ...JSON_OPT,
      seconds: sOpt('seconds of playback per pass (default 5)'),
      angle: sOpt('ANGLE backend of the Chrome (default: PVE_ANGLE, else the platform default; the studio of most users: d3d11, or gl)'),
      headless: bOpt('no window: headless Chrome paces and composites frames differently from a window, so use it only to compare'),
      url: sOpt('a running dev server (such as http://localhost:5173); default: a private one'),
      trace: bOpt('add a pass with a Chrome trace: busy time of the Chrome threads and the top events of the GPU process (Canvas2D and DOM raster, WebGL) and of the renderer main thread'),
      paint: bOpt('add a pass with invalidation tracking: layouts and paints per frame and the page elements that invalidate them (a readout or a pane that changes the DOM every frame)'),
      ops: bOpt('add a pass that counts the Canvas2D calls per frame on the engine canvases, by method and by calling source line'),
      flags: sOpt('more Chrome flags, separated by spaces, in quotes (such as "--enable-gpu-rasterization --use-skia-graphite"): to compare a Chrome setting. Also PVE_CHROME_FLAGS for every command'),
    },
    async run(a) {
      if (typeof a.values.flags === 'string') process.env.PVE_CHROME_FLAGS = a.values.flags;
      const p = await openProject(projectOf(a));
      const times = a.positionals.length ? a.positionals.map((s) => timeOf(p, s)) : p.resolved.clips.map((c) => c.start + 0.5);
      const seconds = num(a, 'seconds', 5);
      if (!(seconds > 0)) throw new UsageError('--seconds takes a number over 0');
      const runs = await runLive({
        project: servedId(p), times, seconds, angle: liveAngle(typeof a.values.angle === 'string' ? a.values.angle : undefined),
        headless: a.values.headless === true, url: typeof a.values.url === 'string' ? a.values.url : undefined,
        trace: a.values.trace === true, paint: a.values.paint === true, ops: a.values.ops === true,
      });
      if (a.values.json) print(runs);
      else console.log(formatLive(runs));
      return EXIT.ok;
    },
  },
  render: {
    args: '',
    summary: 'MP4 of a range or the whole video: lossless segments per clip first, then one encode (NVENC on the GPU by default); writes frames.jsonl and a render record (out/bench/results.jsonl)',
    options: {
      ...PROJECT_OPT, ...SAMPLE_OPT,
      from: sOpt('start: seconds or a time expression (default 0)'),
      to: sOpt('end: seconds or a time expression (default the end of the song)'),
      name: sOpt('render folder out/render/<name>/ (default <from>_<to> for a range, else full, 4k at --scale 2, or <height>p). The master names (full, 4k, <height>p) take only the whole edit at their own scale'),
      clips: sOpt('render the segments of these clips (comma-separated) of the render --name again, then encode. It keeps the fps and scale of the job, and the range of a job that is not a master'),
      resume: bOpt('render the segments of the render --name that are not complete, then encode. It keeps the frames and settings of the job (render.json): a different --samples, --shutter, --fps or --scale is an error'),
      'no-encode': bOpt('render the segments only, no MP4'),
      'encode-only': bOpt('render nothing: encode the segments of the render --name'),
      frames: sOpt('root folder of the segments (default PVE_FRAMES, else out/render/<name>/frames): the segments go to <root>/<project>/<name>'),
      fps: sOpt('frames per second (default video.json)'),
      'segment-codec': sOpt('codec of the lossless segments: ffv1 (default), x264 or nvenc'),
      webcodecs: bOpt('the pages encode H.264 with WebCodecs: the segments and the MP4 copy that stream (no lossless segments, no second encode)'),
      encoder: sOpt('nvenc (H.264 on the GPU, default) or x264 (on the CPU, about 3 times slower)'),
      quality: sOpt('constant quality: NVENC -cq, x264 -crf (default 16)'),
      preset: sOpt('x264 preset (default slow)'),
      x264: sOpt('x264 parameters (default aq-mode=3)'),
      workers: sOpt('Chrome pages that render at the same time (default 2)'),
      chunk: sOpt('frames that a page renders per request (default 8)'),
      'mem-gb': sOpt('GB of finished frames that may wait for the segment writer before the pages pause (default 1)'),
      noaudio: bOpt('no audio track (default: the song mix, AAC)'),
      out: sOpt('MP4 file (default out/render/<name>/<project>-<name>.mp4). The encode writes a temporary file next to it and replaces it only after a check'),
      headed: bOpt('show the Chrome windows'),
      'progress-json': bOpt('print PROGRESS: <json> lines (frames, fps, eta, clips) for a UI'),
      'first-frame': sOpt('after the encode, replace frame 0 of the MP4 with this image (thumbnail, as pve first-frame)'),
    },
    async run(a) {
      const p = await openProject(projectOf(a));
      const id = servedId(p);
      const o = sampling(a, '1');
      const ranged = a.values.from !== undefined || a.values.to !== undefined;
      const fromExpr = str(a, 'from', '0'), toExpr = str(a, 'to', 'end');
      const defaultName = ranged ? `${fromExpr}_${toExpr}` : renderName(o.scale);
      const name = slug(str(a, 'name', defaultName));
      const dir = path.join(p.dir, 'out/render', name);
      const redo = typeof a.values.clips === 'string' ? a.values.clips.split(',').map((s) => s.trim()).filter(Boolean) : undefined;
      const mode = redo ? 'clips' : a.values.resume ? 'resume' : 'new';
      if (redo && a.values.resume) throw new UsageError('give --clips or --resume, not both');
      const segCodec = str(a, 'segment-codec', 'ffv1') as SegmentCodec;
      if (segCodec !== 'ffv1' && segCodec !== 'x264' && segCodec !== 'nvenc') throw new UsageError('--segment-codec takes ffv1, x264 or nvenc');
      const encoder = str(a, 'encoder', 'nvenc');
      if (encoder !== 'nvenc' && encoder !== 'x264') throw new UsageError('--encoder takes nvenc or x264');
      const thumb = a.values['first-frame'] as string | undefined;
      // a new frame 0 goes into the encoded file before its check, so a failure leaves the earlier MP4
      const finish = thumb ? (file: string) => {
        console.log(`replacing frame 0 with ${thumb}...`);
        const withThumb = path.join(path.dirname(file), `${path.basename(file, path.extname(file))}.thumb${path.extname(file)}`);
        try {
          replaceFirstFrame({ video: file, image: path.resolve(thumb), out: withThumb });
          copyFileSync(withThumb, file);
        } finally {
          rmSync(withThumb, { force: true });
        }
        console.log(`replaced frame 0 with ${path.relative(process.cwd(), path.resolve(thumb))}`);
      } : undefined;
      const encode = { mix: a.values.noaudio ? null : p.song.prompt.mixPath, encoder, quality: str(a, 'quality', '16'), preset: str(a, 'preset', 'slow'), x264: str(a, 'x264', 'aq-mode=3'), out: typeof a.values.out === 'string' ? path.resolve(a.values.out) : undefined, finish } as const;
      const root = typeof a.values.frames === 'string' ? a.values.frames : process.env.PVE_FRAMES;
      const framesDir = root ? path.resolve(root, id, name) : path.join(dir, 'frames');
      // the range and settings of the job: --resume and --clips keep those of the earlier job (render.json)
      const job = jobSettings({
        project: id, mode, name, duration: p.resolved.duration,
        from: timeOf(p, fromExpr), to: a.values.to !== undefined ? timeOf(p, toExpr) : p.resolved.duration,
        fps: num(a, 'fps', p.resolved.fps), ...o, webcodecs: a.values.webcodecs === true,
        given: {
          range: ranged, fps: a.values.fps !== undefined, scale: a.values.scale !== undefined, samples: a.values.samples !== undefined,
          shutter: a.values.shutter !== undefined, webcodecs: a.values.webcodecs !== undefined,
        },
      }, mode !== 'new' && existsSync(path.join(dir, 'render.json')) ? readRenderManifest(dir) : null);
      // only the master job writes a master MP4, also through --out
      const masterOut = encode.out ? /-(full|4k|\d+p)\.mp4$/.exec(encode.out)?.[1] : undefined;
      if (masterOut && masterOut !== name && encode.out === path.join(p.dir, 'out/render', masterOut, `${id}-${masterOut}.mp4`)) {
        throw new UsageError(`--out is the master MP4 of '${masterOut}': only the render of the whole edit with --name ${masterOut} writes it`);
      }
      // the encoder of the encode stage must work before the frames render, not at the end of a long render. The
      // command keeps the encoder that it gets (no fallback to another one): the error names the other choice.
      if (!a.values['no-encode']) {
        const copies = mode === 'new' && !a.values['encode-only'] ? a.values.webcodecs === true : existsSync(path.join(dir, 'render.json')) && readRenderManifest(dir).webcodecs === true;
        const probe = copies ? null : probeEncoder(encode);
        if (probe && !probe.ok) throw new Error(`--encoder ${encoder}: ${probe.detail}. ${encoder === 'nvenc' ? 'Render with --encoder x264 (H.264 on the CPU), or run' : 'Run'} pve doctor --encoder ${encoder}`);
      }

      if (!a.values['encode-only']) {
        const { commit, dirty } = gitState();
        const r = await renderFrames({
          project: id, dir, name, framesDir, ...job,
          clips: p.resolved.clips.map((c) => ({ id: c.id, start: c.start })), mode, redo,
          workers: num(a, 'workers', 2), chunk: num(a, 'chunk', 8), memGb: num(a, 'mem-gb', 1), headed: a.values.headed === true,
          segmentCodec: segCodec,
          // what each segment depends on: its record keeps it, resume and the studio compare it
          signatures: (segs) => segmentSignatures(p.dir, p.resolved, p.song, segs),
          onProgress: a.values['progress-json'] ? (p) => {
            process.stdout.write(`\nPROGRESS: ${JSON.stringify(p)}\n`);
          } : undefined,
        });
        if (r.page) {
          const hist: Record<number, number> = {};
          for (const f of r.frames) hist[f.samples] = (hist[f.samples] ?? 0) + 1;
          console.log(`sub-frames per frame (count:frames): ${Object.entries(hist).map(([k, v]) => `${k}:${v}`).join(' ')}`);
          const rec = renderRecord(r.frames, r.manifest, r.wallS, { ts: new Date().toISOString(), commit, dirty, machine: machine(r.page.gpu, r.page.chrome) });
          // a part of a render is its own workload: `render.<name>.<clips>` or `render.<name>.resume`
          if (mode !== 'new') rec.id = `${rec.id}.${redo ? redo.join('+') : 'resume'}`;
          appendRecords([rec]);
          console.log(`render record ${rec.id}: GPU median ${rec.medianMs} ms, p90 ${rec.p90Ms} ms over ${rec.n} of ${rec.frames} frames, ${rec.wallS} s wall (appended to out/bench/results.jsonl)`);
        }
      }
      if (a.values['no-encode']) return EXIT.ok;
      if (a.values['progress-json']) {
        process.stdout.write(`\nPROGRESS: ${JSON.stringify({ status: 'encoding' })}\n`);
      }
      const e = encodeVideo(dir, framesDir, encode);
      console.log(`\nwrote ${path.relative(process.cwd(), e.out)} (encode ${e.seconds.toFixed(1)} s)`);
      if (a.values['progress-json']) {
        process.stdout.write(`\nPROGRESS: ${JSON.stringify({ status: 'complete', outputFile: path.relative(process.cwd(), e.out) })}\n`);
      }
      return EXIT.ok;
    },
  },
  'first-frame': {
    args: '<video> <image>',
    summary: 'replace the first frame of a video with an image (thumbnail for video platforms): the audio is copied, the video encoded again',
    options: {
      out: { type: 'string', short: 'o', desc: 'output file (default: next to the video)' },
      encoder: sOpt('nvenc (default) or x264'),
      crf: sOpt('constant quality: NVENC -cq (default 16), x264 -crf (default 14)'),
      preset: sOpt('NVENC p1..p7 (default p7), x264 preset (default slow)'),
      scale: sOpt('WxH: scale the video (and the image) to this size, such as 1920x1080 for a 1080p file of a 4K render'),
    },
    async run(a) {
      if (a.positionals.length !== 2) throw new UsageError('first-frame takes <video> <image>');
      const [video, image] = a.positionals as [string, string];
      const encoder = str(a, 'encoder', 'nvenc');
      if (encoder !== 'nvenc' && encoder !== 'x264') throw new UsageError('--encoder takes nvenc or x264');
      let scale: [number, number] | undefined;
      if (typeof a.values.scale === 'string') {
        const m = /^(\d+)x(\d+)$/.exec(a.values.scale);
        if (!m || Number(m[1]) % 2 || Number(m[2]) % 2) throw new UsageError('--scale takes WxH with even numbers, such as 1920x1080');
        scale = [Number(m[1]), Number(m[2])];
      }
      const out = replaceFirstFrame({
        video,
        image,
        out: typeof a.values.out === 'string' ? a.values.out : undefined,
        encoder,
        crf: typeof a.values.crf === 'string' ? a.values.crf : undefined,
        preset: typeof a.values.preset === 'string' ? a.values.preset : undefined,
        ...(scale ? { scale } : {}),
      });
      // the check: size, duration against the input, the codecs
      const src = probeVideo(video), got = probeVideo(out);
      const ok = Math.abs(got.duration - src.duration) <= 0.05 && (!scale || (got.width === scale[0] && got.height === scale[1])) && got.audio === src.audio;
      console.log(`wrote ${path.relative(process.cwd(), out)}: ${got.width}x${got.height} ${got.video}, ${got.duration.toFixed(3)} s (input ${src.duration.toFixed(3)} s), audio ${got.audio ?? 'none'}${ok ? '  ok' : '  FAIL'}`);
      return ok ? EXIT.ok : EXIT.error;
    },
  },
  publish: {
    args: '',
    summary: 'put a video on the web player (docs/SITE.md): the site data, the gate, the MP3 of the release site-audio (--upload, then a download that must match the SHA-256 of site/manifest.json), and one squash commit (the tree of HEAD on origin/<base>) for a pull request. Without --push it pushes nothing. It never pushes the working branch: a pull request shows every commit of its branch for good',
    options: {
      ...PROJECT_OPT, ...GATE_OPT,
      'no-data': bOpt('do not run the site data first'),
      'keep-audio': bOpt('the site data keeps the MP3 (site-data --keep-audio)'),
      upload: bOpt('upload the MP3 to the release (gh release upload --clobber)'),
      push: bOpt('push the squash commit to --branch'),
      pr: bOpt('push, then open the pull request into --base (gh pr create)'),
      base: sOpt('the branch the pull request goes into (default main)'),
      branch: sOpt('the branch of the squash commit (default release/<id>)'),
      force: bOpt('push over an existing --branch'),
      title: sOpt('the commit and pull request title (default "<id>: publish")'),
      'no-gate': bOpt('skip the gate'),
    },
    async run(a) {
      if (a.positionals.length) throw new UsageError('publish takes no arguments');
      const ref = findProject(projectOf(a));
      if (!a.values['no-gate']) {
        const report = await runGate(ref, gateOptions(a), porcelain());
        console.log(formatGate(ref, report));
        if (!report.ok) return EXIT.error;
      }
      publish(ref, {
        data: a.values['no-data'] !== true, keepAudio: a.values['keep-audio'] === true, upload: a.values.upload === true,
        push: a.values.push === true, pr: a.values.pr === true, base: str(a, 'base', 'main'), branch: str(a, 'branch', `release/${ref.id}`),
        force: a.values.force === true, title: str(a, 'title', `${ref.id}: publish`), log: (l) => console.log(l),
      });
      return EXIT.ok;
    },
  },
  doc: {
    args: 'lint [file.md...] | dossier',
    summary: 'lint: check markdown docs for the rules they break most: dollar signs and LaTeX (the doc renderer reads them as math: write money as USD 134), curly quotes, semicolons in prose, machine paths. Code spans and fences are left out. Default: the .md files that the work tree changes. Exit 1 on a finding. dossier: the evidence of a project for a making-of paper as small markdown files (commits by week, review notes, benchmark and render records, modules, the edit), in .scratch/<id>/making-of/ (--out)',
    options: { ...PROJECT_OPT, ...JSON_OPT, out: sOpt('dossier: the folder (default .scratch/<id>/making-of)') },
    async run(a) {
      const [sub, ...files] = a.positionals;
      if (sub === 'lint') {
        const list = files.length ? files.map((f) => path.resolve(f)) : changedDocs();
        const missing = list.filter((f) => !existsSync(f));
        if (missing.length) throw new UsageError(`file not found: ${missing.join(', ')}`);
        const found = lintDocs(list);
        for (const f of found) console.log(a.values.json ? JSON.stringify(f) : `${f.file}:${f.line}  ${f.rule}  ${f.text}`);
        if (!a.values.json) console.log(`${found.length ? 'FAIL' : 'ok'}  ${list.length} file(s), ${found.length} finding(s)`);
        return found.length ? EXIT.error : EXIT.ok;
      }
      if (sub === 'dossier' && !files.length) {
        const p = await openProject(projectOf(a));
        const dir = path.resolve(str(a, 'out', path.join(ROOT, '.scratch', p.id, 'making-of')));
        for (const f of writeDossier(p, dir)) console.log(`${path.relative(process.cwd(), f)}  ${readFileSync(f, 'utf8').split('\n').length} lines`);
        return EXIT.ok;
      }
      throw new UsageError('doc takes lint [file.md...] or dossier');
    },
  },
  clean: {
    args: '',
    summary: `move old command output to the Recycle Bin of Windows (nothing is deleted for good): prints the size of each folder first. Kinds: ${Object.entries(CLEAN_KINDS).map(([k, v]) => `${k} (${v.doc})`).join(', ')}. Never out/cache, sources or assets`,
    options: {
      ...PROJECT_OPT, ...JSON_OPT,
      'all-projects': bOpt('every project of projects/, not one'),
      kinds: sOpt(`the kinds, comma-separated (default ${DEFAULT_KINDS.join(',')})`),
      older: sOpt('only items last changed more than this long ago: 7d, 12h (default 0: all)'),
      dry: bOpt('print what would move, move nothing'),
    },
    async run(a) {
      if (a.positionals.length) throw new UsageError('clean takes no arguments');
      const dirs = a.values['all-projects'] ? listProjects(SONG_FILE).map((id) => path.join(PROJECTS, id)) : [findProject(projectOf(a), undefined, undefined, SONG_FILE).dir];
      const older = str(a, 'older', '0d');
      const m = /^(\d+(?:\.\d+)?)([dh])$/.exec(older);
      if (!m) throw new UsageError('--older takes a number with d (days) or h (hours), such as 7d');
      const before = Date.now() - Number(m[1]) * (m[2] === 'd' ? 86_400_000 : 3_600_000);
      const kinds = str(a, 'kinds', DEFAULT_KINDS.join(',')).split(',').map((s) => s.trim()).filter(Boolean);
      const items = cleanItems(dirs, kinds, before);
      const mb = (b: number) => `${(b / 2 ** 20).toFixed(1)} MB`;
      const groups = new Map<string, { n: number; bytes: number }>();
      for (const it of items) {
        const key = path.relative(ROOT, path.dirname(it.path)).replaceAll('\\', '/');
        const g = groups.get(key) ?? { n: 0, bytes: 0 };
        g.n++; g.bytes += it.bytes;
        groups.set(key, g);
      }
      const total = items.reduce((n, i) => n + i.bytes, 0);
      if (a.values.json) for (const it of items) console.log(JSON.stringify({ ...it, path: path.relative(ROOT, it.path).replaceAll('\\', '/') }));
      else if (items.length) console.log(table([...groups].sort((x, y) => y[1].bytes - x[1].bytes).map(([k, g]) => [k, String(g.n), mb(g.bytes)]), ['folder', 'items', 'size']));
      if (a.values.dry || !items.length) { console.log(`${a.values.dry ? 'dry run: would move' : 'nothing to move:'} ${items.length} items, ${mb(total)}`); return EXIT.ok; }
      const failed = recycle(items);
      for (const f of failed) console.log(`FAILED  ${f}`);
      console.log(`moved ${items.length - failed.length} items (${mb(total)}) to the Recycle Bin${failed.length ? `, ${failed.length} failed` : ''}`);
      return failed.length ? EXIT.error : EXIT.ok;
    },
  },
  frames: {
    args: '<video>',
    summary: 'a contact sheet of any video file (a reference video, an earlier export) with ffmpeg alone: one tile every --every seconds or --n tiles over the range, each with its time in the video. No project, no browser',
    options: {
      out: { type: 'string', short: 'o', desc: 'PNG file (default out/frames/<video name>.png)' },
      every: sOpt('seconds between two tiles'),
      n: sOpt('tiles over the range (default 12; --every wins)'),
      from: sOpt('seconds of the video where the sheet starts (default 0)'),
      to: sOpt('seconds of the video where the sheet ends (default the end)'),
      cols: sOpt('columns (default 4)'),
      width: sOpt('width of a tile in px (default 480)'),
    },
    async run(a) {
      if (a.positionals.length !== 1) throw new UsageError('frames takes one video file');
      const video = path.resolve(a.positionals[0]!);
      if (!existsSync(video)) throw new UsageError(`file not found: ${a.positionals[0]}`);
      const out = path.resolve(str(a, 'out', path.join(ROOT, 'out/frames', `${slug(path.basename(video, path.extname(video)))}.png`)));
      const r = framesSheet({
        video, out, cols: num(a, 'cols', 4), width: num(a, 'width', 480),
        ...(a.values.from !== undefined ? { from: num(a, 'from', 0) } : {}), ...(a.values.to !== undefined ? { to: num(a, 'to', 0) } : {}),
        ...(a.values.every !== undefined ? { every: num(a, 'every', 1) } : {}), ...(a.values.n !== undefined ? { n: num(a, 'n', 12) } : {}),
      });
      console.log(`${path.relative(process.cwd(), out)}  (${r.tiles} tiles, one every ${+r.every.toFixed(3)} s, ${fmtTime(r.from)}..${fmtTime(r.to)})`);
      return EXIT.ok;
    },
  },
  notes: {
    args: '[<filter> | resolve <id>]',
    summary: 'the open director notes (from video/notes.json and video/notes/*.md) with time, bar.beat, clip and position; <filter> filters by note id or text; resolve marks a JSON note done',
    options: { ...PROJECT_OPT, ...JSON_OPT, all: bOpt('also the resolved notes') },
    async run(a) {
      const [sub, id, ...rest] = a.positionals;
      if (sub === 'resolve') {
        if (!id || rest.length) throw new UsageError('use: pve notes resolve <id>');
        const n = resolveNote(findProject(projectOf(a)), id);
        console.log(`resolved ${n.id} (${fmtTime(n.t)}): ${n.text}`);
        return EXIT.ok;
      }
      const p = await openProject(projectOf(a));
      let allNotes = readProjectNotes(p).filter((n) => a.values.all || !n.resolved);
      if (sub !== undefined) {
        const q = sub.toLowerCase();
        allNotes = allNotes.filter((n) => n.id.toLowerCase().includes(q) || n.text.toLowerCase().includes(q));
      }
      const rows = noteRows(p, allNotes);
      if (a.values.json) print(rows);
      else console.log(formatNotes(rows));
      return EXIT.ok;
    },
  },
  gate: {
    args: '',
    summary: 'every pre-commit check at once: tsc of each project of `bun run typecheck`, pve check, bun test, and the golden stills when the work tree changes the engine or pdoom_original. Stops at the first failure and prints its first lines. The whole output of each step goes to out/gate/<step>.log',
    options: { ...PROJECT_OPT, ...JSON_OPT, ...GATE_OPT, ...NO_PROJECT_OPT, 'keep-going': bOpt('run every step to its end after a failure') },
    async run(a) {
      const ref = gateProject(a);
      const report = await runGate(ref, gateOptions(a), porcelain());
      if (a.values.json) print({ project: ref?.id ?? null, ...report });
      else console.log(formatGate(ref, report));
      return report.ok ? EXIT.ok : EXIT.error;
    },
  },
  commit: {
    args: '-m "<summary>"',
    summary: 'run the gate, then commit projects/<id>/ and the --paths and nothing else, with a Ran: list of the steps that passed. --files narrows the project to some of its paths, --exclude leaves files out, --patch commits hunks only, --no-project commits --paths without a project. The rest of the work tree and of the index stays as it is (other agents can work in it). Run it only when the human asks for a commit',
    options: {
      ...PROJECT_OPT, ...GATE_OPT, ...NO_PROJECT_OPT,
      message: { type: 'string', short: 'm', desc: 'the summary line of the commit (required)' },
      paths: sOpt('more paths to commit, comma-separated'),
      files: sOpt('commit only these paths, comma-separated, in place of projects/<id>/ (the --paths stay): the files of your work when another agent works in the same project'),
      exclude: sOpt('leave out these files, folders or globs, comma-separated (such as projects/igaku/video/scenes/hands.ts)'),
      patch: sOpt('commit only the hunks of this unified diff (git diff of the files against HEAD, cut to your hunks); the project and --paths are not used'),
      dry: bOpt('print the files, commit nothing'),
      'no-gate': bOpt('skip the gate'),
      push: bOpt('push to origin after the commit'),
    },
    async run(a) {
      const summary = typeof a.values.message === 'string' ? a.values.message.trim() : '';
      if (!summary) throw new UsageError('commit needs -m "<summary>"');
      const ref = gateProject(a);
      const list = (key: string) => (typeof a.values[key] === 'string' ? (a.values[key] as string).split(',').map((s) => s.trim()).filter(Boolean) : []);
      const extra = list('paths'), only = list('files'), exclude = list('exclude');
      if (ref && !only.length) {
        const own = path.relative(ROOT, ref.dir).replaceAll('\\', '/');
        if (own.startsWith('..') || path.isAbsolute(own)) throw new UsageError(`${ref.dir} is not inside the repository`);
        only.push(own);
      }
      const paths = [...only, ...extra];
      const patch = typeof a.values.patch === 'string' ? a.values.patch : undefined;
      if (!patch && !paths.length) throw new UsageError('commit --no-project needs --paths');
      if (patch && (paths.length > (ref ? 1 : 0) || exclude.length)) throw new UsageError('--patch takes no --paths, --files or --exclude: the patch names its files');
      if (ref && existsSync(path.join(ref.dir, KIT_FILE)) && readFileSync(path.join(ref.dir, KIT_FILE), 'utf8').replaceAll('\r\n', '\n') !== kitIndex(ref)) {
        console.log(`warning: ${KIT_FILE} is out of date: run pve kit -p ${ref.id} and commit it too`);
      }
      let ran: GateResult[] = [];
      if (!a.values['no-gate']) {
        const report = await runGate(ref, gateOptions(a), porcelain());
        console.log(formatGate(ref, report));
        if (!report.ok) return EXIT.error;
        ran = report.steps;
      }
      const isDry = a.values.dry === true;
      const message = commitMessage(summary, ran, a.values['no-gate'] ? ['gate skipped (--no-gate)'] : []);
      const r = patch ? commitPatch(ROOT, message, patch, isDry) : commitPaths(ROOT, message, paths, isDry, exclude);
      const where = patch ? `the hunks of ${patch}` : paths.join(', ');
      if (isDry) {
        console.log(`dry run: would commit ${r.files.length} file${r.files.length === 1 ? '' : 's'} (${where}):\n${r.files.map((f) => `  ${f}`).join('\n')}`);
        return EXIT.ok;
      }
      console.log(`committed ${r.commit}: ${r.files.length} file${r.files.length === 1 ? '' : 's'} (${where}):\n${r.files.map((f) => `  ${f}`).join('\n')}`);
      if (a.values.push) {
        const branchProc = Bun.spawnSync(['git', 'branch', '--show-current'], { cwd: ROOT });
        const branch = branchProc.stdout.toString().trim() || 'main';
        console.log(`pushing to origin/${branch}...`);
        const p = Bun.spawnSync(['git', 'push', 'origin', branch], { cwd: ROOT, stdout: 'inherit', stderr: 'inherit' });
        if (p.exitCode !== 0) throw new CliError({ rule: 'commit', message: `git push failed (exit ${p.exitCode})` });
      }
      return EXIT.ok;
    },
  },
  doctor: {
    args: '',
    summary: 'Bun, ffmpeg and a short encode with the encoder of pve render, ffprobe, Chrome (PVE_CHROME), GPU, timer query support, Lyric-Sync link, Vite and the command that starts it',
    options: { ...JSON_OPT, encoder: sOpt('the encoder to check: nvenc (default, as pve render) or x264') },
    async run(a) {
      const t0 = performance.now();
      const encoder = str(a, 'encoder', 'nvenc');
      if (encoder !== 'nvenc' && encoder !== 'x264') throw new UsageError('--encoder takes nvenc or x264');
      const found = await doctor({ encoder });
      if (a.values.json) print(found);
      else {
        console.log(table(found.map((f) => [f.name, f.ok ? 'ok' : 'FAIL', f.detail]), undefined, ''));
        console.log(`(${Math.round(performance.now() - t0)} ms)`);
      }
      return found.every((f) => f.ok) ? EXIT.ok : EXIT.error;
    },
  },
  job: {
    args: '<command> [args] [--wait] [--until-file <file>] | list [--json] [--all] | tail [id] [-n <lines>]',
    summary: `start a pve command in the background and return at once: prints the job id, the pid and the log (out/jobs/<id>.log). Use it for each command that can take longer than about a minute (look, render, bench, perf, gate). list: the jobs of the last day (state, exit code, seconds, the last log line; --all: every job). tail: the last lines of the log of a job (default: the newest)`,
    options: {
      wait: bOpt(`block until the job ends (at most ${MAX_WAIT_S} s), print the log and exit with the job's exit code`),
      'until-file': sOpt('with --wait: also return (exit 0) when this file exists and is newer than the start of the job, such as the sheet of a still'),
      json: bOpt('list: one JSON line per job'),
      all: bOpt('list: every job in out/jobs/'),
      n: sOpt('tail: the number of lines (default 20)'),
    },
    raw: true,
    async run(a) {
      let wait = false, untilFile: string | undefined;
      const pos: string[] = [];
      for (let i = 0; i < a.positionals.length; i++) {
        const arg = a.positionals[i]!;
        if (arg === '--wait') wait = true;
        else if (arg === '--until-file') untilFile = path.resolve(a.positionals[++i] ?? '');
        else pos.push(arg);
      }
      const [name, ...rest] = pos;
      if (name === 'list') {
        const all = rest.includes('--all'), json = rest.includes('--json');
        // (a pid alone does not tell an old job from a new process: Windows gives pids out again)
        const { jobs, broken } = listJobs((j) => all || Date.now() - j.start < 86_400_000);
        if (json) { for (const j of jobs) console.log(JSON.stringify(j)); return EXIT.ok; }
        if (jobs.length) console.log(table(jobs.map((j) => [j.id, j.state === 'done' ? `exit ${j.code}` : j.state, `${j.seconds} s`, String(j.pid), j.args.join(' ').slice(0, 60), j.last.slice(0, 80)]), ['id', 'state', 'time', 'pid', 'command', 'last line']));
        else console.log(all ? 'no jobs' : 'no job started in the last day (--all lists every job)');
        if (broken.length) console.log(`${broken.length} job record(s) do not parse (a crash cut the write): ${broken.slice(0, 5).join(', ')}`);
        return EXIT.ok;
      }
      if (name === 'tail') {
        const ni = rest.indexOf('-n');
        const n = ni >= 0 ? Number(rest[ni + 1]) : 20;
        if (!(Number.isInteger(n) && n > 0)) throw new UsageError('tail: -n takes a whole number of lines');
        const id = rest.filter((x, i) => x !== '-n' && i !== ni + 1)[0];
        const job = findJob(id);
        const st = listJobs((j) => j.id === job.id).jobs[0]!;
        console.log(tailLog(job.id, n).join('\n'));
        console.log(`job ${job.id}: ${st.state === 'done' ? `exit ${st.code}` : st.state} after ${st.seconds} s`);
        return EXIT.ok;
      }
      if (!name || !COMMANDS[name] || name === 'job' || name === 'wait') throw new UsageError('job needs a pve command, for example: pve job look -p sardine chorus_1');
      const job = startJob(pos);
      if (!wait) {
        console.log(`job ${job.id}  pid ${job.pid}  log ${path.relative(process.cwd(), logPath(job.id))}`);
        return EXIT.ok;
      }
      return reportJob(await waitJob(job, MAX_WAIT_S, untilFile), 15, untilFile);
    },
  },
  diff: {
    args: '<imageA.png> <imageB.png> | <folderA> <folderB>',
    summary: 'compare two PNG files: prints mean channel diff, max diff, differing pixels and their box (x0,y0-x1,y1). Exit 0 when the mean diff is at most --tol, else exit 1. Two folders: compare the PNG files of the same name, one line per pair and a total; a file in one folder only fails',
    options: {
      tol: sOpt('largest mean channel diff that passes (default 0)'),
      figures: bOpt('figure stills (pve still --figures): the mean is over the pixels inside either figure (alpha > 0 in either file), not over the whole frame. The count, max and box always cover only differing pixels, and the transparent ground is 0 in every channel'),
      json: bOpt('folders: one JSON line per pair'),
      sheet: sOpt('folders: a PNG with one tile per pair that differs (in the order of the lines): the box of the difference of the pair, the differing pixels in red'),
    },
    async run(a) {
      if (a.positionals.length !== 2) throw new UsageError('diff takes <imageA.png> <imageB.png> or two folders');
      const [pA, pB] = a.positionals as [string, string];
      if (!existsSync(pA)) throw new UsageError(`file not found: ${pA}`);
      if (!existsSync(pB)) throw new UsageError(`file not found: ${pB}`);
      if (statSync(pA).isDirectory() || statSync(pB).isDirectory()) {
        if (!statSync(pA).isDirectory() || !statSync(pB).isDirectory()) throw new UsageError('diff takes two files or two folders');
        return diffFolders(pA, pB, { tol: num(a, 'tol', 0), figures: a.values.figures === true, json: a.values.json === true, sheet: typeof a.values.sheet === 'string' ? path.resolve(a.values.sheet) : undefined });
      }
      const imA = decodePng(readFileSync(pA));
      const imB = decodePng(readFileSync(pB));
      const figures = a.values.figures === true;
      const { ok, line } = diffLine(imA, imB, num(a, 'tol', 0), figures);
      console.log(`diff: ${line}`);
      // the records of two figure stills: what each holds, and a figure kind that one has more often than the other
      if (!figures) return ok ? EXIT.ok : EXIT.error;
      const rA = readRecord(pA), rB = readRecord(pB);
      const changed = figureChanges(rA, rB);
      console.log(`figures: a ${figureLine(rA)}  |  b ${figureLine(rB)}${changed.length ? `  CHANGED ${changed.join(', ')}` : ''}`);
      return ok && !changed.length ? EXIT.ok : EXIT.error;
    },
  },
  seam: {
    review: true,
    args: '',
    summary: 'render the first frame (t = 0) and the last frame (t = duration - 1/fps) and compare them (loop seam check). Exit 0 when the mean diff is at most --tol, else exit 1',
    options: { ...PROJECT_OPT, ...SAMPLE_OPT, tol: sOpt('largest mean channel diff that passes (default 0.28; with --samples auto also the sampling tolerance)') },
    async run(a) {
      const p = await openProject(projectOf(a));
      const o = { ...sampling(a, '1'), fps: p.resolved.fps };
      const d = p.resolved.duration;
      const t0 = 0;
      const tLast = d - 1 / p.resolved.fps;
      const dir = path.join(p.dir, 'out/stills');
      const f0 = stillFile(dir, t0);
      const fLast = stillFile(dir, tLast);
      const items = [{ t: t0, file: f0 }, { t: tLast, file: fLast }];
      await withPage(servedId(p), { scale: o.scale, only: onlyOf(p, [t0, tLast]), warm: true }, (page) => stills(page, items, o));
      const { ok, line } = diffLine(decodePng(readFileSync(f0)), decodePng(readFileSync(fLast)), num(a, 'tol', 0.28));
      console.log(`seam ${p.id}: ${line}`);
      return ok ? EXIT.ok : EXIT.error;
    },
  },
  order: {
    args: '<target> [time|from..to...]',
    summary: 'find the frame that leaves state behind: render the target on a new page (the reference), then again after other frames, and compare (a frame must be a pure function of its time). The page loads only the clips of these frames. Default: one page, each time then the target. Exit 1 when a trial differs',
    options: {
      ...PROJECT_OPT, ...JSON_OPT, ...PRECISION_OPT,
      fresh: bOpt('a new page for each time: the time, then the target'),
      chain: bOpt('a new page: all the times in order, then the target'),
      repeat: sOpt('with --chain: n trials, each on a new page (default 1)'),
      bisect: bOpt('as --chain, then drop times while the target still differs (prints a short list that is enough)'),
      seed: sOpt('add the frames before the target in the shuffled order of pve determinism with this seed (use with --chain or --bisect)'),
      n: sOpt('with --seed: the number of times of the determinism run (default 400)'),
      clips: sOpt('with --seed: the --clips of the determinism run'),
      changed: bOpt('with --seed: the determinism run had --changed (the work tree must not have changed since)'),
      last: sOpt('keep only the last k times'),
      step: sOpt('seconds between the times of a range (default 1)'),
      draws: bOpt('when the target differs, compare its draw calls with the reference (what three drew, in which order, and the calls whose inputs differ: matrices, vertex and instance data, uniforms, data textures, GL state)'),
      outputs: bOpt('with --draws: also read the picture back after each draw and name the first draw whose picture differs (slow; a readback can hide a rounding fault)'),
      watch: sOpt('with --draws: read back after this draw call only; on one page it lists the texels that differ and compares what the GPU holds (uniforms, vertex buffers, shader source)'),
      between: sOpt('JavaScript to run on the page before the target (`e` is the engine), to test a guess such as e.renderer.resetState()'),
      culprit: bOpt('with <target> <bad time> --good <time>: leave draw calls of the bad frame out until the target is right, and print the calls that are enough'),
      good: sOpt('with --culprit: a frame of the same clip that makes the target right again'),
      png: sOpt('folder: write ref.png, and got-NN.png + mask-NN.png (white: differs) for each trial that differs'),
    },
    async run(a) {
      const p = await openProject(projectOf(a));
      if (a.positionals.length < 1) throw new UsageError('order takes <target> [time|from..to...]');
      const target = timeOf(p, a.positionals[0]!);
      let after = expandTimes(p, a.positionals.slice(1), num(a, 'step', 1), 400);
      if (typeof a.values.seed === 'string') {
        const sel = await clipSelection(p.id, a);
        const { shuffled } = seededTimes(num(a, 'seed', 0), num(a, 'n', 400), p.resolved.duration, sel?.ranges);
        const i = shuffled.indexOf(target);
        if (i < 0) throw new UsageError(`--seed: ${target} is not one of the seeded times (take the time from the determinism output)`);
        after = [...after, ...shuffled.slice(0, i)];
      }
      if (typeof a.values.last === 'string') after = after.slice(-num(a, 'last', 0));
      if (after.length === 0) throw new UsageError('order needs the times to render before the target (or --seed)');
      const mode = a.values.bisect ? 'bisect' : a.values.chain ? 'chain' : a.values.fresh ? 'fresh' : 'each';
      const only = [...new Set([target, ...after].map((t) => clipAt(p, t)?.id).filter((id) => id !== undefined))].join(',');
      const precision = hdrOf(a);
      if (a.values.culprit) {
        // the subtractive search: leave draw calls of the bad frame out until the target is right
        if (after.length !== 1 || typeof a.values.good !== 'string') throw new UsageError('--culprit takes <target> <bad time> --good <time>: the frame that makes the target wrong, and a frame of the same clip that makes it right again');
        const lines = await findCulprit({ project: servedId(p), only, hdr: precision, target, bad: after[0]!, good: timeOf(p, a.values.good), log: (l) => console.error(l) });
        console.log(lines.join('\n'));
        return EXIT.ok;
      }
      const rows = await runOrder({ project: servedId(p), only, hdr: precision, target, after, mode, png: typeof a.values.png === 'string' ? path.resolve(a.values.png) : null, draws: a.values.draws === true, watch: num(a, 'watch', a.values.outputs ? -2 : -1), between: typeof a.values.between === 'string' ? a.values.between : '', repeat: num(a, 'repeat', 1), log: (l) => console.error(l) });
      const label = (t: number) => `${t} (${clipAt(p, t)?.id})`;
      for (const r of rows) {
        if (a.values.json) { console.log(JSON.stringify({ target, ...r, clips: r.after.map((t) => clipAt(p, t)?.id) })); continue; }
        const list = r.after.length > 8 ? `${r.after.length} frames … ${r.after.slice(-3).map(label).join(', ')}` : r.after.map(label).join(', ');
        console.log(`after ${list}: ${r.same ? 'same' : `DIFFERS  max ${r.maxDiff}  ${r.pixels} px  box ${r.box ? `${r.box[0]},${r.box[1]}-${r.box[2]},${r.box[3]}` : '-'}${r.mask ? `  ${path.relative(process.cwd(), r.mask)}` : ''}`}`);
        if (r.draws !== null) console.log(`  ${r.draws}`);
      }
      const last = rows[rows.length - 1]!;
      if (mode === 'bisect' && !last.same) console.log(`enough to change ${label(target)}: ${last.after.map(String).join(' ')}`);
      return rows.some((r) => !r.same) ? EXIT.error : EXIT.ok;
    },
  },
  nan: {
    args: '<time|from..to...>',
    summary: 'find the draw call that writes NaN or Inf into a float target (it shows as a black dot or block after the next 8-bit pass). Renders each time with a readback after each draw: a draw that adds texels that are not finite is a source; prints its target, material, the box in frame px and where the page called it (file:line). Exit 1 when a frame has such texels',
    options: {
      ...PROJECT_OPT, ...JSON_OPT, ...PRECISION_OPT,
      at: sOpt('x,y in 1920x1080 px (y down): also print the value of this point after each draw that changes it (follow a dot through the passes)'),
      step: sOpt('seconds between the times of a range (default 0.1)'),
    },
    async run(a) {
      const p = await openProject(projectOf(a));
      if (!a.positionals.length) throw new UsageError('nan needs at least one time (or from..to)');
      const times = expandTimes(p, a.positionals, num(a, 'step', 0.1), 60);
      let at: [number, number] | null = null;
      if (typeof a.values.at === 'string') {
        const v = a.values.at.split(',').map(Number);
        if (v.length !== 2 || v.some((x) => !Number.isFinite(x))) throw new UsageError('--at takes x,y in 1920x1080 px');
        at = [v[0]!, v[1]!];
      }
      const box = (b: [number, number, number, number]) => `${b[0]},${b[1]}-${b[2]},${b[3]}`;
      const frames = await runNan({ project: servedId(p), only: onlyOf(p, times), hdr: hdrOf(a), times, at }, (f) => {
        if (a.values.json) { console.log(JSON.stringify(f)); return; }
        console.log(`${frameLabel(p, f.t)}: ${f.draws} draws, ${f.sources.length ? `${f.sources.length} draw${f.sources.length === 1 ? '' : 's'} write NaN/Inf` : 'all float targets finite'}`);
        // the first draw is the source; a later draw into another target can add texels only because it reads the first one's
        f.sources.forEach((d, i) => console.log(`  ${i === 0 ? 'SOURCE' : 'also  '} call ${d.call}: +${d.added} (${d.nan} NaN, ${d.inf} Inf)  box ${box(d.box)}  ${d.key}\n    at ${d.from}${i === 0 ? '' : '  (may only read an earlier source)'}`));
        if (f.later.length) console.log(`  ${f.later.length} later draws keep or carry them (first: call ${f.later[0]!.call} ${f.later[0]!.key})`);
        for (const s of f.trace) console.log(`  @ call ${s.call}: ${s.value.map((v) => (Number.isInteger(v) ? String(v) : v.toPrecision(4))).join(' ')}  ${s.key}  at ${s.from}`);
      });
      return frames.some((f) => f.sources.length > 0) ? EXIT.error : EXIT.ok;
    },
  },
  serve: {
    // the server serves the review commands, so it runs their backend
    review: true,
    args: 'start | stop | status | run',
    summary: 'the render server: keeps a dev server and a headless Chrome running between commands. While it runs, every command opens its pages in that Chrome (no start of Vite and Chrome), and still, look, probe, seam and nan reuse a warm page of the same clips (no page boot). A warm page with older sources than the files closes and boots again. start: in the background, prints the state (and returns at once when one runs); stop; status: the state and the pages; run: in this process. It serves the commands of its ANGLE backend (PVE_ANGLE) and Chrome binary (PVE_CHROME) only. PVE_NO_SERVE=1 makes a command start its own',
    options: {
      ...JSON_OPT,
      idle: sOpt('minutes without a command, then the server stops (default 30). A warm page that no command used for 5 min closes earlier (it holds GPU memory)'),
      owner: sOpt('start, run: a process id; the server stops when that process ends (a subagent session that starts its own server)'),
    },
    async run(a) {
      const [sub, ...rest] = a.positionals;
      if (rest.length) throw new UsageError('serve takes one of start, stop, status, run');
      const idle = num(a, 'idle', 30);
      if (!(idle > 0)) throw new UsageError('--idle takes a positive number of minutes');
      const owner = a.values.owner === undefined ? undefined : num(a, 'owner', 0);
      if (owner !== undefined && !(Number.isInteger(owner) && owner > 0)) throw new UsageError('--owner takes a process id');
      if (sub === 'run') { await runServe(idle, owner); return EXIT.ok; }
      if (sub === 'start') {
        const s = await startServe(idle, owner);
        console.log(a.values.json ? JSON.stringify(s) : serveLine(s));
        if (!a.values.json && !serveMatches(s)) console.error(`note: the render server runs ${s.chrome ?? 'chrome'} (${s.angle}), this shell selects ${chromeId()} (${angleOf()}): commands of this shell start their own Chrome. Stop the server with pve serve stop, then start it again`);
        return EXIT.ok;
      }
      if (sub === 'stop') {
        const s = stopServe();
        console.log(s ? `stopped the render server (pid ${s.pid})` : 'no render server runs');
        return EXIT.ok;
      }
      if (sub === 'status') {
        const s = readServe();
        if (!s) { console.log(a.values.json ? 'null' : 'no render server runs (start one with pve serve start)'); return EXIT.ok; }
        const ps = await servePages(s);
        const gpu = vram();
        if (a.values.json) { console.log(JSON.stringify({ ...s, pages: ps, vram: gpu })); return EXIT.ok; }
        console.log(serveLine(s));
        for (const pg of ps) console.log(`  ${pg.project}  clips ${pg.only}  ${pg.leased ? `in use by pid ${pg.leased}` : pg.warm ? `warm, idle ${pg.idleS} s` : 'in use (not warm)'}`);
        if (gpu) console.log(`GPU memory: ${gpu.used} of ${gpu.total} MiB in use (all processes; each warm page holds one engine)`);
        return EXIT.ok;
      }
      throw new UsageError('serve takes one of start, stop, status, run');
    },
  },
  wait: {
    args: '[id]',
    summary: 'block until a job ends (default: the newest job), then print its log and exit with its exit code. It returns on the poll tick after the command ends. When the job still runs at the timeout: print the last lines of the log and exit 3. Wait again, or stop it with taskkill /PID <pid> /T /F',
    options: {
      timeout: sOpt(`seconds to wait (default and maximum ${MAX_WAIT_S})`),
      tail: sOpt('log lines to print when the job still runs (default 15)'),
      'until-file': sOpt('also return (exit 0) when this file exists and is newer than the start of the job, such as the sheet of a still'),
    },
    async run(a) {
      if (a.positionals.length > 1) throw new UsageError('wait takes at most one job id');
      const timeout = num(a, 'timeout', MAX_WAIT_S);
      if (!(timeout > 0)) throw new UsageError('--timeout takes a positive number of seconds');
      const untilFile = typeof a.values['until-file'] === 'string' ? path.resolve(a.values['until-file']) : undefined;
      return reportJob(await waitJob(findJob(a.positionals[0]), timeout, untilFile), num(a, 'tail', 15), untilFile);
    },
  },
  chat: {
    args: '<send|wait|read|status|clear>',
    summary: `a chat room for the agents of other harnesses and the human, in <project>/${CHAT_DIR}/<room>.jsonl (git ignores it). send appends a message. wait blocks until a message for --as comes (from another participant, to --as or to all), prints it and exits 0, or exits 3 at the timeout: wait again. read prints messages, status the counts, clear empties the room`,
    options: {
      ...PROJECT_OPT,
      as: sOpt('your participant id, such as claude, designer or human (send, wait and read --unread need it)'),
      room: sOpt('room name: letters, digits, - and _ (default main)'),
      to: sOpt('send: the participant id to send to, or * (default: all)'),
      message: { type: 'string', short: 'm', desc: 'send: the body (markdown). -m - reads it from stdin' },
      file: sOpt('send: read the body from this markdown file'),
      files: sOpt('send: paths from the repository root to attach, separated by commas'),
      'needs-human': bOpt('send: the sender waits for the human director'),
      timeout: sOpt(`wait: seconds (default ${MAX_WAIT_S}; 0: no timeout). Exit 3 on timeout`),
      after: sOpt('wait: take the messages after this seq, not after your cursor'),
      peek: bOpt('wait: do not move your cursor'),
      last: sOpt('read: the last n messages (default 10). Cursors do not move'),
      unread: bOpt('read: your unread messages, and move your cursor'),
      all: bOpt('read: all messages. Cursors do not move'),
      ...JSON_OPT,
    },
    async run(a) {
      const [action, ...more] = a.positionals;
      if (more.length) throw new UsageError('chat takes one action');
      const ref = findProject(projectOf(a));
      let room;
      try {
        room = openRoom(ref.dir, str(a, 'room', 'main'));
      } catch (e) {
        throw new UsageError(e instanceof Error ? e.message : String(e));
      }
      const me = str(a, 'as', '');
      const json = a.values.json === true;
      const show = (ms: ChatMsg[]) => {
        for (const m of ms) console.log(json ? JSON.stringify(m) : `${formatMessage(m)}\n`);
      };
      const needMe = () => {
        if (!me) throw new UsageError(`chat ${action} needs --as <id>`);
      };
      if (action === 'send') {
        needMe();
        const text = a.values.message, file = a.values.file;
        if (typeof text === 'string' && typeof file === 'string') throw new UsageError('send takes -m or --file, not both');
        const body = typeof file === 'string' ? readFileSync(path.resolve(file), 'utf8') : text === '-' ? await Bun.stdin.text() : typeof text === 'string' ? text : '';
        if (!body.trim()) throw new UsageError('send needs a body: -m <text>, -m - (stdin) or --file <md>');
        const files = str(a, 'files', '').split(',').map((f) => f.trim()).filter(Boolean);
        if (files.some((f) => path.isAbsolute(f))) throw new UsageError('--files takes paths from the repository root');
        const to = str(a, 'to', '') || undefined;
        const m = sendMessage(room, { from: me, to, body, files, needsHuman: a.values['needs-human'] === true });
        console.log(json ? JSON.stringify(m) : `sent #${m.seq}`);
        return EXIT.ok;
      }
      if (action === 'wait') {
        needMe();
        const timeout = num(a, 'timeout', MAX_WAIT_S);
        if (!(timeout >= 0)) throw new UsageError('--timeout takes 0 (no timeout) or a positive number of seconds');
        const after = a.values.after === undefined ? undefined : num(a, 'after', 0);
        const got = await waitUnread(room, me, timeout, { after, peek: a.values.peek === true });
        if (!got.length) {
          console.log(`chat ${room.name}: no message for ${me} after ${timeout} s`);
          return EXIT.running;
        }
        show(got);
        return EXIT.ok;
      }
      if (action === 'read') {
        if ([a.values.unread, a.values.all, a.values.last !== undefined].filter(Boolean).length > 1) throw new UsageError('read takes one of --unread, --all, --last');
        if (a.values.unread) {
          needMe();
          const got = takeUnread(room, me);
          if (!got.length && !json) console.log(`chat ${room.name}: no unread message for ${me}`);
          show(got);
          return EXIT.ok;
        }
        const last = num(a, 'last', 10);
        if (!Number.isInteger(last) || last < 1) throw new UsageError('--last takes a whole number of at least 1');
        const all = readMessages(room);
        show(a.values.all ? all : all.slice(-last));
        return EXIT.ok;
      }
      if (action === 'status') {
        const s = roomStatus(room);
        if (json) { console.log(JSON.stringify(s)); return EXIT.ok; }
        const last = s.last ? `, last #${s.last.seq} from ${s.last.from} at ${s.last.ts}${s.last.needsHuman ? ', NEEDS HUMAN' : ''}` : '';
        console.log(`chat ${s.room}: ${s.messages} messages${last}`);
        const unread = Object.entries(s.unread);
        if (unread.length) console.log(`unread: ${unread.map(([p, n]) => `${p} ${n}`).join(', ')}`);
        return EXIT.ok;
      }
      if (action === 'clear') {
        clearRoom(room);
        console.log(`chat ${room.name}: cleared`);
        return EXIT.ok;
      }
      throw new UsageError('chat takes one of send, wait, read, status, clear');
    },
  },
  golden: {
    args: '',
    summary: `compare one still of ${GOLDEN_PROJECT} per timeline entry (at its middle, scale 1, 1 sample) with tests/golden/<id>.png. Pass: max diff 0. A still that differs by 1 level in at most 2 pixels renders once more, and that render must have max diff 0. Exit 1 on a failure`,
    options: { capture: bOpt('write tests/golden/<id>.png instead of comparing') },
    async run(a) {
      if (a.positionals.length) throw new UsageError('golden takes no arguments');
      return (await runGolden(a.values.capture === true)) ? EXIT.ok : EXIT.error;
    },
  },
  determinism: {
    args: '',
    summary: 'seek determinism: render seeded random times in time order, then shuffled, and compare the pixels of each time. A difference at 32-bit HDR precision is an order fault and fails. A difference at 16 bits only is the blend rounding of the GPU: reported, and the check passes (docs/ENGINE.md). Find the cause with pve order --seed',
    options: {
      project: { type: 'string', short: 'p', desc: 'project id (default pdoom_original)' },
      n: sOpt('number of times (default 100)'),
      seed: sOpt('seed of the times and of the shuffle (default 1337)'),
      precision: sOpt('both (32 bits, then 16 bits; default), float (32 bits only) or half (16 bits only: a difference fails)'),
      clips: sOpt('only these clips, comma-separated: the page loads only them and the times fall in their ranges'),
      changed: bOpt('only the clips that the changes of the work tree can touch (git status: the scenes that import a changed module; a change in the engine, the app, video.json or the song data: every clip). No such clip: exit 0 at once'),
    },
    async run(a) {
      if (a.positionals.length) throw new UsageError('determinism takes no arguments');
      const precision = str(a, 'precision', 'both');
      if (precision !== 'both' && precision !== 'float' && precision !== 'half') throw new UsageError('--precision takes both, float or half');
      const project = str(a, 'project', 'pdoom_original');
      const clips = await clipSelection(project, a);
      if (clips && !clips.ids.length) { console.log('determinism: no clip that the changes touch, nothing to check'); return EXIT.ok; }
      const ok = await runDeterminism({ project, n: num(a, 'n', 100), seed: num(a, 'seed', 1337), precision, ...(clips ? { clips } : {}) });
      return ok ? EXIT.ok : EXIT.error;
    },
  },
  'verify-export': {
    args: '',
    summary: 'check a full render: it decodes with no stream errors, its duration is the song duration (within 0.05 s), the video is H.264 at the size and fps of video.json (fps compared as a number), the audio is AAC with 2 channels at the sample rate of the mix, the video and the audio each start at 0 s and end at the song duration (within 0.05 s)',
    options: { ...PROJECT_OPT, input: sOpt('MP4 file (default <project>/out/render/full/<id>-full.mp4, the render with no range)') },
    async run(a) {
      if (a.positionals.length) throw new UsageError('verify-export takes no arguments');
      return verifyExport(await openProject(projectOf(a)), typeof a.values.input === 'string' ? a.values.input : undefined) ? EXIT.ok : EXIT.error;
    },
  },
};

function usage(): string {
  const w = Math.max(...Object.entries(COMMANDS).map(([n, c]) => `${n} ${c.args}`.length));
  const lines = Object.entries(COMMANDS).map(([n, c]) => `  ${`${n} ${c.args}`.padEnd(w)}  ${c.summary}`);
  return `usage: pve <command> [args] [options]\nMost commands take --project <id|path> (-p). pve help <command> (or --help) lists the options of a command.\n\ncommands:\n${lines.join('\n')}`;
}
function commandHelp(name: string, cmd: Command): string {
  const lines = [
    `pve ${name}: ${cmd.summary}`,
    '',
    `usage: pve ${name}${cmd.args ? ` ${cmd.args}` : ''}`,
  ];
  const opts = Object.entries(cmd.options ?? {});
  if (opts.length) {
    lines.push('', 'options:');
    const flags = opts.map(([k, opt]) => `${opt.short ? `-${opt.short}, ` : '    '}--${k}${opt.type === 'string' ? ' <val>' : ''}`);
    const w = Math.max(...flags.map((f) => f.length));
    opts.forEach(([, opt], i) => lines.push(`  ${flags[i]!.padEnd(w)}  ${opt.desc}`));
  }
  return lines.join('\n');
}

async function main(argv: string[]): Promise<number> {
  const [name, ...rest] = argv;
  if (!name || name === '--help' || name === '-h') {
    console.log(usage());
    return name ? EXIT.ok : EXIT.usage;
  }
  if (name === 'help') {
    const target = rest[0];
    if (target && COMMANDS[target]) {
      console.log(commandHelp(target, COMMANDS[target]));
      return EXIT.ok;
    }
    console.log(usage());
    return EXIT.ok;
  }
  const cmd = COMMANDS[name];
  if (!cmd) {
    console.error(`pve: unknown command '${name}'\n\n${usage()}`);
    return EXIT.usage;
  }
  if (rest.includes('--help') || rest.includes('-h')) {
    console.log(commandHelp(name, cmd));
    return EXIT.ok;
  }
  let args: Args;
  try {
    const options: ParseArgsOptionsConfig = { help: { type: 'boolean', short: 'h' } };
    for (const [k, opt] of Object.entries(cmd.options ?? {})) options[k] = opt.short ? { type: opt.type, short: opt.short } : { type: opt.type };
    args = cmd.raw ? { positionals: rest, values: {} } : parseArgs({ args: rest, options, allowPositionals: true, strict: true });
    if (args.values.help) {
      console.log(commandHelp(name, cmd));
      return EXIT.ok;
    }
  } catch (e) {
    console.error(`pve ${name}: ${e instanceof Error ? e.message : e}\nusage: pve ${name} ${cmd.args}`);
    return EXIT.usage;
  }
  try {
    if (typeof cmd.review === 'function' ? cmd.review(args) : cmd.review) useReviewAngle();
    return await cmd.run(args);
  } catch (e) {
    if (e instanceof UsageError) {
      console.error(`pve ${name}: ${e.message}\nusage: pve ${name} ${cmd.args}`);
      return EXIT.usage;
    }
    if (e instanceof CliError) {
      console.error(fmtProblem({ severity: 'error', ...e.problem }));
      return EXIT.error;
    }
    throw e;
  }
}

try {
  process.exit(await main(process.argv.slice(2)));
} catch (e) {
  console.error(`pve: ${e instanceof Error ? e.message : e}`);
  process.exit(EXIT.error);
}
