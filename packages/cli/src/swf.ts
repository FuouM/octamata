// pve swf: the project side of reading a Flash movie (docs/SWF.md). swfkit/node writes the movie folder, the mixed
// sound and the oracle frames; this file gives them the project paths (video/assets/swf/<name>/, the names files) and
// makes a project from a SWF (`swfInit`). No ActionScript runs, and the engine reads only the movie folder.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { validateVideo, type VideoJson } from '@pve/core';
import { PROJECT_ID_RE } from '@pve/core/projects';
import { movieDoc, playRange, SwfError, type PlayRange } from 'swfkit/format';
import { swfAudio, type SwfAudio } from 'swfkit/node/audio';
import { importSwf, load, type SwfImport } from 'swfkit/node/import';
import { CliError } from './out';
import type { ProjectRef } from './project';

/** The folder of movie `name` in a project. */
export const SWF_DIR = 'video/assets/swf';
/** The names file of movie `movie`: symbol names an agent or a human gave, `{ "cirno_body": 517 }`. In git. */
export const namesFile = (movie: string) => `video/swf/${movie}.names.json`;

/** The names of movie `movie` in project `dir` (empty when the project has not named any symbol yet). */
export function readSwfNames(dir: string, movie: string): Record<string, number> {
  const file = path.join(dir, namesFile(movie));
  if (!existsSync(file)) return {};
  const raw = JSON.parse(readFileSync(file, 'utf8')) as unknown;
  if (!raw || typeof raw !== 'object' || Object.values(raw).some((v) => !Number.isInteger(v))) {
    throw new CliError({ rule: 'swf', message: `${namesFile(movie)}: expected { "name": characterId, ... }` });
  }
  return raw as Record<string, number>;
}

/** Runs `run`; a SwfError of swfkit becomes a CLI error with the same message. */
export async function swfCli<T>(run: () => T | Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (e) {
    if (e instanceof SwfError) throw new CliError({ rule: 'swf', message: e.message });
    throw e;
  }
}

/** Writes the movie folder `<project>/video/assets/swf/<name>/` (`importSwf` of swfkit/node/import). */
export function importMovie(ref: ProjectRef, file: string, name: string, crf?: number): SwfImport {
  if (!/^[a-z0-9][a-z0-9_-]*$/.test(name)) throw new CliError({ rule: 'swf', message: `bad movie name '${name}' (a-z, 0-9, _ and -)` });
  return importSwf(file, path.join(ref.dir, SWF_DIR, name), crf);
}

export interface SwfInit { id: string; dir: string; from: number; to: number; seconds: number; video: boolean; audio: SwfAudio; movie: SwfImport }

/**
 * Makes project `projects/<id>/` from a SWF: the song folder of the movie (its sound as the mix, a fixed beat grid
 * at `bpm` from `firstDownbeat`, one section, no lyrics: Lyric-Sync can add them later), the movie folder, and an edit
 * of one clip that plays the movie with the engine scene `swf`. The video runs at the movie's frame rate.
 */
