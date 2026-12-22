// The subtitles of a song as the player reads them (data/<id>/subtitles.json, written by scripts/subtitles.ts).
// A track is one language: lines of timed tokens. The token that is sung now is highlighted. No engine imports here.

/** One word, phrase or glyph group: its text and the song time (s) at which it is sung, from and to. */
export type SubToken = [text: string, start: number, end: number];

export interface SubLine {
  start: number;
  end: number;
  tokens: SubToken[];
}

export interface SubTrack {
  id: 'en' | 'romaji' | 'ja';
  label: string;
  /** Text between two tokens: a space for words, nothing for Japanese. */
  joiner: ' ' | '';
  lines: SubLine[];
}

export interface Subtitles {
  tracks: SubTrack[];
}

/** A line shows this long before its first token is sung, and this long after its last. */
export const LEAD = 0.25;
export const TAIL = 0.7;

/** The tracks that show together in one caption file: English alone, or the romaji row over the Japanese row. */
export const LANGUAGE_TRACKS: Record<string, readonly SubTrack['id'][]> = { en: ['en'], ja: ['romaji', 'ja'] };

/** Lines that show together, one row each, from `start` to `end` (s). */
export interface ShowGroup {
  start: number;
  end: number;
  rows: { track: SubTrack; line: SubLine }[];
}

const t3 = (x: number) => Math.round(x * 1000) / 1000;
/** A gap shorter than this (s) between two groups is closed. The caption files close such gaps too (quantizeCues of lyricsync). */
const GAP = 0.05;

/**
 * The display times of the lines of `tracks`, which show together (give them in row order, top row first). Lines that
 * start within 2 ms of each other are one group. A group shows from LEAD before its first token to TAIL after its last.
 * It does not start before the group before it ends. It ends LEAD before the next group starts, but never before its
 * last token ends. A gap shorter than 50 ms before the next group is closed. The player and `pve subs` both use these times, so they show the same line at the same time.
 */
export function showGroups(tracks: readonly SubTrack[]): ShowGroup[] {
  const out: Array<{ at: number; rows: ShowGroup['rows'] }> = [];
  for (const track of tracks) {
    for (const line of track.lines) {
      const g = out.find((x) => Math.abs(x.at - line.start) < 0.002);
      if (g) g.rows.push({ track, line });
      else out.push({ at: line.start, rows: [{ track, line }] });
    }
  }
  out.sort((a, b) => a.at - b.at);
  const first = (g: (typeof out)[number]) => Math.min(...g.rows.map((r) => r.line.start));
  let prevEnd = 0;
  const shown = out.map((g, i) => {
    const last = Math.max(...g.rows.map((r) => r.line.end));
    const next = out[i + 1] ? first(out[i + 1]!) : Infinity;
    const start = Math.max(first(g) - LEAD, prevEnd);
    const end = t3(Math.max(last, Math.min(last + TAIL, next - LEAD)));
    prevEnd = end;
    return { start, end, rows: g.rows };
  });
  // a gap shorter than GAP between two groups makes the line flash: the group before it stays until the next one starts
  for (let i = 0; i + 1 < shown.length; i++) {
    const gap = shown[i + 1]!.start - shown[i]!.end;
    if (gap > 0 && gap < GAP - 1e-9) shown[i]!.end = shown[i + 1]!.start;
  }
  return shown;
}

/** A line of one track and its display time. */
interface Shown {
  start: number;
  end: number;
  line: SubLine;
}

const shownCache = new WeakMap<SubTrack, { from: readonly SubTrack[] | undefined; shown: Shown[] }>();

/** The display times of the lines of `track`, from the groups of its language in `tracks` (all the tracks of the song). */
function shownLines(track: SubTrack, tracks?: readonly SubTrack[]): Shown[] {
  const hit = shownCache.get(track);
  if (hit && hit.from === tracks) return hit.shown;
  const ids = Object.values(LANGUAGE_TRACKS).find((x) => x.includes(track.id)) ?? [track.id];
  const rows = ids.map((id) => (id === track.id ? track : tracks?.find((x) => x.id === id))).filter((x): x is SubTrack => !!x);
  const shown = showGroups(rows).flatMap((g) => {
    const r = g.rows.find((x) => x.track === track);
    return r && g.end > g.start ? [{ start: g.start, end: g.end, line: r.line }] : [];
  });
  shownCache.set(track, { from: tracks, shown });
  return shown;
}

/**
 * The line of `track` that shows at song time `t` (the times of `showGroups`). Null: none. `tracks` are all the tracks of
 * the song: give them, so that the romaji and the Japanese track show each line at the time of the Japanese caption file.
 */
export function lineAt(track: SubTrack, t: number, tracks?: readonly SubTrack[]): SubLine | null {
  const shown = shownLines(track, tracks);
  for (let i = shown.length - 1; i >= 0; i--) {
    const s = shown[i]!;
    if (s.start <= t && t < s.end) return s.line;
  }
  return null;
}
