// pve dupes: finds project code that probably repeats an engine export. It compares the top-level functions,
// classes and values of `video/**/*.ts` (and the functions of their object literals) with the exports of the
// engine, and the GLSL functions in their template literals with the GLSL of the engine exports. Signals:
//   - the same body: equal fingerprints (tokens with local names replaced by the order of their first use),
//   - a close body: Jaccard similarity of the 4-token shingles of the fingerprints,
//   - the same or a close name.
// A finding below the score threshold does not show. A `// dupe-ok` comment on the line of the symbol or on the
// line before it, or an entry in `video/dupes.ignore`, keeps a symbol out of the report.
import { existsSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { scanFile, type FileScan } from './decls';
import { ENGINE_SRC, engineModules, REPO, sourceFiles, type EngineModule } from './engine-index';
import type { ProjectRef } from './project';

export const IGNORE_FILE = 'video/dupes.ignore';
export const IGNORE_MARK = 'dupe-ok';
/** Default lowest score of a finding. */
export const MIN_SCORE = 0.45;
/** A fingerprint shorter than this (in tokens) is too generic to compare. */
const MIN_TOKENS = 10;
const SHINGLE = 4;
/** A shingle that is in more engine units than this does not make a unit a candidate (it is too common). */
const MAX_DF = 40;
/** A function of at most this many tokens is short: the same name and parameter count then make it a twin. */
const SHORT = 60;

type UnitKind = 'function' | 'class' | 'value' | 'glsl';

interface Unit {
  name: string;
  kind: UnitKind;
  /** Path of the file, relative to the project folder or to the repository root. */
  file: string;
  line: number;
  fp: string[];
  /** Fingerprint as one string, for the test of equal bodies. */
  key: string;
  shingles: Set<string>;
  /** Normalized names: the last part of the name, and the whole name. */
  names: string[];
  /** Number of parameters of a function. */
  arity?: number;
  /** Engine units: the import path and the name to import. */
  module?: string;
  export?: string;
}

export interface Finding {
  /** Project file relative to the project folder, with its line. */
  file: string;
  line: number;
  symbol: string;
  kind: UnitKind;
  engine: { module: string; export: string; file: string; line: number };
  score: number;
  reason: string;
}

function shingles(fp: string[]): Set<string> {
  const out = new Set<string>();
  for (let i = 0; i + SHINGLE <= fp.length; i++) out.add(fp.slice(i, i + SHINGLE).join('\u0001'));
  return out;
}

/** `ease.inOutQuad` → `inoutquad`, `easeinoutquad`. */
function names(name: string): string[] {
  const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '');
  const last = norm(name.slice(name.lastIndexOf('.') + 1));
  const whole = norm(name);
  return last === whole ? [last] : [last, whole];
}

/** The number of parameters of a function fingerprint: `( $0 , $1 = 2 ) => ...` has 2, `$0 => ...` has 1. */
function arityOf(fp: string[]): number | undefined {
  if (fp[1] === '=>') return 1;
  if (fp[0] !== '(') return undefined;
  let depth = 0, commas = 0;
  for (let i = 0; i < fp.length; i++) {
    const t = fp[i]!;
    if (t === '(' || t === '[' || t === '{' || t === '<') depth++;
    else if (t === ')' || t === ']' || t === '}' || t === '>') depth--;
    else if (t === ',' && depth === 1) commas++;
    if (depth === 0) return i === 1 ? 0 : fp[i - 1] === ',' ? commas : commas + 1;
  }
  return undefined;
}

function unit(name: string, kind: UnitKind, file: string, line: number, fp: string[]): Unit {
  return { name, kind, file, line, fp, key: fp.join(' '), shingles: shingles(fp), names: names(name), arity: kind === 'function' ? arityOf(fp) : undefined };
}

