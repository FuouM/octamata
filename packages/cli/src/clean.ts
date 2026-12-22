// pve clean: moves old command output (stills, sheets, probe strips, render frames, job logs) to the Recycle Bin of Windows.
// Nothing is deleted for good: the Recycle Bin gives each item back. It never touches out/cache (Chrome profiles, the render
// server), sources, assets or the MP4 files of renders unless --kinds names renders.
import { existsSync, mkdirSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { alive, ROOT } from './browser';
import { listJobs } from './jobs';
import { CliError } from './out';

/** The kinds of output and the folders under a project's out/ (or under the repository's out/ for jobs and gate). */
export const CLEAN_KINDS: Record<string, { dir: string; root?: boolean; doc: string }> = {
  stills: { dir: 'stills', doc: 'pve still' },
  look: { dir: 'look', doc: 'pve look' },
  probe: { dir: 'probe', doc: 'pve probe crop strips' },
  motion: { dir: 'motion', doc: 'pve motion graphs' },
  rig: { dir: 'rig', doc: 'pve rig sheets' },
  boards: { dir: 'boards', doc: 'pve board' },
  props: { dir: 'props', doc: 'pve props' },
  parity: { dir: 'swf-parity', doc: 'pve swf parity sheets and records' },
  frames: { dir: 'render', doc: 'the lossless segments of renders (out/render/<name>/frames), not the MP4' },
  renders: { dir: 'render', doc: 'whole render folders, the MP4 too' },
  jobs: { dir: 'jobs', root: true, doc: 'logs of finished jobs (out/jobs)' },
  gate: { dir: 'gate', root: true, doc: 'the step logs of the last gate (out/gate)' },
  sheets: { dir: 'frames', root: true, doc: 'pve frames sheets (out/frames)' },
};
export const DEFAULT_KINDS = ['stills', 'look', 'probe', 'motion', 'rig', 'boards', 'props', 'frames', 'jobs'];

export interface CleanItem { kind: string; path: string; bytes: number; mtime: number }

function size(p: string): number {
  const s = statSync(p);
  if (!s.isDirectory()) return s.size;
  return readdirSync(p).reduce((n, f) => n + size(path.join(p, f)), 0);
}

/** The items to move: the entries of the folders of `kinds` in `projectDirs` (and the repository), last changed before `before` (ms). */
export function cleanItems(projectDirs: string[], kinds: string[], before: number): CleanItem[] {
  const running = new Set(kinds.includes('jobs') ? listJobs((j) => alive(j.pid)).jobs.filter((j) => j.state === 'running').map((j) => j.id) : []);
  const items: CleanItem[] = [];
  const add = (kind: string, p: string) => {
    const mtime = statSync(p).mtimeMs;
    if (mtime < before) items.push({ kind, path: p, bytes: size(p), mtime });
  };
  for (const kind of kinds) {
    const k = CLEAN_KINDS[kind];
    if (!k) throw new CliError({ rule: 'clean', message: `no kind '${kind}'`, fix: `kinds: ${Object.keys(CLEAN_KINDS).join(', ')}` });
    const bases = k.root ? [path.join(ROOT, 'out', k.dir)] : projectDirs.map((d) => path.join(d, 'out', k.dir));
    for (const base of bases) {
      if (!existsSync(base)) continue;
      for (const name of readdirSync(base)) {
        const p = path.join(base, name);
        if (kind === 'jobs' && running.has(name.replace(/\.(json|log|exit)$/, ''))) continue;
        if (kind === 'frames') {
          const f = path.join(p, 'frames');
          if (statSync(p).isDirectory() && existsSync(f)) add(kind, f);
        } else add(kind, p);
      }
    }
  }
  return items;
}

/** Moves the items to the Recycle Bin (Windows: Microsoft.VisualBasic FileSystem, one PowerShell run for all). Returns the paths that failed. */
export function recycle(items: CleanItem[]): string[] {
  if (process.platform !== 'win32') throw new CliError({ rule: 'clean', message: 'pve clean moves files to the Recycle Bin of Windows; this platform has none' });
  if (!items.length) return [];
  // the list goes through a UTF-8 file: a path with Japanese letters on a command line breaks in the console code page
  const dir = path.join(ROOT, 'out/cache');
  mkdirSync(dir, { recursive: true });
  const list = path.join(dir, `clean-${process.pid}.txt`);
  writeFileSync(list, items.map((i) => i.path).join('\n') + '\n', 'utf8');
  const script = [
    'Add-Type -AssemblyName Microsoft.VisualBasic',
    `foreach ($p in Get-Content -LiteralPath '${list.replaceAll("'", "''")}' -Encoding UTF8) {`,
    '  if (-not $p) { continue }',
    '  try {',
    "    if (Test-Path -LiteralPath $p -PathType Container) { [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteDirectory($p, 'OnlyErrorDialogs', 'SendToRecycleBin') }",
    "    else { [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteFile($p, 'OnlyErrorDialogs', 'SendToRecycleBin') }",
    '  } catch { [Console]::Out.WriteLine("FAILED`t$p`t$($_.Exception.Message)") }',
    '}',
    `Remove-Item -LiteralPath '${list.replaceAll("'", "''")}'`,
  ].join('\n');
  const r = Bun.spawnSync(['powershell.exe', '-NoProfile', '-NonInteractive', '-Command', '[Console]::OutputEncoding = [Text.Encoding]::UTF8; ' + script], { stdout: 'pipe', stderr: 'pipe', windowsHide: true });
  const failed = r.stdout.toString().split(/\r?\n/).filter((l) => l.startsWith('FAILED\t')).map((l) => l.split('\t').slice(1).join('  '));
  if (r.exitCode !== 0) failed.push(`powershell exit ${r.exitCode}: ${r.stderr.toString().trim()}`);
  return failed;
}
