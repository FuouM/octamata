// replaceFirstFrame: replaces frame 0 of a video file with an image (such as a thumbnail for platforms
// that use frame 0 as the preview cover). The rest of the video, duration, and audio are preserved.
import { existsSync } from 'node:fs';
import path from 'node:path';
import { CliError } from './out';

export interface FirstFrameOptions {
  video: string;
  image: string;
  out?: string;
  /** `nvenc` (default): H.264 on the GPU. `x264`: H.264 on the CPU. */
  encoder?: 'nvenc' | 'x264';
  /** Constant quality: NVENC `-cq` (default 16), x264 `-crf` (default 14). */
  crf?: string;
  /** NVENC `p1`..`p7` (default p7), x264 preset name (default slow). */
  preset?: string;
  /** Scale the video to this size [w, h] (such as a 1080p file from a 4K render), the image too. */
  scale?: [number, number];
}

/** What ffprobe reads from a video file: size, duration and the codecs. */
export interface VideoInfo { width: number; height: number; duration: number; video: string; audio: string | null }

/** Reads `file` with ffprobe. */
export function probeVideo(file: string): VideoInfo {
  const r = Bun.spawnSync(['ffprobe', '-v', 'error', '-show_entries', 'stream=codec_type,codec_name,width,height:format=duration', '-of', 'json', file], { stdout: 'pipe', stderr: 'pipe' });
  if (r.exitCode !== 0) throw new CliError({ rule: 'first-frame', message: `ffprobe failed on ${path.basename(file)}: ${r.stderr.toString().trim()}` });
  const j = JSON.parse(r.stdout.toString()) as { streams: { codec_type: string; codec_name: string; width?: number; height?: number }[]; format: { duration: string } };
  const v = j.streams.find((s) => s.codec_type === 'video'), a = j.streams.find((s) => s.codec_type === 'audio');
  if (!v) throw new CliError({ rule: 'first-frame', message: `${path.basename(file)} has no video stream` });
  return { width: v.width!, height: v.height!, duration: Number(j.format.duration), video: v.codec_name, audio: a?.codec_name ?? null };
}

export function replaceFirstFrame(opts: FirstFrameOptions): string {
  const video = path.resolve(opts.video);
  const image = path.resolve(opts.image);
  if (!existsSync(video)) throw new CliError({ rule: 'first-frame', message: `${path.relative(process.cwd(), video)} does not exist` });
  if (!existsSync(image)) throw new CliError({ rule: 'first-frame', message: `${path.relative(process.cwd(), image)} does not exist` });

  const ext = path.extname(video);
  const out = path.resolve(opts.out ?? path.join(path.dirname(video), `${path.basename(video, ext)}.first-frame${ext}`));
  if (out === video) throw new CliError({ rule: 'first-frame', message: 'output file must differ from the input video' });

  const probe = Bun.spawnSync([
    'ffprobe', '-v', 'error', '-select_streams', 'v:0',
    '-show_entries', 'stream=width,height,pix_fmt,color_space',
    '-of', 'json', video,
  ]);
  if (probe.exitCode !== 0) {
    throw new CliError({ rule: 'first-frame', message: `ffprobe failed on ${path.basename(video)}: ${probe.stderr.toString().trim()}` });
  }

  const stream = (JSON.parse(probe.stdout.toString()) as { streams: Array<{ width: number; height: number; pix_fmt: string; color_space?: string }> }).streams[0];
  if (!stream) throw new CliError({ rule: 'first-frame', message: `${path.basename(video)} has no video stream` });

  const [w, h] = opts.scale ?? [stream.width, stream.height];
  const matrix = stream.color_space && /^(bt470bg|smpte170m)$/.test(stream.color_space) ? 'bt601' : 'bt709';

  const main = opts.scale ? `[0:v]scale=${w}:${h}:flags=lanczos[main];` : '';
  const filter =
    main +
    `[1:v]scale=${w}:${h}:force_original_aspect_ratio=increase:flags=lanczos,crop=${w}:${h},scale=out_color_matrix=${matrix}:out_range=tv,format=${stream.pix_fmt}[img];` +
    `[${opts.scale ? 'main' : '0:v'}][img]overlay=enable='eq(n\\,0)':eof_action=repeat,format=${stream.pix_fmt}[v]`;

  const encoder = opts.encoder ?? 'nvenc';
  const video_codec = encoder === 'nvenc'
    ? ['-c:v', 'h264_nvenc', '-preset', opts.preset ?? 'p7', '-tune', 'hq', '-rc', 'vbr', '-cq', opts.crf ?? '16', '-b:v', '0', '-profile:v', 'high']
    : ['-c:v', 'libx264', '-preset', opts.preset ?? 'slow', '-crf', opts.crf ?? '14'];

  const args = [
    'ffmpeg', '-y', '-hide_banner', '-loglevel', 'error',
    '-i', video, '-i', image,
    '-filter_complex', filter, '-map', '[v]', '-map', '0:a?',
    ...video_codec, '-pix_fmt', stream.pix_fmt,
    '-c:a', 'copy', '-movflags', '+faststart', out,
  ];

  const run = Bun.spawnSync(args, { stdout: 'ignore', stderr: 'pipe' });
  if (run.exitCode !== 0) {
    throw new CliError({ rule: 'first-frame', message: `ffmpeg failed (exit ${run.exitCode}): ${run.stderr.toString().trim()}` });
  }

  return out;
}