/** The units of one scanned file. `exportedOnly`: the units that another module can import (engine side). */
function unitsOf(scan: FileScan, file: string, exportedOnly: boolean): Unit[] {
  const out: Unit[] = [];
  for (const d of scan.decls) {
    if (exportedOnly && !d.exported) continue;
    if (d.kind === 'type' || d.kind === 're-export' || d.fp.length < MIN_TOKENS) continue;
    const kind: UnitKind = d.fn ? 'function' : d.kind === 'class' ? 'class' : 'value';
    // an object literal is compared by its function members, not as a whole value
    if (kind === 'value' && d.members.length && scan.decls.some((m) => m.name.startsWith(`${d.name}.`))) continue;
    out.push({ ...unit(d.name, kind, file, d.line, d.fp), export: d.name.split('.')[0] });
  }
  const owners = new Set(scan.decls.filter((d) => d.exported).map((d) => d.name));
  for (const g of scan.glsl) {
    if (exportedOnly && !(g.owner && owners.has(g.owner))) continue;
    if (g.fp.length < MIN_TOKENS) continue;
    out.push({ ...unit(g.name, 'glsl', file, g.line, g.fp), export: g.owner });
  }
  return out;
}

/** The units of the engine exports. */
function engineUnits(mods: EngineModule[]): Unit[] {
  return mods.flatMap((m) => unitsOf(m.scan, `${ENGINE_SRC}/${m.file}`, true).map((u) => ({ ...u, module: m.module })));
}

/** The prefixes and suffixes of a name with 4 characters or more, the name included. */
function affixes(name: string): string[] {
  const out: string[] = [];
  for (let k = 4; k <= name.length; k++) out.push(name.slice(0, k), name.slice(name.length - k));
  return out;
}

/** 1 for the same normalized name, 0.6 when one name starts or ends with the other (4 characters or more), else 0. */
function nameScore(a: Unit, b: Unit): number {
  let best = 0;
  for (const x of a.names) {
    for (const y of b.names) {
      if (x === y) return 1;
      const [s, l] = x.length < y.length ? [x, y] : [y, x];
      if (s.length >= 4 && s.length / l.length >= 0.6 && (l.startsWith(s) || l.endsWith(s))) best = 0.6;
    }
  }
  return best;
}

