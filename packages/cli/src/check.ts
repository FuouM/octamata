// pve check (DESIGN 8.1 step 4): validates and lints a project in under a second, without a browser.
//   song inputs load, video.json schema, time expressions, clip overlaps and gaps, cuts off the beat,
//   scene files exist and compile (Bun transpile), have a default class, use no banned calls, and read only
//   the audio features that the song has. The banned calls and the default class come from the code tokens of the
//   TypeScript scanner: text in comments, strings and templates is not code.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { computeLineStarts, createScanner, LanguageVariant, SyntaxKind } from 'typescript/unstable/ast';
import { lintVideo, markerAmbiguities, OFF_BEAT_TOLERANCE_SEC, type Features } from '@pve/core';
import { VIDEO_FILE } from '@pve/core/projects';
import { assetsError, MANIFEST_FILE, readManifest, verifyAssets } from './assets';
import { CliError, fmtBarBeat, fmtTime, type Problem } from './out';
import { readNotes } from './notes';
import { loadProject, SCENES_DIR, type Project, type ProjectRef } from './project';
import { KIT_FILE, kitStale } from './kit';
import { findDupes, IGNORE_MARK } from './dupes';

export interface CheckReport {
  problems: Problem[];
  /** Undefined when the song or the edit does not load. */
  project?: Project;
  /** Scene files read in video/scenes/. */
  sceneFiles: number;
}

/** Banned calls: `<object>.<member>(…)`. They make a frame depend on when it renders. `new Date()` is checked apart. */
const BANNED_MEMBERS: Record<string, Record<string, string>> = {
  Math: { random: 'Math.random()' },
  Date: { now: 'Date.now()' },
  performance: { now: 'performance.now()' },
};

/** Keys of `f.a` (AudioSample) and the features.json entry each one reads. Mix envelopes always exist. */
const SAMPLE_KEYS: Record<string, string | null> = {
  rms: null, low: null, mid: null, high: null,
  vocal: 'envelopes.vocal', drums: 'envelopes.drums', bass: 'envelopes.bass', other: 'envelopes.other',
  kick: 'onsets.kick', snare: 'onsets.snare', hat: 'onsets.hat', vonset: 'onsets.vocal',
};
/** AudioData methods: env/envPeak read an envelope, hit/events read onsets. */
const METHOD_KIND: Record<string, 'envelopes' | 'onsets'> = { env: 'envelopes', envPeak: 'envelopes', hit: 'onsets', events: 'onsets' };

export interface SceneScan {
  /** Line (1-based) and call of each banned call in the code (not in comments, strings or template text). */
  banned: { line: number; call: string }[];
  /** Line and features.json entry (`onsets.kick`) of each feature read. */
  reads: { line: number; feature: string }[];
  /** The code has the declaration `export default class` (not only the text in a string or comment). */
  defaultClass: boolean;
}

/** One token of the code: its kind, text (the value for a string literal) and line (1-based). */
export interface CodeToken { kind: SyntaxKind; text: string; line: number }

/** Tokens after which a `/` divides. After the other tokens a `/` starts a regular expression. */
const ENDS_OPERAND = new Set<SyntaxKind>([
  SyntaxKind.Identifier, SyntaxKind.PrivateIdentifier, SyntaxKind.NumericLiteral, SyntaxKind.BigIntLiteral, SyntaxKind.StringLiteral,
  SyntaxKind.NoSubstitutionTemplateLiteral, SyntaxKind.TemplateTail, SyntaxKind.RegularExpressionLiteral,
  SyntaxKind.CloseParenToken, SyntaxKind.CloseBracketToken, SyntaxKind.PlusPlusToken, SyntaxKind.MinusMinusToken,
  SyntaxKind.ThisKeyword, SyntaxKind.SuperKeyword, SyntaxKind.NullKeyword, SyntaxKind.TrueKeyword, SyntaxKind.FalseKeyword,
]);

