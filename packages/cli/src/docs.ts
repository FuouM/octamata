// pve doc: tools for the markdown docs of the repository.
// lint: the writing rules that the docs break most (AGENTS.md "Docs", "Commits and paths"): dollar signs (the doc renderer
// reads them as LaTeX: write money as "USD 134"), LaTeX commands, curly quotes, semicolons in prose, and machine paths.
// dossier: the evidence of a project for a making-of paper, as small markdown files (an agent reads and writes them in
// chunks): the commits by week, the review notes, the benchmark and render records, the scene files.
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { ROOT } from './browser';
import { changedPaths } from './commit';
import { readProjectNotes } from './notes';
import type { Project } from './project';
import { readRecords } from './records';

export interface DocFinding { file: string; line: number; rule: string; text: string }

const RULES: { rule: string; re: RegExp; why: string }[] = [
  { rule: 'dollar', re: /\\?\$/, why: 'a dollar sign renders as LaTeX: write money as USD 134' },
  { rule: 'latex', re: /\\(frac|textcolor|colorbox|mathrm|text|times|cdot|sqrt|sum|alpha|beta|left|right)\b/, why: 'a LaTeX command: the docs have no math' },
  { rule: 'curly-quote', re: /[\u2018\u2019\u201C\u201D]/, why: 'a curly quote: write plain quotes' },
  { rule: 'semicolon', re: /;/, why: 'a semicolon: write two sentences (STE)' },
  { rule: 'machine-path', re: /\b[A-Za-z]:[\\/][^\s`]*|\/Users\/|\/home\/|%(USERPROFILE|APPDATA|LOCALAPPDATA)%/, why: 'a machine path: write a path from the repository root' },
];

/** The prose of a markdown line: code spans and link targets removed. */
const prose = (line: string) => line.replace(/`[^`]*`/g, '').replace(/\]\([^)]*\)/g, ']');

/** The findings of the markdown files. Lines in code fences and in tables of commands keep their code spans out of the check. */
export function lintDocs(files: string[]): DocFinding[] {
  const out: DocFinding[] = [];
  for (const file of files) {
    let fence = false;
    readFileSync(file, 'utf8').split(/\r?\n/).forEach((raw, i) => {
      if (/^\s*(```|~~~)/.test(raw)) { fence = !fence; return; }
      if (fence) return;
      const text = prose(raw);
      for (const r of RULES) if (r.re.test(text)) out.push({ file: path.relative(ROOT, file).replaceAll('\\', '/'), line: i + 1, rule: r.rule, text: `${r.why}: ${raw.trim().slice(0, 120)}` });
    });
  }
  return out;
}

/** The markdown files that the work tree changes (git status, without .pveignore). */
export function changedDocs(): string[] {
  return changedPaths(ROOT, ['.']).filter((f) => f.endsWith('.md') && existsSync(path.join(ROOT, f))).map((f) => path.join(ROOT, f));
}

const git = (...a: string[]) => Bun.spawnSync(['git', ...a], { cwd: ROOT, stdout: 'pipe' }).stdout.toString();

/** Monday of the week of `iso` (YYYY-MM-DD). */
function weekOf(iso: string): string {
  const d = new Date(iso.slice(0, 10));
  d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
  return d.toISOString().slice(0, 10);
}

/** Splits `lines` into files of at most `size` lines: <base>.md, <base>-2.md, ... Returns the files. */
function writeChunks(dir: string, base: string, title: string, lines: string[], size = 200): string[] {
  const files: string[] = [];
  for (let i = 0, k = 1; i < Math.max(1, lines.length); i += size, k++) {
    const file = path.join(dir, `${base}${k > 1 ? `-${k}` : ''}.md`);
    writeFileSync(file, `# ${title}${k > 1 ? ` (part ${k})` : ''}\n\n${lines.slice(i, i + size).join('\n')}\n`);
    files.push(file);
  }
  return files;
}

/** Writes the dossier of project `p` to `dir`. Returns the files written. */
export function writeDossier(p: Project, dir: string): string[] {
  mkdirSync(dir, { recursive: true });
  const own = path.relative(ROOT, p.dir).replaceAll('\\', '/');
  const files: string[] = [];

  // the commits that change the project, by week, oldest first
  const log = git('log', '--reverse', '--date=short', '--format=%x1e%h%x1f%ad%x1f%s', '--shortstat', '--', own).split('\x1e').filter((s) => s.trim());
  const commits: string[] = [];
  let week = '';
  for (const entry of log) {
    const [head, ...rest] = entry.trim().split('\n');
    const [hash, date, subject] = head!.split('\x1f') as [string, string, string];
    const stat = rest.join(' ').trim().replace(/\s+/g, ' ');
    if (weekOf(date) !== week) { week = weekOf(date); commits.push('', `## Week of ${week}`, ''); }
    commits.push(`- ${date} ${hash} ${subject}${stat ? ` (${stat})` : ''}`);
  }
  files.push(...writeChunks(dir, '01-commits', `Commits of ${own} (${log.length})`, commits));

  // the review notes, open and resolved
  const notes = readProjectNotes(p).sort((x, y) => x.t - y.t);
  files.push(...writeChunks(dir, '02-notes', `Review notes (${notes.length})`, notes.map((n) => `- ${n.id} at ${n.t.toFixed(2)} s, clip ${n.clip}${n.resolved ? `, resolved ${n.resolved.slice(0, 10)}` : ', open'}: ${n.text}`)));

  // the benchmark and render records: the first and the last median of each workload
  const recs = readRecords().filter((r) => r.project === p.id);
  const byId = new Map<string, typeof recs>();
  for (const r of recs) byId.set(r.id, [...(byId.get(r.id) ?? []), r]);
  const bench = [...byId].sort(([a], [b]) => a.localeCompare(b)).map(([id, rs]) => {
    const s = [...rs].sort((x, y) => x.ts.localeCompare(y.ts));
    return `- ${id}: ${s.length} run(s), first ${s[0]!.ts.slice(0, 10)} median ${s[0]!.medianMs.toFixed(2)} ms, last ${s[s.length - 1]!.ts.slice(0, 10)} median ${s[s.length - 1]!.medianMs.toFixed(2)} ms (${s[s.length - 1]!.machine.gpu})`;
  });
  files.push(...writeChunks(dir, '03-bench', `Benchmark and render records (${recs.length})`, bench));

  // the modules of the project: lines and last commit
  const mods: string[] = [];
  const walk = (d: string) => {
    for (const n of readdirSync(d)) {
      const f = path.join(d, n);
      if (statSync(f).isDirectory()) { if (n !== 'assets' && n !== 'out') walk(f); continue; }
      if (!n.endsWith('.ts')) continue;
      const rel = path.relative(ROOT, f).replaceAll('\\', '/');
      const last = git('log', '-1', '--date=short', '--format=%ad %h', '--', rel).trim();
      mods.push(`- ${rel}: ${readFileSync(f, 'utf8').split('\n').length} lines${last ? `, last ${last}` : ''}`);
    }
  };
  if (existsSync(path.join(p.dir, 'video'))) walk(path.join(p.dir, 'video'));
  files.push(...writeChunks(dir, '04-modules', `Modules (${mods.length})`, mods));

  // the edit: clips with times and scenes
  files.push(...writeChunks(dir, '05-edit', `The edit (${p.resolved.clips.length} clips, ${p.resolved.duration.toFixed(2)} s)`, p.resolved.clips.map((c) => `- ${c.id}: ${c.start.toFixed(2)}..${c.end.toFixed(2)} s, scene ${c.scene ?? 'card'}${c.brief ? `: ${c.brief}` : ''}`)));
  return files;
}