export function swfInit(file: string, projectsDir: string, o: { id?: string; bpm: number; firstDownbeat: number; crf?: number; range?: Partial<PlayRange> }): SwfInit {
  const id = o.id ?? path.basename(file, path.extname(file)).toLowerCase().replace(/[^a-z0-9_-]+/g, '_');
  if (!PROJECT_ID_RE.test(id)) throw new CliError({ rule: 'swf', message: `bad project id '${id}' (letters, digits, _ and -): pass --id` });
  if (!(o.bpm > 0) || !(o.firstDownbeat >= 0)) throw new CliError({ rule: 'swf', message: '--bpm must be above 0 and --first-downbeat 0 or more' });
  const dir = path.join(projectsDir, id);
  if (existsSync(dir)) throw new CliError({ rule: 'swf', message: `projects/${id} exists: remove it or pass another --id` });
  const { movie } = load(file);
  const doc = movieDoc(movie, { file: '', sha256: '' });
  const auto = playRange(doc);
  const from = o.range?.from ?? auto.from, to = o.range?.to ?? (o.range?.from !== undefined ? Math.max(from, auto.to) : auto.to);
  const frames = o.range?.frames ?? (o.range?.from !== undefined || o.range?.to !== undefined ? to - from + 1 : auto.frames);
  if (!(from >= 0 && to >= from && to < movie.root.frames.length && frames >= 1)) throw new CliError({ rule: 'swf', message: `bad play range ${from}..${to} (${frames} frames): the root has frames 0..${movie.root.frames.length - 1}` });
  const seconds = frames / movie.fps;
  const fps = Math.round(movie.fps);
  if (fps !== movie.fps) throw new CliError({ rule: 'swf', message: `the movie runs at ${movie.fps} fps: a video needs whole frames per second` });

  const ui = path.join(dir, 'user_input'), gen = path.join(dir, 'generated');
  mkdirSync(ui, { recursive: true });
  mkdirSync(gen, { recursive: true });
  const mix = `${id}.wav`;
  const audio = swfAudio(load(file).movie, path.join(ui, mix), from, to, frames);
  const title = path.basename(file, path.extname(file));
  writeFileSync(path.join(ui, 'prompt.yaml'), [
    `project_code: ${id}`, `song_name: ${JSON.stringify(title)}`, 'timing_mode: ai', `nearest_bpm: ${o.bpm}`, 'grid: fixed',
    `first_downbeat_s: ${o.firstDownbeat}`, 'files:', `  song: ${JSON.stringify(mix)}`, '',
  ].join('\n'));
  writeFileSync(path.join(dir, 'project.json'), JSON.stringify({
    v: 1, id, engine: '0.1', fps, output: { size: [1920, 1080], fit: 'contain' }, assets: { song: { kind: 'audio', src: `user_input/${mix}` } }, markers: {}, tracks: [],
  }, null, 2) + '\n');
  writeFileSync(path.join(ui, 'lyrics.calibrated.json'), JSON.stringify({
    format: 'words', fps, method: 'swf', sections: [{ id: 'movie', name: 'Movie', start: 0, end: seconds }], lines: [],
  }, null, 2) + '\n');
  // the fixed grid that `lyricsync grid` writes: every beat of the song, bar 1 at firstDownbeat
  const period = 60 / o.bpm;
  const beats: number[] = [], downbeats: number[] = [];
  for (let k = Math.ceil(-o.firstDownbeat / period - 1e-9); ; k++) {
    const t = o.firstDownbeat + k * period;
    if (t >= seconds) break;
    beats.push(Number(t.toFixed(6)));
    if (k % 4 === 0) downbeats.push(Number(t.toFixed(6)));
  }
  writeFileSync(path.join(gen, 'timing.ai.json'), JSON.stringify({ v: 1, model: 'fixed', duration: Number(seconds.toFixed(3)), bpm: o.bpm, beat_period: period, beats, downbeats }, null, 2) + '\n');
  // pve does no audio analysis: the envelopes are flat (Lyric-Sync can compute real ones)
  writeFileSync(path.join(gen, 'features.json'), JSON.stringify({ v: 1, fps: 1, envelopes: { rms: [0], low: [0], mid: [0], high: [0] }, onsets: {} }) + '\n');

  const ref = { id, dir };
  const imported = importMovie(ref, file, id, o.crf);
  const held = frames > to - from + 1 ? `, the root holds on frame ${to} for ${frames} frames while a clip plays` : '';
  const video: VideoJson = {
    v: 2, title, fps, size: [1920, 1080], markers: {},
    clips: [{
      id: 'movie', at: 0, scene: 'swf', params: { movie: id, from, to },
      brief: `The Flash movie ${path.basename(file)}, frames ${from}..${to}${held}.${doc.video ? ' It shows embedded video: those parts are pixels, not editable art.' : ''}`,
    }],
  };
  const checked = validateVideo(video);
  if (!checked.ok) throw new CliError({ rule: 'swf', message: `video.json is invalid: ${checked.errors.map((e) => `${e.path}: ${e.message}`).join('; ')}` });
  mkdirSync(path.join(dir, 'video', 'scenes'), { recursive: true });
  writeFileSync(path.join(dir, 'video', 'video.json'), JSON.stringify(video, null, 2) + '\n');
  writeFileSync(path.join(dir, 'video', 'treatment.md'), '');
  writeFileSync(path.join(dir, 'video', 'scenes', 'swf.ts'), "// Plays the converted Flash movie (clip params: movie, from, to). See docs/SWF.md.\nimport { SwfScene } from '@pve/engine/swf/scene';\n\nexport default class Movie extends SwfScene {}\n");
  return { id, dir, from, to, seconds, video: !!doc.video, audio, movie: imported };
}