/** The entries of the ignore file: `symbol`, `file.ts` (relative to `video/`) or `file.ts:symbol`. `#` starts a comment. */
function readIgnore(ref: ProjectRef): string[] {
  const file = path.join(ref.dir, IGNORE_FILE);
  if (!existsSync(file)) return [];
  return readFileSync(file, 'utf8').split(/\r?\n/).map((l) => l.replace(/#.*/, '').trim()).filter(Boolean);
}

export interface DupeOptions {
  /** Lowest score (default MIN_SCORE). */
  min?: number;
  /** Keep the symbols that a `dupe-ok` mark or the ignore file leaves out. */
  all?: boolean;
  /** The engine sources (default: the engine of this repository). */
  engineDir?: string;
}

interface EngineSide {
  /** File count and newest modification time of the engine sources: a change makes a new scan. */
  stamp: string;
  units: Unit[];
  /** Engine units of each shingle. */
  df: Map<string, Unit[]>;
  byName: Map<string, Unit[]>;
  /** Engine units of each prefix and suffix of their names: an engine name that starts or ends with a project name. */
  byAffix: Map<string, Unit[]>;
}

/** The last engine scan of each engine folder. `pve check --watch` and the tests run the scan once while the engine does not change. */
const engineCache = new Map<string, EngineSide>();

function engineSide(dir: string): EngineSide {
  const files = sourceFiles(dir);
  const stamp = `${files.length}:${Math.max(0, ...files.map((f) => statSync(path.join(dir, f)).mtimeMs))}`;
  const cached = engineCache.get(dir);
  if (cached?.stamp === stamp) return cached;
  const side: EngineSide = { stamp, units: engineUnits(engineModules(dir)), df: new Map(), byName: new Map(), byAffix: new Map() };
  const add = (map: Map<string, Unit[]>, key: string, e: Unit) => {
    const list = map.get(key);
    if (!list) map.set(key, [e]);
    else if (list[list.length - 1] !== e) list.push(e);
  };
  for (const e of side.units) {
    for (const s of e.shingles) add(side.df, s, e);
    for (const n of e.names) {
      add(side.byName, n, e);
      for (const a of affixes(n)) add(side.byAffix, a, e);
    }
  }
  engineCache.set(dir, side);
  return side;
}

/** The findings of the project, best score first. */
export function findDupes(ref: ProjectRef, o: DupeOptions = {}): Finding[] {
  const min = o.min ?? MIN_SCORE;
  const { df, byName, byAffix } = engineSide(o.engineDir ?? path.join(REPO, ENGINE_SRC));
  const ignore = o.all ? [] : readIgnore(ref);
  const videoDir = path.join(ref.dir, 'video');
  const out: Finding[] = [];
  for (const rel of existsSync(videoDir) ? sourceFiles(videoDir) : []) {
    const src = readFileSync(path.join(videoDir, rel), 'utf8').replaceAll('\r\n', '\n');
    if (ignore.includes(rel)) continue;
    const lines = src.split('\n');
    for (const p of unitsOf(scanFile(src), `video/${rel}`, false)) {
      if (!o.all && (ignore.includes(p.name) || ignore.includes(`${rel}:${p.name}`))) continue;
      if (!o.all && [lines[p.line - 1], lines[p.line - 2]].some((l) => l?.includes(IGNORE_MARK))) continue;
      // candidates: engine units of the same kind with a rare shingle in common, or with a close name
      const cands = new Set<Unit>();
      for (const s of p.shingles) {
        const list = df.get(s);
        if (list && list.length <= MAX_DF) for (const e of list) cands.add(e);
      }
      // a close name: an engine name that starts or ends with a project name, or the reverse
      for (const n of p.names) {
        for (const e of byName.get(n) ?? []) cands.add(e);
        for (const e of byAffix.get(n) ?? []) cands.add(e);
        for (const a of affixes(n)) for (const e of byName.get(a) ?? []) cands.add(e);
      }
      let best: Finding | undefined;
      for (const e of cands) {
        if (e.kind !== p.kind) continue;
        const nameSim = nameScore(p, e);
        const same = p.key === e.key;
        // a short function with the same name and the same number of parameters is the same helper, written otherwise
        const twinable = nameSim === 1 && p.arity !== undefined && p.arity === e.arity && p.fp.length <= SHORT && e.fp.length <= SHORT;
        // the Jaccard similarity is at most the ratio of the set sizes: skip a pair that cannot beat the best one
        const [small, large] = p.shingles.size <= e.shingles.size ? [p.shingles, e.shingles] : [e.shingles, p.shingles];
        const jmax = large.size ? small.size / large.size : 0;
        const bound = same ? 1 : Math.max(0.75 * jmax + 0.25 * nameSim, twinable ? 0.5 + 0.4 * jmax : 0);
        if (bound < min || (best && bound <= best.score)) continue;
        let shared = 0;
        for (const s of small) if (large.has(s)) shared++;
        const union = small.size + large.size - shared;
        const jac = union ? shared / union : 0;
        const twin = twinable && jac > 0.05;
        const score = same ? 0.9 + 0.1 * nameSim : Math.max(0.75 * jac + 0.25 * nameSim, twin ? 0.5 + 0.4 * jac : 0);
        if (score < min || (best && score <= best.score)) continue;
        const body = same ? (p.kind === 'glsl' ? 'same GLSL' : 'same body') : `${p.kind === 'glsl' ? 'GLSL ' : ''}body ${Math.round(jac * 100)}% alike`;
        const name = twin ? ', same name and parameter count' : nameSim === 1 ? ', same name' : nameSim ? ', close name' : '';
        best = {
          file: p.file, line: p.line, symbol: p.name, kind: p.kind,
          engine: { module: e.module!, export: e.kind === 'glsl' ? `${e.export} › ${e.name}` : e.name, file: e.file, line: e.line },
          score: Math.round(score * 100) / 100, reason: body + name,
        };
      }
      if (best) out.push(best);
    }
  }
  return out.sort((a, b) => b.score - a.score || a.file.localeCompare(b.file) || a.line - b.line);
}

/** One line per finding: `video/scenes/_x.ts:12  lerp  =  @pve/engine/util lerp (packages/engine/src/util.ts:13)  0.95  same body`. */
export function formatDupe(f: Finding): string {
  return `${f.file}:${f.line}  ${f.symbol}  =  ${f.engine.module} ${f.engine.export} (${f.engine.file}:${f.engine.line})  ${f.score.toFixed(2)}  ${f.reason}`;
}
