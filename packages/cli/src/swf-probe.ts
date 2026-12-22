// pve swf probe: the display list of a Flash movie clip at song times, as JSON lines, without a browser. It maps each
// time to its swf clip and gives the movie folder to `probeRows` of swfkit/node/probe (the 1920x1080 frame, the symbol
// names of video/swf/<movie>.names.json).
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import type { SwfDoc } from 'swfkit/format/doc';
import type { DrawPath, FillStyle, LineStyle, MorphShape, Shape } from 'swfkit/format/shape';
import { clipPlayback, type ClipPlayback } from 'swfkit/play';
import { probeRows, type ProbeRow } from 'swfkit/node/probe';
import { CliError } from './out';
import { clipAt, type Project } from './project';
import { readSwfNames, SWF_DIR } from './swf';

/** One contour of a shape path: its fill or line style and its box in the shape's own px (twips / 20). */
export interface ShapeContour { kind: 'fill' | 'line'; style: string; box: [number, number, number, number]; points: number }

/** A probe row at a song time `t` of clip `clip`. With `shapes`: the contours of a shape or morph shape (its start). */
export interface ClipProbeRow extends ProbeRow { t: number; clip: string; contours?: ShapeContour[] }

const hex2 = (n: number) => Math.round(n).toString(16).padStart(2, '0');

/** A fill or line style as text: `solid #rrggbb[aa]`, `linear 3 stops`, `bitmap 12`. */
function styleText(f: FillStyle): string {
  if (f.type === 'solid') {
    const [r, g, b, a] = f.color;
    return `solid #${hex2(r)}${hex2(g)}${hex2(b)}${a < 255 ? hex2(a) : ''}`;
  }
  if (f.type === 'bitmap') return `bitmap ${f.bitmap}`;
  return `${f.type} ${f.stops.length} stops`;
}

/** The contours of the draw paths of a shape: a move command (0) starts a new contour. */
function contours(paths: DrawPath[], fills: FillStyle[], lines: LineStyle[]): ShapeContour[] {
  const out: ShapeContour[] = [];
  for (const dp of paths) {
    const style = dp.kind === 'fill' ? styleText(fills[dp.style]!) : `line ${(lines[dp.style]!.width / 20).toFixed(1)} px ${lines[dp.style]!.fill ? styleText(lines[dp.style]!.fill!) : styleText({ type: 'solid', color: lines[dp.style]!.color })}`;
    let box: number[] | null = null, points = 0;
    const flush = () => {
      if (box) out.push({ kind: dp.kind, style, box: [box[0]! / 20, box[1]! / 20, (box[2]! - box[0]!) / 20, (box[3]! - box[1]!) / 20].map((v) => Math.round(v * 10) / 10) as [number, number, number, number], points });
      box = null;
      points = 0;
    };
    const add = (x: number, y: number) => {
      box = box ? [Math.min(box[0]!, x), Math.min(box[1]!, y), Math.max(box[2]!, x), Math.max(box[3]!, y)] : [x, y, x, y];
      points++;
    };
    const d = dp.path;
    for (let i = 0; i < d.length;) {
      const op = d[i]!;
      if (op === 0) { flush(); add(d[i + 1]!, d[i + 2]!); i += 3; } else if (op === 1) { add(d[i + 1]!, d[i + 2]!); i += 3; } else { add(d[i + 1]!, d[i + 2]!); add(d[i + 3]!, d[i + 4]!); i += 5; }
    }
    flush();
  }
  return out;
}

/** Options of `swfProbe`: `maxDepth` limits how deep sprites are opened (1 = root children). */
export interface SwfProbeOptions {
  maxDepth?: number;
  /** Only the objects whose box holds this point of the frame (px), the top one first. */
  at?: [number, number];
  /** Add the contours of each shape (`contours`). */
  shapes?: boolean;
}

/** The rows of the clips with scene `swf` at `times`. */
export function swfProbe(p: Project, times: number[], o: SwfProbeOptions = {}): ClipProbeRow[] {
  const maxDepth = o.maxDepth ?? Infinity;
  const docs = new Map<string, SwfDoc>();
  const players = new Map<string, ClipPlayback>();
  const rows: ClipProbeRow[] = [];
  for (const t of times) {
    const clip = clipAt(p, t);
    if (!clip || clip.scene !== 'swf' || typeof clip.params?.movie !== 'string') {
      throw new CliError({ rule: 'swf', message: `no swf clip at ${t.toFixed(3)} s (clip ${clip?.id ?? 'none'})` });
    }
    const movie = clip.params.movie;
    let doc = docs.get(movie);
    if (!doc) {
      const file = path.join(p.dir, SWF_DIR, movie, 'movie.json');
      if (!existsSync(file)) throw new CliError({ rule: 'swf', message: `no movie folder ${path.relative(p.dir, path.dirname(file))}: run pve swf import` });
      doc = JSON.parse(readFileSync(file, 'utf8')) as SwfDoc;
      docs.set(movie, doc);
    }
    const from = typeof clip.params.from === 'number' ? clip.params.from : undefined;
    const to = typeof clip.params.to === 'number' ? clip.params.to : undefined;
    const key = `${movie}:${from}:${to}`;
    let pb = players.get(key);
    if (!pb) { pb = clipPlayback(doc, from, to); players.set(key, pb); }
    const names = new Map(Object.entries(readSwfNames(p.dir, movie)).map(([n, id]) => [id, n]));
    let got: ClipProbeRow[] = probeRows(pb, t - clip.start, { width: 1920, height: 1080, names, maxDepth }).map((row) => ({ t: Number(t.toFixed(3)), clip: clip.id, ...row }));
    if (o.at) {
      const [x, y] = o.at;
      // the display list is in draw order: the last object that holds the point is on top
      got = got.filter((r) => r.box && x >= r.box[0] && x < r.box[0] + r.box[2] && y >= r.box[1] && y < r.box[1] + r.box[3]).reverse();
    }
    if (o.shapes) {
      for (const r of got) {
        const ch = (doc.characters as Record<number, Shape | MorphShape | { kind: string }>)[r.char];
        if (ch?.kind === 'shape') r.contours = contours((ch as Shape).paths, (ch as Shape).fills, (ch as Shape).lines);
        else if (ch?.kind === 'morph') {
          const m = ch as MorphShape;
          r.contours = contours(m.paths, m.fills.map((f) => f.start), m.lines.map((l) => l.start));
        }
      }
    }
    rows.push(...got);
  }
  return rows;
}
