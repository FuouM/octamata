// pve verify-export: checks a full render of a project (DESIGN 14, Phase 3):
//   1. the file decodes with no stream errors (ffmpeg -f null)
//   2. duration = the song duration (timing.ai.json) within 0.05 s
//   3. video: h264 at the video.json size and fps (the rates are compared as numbers, see @pve/core/rate)
//   4. audio: AAC, 2 channels, the sample rate of the song's mix
//   5. video timing and audio timing: each stream starts at 0 s and ends at the song duration, within 0.05 s
// Default input: projects/<id>/out/render/full/<id>-full.mp4 (pve render with no range).
//
// The timing checks read the presentation times of the packets. ffprobe gives them after the edit list of the MP4:
// it marks the packets before the edit as discarded and shortens the last packet. A packet can also carry
// "Skip Samples" side data (the codec delay of AAC). The check removes those samples from the start and the end.
// When no packet has a time, the check uses the start_time and duration of the stream header. When the header has
// no times too, the check is INDETERMINATE, and the command does not pass.
import { existsSync } from 'node:fs';
import path from 'node:path';
import { parseRate, ratesMatch } from '@pve/core/rate';

/** The largest difference in seconds between the file and the song duration (container and each stream). */
export const DURATION_TOLERANCE_S = 0.05;

/** The parts of a project that the check reads. A `Project` has them. */
export interface ExportTarget {
  id: string;
  dir: string;
  song: { prompt: { mixPath: string } };
  resolved: { duration: number; size: [number, number]; fps: number };
}

interface Stream {
  index?: number;
  codec_name?: string;
  codec_type?: string;
  width?: number;
  height?: number;
  r_frame_rate?: string;
  channels?: number;
  sample_rate?: string;
  start_time?: string;
  duration?: string;
}
interface Probe { streams?: Stream[]; format?: { duration?: string } }
interface Packet {
  stream_index?: number;
  pts_time?: string;
  duration_time?: string;
  flags?: string;
  side_data_list?: { skip_samples?: number; discard_padding?: number }[];
}

export type CheckStatus = 'pass' | 'fail' | 'indeterminate';
export interface Check { name: string; status: CheckStatus; detail: string }

/** The presentation interval of one stream in seconds, and where the times come from. */
export interface StreamSpan { start: number; end: number; source: 'packets' | 'stream header' }

function ffprobe(args: string[], file: string): unknown {
  const r = Bun.spawnSync(['ffprobe', '-v', 'error', ...args, '-of', 'json', file], { stdout: 'pipe', stderr: 'pipe' });
  if (r.exitCode !== 0) throw new Error(`ffprobe ${file}: ${r.stderr.toString()}`);
  return JSON.parse(r.stdout.toString());
}

function probe(file: string): Probe {
  return ffprobe(['-show_entries', 'format=duration:stream=index,codec_name,codec_type,width,height,r_frame_rate,channels,sample_rate,start_time,duration'], file) as Probe;
}

function packets(file: string): Packet[] {
  const r = ffprobe(['-show_entries', 'packet=stream_index,pts_time,duration_time,flags:packet_side_data=skip_samples,discard_padding'], file) as { packets?: Packet[] };
  return r.packets ?? [];
}

const num = (s: string | undefined): number => (s === undefined || s.trim() === '' ? NaN : Number(s));

/**
 * The presentation interval of `stream` from its packets: the first presentation time and the effective end
 * (the largest pts + duration). Discarded packets do not count. Skip Samples side data moves the start and the end.
 * When a packet has no time, it uses the stream header (start_time, duration). Returns undefined when neither has the times.
 */
export function streamSpan(stream: Stream, all: Packet[]): StreamSpan | undefined {
  const rate = Number(stream.sample_rate);
  let start = Infinity, end = -Infinity, complete = true;
  for (const p of all) {
    if (p.stream_index !== stream.index || p.flags?.includes('D')) continue;
    const pts = num(p.pts_time), dur = num(p.duration_time);
    if (!Number.isFinite(pts) || !Number.isFinite(dur)) {
      complete = false;
      continue;
    }
    let s = pts, e = pts + dur;
    if (rate > 0) {
      for (const sd of p.side_data_list ?? []) {
        s += (sd.skip_samples ?? 0) / rate;
        e -= (sd.discard_padding ?? 0) / rate;
      }
    }
    start = Math.min(start, s);
    end = Math.max(end, e);
  }
  if (complete && Number.isFinite(start) && Number.isFinite(end)) return { start, end, source: 'packets' };
  const hs = num(stream.start_time), hd = num(stream.duration);
  if (Number.isFinite(hs) && Number.isFinite(hd)) return { start: hs, end: hs + hd, source: 'stream header' };
  return undefined;
}

