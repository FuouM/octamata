// pve swf eject <clip>: turns a swf clip (a part of a Flash movie) into a plain scene file, video/scenes/<clip>.ts, that
// rebuilds it from the symbol library with keyframe tracks (@pve/engine/swf/shot). One layer per object of the root
// display list; the frame-by-frame matrices of the movie become place keys (linear between keys, within a tolerance
// far under a pixel). Sprites keep playing their own timelines from the library. The clip then names the new scene.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { ColorTransform, Filter, Matrix, SwfDoc } from 'swfkit/format/doc';
import { clipPlayback } from 'swfkit/play';
import { validateVideo, type VideoJson } from '@pve/core';
import { CliError } from './out';
import type { Project } from './project';
import { namesFile, readSwfNames, SWF_DIR } from './swf';

interface Sample { k: number; m: Matrix; cx?: ColorTransform; ratio: number; filters?: Filter[]; blend?: string; clip?: number }

/** x, y (stage px), sx, sy, rot, skew (degrees) of a matrix; rot and skew unwrapped against `prev`. */
function decompose(m: Matrix, prev?: number[]): number[] {
  const sx = Math.hypot(m.a, m.b), sy = Math.hypot(m.c, m.d);
  let rot = (Math.atan2(m.b, m.a) * 180) / Math.PI;
  let rotY = (Math.atan2(-m.c, m.d) * 180) / Math.PI;
  if (prev) {
    rot += 360 * Math.round((prev[4]! - rot) / 360);
    rotY += 360 * Math.round((prev[4]! + prev[5]! - rotY) / 360);
  }
  return [m.tx / 20, m.ty / 20, sx, sy, rot, rotY - rot];
}

/** Key indices of `v` (one vector per frame) so that linear blending between keys stays within `tol` per channel. */
function reduce(v: number[][], tol: number[]): number[] {
  const keys = [0];
  let a = 0;
  for (let j = 2; j < v.length; j++) {
    let ok = true;
    for (let i = a + 1; i < j && ok; i++) {
      const u = (i - a) / (j - a);
      for (let c = 0; c < tol.length; c++) {
        if (Math.abs(v[a]![c]! + (v[j]![c]! - v[a]![c]!) * u - v[i]![c]!) > tol[c]!) { ok = false; break; }
      }
    }
    if (!ok) { keys.push(j - 1); a = j - 1; }
  }
  if (v.length > 1) keys.push(v.length - 1);
  return keys;
}

const r = (x: number, d: number) => Number(x.toFixed(d));
const TOL = [0.01, 0.01, 0.0002, 0.0002, 0.01, 0.01];

function placeText(p: number[]): string {
  const f: string[] = [`x: ${r(p[0]!, 2)}`, `y: ${r(p[1]!, 2)}`];
  if (Math.abs(p[2]! - 1) > 1e-4) f.push(`sx: ${r(p[2]!, 4)}`);
  if (Math.abs(p[3]! - 1) > 1e-4) f.push(`sy: ${r(p[3]!, 4)}`);
  if (Math.abs(p[4]!) > 1e-3) f.push(`rot: ${r(p[4]!, 3)}`);
  if (Math.abs(p[5]!) > 1e-3) f.push(`skew: ${r(p[5]!, 3)}`);
  return `{ ${f.join(', ')} }`;
}

const onlyAlpha = (c: ColorTransform) => c.rm === 1 && c.gm === 1 && c.bm === 1 && !c.ra && !c.ga && !c.ba && !c.aa;
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** The TypeScript of one layer. */
function layerText(sym: string, depth: number, kind: string, s: Sample[], age: number | undefined): string {
  const lines: string[] = [];
  lines.push(`    {`);
  lines.push(`      sym: ${sym}, // ${kind}`);
  lines.push(`      depth: ${depth}, in: ${s[0]!.k}, out: ${s[s.length - 1]!.k}${age !== undefined ? `, age: ${age}` : ''},`);
  const places: number[][] = [];
  for (const x of s) places.push(decompose(x.m, places[places.length - 1]));
  const at = reduce(places, TOL).map((i) => `[${s[i]!.k}, ${placeText(places[i]!)}]`);
  lines.push(`      at: [${at.join(', ')}],`);
  if (s.some((x) => x.cx)) {
    if (s.every((x) => !x.cx || onlyAlpha(x.cx))) {
      const al = s.map((x) => [x.cx?.am ?? 1]);
      lines.push(`      alpha: [${reduce(al, [0.002]).map((i) => `[${s[i]!.k}, ${r(al[i]![0]!, 4)}]`).join(', ')}],`);
    } else {
      const keys = s.filter((x, i) => i === 0 || !same(x.cx, s[i - 1]!.cx));
      const id: ColorTransform = { rm: 1, gm: 1, bm: 1, am: 1, ra: 0, ga: 0, ba: 0, aa: 0 };
      lines.push(`      cx: [${keys.map((x) => `[${x.k}, ${JSON.stringify(x.cx ?? id)}]`).join(', ')}],`);
    }
  }
  if (kind === 'morph') {
    const ra = s.map((x) => [x.ratio / 65535]);
    lines.push(`      ratio: [${reduce(ra, [0.0005]).map((i) => `[${s[i]!.k}, ${r(ra[i]![0]!, 4)}]`).join(', ')}],`);
  }
  if (s.some((x) => x.filters?.length)) {
    const keys = s.filter((x, i) => i === 0 || !same(x.filters, s[i - 1]!.filters));
    lines.push(`      filters: [${keys.map((x) => `[${x.k}, ${JSON.stringify(x.filters ?? [])}]`).join(', ')}],`);
  }
  if (s[0]!.blend && s[0]!.blend !== 'normal') lines.push(`      blend: '${s[0]!.blend}',`);
  if (s[0]!.clip !== undefined) lines.push(`      mask: ${s[0]!.clip},`);
  lines.push(`    },`);
  return lines.join('\n');
}