/**
 * The code tokens of a TypeScript source, with the TypeScript scanner: comments are trivia, a string, a regular
 * expression and each text part of a template literal are one token, and the tokens of a `${…}` interpolation are code.
 * It does not parse, so it never throws: broken syntax gives a token stream that a parser would reject (`pve check`
 * reports such a file with the transpiler first).
 */
export function codeTokens(src: string): CodeToken[] {
  const scanner = createScanner(true, LanguageVariant.Standard, src);
  const starts = computeLineStarts(src);
  const lineOf = (pos: number) => {
    let lo = 0, hi = starts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (starts[mid]! <= pos) lo = mid; else hi = mid - 1;
    }
    return lo + 1;
  };
  // the open braces: `{` of code, or the `${` of a template (its `}` continues the template text)
  const braces: ('code' | 'template')[] = [];
  const out: CodeToken[] = [];
  let prev: SyntaxKind | undefined;
  for (let kind = scanner.scan(); kind !== SyntaxKind.EndOfFile; kind = scanner.scan()) {
    if (kind === SyntaxKind.OpenBraceToken) braces.push('code');
    else if (kind === SyntaxKind.TemplateHead) braces.push('template');
    else if (kind === SyntaxKind.CloseBraceToken) {
      if (braces.pop() === 'template') {
        kind = scanner.reScanTemplateToken(false);
        if (kind === SyntaxKind.TemplateMiddle) braces.push('template');
      }
    } else if ((kind === SyntaxKind.SlashToken || kind === SyntaxKind.SlashEqualsToken) && (prev === undefined || !ENDS_OPERAND.has(prev))) {
      kind = scanner.reScanSlashToken();
    }
    const text = kind === SyntaxKind.StringLiteral || kind === SyntaxKind.NoSubstitutionTemplateLiteral || kind === SyntaxKind.Identifier ? scanner.getTokenValue() : scanner.getTokenText();
    out.push({ kind, text, line: lineOf(scanner.getTokenStart()) });
    prev = kind;
  }
  return out;
}

/**
 * The banned calls in the tokens: `Math.random()`, also split over lines, with `?.`, or as `Math['random']()`, and
 * `new Date()` or `new Date` without arguments. Each at the line of its first token.
 */
function bannedCalls(t: CodeToken[]): SceneScan['banned'] {
  const out: SceneScan['banned'] = [];
  const is = (i: number, kind: SyntaxKind) => t[i]?.kind === kind;
  for (let i = 0; i < t.length; i++) {
    const tok = t[i]!;
    if (tok.kind === SyntaxKind.NewKeyword && is(i + 1, SyntaxKind.Identifier) && t[i + 1]!.text === 'Date') {
      const next = t[i + 2]?.kind;
      // new Date() and new Date read the clock; new Date(x) and new Date.y do not
      if ((next === SyntaxKind.OpenParenToken && is(i + 3, SyntaxKind.CloseParenToken)) || (next !== SyntaxKind.OpenParenToken && next !== SyntaxKind.DotToken)) {
        out.push({ line: tok.line, call: 'new Date()' });
      }
      continue;
    }
    if (tok.kind !== SyntaxKind.Identifier || !Object.hasOwn(BANNED_MEMBERS, tok.text)) continue;
    const members = BANNED_MEMBERS[tok.text]!;
    let k = i + 1, member: string | undefined;
    if ((is(k, SyntaxKind.DotToken) || is(k, SyntaxKind.QuestionDotToken)) && is(k + 1, SyntaxKind.Identifier)) {
      member = t[k + 1]!.text; k += 2;
    } else if (is(k, SyntaxKind.OpenBracketToken) && (is(k + 1, SyntaxKind.StringLiteral) || is(k + 1, SyntaxKind.NoSubstitutionTemplateLiteral)) && is(k + 2, SyntaxKind.CloseBracketToken)) {
      member = t[k + 1]!.text; k += 3;
    }
    if (member === undefined || !Object.hasOwn(members, member)) continue;
    if (is(k, SyntaxKind.QuestionDotToken)) k++; // Math.random?.()
    if (is(k, SyntaxKind.OpenParenToken)) out.push({ line: tok.line, call: members[member]! });
  }
  return out;
}

