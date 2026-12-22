// pve commit: commits chosen paths only, after the gate, with the "Ran:" section that the repository's
// commit messages carry. It never stages the rest of the work tree (another agent can work in it).
import { existsSync, mkdirSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { CliError } from './out';
import type { GateResult } from './gate';
import { loadIgnore } from './ignore';

function git(cwd: string, ...args: string[]): { out: string; code: number } {
  const r = Bun.spawnSync(['git', ...args], { cwd, stdout: 'pipe', stderr: 'pipe' });
  return { out: (r.stdout.toString() + r.stderr.toString()).trimEnd(), code: r.exitCode ?? 1 };
}

/** The commit message: the summary, then what ran. */
export function commitMessage(summary: string, ran: GateResult[], extra: string[] = []): string {
  const lines = [...ran.filter((r) => r.status === 'ok').map((r) => r.name), ...extra];
  return lines.length ? `${summary}\n\nRan:\n${lines.map((l) => `- ${l}`).join('\n')}\n` : `${summary}\n`;
}

/** The paths (relative to `cwd`) that differ from HEAD or are new, excluding files in .pveignore. */
export function changedPaths(cwd: string, paths: string[]): string[] {
  const isIgnored = loadIgnore(cwd);
  const normPaths = paths.map((p) => p.replaceAll('\\', '/'));
  // -z: paths come raw (no quoting, no octal escapes of non-ASCII names), each entry ends with NUL
  const r = git(cwd, 'status', '--porcelain', '-z', '--untracked-files=all', '--', ...normPaths);
  if (r.code !== 0) throw new CliError({ rule: 'git', message: r.out, fix: 'run the command in a git repository' });
  const entries = r.out.split('\0');
  const out: string[] = [];
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i]!;
    if (!entry) continue;
    const status = entry.slice(0, 2);
    const file = entry.slice(3).replaceAll('\\', '/');
    // a rename or copy: the entry holds the new path, the next entry the old one
    if (status[0] === 'R' || status[0] === 'C') i++;
    if (status === '??' && isIgnored(file)) continue;
    out.push(file);
  }
  return out;
}

/**
 * Stages specific resolved `files` and commits them alone: leaves everything else that is staged
 * where it is. `exclude`: globs of files to leave out. Throws a CliError when no path has a change.
 */
export function commitPaths(cwd: string, message: string, paths: string[], dry = false, exclude: string[] = []): { commit: string; files: string[] } {
  const normPaths = paths.map((p) => p.replaceAll('\\', '/'));
  // an exclude is a file, a folder or a glob
  const out = exclude.map((e) => e.replaceAll('\\', '/').replace(/\/$/, '')).map((e) => ({ e, glob: new Bun.Glob(e) }));
  const files = changedPaths(cwd, normPaths).filter((f) => !out.some(({ e, glob }) => f === e || f.startsWith(`${e}/`) || glob.match(f)));
  if (!files.length) throw new CliError({ rule: 'commit', message: `nothing to commit in ${normPaths.join(', ')}`, fix: 'change a file there, or name other paths with --paths' });

  if (dry) {
    return { commit: 'dry-run', files };
  }

  const toAdd = files.filter((f) => existsSync(path.resolve(cwd, f)));
  const toRm = files.filter((f) => !existsSync(path.resolve(cwd, f)));
  if (toAdd.length) {
    const add = git(cwd, 'add', '-A', '--', ...toAdd);
    if (add.code !== 0) throw new CliError({ rule: 'git', message: `git add failed: ${add.out}` });
  }
  if (toRm.length) {
    const rm = git(cwd, 'rm', '-f', '--ignore-unmatch', '--', ...toRm);
    if (rm.code !== 0) throw new CliError({ rule: 'git', message: `git rm failed: ${rm.out}` });
  }

  // Use a temporary file for the commit message to avoid Windows shell quoting/newline corruption
  const scratchDir = path.join(cwd, '.scratch');
  mkdirSync(scratchDir, { recursive: true });
  const msgFile = path.join(scratchDir, `commit_${Date.now().toString(36)}.tmp`);
  writeFileSync(msgFile, message, 'utf8');
  const c = git(cwd, 'commit', '-F', msgFile, '--', ...files);
  try { unlinkSync(msgFile); } catch {}
  if (c.code !== 0) throw new CliError({ rule: 'git', message: `git commit failed: ${c.out}` });

  return { commit: git(cwd, 'rev-parse', '--short', 'HEAD').out, files };
}

