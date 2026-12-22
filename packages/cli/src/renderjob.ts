// The settings of a `pve render` job, from the command line and the render.json of its folder. Pure: main.ts reads the
// files, and the tests call it with fixtures.
//
// - new: the requested range and settings. A master folder name (full, 4k, <height>p) takes only the whole edit at the
//   scale of that name (renderOutput, purpose final): a range under such a name would replace the master.
// - resume: the range, frame rate, scale and sampling of the earlier job, exactly. A setting on the command line that
//   differs is an error: a different range or setting is a new job.
// - clips: the range, frame rate and scale of the earlier job, except a master job, which follows the current edit. The
//   sampling of the command line, else of the earlier job.
import { isMasterName, renderOutput } from '@pve/core';
import { UsageError } from './out';
import type { RenderManifest, RenderMode, Samples } from './render';

export interface JobSettings {
  /** Seconds. */
  from: number;
  to: number;
  fps: number;
  scale: number;
  samples: Samples;
  shutter: number;
  webcodecs: boolean;
}

export interface JobRequest extends JobSettings {
  project: string;
  mode: RenderMode;
  /** The render folder name. */
  name: string;
  /** The duration of the whole edit (s). */
  duration: number;
  /** The settings that the command line gave (the others are defaults). */
  given: Partial<Record<'range' | 'fps' | 'scale' | 'samples' | 'shutter' | 'webcodecs', boolean>>;
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const fmtSamples = (s: Samples) => (typeof s === 'number' ? String(s) : 'auto');

/** The settings of the job. `earlier` is the render.json of the folder, or null. Throws UsageError on a conflict. */
export function jobSettings(r: JobRequest, earlier: RenderManifest | null): JobSettings {
  const asked: JobSettings = { from: r.from, to: r.to, fps: r.fps, scale: r.scale, samples: r.samples, shutter: r.shutter, webcodecs: r.webcodecs };
  if (r.mode === 'resume' && !earlier) throw new UsageError(`--resume: no render '${r.name}' to resume (no render.json): start it without --resume`);
  if (r.mode !== 'new' && r.given.range) throw new UsageError(`--${r.mode} works on an earlier render: give --name, not --from/--to`);
  let job = asked;
  if (r.mode !== 'new' && earlier) {
    const keep = (key: 'fps' | 'scale' | 'samples' | 'shutter' | 'webcodecs', show: (v: never) => string = String) => {
      const old = key === 'webcodecs' ? earlier.webcodecs === true : earlier[key];
      if (r.given[key] && !same(asked[key], old)) {
        throw new UsageError(`--${r.mode}: the render '${r.name}' has ${key} ${show(old as never)}, not ${show(asked[key] as never)}. Start a new render (another --name, without --${r.mode}) to change it`);
      }
      return old;
    };
    // a master job of --clips follows the edit: its range and frame rate (a new frame rate clears its segments)
    const follow = r.mode === 'clips' && isMasterName(r.name);
    job = {
      from: follow ? r.from : earlier.from,
      to: follow ? r.to : earlier.to,
      fps: follow ? r.fps : (keep('fps') as number),
      scale: follow ? r.scale : (keep('scale') as number),
      samples: r.mode === 'clips' && r.given.samples ? asked.samples : (keep('samples', fmtSamples) as Samples),
      shutter: r.mode === 'clips' && r.given.shutter ? asked.shutter : (keep('shutter') as number),
      webcodecs: keep('webcodecs') as boolean,
    };
  }
  if (isMasterName(r.name)) {
    // throws for a range or a scale that is not the one of the name
    const frames = Math.round(r.duration * job.fps);
    let out;
    try {
      out = renderOutput({ project: r.project, purpose: 'final', scale: job.scale, f0: Math.round(job.from * job.fps), f1: Math.round(job.to * job.fps), frames });
    } catch (e) {
      if (r.mode === 'resume') throw new UsageError(`--resume: the edit changed since the render '${r.name}' started (it has frames ${Math.round(job.from * job.fps)}..${Math.round(job.to * job.fps)}, the edit now has 0..${frames}): render it again without --resume`);
      throw new UsageError(`--name ${r.name} is a master folder: ${e instanceof Error ? e.message : String(e)}. Leave out --name for a range, or give another name`);
    }
    if (out.job !== r.name) throw new UsageError(`--name ${r.name} is the master folder of another scale (this render is ${out.job}): leave out --name or give another name`);
  }
  return job;
}