/** True when the tokens have `export default class`. */
function hasDefaultClass(t: CodeToken[]): boolean {
  return t.some((x, i) => x.kind === SyntaxKind.ExportKeyword && t[i + 1]?.kind === SyntaxKind.DefaultKeyword && t[i + 2]?.kind === SyntaxKind.ClassKeyword);
}

/**
 * Blanks comments (keeps line breaks) so that the scans below see code and strings only. Strings and
 * template literals are kept; `${...}` inside a template is code.
 */
export function stripComments(src: string): string {
  let out = '';
  const stack: string[] = []; // open template literals and `${` code blocks
  let i = 0;
  while (i < src.length) {
    const c = src[i]!, n = src[i + 1];
    const inTemplate = stack[stack.length - 1] === '`';
    if (inTemplate) {
      if (c === '\\') { out += c + (n ?? ''); i += 2; continue; }
      if (c === '`') { stack.pop(); out += c; i++; continue; }
      if (c === '$' && n === '{') { stack.push('{'); out += '${'; i += 2; continue; }
      out += c; i++; continue;
    }
    if (c === '/' && n === '/') {
      while (i < src.length && src[i] !== '\n') { out += ' '; i++; }
      continue;
    }
    if (c === '/' && n === '*') {
      const end = src.indexOf('*/', i + 2);
      const stop = end < 0 ? src.length : end + 2;
      out += src.slice(i, stop).replace(/[^\n]/g, ' ');
      i = stop;
      continue;
    }
    if (c === '"' || c === "'") {
      let j = i + 1;
      while (j < src.length && src[j] !== c && src[j] !== '\n') j += src[j] === '\\' ? 2 : 1;
      out += src.slice(i, j + 1);
      i = j + 1;
      continue;
    }
    if (c === '`') { stack.push('`'); out += c; i++; continue; }
    if (stack.length && c === '{') { stack.push('{'); out += c; i++; continue; }
    if (stack.length && c === '}') { stack.pop(); out += c; i++; continue; }
    out += c; i++;
  }
  return out;
}

/**
 * Finds banned calls, feature reads and the default class in the source of a scene file. The banned calls and the
 * default class come from the code tokens (`codeTokens`). The feature reads come from the source without comments,
 * because they name the feature in a string (`au.hit('kick', t)`).
 */
