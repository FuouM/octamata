// The figure stills of `pve still --figures` (docs/ENGINE.md "The figure pass"): what each still holds, and the
// figure record next to it. A still can hold no figure for two reasons, and the record tells them apart:
//   none       the scenes drew no figure at that time (an empty frame by design, or a scene that lost its figure)
//   invisible  the scenes drew figures, but none shows: off the frame, or drawn empty
// A figure that a scene should draw but does not draw shows only against an earlier record: `pve diff --figures`
// compares the figures of the two records by kind.
import { existsSync, readFileSync } from 'node:fs';
import type { FigureCallInfo } from './browser';
import { decodePng } from './png';

/** The record of one figure still (`still_<time>.figures.json`). */
export interface FigureRecord {
  t: number;
  /** The figure draws of the frame, in draw order. */
  figures: FigureCallInfo[];
  /** The pixels with alpha > 0. */
  px: number;
}

export type FigureState = 'none' | 'invisible' | 'shown';

/** The pixels with alpha > 0 of a PNG file. */
export function figurePx(file: string): number {
  const d = decodePng(readFileSync(file)).data, u = new Uint32Array(d.buffer, d.byteOffset, d.length >> 2);
  let n = 0;
  for (let i = 0; i < u.length; i++) if (u[i]! >>> 24) n++;
  return n;
}

export function figureState(r: FigureRecord): FigureState {
  return !r.figures.length ? 'none' : r.px ? 'shown' : 'invisible';
}

/** A figure that stands outside the frame (1920 x 1080 px, `at` known). */
const offFrame = (f: FigureCallInfo) => !!f.at && (f.at[0] < 0 || f.at[0] > 1920 || f.at[1] < 0 || f.at[1] > 1080);

/** The figures by kind: `teto x3`. */
export function kinds(fs: readonly FigureCallInfo[]): Map<string, number> {
  const m = new Map<string, number>();
  for (const f of fs) m.set(f.kind, (m.get(f.kind) ?? 0) + 1);
  return m;
}

const kindText = (fs: readonly FigureCallInfo[]) => [...kinds(fs)].map(([k, n]) => (n > 1 ? `${k} x${n}` : k)).join(', ');

/** One line about a figure still: `no figure drawn`, `teto x2 drawn, none visible (1 off frame)`, `teto x3, 1234 px`. */
export function figureLine(r: FigureRecord): string {
  const off = r.figures.filter(offFrame).length, offText = off ? ` (${off} off frame)` : '';
  switch (figureState(r)) {
    case 'none': return 'no figure drawn';
    case 'invisible': return `${kindText(r.figures)} drawn, none visible${offText}`;
    case 'shown': return `${kindText(r.figures)}, ${r.px} px${offText}`;
  }
}

/** The short label of a sheet tile: empty when figures show. */
export function figureTag(r: FigureRecord): string {
  const s = figureState(r);
  return s === 'none' ? 'no figure drawn' : s === 'invisible' ? 'figure not visible' : '';
}

/** The record file of a figure still. */
export const recordFile = (png: string) => png.replace(/\.png$/, '.json');

/** The record next to a figure still. Throws when the file has none (it is not a `pve still --figures` file). */
export function readRecord(png: string): FigureRecord {
  const f = recordFile(png);
  if (!existsSync(f)) throw new Error(`${png} has no figure record (${f}): render it with pve still --figures`);
  return JSON.parse(readFileSync(f, 'utf8')) as FigureRecord;
}

/** The kinds whose count differs between two records: `teto 3 -> 2`. Empty when they agree. */
export function figureChanges(a: FigureRecord, b: FigureRecord): string[] {
  const ka = kinds(a.figures), kb = kinds(b.figures), out: string[] = [];
  for (const k of new Set([...ka.keys(), ...kb.keys()])) {
    const na = ka.get(k) ?? 0, nb = kb.get(k) ?? 0;
    if (na !== nb) out.push(`${k} ${na} -> ${nb}`);
  }
  return out;
}