/** `video`: a layer is embedded video (pixels: its keys move and fade it, its picture cannot change). */
export interface EjectResult { file: string; layers: number; frames: number; video: boolean }

/** Writes video/scenes/<clip>.ts from swf clip `clipId` and points the clip at it. `force` writes over an existing file. */
export function swfEject(p: Project, clipId: string, force: boolean): EjectResult {
  const clip = p.resolved.clips.find((c) => c.id === clipId);
  if (!clip) throw new CliError({ rule: 'swf', message: `no clip '${clipId}'` });
  if (clip.scene !== 'swf' || typeof clip.params?.movie !== 'string') throw new CliError({ rule: 'swf', message: `clip '${clipId}' is not a swf clip (scene ${clip.scene ?? 'none'})` });
  if (!/^[a-z_][a-z0-9_]*$/.test(clipId)) throw new CliError({ rule: 'swf', message: `clip id '${clipId}' is not a scene file name (a-z, 0-9, _)` });
  const file = path.join(p.dir, 'video', 'scenes', `${clipId}.ts`);
  if (existsSync(file) && !force) throw new CliError({ rule: 'swf', message: `video/scenes/${clipId}.ts exists: pass --force to write over it` });
  const movie = clip.params.movie;
  const doc = JSON.parse(readFileSync(path.join(p.dir, SWF_DIR, movie, 'movie.json'), 'utf8')) as SwfDoc;
  const pb = clipPlayback(doc, typeof clip.params.from === 'number' ? clip.params.from : undefined, typeof clip.params.to === 'number' ? clip.params.to : undefined);
  const frames = pb.to - pb.from + 1;

  // the tick each root object first shows (its age for the library clip), then its samples on the shot frames
  const first = new Map<string, number>();
  const samples = new Map<string, Sample[]>();
  for (let tick = 0; tick < pb.offset + frames; tick++) {
    const root = pb.player.at(tick);
    for (const c of root.children.values()) {
      const id = `${c.depth}|${c.key}|${c.char}`;
      if (!first.has(id)) first.set(id, tick);
      const k = tick - pb.offset;
      if (k < 0 || !c.visible) continue;
      let list = samples.get(id);
      if (!list) { list = []; samples.set(id, list); }
      list.push({ k, m: c.matrix, cx: c.cx, ratio: c.ratio, filters: c.filters, blend: c.blend, clip: c.clip });
    }
  }
  const named = new Map(Object.entries(readSwfNames(p.dir, movie)).map(([n, id]) => [id, n]));
  const layers: string[] = [];
  const ids = [...samples.keys()].sort((a, b) => Number(a.split('|')[0]) - Number(b.split('|')[0]) || samples.get(a)![0]!.k - samples.get(b)![0]!.k);
  for (const id of ids) {
    const [depth, , charText] = id.split('|');
    const char = Number(charText);
    const kind = doc.characters[char]?.kind ?? 'missing';
    const all = samples.get(id)!;
    // a hidden stretch splits the object into two layers
    let span: Sample[] = [];
    const flush = () => {
      if (!span.length) return;
      const age = kind === 'sprite' ? pb.offset + span[0]!.k - first.get(id)! : undefined;
      layers.push(layerText(named.has(char) ? `'${named.get(char)}'` : String(char), Number(depth), kind, span, age));
      span = [];
    };
    for (const s of all) {
      if (span.length && s.k !== span[span.length - 1]!.k + 1) flush();
      span.push(s);
    }
    flush();
  }

  const cls = clipId.replace(/(^|_)([a-z0-9])/g, (_, __, c: string) => c.toUpperCase());
  const hasNames = existsSync(path.join(p.dir, namesFile(movie)));
  const text = [
    `// Ejected by \`pve swf eject ${clipId}\` from the movie ${movie}, root frames ${pb.from}..${pb.to}. This is plain scene code now:`,
    '// edit the layers and keys, or override layersAt() / drawOver() (see SwfShot in @pve/engine/swf/shot). Layers sit at their',
    '// Flash depths; sprites play their own timelines from `age`. `pve swf eject --force` writes over this file.',
    `import { SwfShot, type ShotLayer } from '@pve/engine/swf/shot';`,
    // built from a variable: a literal import line here would be read as an import of this file (app/scripts/versions.ts)
    ...(hasNames ? [`import names from ${JSON.stringify(`../swf/${movie}.names.json`)};`] : []),
    '',
    `export default class ${cls} extends SwfShot {`,
    `  movie = '${movie}';`,
    ...(hasNames ? ['  override names: Record<string, number> = names;'] : []),
    `  frames = ${frames};`,
    '  layers: ShotLayer[] = [',
    ...layers,
    '  ];',
    '}',
    '',
  ].join('\n');
  writeFileSync(file, text);

  const video: VideoJson = structuredClone(p.video);
  const vc = video.clips.find((c) => c.id === clipId)!;
  vc.scene = clipId;
  delete vc.params;
  const checked = validateVideo(video);
  if (!checked.ok) throw new CliError({ rule: 'swf', message: `video.json is invalid: ${checked.errors.map((e) => `${e.path}: ${e.message}`).join('; ')}` });
  writeFileSync(path.join(p.dir, 'video', 'video.json'), JSON.stringify(video, null, 2) + '\n');
  return { file, layers: layers.length, frames, video: ids.some((id) => doc.characters[Number(id.split('|')[2])]?.kind === 'video') };
}