export function scanScene(src: string): SceneScan {
  const tokens = codeTokens(src);
  const code = stripComments(src);
  const lines = code.split('\n');
  const reads: SceneScan['reads'] = [];
  const keyRe = new RegExp(`\\.a\\.(${Object.keys(SAMPLE_KEYS).join('|')})\\b`, 'g');
  const methodRe = /\.(env|envPeak|hit|events)\(\s*['"]([A-Za-z]+)['"]/g;
  const destructRe = /\{([^{}]*)\}\s*=\s*[\w.]*\.a\b/g;
  lines.forEach((text, k) => {
    const line = k + 1;
    for (const m of text.matchAll(keyRe)) {
      const feature = SAMPLE_KEYS[m[1]!];
      if (feature) reads.push({ line, feature });
    }
    for (const m of text.matchAll(methodRe)) reads.push({ line, feature: `${METHOD_KIND[m[1]!]}.${m[2]}` });
    for (const m of text.matchAll(destructRe)) {
      for (const part of m[1]!.split(',')) {
        const feature = SAMPLE_KEYS[part.split(':')[0]!.trim()];
        if (feature) reads.push({ line, feature });
      }
    }
  });
  return { banned: bannedCalls(tokens), reads, defaultClass: hasDefaultClass(tokens) };
}

/** True when features.json has the entry: an envelope, or an onset kind with at least one hit. */
function hasFeature(features: Features, feature: string): boolean {
  const [kind, key = ''] = feature.split('.');
  const group: object = kind === 'onsets' ? features.onsets : features.envelopes;
  const v: unknown = key in group ? Object.getOwnPropertyDescriptor(group, key)?.value : undefined;
  return Array.isArray(v) && v.length > 0;
}

const transpiler = new Bun.Transpiler({ loader: 'ts' });

/** Runs every check. Never throws for a problem in the project: each one is a Problem. */
export async function checkProject(ref: ProjectRef): Promise<CheckReport> {
  const { project, problems } = await loadProject(ref);
  try {
    readNotes(ref);
  } catch (e) {
    if (!(e instanceof CliError)) throw e;
    problems.push({ severity: 'error', ...e.problem });
  }
  // the asset files of the release (video/assets.json): missing or changed files are an error that names `pve assets fetch`
  if (existsSync(path.join(ref.dir, MANIFEST_FILE))) {
    try {
      const bad = verifyAssets(ref, readManifest(ref));
      if (bad.length) problems.push({ severity: 'error', ...assetsError(ref, bad).problem });
    } catch (e) {
      if (!(e instanceof CliError)) throw e;
      problems.push({ severity: 'error', ...e.problem });
    }
  }
  const sceneDir = path.join(ref.dir, SCENES_DIR);
  const sceneFiles = existsSync(sceneDir) ? readdirSync(sceneDir).filter((f) => f.endsWith('.ts')).sort() : [];

  // scene files: compile, banned calls, feature reads (all files, helpers too)
  const scans = new Map<string, SceneScan>();
  for (const name of sceneFiles) {
    const file = `${SCENES_DIR}/${name}`;
    const src = readFileSync(path.join(ref.dir, file), 'utf8');
    try {
      transpiler.transformSync(src);
    } catch (e) {
      // Bun throws a BuildMessage: { message, position: { line, column } }, not an Error
      const p: unknown = typeof e === 'object' && e !== null && 'position' in e ? e.position : undefined;
      const pos = typeof p === 'object' && p !== null && 'line' in p && 'column' in p ? `line ${p.line}:${p.column}` : undefined;
      const message = typeof e === 'object' && e !== null && 'message' in e ? String(e.message) : String(e);
      problems.push({ severity: 'error', rule: 'scene-syntax', file, at: pos, message, fix: 'fix the TypeScript syntax' });
      continue;
    }
    const scan = scanScene(src);
    scans.set(name.slice(0, -3), scan);
    for (const b of scan.banned) {
      problems.push({
        severity: 'error', rule: 'banned-call', file, at: `line ${b.line}`,
        message: `${b.call} makes the frame depend on when it renders`,
        fix: 'derive everything from f.t: use hash(), noise1() or mulberry32(seed) from @pve/engine/util',
      });
    }
    if (project) {
      // one finding per missing feature, with every line that reads it
      const lines = new Map<string, number[]>();
      for (const r of scan.reads) {
        if (hasFeature(project.song.features, r.feature)) continue;
        const at = lines.get(r.feature) ?? [];
        if (!at.includes(r.line)) at.push(r.line);
        lines.set(r.feature, at);
      }
      for (const [feature, at] of lines) {
        problems.push({
          severity: 'error', rule: 'feature-missing', file, at: `line${at.length > 1 ? 's' : ''} ${at.join(', ')}`,
          message: `reads ${feature}, which generated/features.json of this song does not have (it reads as 0, no hits)`,
          fix: feature.startsWith('onsets.')
            ? 'use the beat grid (f.beat, f.beatPhase, audio.timeOfBeat) or an envelope instead, or add the detector output in Lyric-Sync'
            : 'use a mix envelope (rms, low, mid, high) instead, or add the stem to the song in Lyric-Sync',
        });
      }
    }
  }
  if (kitStale(ref)) {
    problems.push({ severity: 'warning', rule: 'kit-stale', file: KIT_FILE, message: 'the kit index does not match the scene modules', fix: `pve kit -p ${ref.id}` });
  }
  const dupes = findDupes(ref);
  if (dupes.length) {
    const top = dupes[0]!;
    problems.push({
      severity: 'warning', rule: 'engine-dupe', file: top.file, at: `line ${top.line}`,
      message: `${dupes.length} project symbol${dupes.length === 1 ? '' : 's'} probably repeat${dupes.length === 1 ? 's' : ''} an engine export (best: ${top.symbol} = ${top.engine.module} ${top.engine.export}, ${top.reason})`,
      fix: `pve dupes -p ${ref.id}, then import the engine export or mark the symbol // ${IGNORE_MARK} <reason>`,
    });
  }

  if (!project) return { problems, sceneFiles: sceneFiles.length };

  // scenes that the edit names
  const named: { name: string; at: string }[] = project.video.clips.flatMap((c, i) => (c.scene ? [{ name: c.scene, at: `clips[${i}].scene` }] : []));
  if (project.video.overlay) named.push({ name: project.video.overlay, at: 'overlay' });
  (project.video.transitions ?? []).forEach((tr, i) => named.push({ name: tr.scene, at: `transitions[${i}].scene` }));
  for (const { name, at } of named) {
    const file = `${SCENES_DIR}/${name}.ts`;
    if (!sceneFiles.includes(`${name}.ts`)) {
      problems.push({ severity: 'error', rule: 'scene-missing', file: VIDEO_FILE, at, message: `no scene file ${file}`, fix: `pve scene new ${name}, or fix the name` });
    } else if (scans.get(name) && !scans.get(name)!.defaultClass) {
      problems.push({ severity: 'error', rule: 'scene-export', file, message: 'the file has no `export default class`', fix: `export the scene class as default: export default class X extends ${at === 'overlay' ? 'Overlay' : 'Scene'}` });
    }
  }

  // the edit: overlaps, gaps, cuts off the beat
  const index = new Map(project.video.clips.map((c, i) => [c.id, i]));
  for (const f of lintVideo(project.resolved, project.timing).findings) {
    const i = f.clipId !== undefined ? index.get(f.clipId) : undefined;
    const t = f.t !== undefined ? ` (${fmtTime(f.t)}, bar ${fmtBarBeat(project.timing, f.t)})` : '';
    problems.push({
      severity: f.severity === 'error' ? 'error' : 'warning',
      rule: f.rule,
      file: VIDEO_FILE,
      at: i !== undefined ? `clips[${i}].at` : undefined,
      message: f.message + t,
      fix: LINT_FIX[f.rule],
    });
  }
  // a marker reference that reads in two ways: `@hook-2` with the markers `hook-2` and `hook`
  for (const a of markerAmbiguities(project.video)) {
    problems.push({
      severity: 'warning',
      rule: 'marker-ambiguous',
      file: VIDEO_FILE,
      at: a.path,
      message: `'${a.expr}' resolves as ${a.used}. It can also read as ${a.others.join(' or ')}`,
      fix: LINT_FIX['marker-ambiguous'],
    });
  }
  return { problems, project, sceneFiles: sceneFiles.length };
}

const LINT_FIX: Record<string, string> = {
  'marker-ambiguous': 'rename the marker without "-" (hook_2), or put a space before an offset that you mean (@hook -2)',
  'clip-subframe': 'make the clip at least one frame long, or remove it',
  'clip-overlap': 'set the `to` of the earlier clip at or before the `at` of the next one. For a crossfade use `xfade`',
  'clip-gap': 'remove the `to` of the earlier clip, or set it to the `at` of the next one',
  'cut-off-beat': `snap the cut: add @beat~ (nearest beat) or @beat<= (beat at or before, ${OFF_BEAT_TOLERANCE_SEC * 1000} ms tolerance) to its expression. Ignore it for a cut that follows the voice on purpose`,
};
