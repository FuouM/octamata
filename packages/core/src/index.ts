export type { Features, MixEnvelopeKey, OnsetKey, SongLine, SongSection, SongSyllable, SongTiming, SongWord, StemEnvelopeKey } from './song.ts';
// load.ts reads files (node:fs, lyricsync): import loadSong and its types (Song, SongPrompt, CalibrationDoc)
// from '@pve/core/load'. projects.ts and notefiles.ts read files too (node:fs only): import them from
// '@pve/core/projects' and '@pve/core/notefiles'. This index stays free of them so the browser can import it.
export type {
  Clip,
  ClipSamples,
  LintFinding,
  LintResult,
  LintSeverity,
  Marker,
  OffsetMode,
  ResolvedClip,
  ResolvedTransition,
  ResolvedVideo,
  TimeValue,
  TimingOptions,
  Transition,
  VideoJson,
} from './types.ts';
export { foldText, TimingData, TimingError, type TimingErrorCode } from './timing.ts';
export {
  markerAmbiguities,
  parseExpression,
  resolveAnchor,
  resolveVideo,
  ResolveError,
  type AnchorClauseNode,
  type Edge,
  type ErrorCode,
  type ExpressionNode,
  type MarkerAmbiguity,
  type MarkerReading,
  type OffsetNode,
  type OffsetUnit,
  type ResolveContext,
  type SnapDirectiveKind,
  type TargetNode,
} from './resolve.ts';
export { lintVideo, OFF_BEAT_TOLERANCE_SEC } from './lint.ts';
export { validateVideo, type ValidateResult, type ValidationError } from './validate.ts';
export {
  checkLyricMap,
  isGhostSyllable,
  LyricMap,
  LyricMapError,
  parseLyricMap,
  straighten,
  type EnPhrase,
  type JpUnit,
  type LyricMapDoc,
  type LyricMapEn,
  type LyricMapLine,
  type LyricMapProblem,
  type MapLine,
  type MapSyllable,
  type RawLyrics,
} from './lyricmap.ts';
export { validateNotes, type Note, type NotesJson, type NotesResult } from './notes.ts';
export {
  isMasterName,
  isMasterScale,
  newRunId,
  parseRate,
  rationalRate,
  renderMp4Name,
  renderName,
  renderOutput,
  segmentName,
  segmentRecordName,
  tempOutput,
  type OutputRequest,
  type RenderOutput,
  type RenderPurpose,
} from './rendername.ts';
