// pve subs: the subtitle tracks of a project (projects/<id>/site/subtitles.json, made by app/scripts/subtitles.ts)
// as files for YouTube, with the highlight of the player: the token that is sung now is yellow, the tokens
// before it are white and the tokens after it are grey. A subtitle file has no running highlight, so every change
// of state is its own cue: the whole line again, with another token lit.
// A song with a lyric map gets a Japanese file of two rows, the romaji on top of the Japanese, and an English file.
import { buildCues, quantizeCues, renderCues, type Cue, type CueLine, type SubFormat } from 'lyricsync/formats';
import { LANGUAGE_TRACKS, showGroups, type SubTrack, type Subtitles } from '../../../app/src/subtitles';

export type Format = SubFormat;

/** The languages that `subs` has tracks for: `en`, and `ja` when the song has a lyric map. */
export function languages(subs: Subtitles): string[] {
  const ids = new Set<string>(subs.tracks.map((t) => t.id));
  return Object.entries(LANGUAGE_TRACKS).filter(([, rows]) => rows.every((r) => ids.has(r))).map(([lang]) => lang);
}

/** The tracks of `lang` in row order: English is the English track, Japanese is the romaji row and the Japanese row. */
function tracksOf(subs: Subtitles, lang: string): SubTrack[] {
  const wanted = LANGUAGE_TRACKS[lang];
  if (!wanted) throw new Error(`no such language '${lang}' (languages: ${Object.keys(LANGUAGE_TRACKS).join(', ')})`);
  const tracks = wanted.map((id) => subs.tracks.find((t) => t.id === id));
  if (tracks.some((t) => !t)) throw new Error(`the project has no ${wanted.join(' and ')} track for '${lang}' (languages: ${languages(subs).join(', ') || 'none'})`);
  return tracks as SubTrack[];
}

/** Cue times are whole centiseconds (quantizeCues of lyricsync). The largest such time that is not after `t` (s). */
function floorCs(t: number): number {
  const c = Math.round(t * 100);
  return c / 100 > t ? (c - 1) / 100 : c / 100;
}

/**
 * The cues of `lang`. Each group of lines shows at the time that `showGroups` gives it, the same time as in the player.
 * Nothing runs past `limit` (s), the end of the film: the cues stop at the last whole centisecond at or before it.
 */
export function cues(subs: Subtitles, lang: string, limit = Infinity): Cue[] {
  const ceiling = floorCs(limit);
  const out: Cue[] = [];
  for (const g of showGroups(tracksOf(subs, lang))) {
    const rows: CueLine[] = g.rows.map(({ track, line }) => ({ start: line.start, end: line.end, tokens: line.tokens, joiner: track.joiner }));
    const first = Math.min(...rows.map((r) => r.start)), last = Math.max(...rows.map((r) => r.end));
    // one group alone: buildCues shows it from `first - lead` to `last + tail`, which is the time of the group
    out.push(...buildCues([rows], { lead: first - g.start, tail: g.end - last, limit: ceiling }));
  }
  return quantizeCues(out);
}

export function render(cs: Cue[], format: Format, lang: string): string {
  return renderCues(cs, format, lang);
}
