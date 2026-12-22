// pve frames: a contact sheet of a video file that is not a pve render (a reference video, an earlier export), with ffmpeg
// alone: one tile every --every seconds (or --n tiles), each with its time burnt in. No browser, no project.
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { CliError } from './out';

export interface FramesOptions {
  video: string;
  out: string;
  /** Seconds of the video where the sheet starts and ends (default: the whole video). */
  from?: number;
  to?: number;
  /** Seconds between two tiles, or the number of tiles over the range. */
  every?: number;
  n?: number;
  cols: number;
  /** Width of a tile in px. */
  width: number;
}

/** The duration of a video in seconds (ffprobe). */
function duration(video: string): number {
  const r = Bun.spawnSync(['ffprobe', '-v', 'error', '-show_entries', 'format=duration', '-of', 'default=nw=1:nk=1', video], { stdout: 'pipe', stderr: 'pipe' });
  const d = Number(r.stdout.toString().trim());
  if (r.exitCode !== 0 || !Number.isFinite(d)) throw new CliError({ rule: 'frames', message: `ffprobe cannot read ${video}: ${r.stderr.toString().trim()}` });
  return d;
}

/** Writes the sheet. Returns the tiles, the seconds between them and the range. */
export function framesSheet(o: FramesOptions): { tiles: number; every: number; from: number; to: number } {
  const from = o.from ?? 0, to = Math.min(o.to ?? Infinity, duration(o.video));
  if (!(to > from)) throw new CliError({ rule: 'frames', message: `the range ${from}..${to} s is empty` });
  const every = o.every ?? (to - from) / (o.n ?? 12);
  if (!(every > 0)) throw new CliError({ rule: 'frames', message: '--every takes a positive number of seconds' });
  const tiles = Math.max(1, Math.min(400, Math.floor((to - from) / every)));
  const cols = Math.min(o.cols, tiles), rows = Math.ceil(tiles / cols);
  mkdirSync(path.dirname(o.out), { recursive: true });
  // the first frame of each step (the input seek makes the times start at 0); the time in the tile is the time in the video
  const filter = [
    `select='isnan(prev_selected_t)+gte(t-prev_selected_t\\,${every - 1e-3})'`,
    `scale=${o.width}:-2:flags=lanczos`,
    `drawtext=text='%{pts\\:hms\\:${from}}':fontcolor=white:fontsize=${Math.max(12, Math.round(o.width / 30))}:x=4:y=4:box=1:boxcolor=black@0.6:boxborderw=3`,
    `tile=${cols}x${rows}:padding=4:margin=4:color=0x222222`,
  ].join(',');
  const r = Bun.spawnSync([
    'ffmpeg', '-y', '-hide_banner', '-loglevel', 'error', '-ss', String(from), '-t', String(to - from), '-i', o.video,
    '-vf', filter, '-frames:v', '1', '-update', '1', o.out,
  ], { stdout: 'ignore', stderr: 'pipe' });
  // (fontconfig without a config file warns on stderr; the default font still draws)
  if (r.exitCode !== 0) throw new CliError({ rule: 'frames', message: `ffmpeg failed (exit ${r.exitCode}): ${r.stderr.toString().trim()}` });
  return { tiles, every, from, to };
}
