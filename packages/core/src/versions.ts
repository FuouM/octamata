// Code versions of the scene modules of a project: the studio's memo cache (SceneCtx.memo, app/vite.config.ts) and the
// signature of a rendered segment (segmentSignatures: the render route and the CLI). The version of a scene is a hash
// of: the scene file and the project files it imports (transitively), every source file of the workspace packages, the
// lockfile, the project inputs (`inputsHash`, see inputsHash) and the asset files (name and content). A change to any
// of them gives a new version, so a memo or a segment from older code or data is never taken as current.
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { REPO } from './projects.ts';
import type { ResolvedClip, ResolvedTransition, ResolvedVideo } from './types.ts';

/** `from '...'`, `import '...'`, `import('...')`. */
const IMPORT = /(?:\bfrom\s*|\bimport\s*\(?\s*)['"]([^'"]+)['"]/g;
const EXTS = ['', '.ts', '.js', '.json', '/index.ts'];

function files(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile())
    .map((e) => path.join(e.parentPath, e.name))
    .sort();
}

/** Per file: its hash and, once asked for, the project files it imports, while its size and time stay the same. */
const known = new Map<string, { size: number; mtime: number; hash: string; deps?: string[] }>();

function fileInfo(f: string): { hash: string; deps?: string[] } {
  const s = statSync(f), k = known.get(f);
  if (k && k.size === s.size && k.mtime === s.mtimeMs) return k;
  const info = { size: s.size, mtime: s.mtimeMs, hash: createHash('sha256').update(readFileSync(f)).digest('hex') };
  known.set(f, info);
  return info;
}

/**
 * The project files that a scene file imports. Only the files of a scene closure are read for imports: the workspace
 * sources go into the version by their content alone, so a comment there that looks like an import is no error.
 */
function depsOf(f: string): string[] {
  const info = fileInfo(f);
  if (info.deps) return info.deps;
  const deps: string[] = [];
  if (/\.[cm]?[jt]s$/.test(f)) {
    for (const m of readFileSync(f, 'utf8').matchAll(IMPORT)) {
      const dep = resolveImport(f, m[1]!);
      if (dep) deps.push(dep);
    }
  }
  info.deps = deps;
  return deps;
}

/** One hash over every file under packages/<pkg>/src and the lockfile. */
function workspaceHash(): string {
  const h = createHash('sha256');
  const pkgs = path.join(REPO, 'packages');
  for (const p of readdirSync(pkgs).sort()) {
    for (const f of files(path.join(pkgs, p, 'src'))) h.update(path.relative(REPO, f)).update(fileInfo(f).hash);
  }
  const lock = path.join(REPO, 'bun.lock');
  h.update(existsSync(lock) ? fileInfo(lock).hash : 'no lockfile');
  return h.digest('hex');
}

/** The project file a relative import names, or null for a package import. */
function resolveImport(from: string, spec: string): string | null {
  if (!spec.startsWith('.')) return null;
  const bare = path.resolve(path.dirname(from), spec.replace(/[?#].*$/, ''));
  for (const ext of EXTS) {
    const f = bare + ext;
    if (existsSync(f) && statSync(f).isFile()) return f;
  }
  throw new Error(`${path.relative(REPO, from)}: cannot resolve import '${spec}'`);
}

/** The scene file and every project file it imports, directly or through others (absolute paths, sorted). */
export function closure(file: string): string[] {
  const seen = new Set<string>([file]);
  const stack = [file];
  while (stack.length) {
    for (const dep of depsOf(stack.pop()!)) {
      if (!seen.has(dep)) { seen.add(dep); stack.push(dep); }
    }
  }
  return [...seen].sort();
}

/** A hash of the project inputs (the JSON the page gets, without `versions`). */
export function inputsHash(inputs: unknown): string {
  return createHash('sha256').update(JSON.stringify(inputs)).digest('hex');
}

/**
 * Scene name (file of video/scenes/ without `.ts`) -> version, for the scene files of project folder `dir` (`only`: these). A scene
 * with an import that names no file (it is being written) gets no version: its module fails to load anyway, and nothing is memoized.
 */
export function sceneVersions(dir: string, inputs: string, only?: string[]): Record<string, string> {
  const base = createHash('sha256').update(workspaceHash()).update(inputs);
  // (the content hash of each asset, kept while its size and time stay the same)
  for (const f of files(path.join(dir, 'video/assets'))) base.update(`${path.relative(dir, f)}:${fileInfo(f).hash}\n`);
  const scenesDir = path.join(dir, 'video/scenes');
  const names = only ?? readdirSync(scenesDir).filter((n) => n.endsWith('.ts')).map((n) => n.slice(0, -3));
  const out: Record<string, string> = {};
  for (const name of names) {
    let deps: string[];
    try {
      deps = closure(path.join(scenesDir, `${name}.ts`));
    } catch {
      continue;
    }
    const h = base.copy();
    for (const f of deps) h.update(path.relative(dir, f)).update(fileInfo(f).hash);
    out[name] = h.digest('hex').slice(0, 32);
  }
  return out;
}

/** The song data that a frame can read: the beat grid, the lyrics and the lyric map. */
export interface SongData {
  timing: unknown;
  lyrics?: unknown;
  lyricMap?: { doc: unknown };
}

/** A segment of a render: the frames [f0, f1) of a clip. */
export interface SegmentRef {
  clip: string;
  f0: number;
  f1: number;
}

const clipKey = (c: ResolvedClip) => ({ id: c.id, scene: c.scene ?? null, start: c.start, end: c.end, params: c.params ?? null, samples: c.samples ?? null, xfade: c.xfade ?? 0, brief: c.brief ?? null });
const transitionKey = (t: ResolvedTransition) => ({ id: t.id, scene: t.scene, at: t.at, start: t.start, end: t.end, params: t.params ?? null, samples: t.samples ?? null });

/**
 * The signature of each segment: a hash of what its frames depend on. That is the settings of the edit (fps, size,
 * overlay, post), the song data, the clips and the Over transitions on screen in the segment (with a margin of the
 * longest crossfade), and the versions (sceneVersions) of their scenes and of the overlay scene. Null is unknown: a
 * scene of the segment has no version (its file or an import of it is missing).
 */
export function segmentSignatures(dir: string, video: ResolvedVideo, song: SongData, segments: SegmentRef[]): (string | null)[] {
  const inputs = inputsHash({ fps: video.fps, size: video.size, overlay: video.overlay ?? null, post: video.post ?? null, timing: song.timing, lyrics: song.lyrics ?? null, lyricMap: song.lyricMap?.doc ?? null });
  const versions = existsSync(path.join(dir, 'video/scenes')) ? sceneVersions(dir, inputs) : {};
  const version = (scene: string | undefined): string | null => (scene === undefined ? 'card' : versions[scene] ?? null);
  const margin = Math.max(0, ...video.clips.map((c) => c.xfade ?? 0));
  return segments.map((s) => {
    const t0 = s.f0 / video.fps, t1 = s.f1 / video.fps;
    const near = (a: number, b: number) => a < t1 + margin && b > t0 - margin;
    const clips = video.clips.filter((c) => c.id === s.clip || near(c.start, c.end));
    const over = video.transitions.filter((t) => t.end > t0 && t.start < t1);
    const scenes = [...clips.map((c) => version(c.scene)), ...over.map((t) => version(t.scene)), ...(video.overlay ? [version(video.overlay)] : [])];
    if (scenes.includes(null)) return null;
    return createHash('sha256').update(inputs).update(JSON.stringify({ s, clips: clips.map(clipKey), over: over.map(transitionKey), scenes })).digest('hex').slice(0, 32);
  });
}