function gitEnv(cwd: string, env: Record<string, string>, ...args: string[]): { out: string; code: number } {
  const r = Bun.spawnSync(['git', ...args], { cwd, stdout: 'pipe', stderr: 'pipe', env: { ...process.env, ...env } });
  return { out: (r.stdout.toString() + r.stderr.toString()).trimEnd(), code: r.exitCode ?? 1 };
}

/** `mode sha` of each path in the -z output of `git ls-tree` (`mode type sha\tpath`) or `git ls-files -s` (`mode sha stage\tpath`). */
function entries(out: string, tree: boolean): Map<string, string> {
  const m = new Map<string, string>();
  for (const line of out.split('\0').filter(Boolean)) {
    const [meta, file] = line.split('\t') as [string, string];
    const w = meta.split(' ');
    m.set(file, tree ? `${w[0]} ${w[2]}` : `${w[0]} ${w[1]}`);
  }
  return m;
}

/**
 * Commits the hunks of the unified diff `patch` (a file, `git diff` output against HEAD) and nothing else: the rest of the work tree
 * and of the index stay as they are. It builds the commit in a temporary index (HEAD plus the patch), moves the branch to it, then
 * gives the index entries of the patched files the new HEAD version where the index held the old HEAD version (where another agent
 * staged a file, its entry stays). Throws a CliError when the patch does not apply to HEAD.
 */
export function commitPatch(cwd: string, message: string, patch: string, dry = false): { commit: string; files: string[] } {
  const index = git(cwd, 'rev-parse', '--git-path', `pve-index-${process.pid}`).out;
  const env = { GIT_INDEX_FILE: path.resolve(cwd, index) };
  try {
    const old = git(cwd, 'rev-parse', 'HEAD').out;
    const read = gitEnv(cwd, env, 'read-tree', old);
    if (read.code !== 0) throw new CliError({ rule: 'git', message: `git read-tree failed: ${read.out}` });
    const apply = gitEnv(cwd, env, 'apply', '--cached', '--recount', '--whitespace=nowarn', path.resolve(patch));
    if (apply.code !== 0) throw new CliError({ rule: 'commit', message: `the patch does not apply to HEAD: ${apply.out}`, fix: 'make the patch with git diff against HEAD, of the hunks to commit' });
    const files = gitEnv(cwd, env, 'diff', '--cached', '--name-only', '-z', old).out.split('\0').filter(Boolean);
    if (!files.length) throw new CliError({ rule: 'commit', message: 'the patch changes nothing' });
    if (dry) return { commit: 'dry-run', files };
    const tree = gitEnv(cwd, env, 'write-tree').out;
    const scratchDir = path.join(cwd, '.scratch');
    mkdirSync(scratchDir, { recursive: true });
    const msgFile = path.join(scratchDir, `commit_${Date.now().toString(36)}.tmp`);
    writeFileSync(msgFile, message, 'utf8');
    const made = git(cwd, 'commit-tree', tree, '-p', old, '-F', msgFile);
    try { unlinkSync(msgFile); } catch {}
    if (made.code !== 0) throw new CliError({ rule: 'git', message: `git commit-tree failed: ${made.out}` });
    // the old value guards against a commit of another process in between
    const moved = git(cwd, 'update-ref', '-m', 'pve commit --patch', 'HEAD', made.out, old);
    if (moved.code !== 0) throw new CliError({ rule: 'git', message: `git update-ref failed: ${moved.out}` });
    const before = entries(git(cwd, 'ls-tree', '-z', old, '--', ...files).out, true);
    const after = entries(git(cwd, 'ls-tree', '-z', made.out, '--', ...files).out, true);
    const staged = entries(git(cwd, 'ls-files', '-s', '-z', '--', ...files).out, false);
    const info = files.filter((f) => staged.get(f) === before.get(f)).map((f) => (after.has(f) ? `${after.get(f)}\t${f}` : `0 ${'0'.repeat(40)}\t${f}`));
    if (info.length) {
      const r = Bun.spawnSync(['git', 'update-index', '--index-info'], { cwd, stdin: Buffer.from(info.join('\n') + '\n'), stdout: 'pipe', stderr: 'pipe' });
      if (r.exitCode !== 0) throw new CliError({ rule: 'git', message: `git update-index failed: ${r.stderr.toString()}` });
    }
    return { commit: git(cwd, 'rev-parse', '--short', 'HEAD').out, files };
  } finally {
    rmSync(env.GIT_INDEX_FILE, { force: true });
  }
}