/** The timing check of one stream: it starts at 0 s and ends at `want`, each within DURATION_TOLERANCE_S. */
export function spanCheck(name: string, span: StreamSpan | undefined, want: number, present: boolean): Check {
  if (!present) return { name, status: 'fail', detail: 'no stream' };
  if (!span) return { name, status: 'indeterminate', detail: 'no packet times and no stream start or duration: the times are unknown' };
  const late = span.start, short = want - span.end;
  const problems: string[] = [];
  if (late > DURATION_TOLERANCE_S) problems.push(`starts ${late.toFixed(3)} s late`);
  if (late < -DURATION_TOLERANCE_S) problems.push(`starts ${(-late).toFixed(3)} s early`);
  if (short > DURATION_TOLERANCE_S) problems.push(`ends ${short.toFixed(3)} s short`);
  if (short < -DURATION_TOLERANCE_S) problems.push(`ends ${(-short).toFixed(3)} s late`);
  const measured = `${span.start.toFixed(3)} s to ${span.end.toFixed(3)} s (want 0.000 s to ${want.toFixed(3)} s ± ${DURATION_TOLERANCE_S}, from the ${span.source})`;
  return { name, status: problems.length ? 'fail' : 'pass', detail: problems.length ? `${problems.join(', ')}: ${measured}` : measured };
}

/** Runs every check on `file` and returns them in order. The decode check holds only decoder errors. The timing checks hold the measured times. */
export function exportChecks(p: ExportTarget, file: string): Check[] {
  const checks: Check[] = [];
  const add = (name: string, ok: boolean, detail: string) => checks.push({ name, status: ok ? 'pass' : 'fail', detail });

  const dec = Bun.spawnSync(['ffmpeg', '-v', 'error', '-i', file, '-f', 'null', '-'], { stdout: 'ignore', stderr: 'pipe' });
  const decErr = dec.stderr.toString().trim();
  add('decode', dec.exitCode === 0 && !decErr, decErr || 'no stream errors');

  const info = probe(file);
  const v = info.streams?.find((s) => s.codec_type === 'video');
  const a = info.streams?.find((s) => s.codec_type === 'audio');
  const mixRate = probe(p.song.prompt.mixPath).streams?.find((s) => s.codec_type === 'audio')?.sample_rate;
  const duration = Number(info.format?.duration);
  const want = p.resolved.duration;
  add('duration', Math.abs(duration - want) <= DURATION_TOLERANCE_S, `${duration.toFixed(3)} s (song ${want.toFixed(3)} s ± ${DURATION_TOLERANCE_S})`);
  const [w, h] = p.resolved.size;
  const fps = p.resolved.fps;
  const got = parseRate(v?.r_frame_rate);
  add('video', v?.codec_name === 'h264' && v.width === w && v.height === h && ratesMatch(v.r_frame_rate, fps),
    v ? `${v.codec_name} ${v.width}x${v.height} ${v.r_frame_rate} = ${got === undefined ? 'unknown' : +got.toFixed(6)} fps (want h264 ${w}x${h} ${fps} fps)` : 'no video stream');
  add('audio', a?.codec_name === 'aac' && a.channels === 2 && a.sample_rate === mixRate,
    a ? `${a.codec_name} ${a.channels} ch ${a.sample_rate} Hz (want aac 2 ch ${mixRate} Hz, the mix)` : 'no audio stream');

  const all = v || a ? packets(file) : [];
  checks.push(spanCheck('video timing', v && streamSpan(v, all), want, !!v));
  checks.push(spanCheck('audio timing', a && streamSpan(a, all), want, !!a));
  return checks;
}

const WORD: Record<CheckStatus, string> = { pass: 'PASS', fail: 'FAIL', indeterminate: 'INDETERMINATE' };

/** Checks the MP4 `input` (default: the full render of `p`) and prints one line per check. Returns true when every check passes. */
export function verifyExport(p: ExportTarget, input: string | undefined): boolean {
  const file = path.resolve(input ?? path.join(p.dir, 'out/render/full', `${p.id}-full.mp4`));
  if (!existsSync(file)) {
    console.error(`no file ${file}: render it with pve render -p ${p.id}`);
    return false;
  }
  console.log(`verify ${path.relative(process.cwd(), file)}`);
  const checks = exportChecks(p, file);
  for (const c of checks) console.log(`  ${c.name.padEnd(12)} ${WORD[c.status]}  ${c.detail}`);
  const overall: CheckStatus = checks.some((c) => c.status === 'fail') ? 'fail' : checks.some((c) => c.status === 'indeterminate') ? 'indeterminate' : 'pass';
  console.log(WORD[overall]);
  return overall === 'pass';
}
