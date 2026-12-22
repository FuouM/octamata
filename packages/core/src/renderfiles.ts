// The files of a render on disk (node:fs, ffprobe): the CLI and the dev server use them. Names: rendername.ts.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, renameSync, rmSync } from 'node:fs';
import path from 'node:path';

/** A file that a render job tracks in its segment folder: a segment, a segment that is being written, its record, the concat list. */
const TRACKED = /^(\d{6}-\d{6}\.(mkv(\.part)?|json)|segments\.txt)$/;

/** True when `name` is a file that a render job writes into its segment folder (see clearSegments). */
export function isTrackedSegmentFile(name: string): boolean {
  return TRACKED.test(name);
}

/**
 * Removes the segment files of a render job from `framesDir`: segments (`000000-000060.mkv`), unfinished segments (`.part`),
 * segment records (`000000-000060.json`) and the concat list. Any other file stays, and the folder stays. Returns the names of the removed files.
 */
export function clearSegments(framesDir: string): string[] {
  if (!existsSync(framesDir)) return [];
  const removed: string[] = [];
  for (const e of readdirSync(framesDir, { withFileTypes: true })) {
    if (!e.isFile() || !isTrackedSegmentFile(e.name)) continue;
    rmSync(path.join(framesDir, e.name), { force: true });
    removed.push(e.name);
  }
  return removed.sort();
}

/** Checks a written video file with ffprobe: it must open and have a video stream. Returns the problem, or null. */
export function checkOutput(file: string): string | null {
  if (!existsSync(file)) return `${path.basename(file)} was not written`;
  const r = spawnSync('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_type', '-of', 'csv=p=0', file], { encoding: 'utf8' });
  if (r.error) return `ffprobe did not start: ${r.error.message}`;
  if (r.status !== 0) return `ffprobe rejects ${path.basename(file)}: ${(r.stderr || '').trim() || `exit code ${r.status}`}`;
  if (!r.stdout.split(/\s+/).includes('video')) return `${path.basename(file)} has no video stream`;
  return null;
}

/**
 * Promotes the temporary file `tmp` to `dest`: checks it (checkOutput), then renames it. On a failed check it removes `tmp`,
 * leaves `dest` as it was and throws.
 */
export function promoteOutput(tmp: string, dest: string): void {
  const problem = checkOutput(tmp);
  if (problem) {
    rmSync(tmp, { force: true });
    throw new Error(`the output was not kept (${path.basename(dest)} stays as it was): ${problem}`);
  }
  mkdirSync(path.dirname(dest), { recursive: true });
  renameSync(tmp, dest);
}
