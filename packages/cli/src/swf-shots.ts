// pve swf shots: the shots of a Flash movie clip. A cut is a frame where most objects of the display list (at any
// depth) are new: placed by another place tag than on the frame before. Each shot can become a clip of video.json
// (scene swf with its own from/to), so shots can be reordered, retimed, replaced or ejected one by one.
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { playRange, type SwfDoc } from 'swfkit/format/doc';
import { SwfPlayer, type Instance } from 'swfkit/play';
import { validateVideo, type VideoJson } from '@pve/core';
import { CliError } from './out';
import type { Project } from './project';
import { readSwfNames, SWF_DIR } from './swf';

export interface Shot {
  id: string;
  /** 0-based root frames, both included. */
  from: number;
  to: number;
  /** Song seconds of the shot start (frame `from` of the clip that `pve swf init` wrote). */
  start: number;
  /** The named symbols and the static texts on its first frame (for the brief). */
  names: string[];
  texts: string[];
  /** The shot shows embedded video: that part is pixels, not art that an ejected scene can change. */
  video: boolean;
}

/** The keys of every object of the display list: depth path, the place tag that made it, the character. */
function keys(root: Instance): Set<string> {
  const out = new Set<string>();
  const walk = (i: Instance, at: string) => {
    for (const c of i.children.values()) {
      const p = `${at}/${c.depth}`;
      out.add(`${p}|${c.key}|${c.char}`);
      walk(c, p);
    }
  };
  walk(root, '');
  return out;
}

/**
 * The shots of movie `movie` from frame `from` to `to`. `share`: a frame is a cut when less than this part of the
 * objects (of the larger of the two frames) stays from the frame before. `minFrames`: the shortest shot.
 */
export function findShots(doc: SwfDoc, from: number, to: number, names: Record<string, number>, share = 0.4, minFrames = 8): Shot[] {
  const player = new SwfPlayer(doc, from, to);
  const cuts = [from];
  let prev = keys(player.at(0));
  for (let k = 1; k <= to - from; k++) {
    const cur = keys(player.at(k));
    let kept = 0;
    for (const x of cur) if (prev.has(x)) kept++;
    const n = Math.max(cur.size, prev.size);
    if (n > 0 && kept / n < share && from + k - cuts[cuts.length - 1]! >= minFrames) cuts.push(from + k);
    prev = cur;
  }
  const byId = new Map(Object.entries(names).map(([n, id]) => [id, n]));
  return cuts.map((f, i) => {
    const end = i + 1 < cuts.length ? cuts[i + 1]! - 1 : to;
    const root = player.at(f - from);
    const found = new Set<string>(), texts: string[] = [];
    let video = false;
    const walk = (inst: Instance) => {
      for (const c of inst.children.values()) {
        const n = byId.get(c.char);
        if (n) found.add(n);
        const ch = doc.characters[c.char];
        if (ch?.kind === 'video') video = true;
        if (ch?.kind === 'text') {
          const s = ch.runs.map((r) => {
            const font = doc.characters[r.font];
            return font?.kind === 'font' ? r.glyphs.map(([g]) => String.fromCodePoint(font.codes[g] ?? 0x3f)).join('') : '';
          }).join(' ').trim();
          if (s) texts.push(s);
        }
        walk(c);
      }
    };
    walk(root);
    return { id: `shot_${String(i + 1).padStart(2, '0')}`, from: f, to: end, start: Number(((f - from) / doc.fps).toFixed(3)), names: [...found], texts, video };
  });
}

/** The shots of the project's swf clip. With `write`, video.json gets one clip per shot (the edit must be that one clip). */
export function swfShots(p: Project, o: { share: number; minFrames: number; write: boolean }): Shot[] {
  const clips = p.resolved.clips.filter((c) => c.scene === 'swf');
  if (clips.length !== 1 || typeof clips[0]!.params?.movie !== 'string') {
    throw new CliError({ rule: 'swf', message: `shots needs exactly one swf clip in video.json (found ${clips.length}); a split edit is already shots` });
  }
  const clip = clips[0]!;
  const movie = clip.params!.movie as string;
  const doc = JSON.parse(readFileSync(path.join(p.dir, SWF_DIR, movie, 'movie.json'), 'utf8')) as SwfDoc;
  const range = playRange(doc);
  const from = typeof clip.params!.from === 'number' ? clip.params!.from : range.from;
  const to = typeof clip.params!.to === 'number' ? clip.params!.to : range.to;
  const shots = findShots(doc, from, to, readSwfNames(p.dir, movie), o.share, o.minFrames);
  if (o.write) {
    if (p.resolved.clips.length !== 1) throw new CliError({ rule: 'swf', message: 'shots --write replaces the edit: it must be the one swf clip that pve swf init wrote' });
    const video: VideoJson = {
      ...p.video,
      clips: shots.map((s) => ({
        id: s.id, at: Number((clip.start + s.start).toFixed(3)), scene: 'swf', params: { movie, from: s.from, to: s.to },
        brief: [`Frames ${s.from}..${s.to}.`, s.names.length ? `Symbols: ${s.names.join(', ')}.` : '', s.texts.length ? `Text: ${s.texts.join(' / ')}.` : '', s.video ? 'Embedded video (pixels, not editable art).' : ''].filter(Boolean).join(' '),
      })),
    };
    const checked = validateVideo(video);
    if (!checked.ok) throw new CliError({ rule: 'swf', message: `video.json is invalid: ${checked.errors.map((e) => `${e.path}: ${e.message}`).join('; ')}` });
    writeFileSync(path.join(p.dir, 'video', 'video.json'), JSON.stringify(video, null, 2) + '\n');
  }
  return shots;
}
