// The names of the files of a render under projects/<id>/out/render/. Pure functions: the page, the dev server and
// the CLI use them.
//
// Two kinds of output (renderOutput):
// - final: the whole edit at a whole scale (1, 2, ...). It is the master MP4 out/render/<renderName>/<id>-<renderName>.mp4.
// - preview: any other output (a range, a loop, a WebCodecs upload, a scale under 1). It goes to out/render/preview/,
//   with the size, the frames and a run id in its name. A preview never has the path of a master.
// Each writer writes a temporary sibling (tempOutput) and renames it to the output only after a check of the file.

/** The folder of a render at `scale`: `full` (scale 1 or less), `4k` (scale 2), else `<height>p`. */
export function renderName(scale: number): string {
  if (!(scale > 1)) return 'full';
  return scale === 2 ? '4k' : `${Math.round(scale * 1080)}p`;
}

/** The final MP4 of project `id` at `scale`: `<id>-<renderName>.mp4`. */
export function renderMp4Name(id: string, scale: number): string {
  return `${id}-${renderName(scale)}.mp4`;
}

/** The segment file of frames f0..f1 (end excluded) in the frames folder: `000000-000256.mkv`. */
export function segmentName(f0: number, f1: number): string {
  return `${String(f0).padStart(6, '0')}-${String(f1).padStart(6, '0')}.mkv`;
}

/** The record of the segment f0..f1: the inputs that made it, `000000-000256.json` next to the segment. */
export function segmentRecordName(f0: number, f1: number): string {
  return segmentName(f0, f1).replace(/\.mkv$/, '.json');
}

/** True when `scale` has a master of its own: a whole number of at least 1. A scale under 1 has none (it would share `full`). */
export function isMasterScale(scale: number): boolean {
  return Number.isInteger(scale) && scale >= 1;
}

/** True when `name` is the render folder of a master at some scale (`full`, `4k`, `<height>p`). */
export function isMasterName(name: string): boolean {
  return /^(full|4k|\d+p)$/.test(name);
}

/** The purpose of an output. See the top of this file. */
export type RenderPurpose = 'final' | 'preview';

export interface OutputRequest {
  /** The project id. */
  project: string;
  purpose: RenderPurpose;
  /** Scale of 1920x1080. */
  scale: number;
  /** The frames of the output: [f0, f1). */
  f0: number;
  f1: number;
  /** The frame count of the whole edit. A final output must cover [0, frames). */
  frames: number;
  /** The id of this run (newRunId). A preview needs one. Letters, digits and `-` only. */
  runId?: string;
}

export interface RenderOutput {
  purpose: RenderPurpose;
  /** The render folder name under out/render/: the folder of the segments and render.json of a backend job. */
  job: string;
  /** The MP4, relative to the project folder, with `/`. */
  file: string;
  width: number;
  height: number;
  f0: number;
  f1: number;
}

const RUN_ID_RE = /^[A-Za-z0-9-]+$/;

/** A new run id: the time and a random part from crypto.randomUUID, such as `m4k2x9a-3f9c1d2e`. */
export function newRunId(): string {
  return `${Date.now().toString(36)}-${crypto.randomUUID().slice(0, 8)}`;
}

/**
 * The destination of an output. A final output must be the whole edit at a master scale (isMasterScale): it is the master MP4.
 * A preview gets its own file under out/render/preview/: `<id>-<w>x<h>-f<f0>-<f1>-<runId>.mp4`. Throws on a request that
 * does not agree with its purpose.
 */
export function renderOutput(r: OutputRequest): RenderOutput {
  if (!Number.isInteger(r.f0) || !Number.isInteger(r.f1) || r.f0 < 0 || r.f1 <= r.f0) throw new Error(`bad frame range ${r.f0}..${r.f1}`);
  if (!(r.scale > 0)) throw new Error(`bad scale ${r.scale}`);
  const width = Math.round(1920 * r.scale), height = Math.round(1080 * r.scale);
  if (r.purpose === 'final') {
    if (!isMasterScale(r.scale)) throw new Error(`a final output needs a whole scale of at least 1 (got ${r.scale}): render a preview`);
    if (r.f0 !== 0 || r.f1 !== r.frames) throw new Error(`a final output covers the whole edit, frames 0..${r.frames} (got ${r.f0}..${r.f1}): render a preview`);
    const job = renderName(r.scale);
    return { purpose: 'final', job, file: `out/render/${job}/${renderMp4Name(r.project, r.scale)}`, width, height, f0: r.f0, f1: r.f1 };
  }
  if (!r.runId || !RUN_ID_RE.test(r.runId)) throw new Error(`a preview needs a run id of letters, digits and '-' (got '${r.runId ?? ''}')`);
  const size = `${width}x${height}`;
  return {
    purpose: 'preview',
    job: `preview-${size}-${r.f0}-${r.f1}`,
    file: `out/render/preview/${r.project}-${size}-f${r.f0}-${r.f1}-${r.runId}.mp4`,
    width,
    height,
    f0: r.f0,
    f1: r.f1,
  };
}

/** The temporary sibling of output `file` for run `runId`: same folder and extension, `<stem>.tmp-<runId><ext>`. */
export function tempOutput(file: string, runId: string): string {
  if (!RUN_ID_RE.test(runId)) throw new Error(`bad run id '${runId}'`);
  const slash = Math.max(file.lastIndexOf('/'), file.lastIndexOf('\\'));
  const dot = file.lastIndexOf('.');
  const ext = dot > slash ? file.slice(dot) : '';
  return `${file.slice(0, file.length - ext.length)}.tmp-${runId}${ext}`;
}

/**
 * A frame rate as a fraction [num, den] in lowest terms: the exact rate of the engine, which times frame n at n / fps.
 * 30 gives [30, 1], 29.97 gives [2997, 100]. A rate with more than 6 decimals is rounded to 6.
 */
export function rationalRate(fps: number): [number, number] {
  if (!(fps > 0) || !Number.isFinite(fps)) throw new Error(`bad frame rate ${fps}`);
  let den = 1;
  while (den < 1e6 && Math.abs(fps * den - Math.round(fps * den)) > 1e-9 * den) den *= 10;
  const num = Math.round(fps * den);
  const g = gcd(num, den);
  return [num / g, den / g];
}

function gcd(a: number, b: number): number {
  return b ? gcd(b, a % b) : a;
}

/** Parses `num/den` (in lowest terms) or a decimal rate. Returns null for text that is not a positive rate. */
export function parseRate(text: string | null | undefined): [number, number] | null {
  if (!text) return null;
  const m = /^(\d+)\/(\d+)$/.exec(text.trim());
  if (m) {
    const num = Number(m[1]), den = Number(m[2]);
    if (!(num > 0 && den > 0)) return null;
    const g = gcd(num, den);
    return [num / g, den / g];
  }
  const n = Number(text);
  return n > 0 && Number.isFinite(n) ? rationalRate(n) : null;
}
