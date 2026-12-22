// What the render dialog (render-dialog.ts) renders: pure functions, so tests can call them without a page.

/** The state of one clip in the render dialog (the status of the render route). */
export interface ClipRenderState {
  id: string;
  hasSegment?: boolean;
  isStale?: boolean;
  isUnknown?: boolean;
}

/** True when the clip needs a render: no segment, or a segment that is stale or not known to be current. */
export function needsRender(c: ClipRenderState): boolean {
  return !c.hasSegment || !!c.isStale || !!c.isUnknown;
}

/** A clip or transition of the timeline: only its id, its span (s) and whether it is an Over transition. */
export interface TargetEntry {
  id: string;
  start: number;
  end: number;
  over?: unknown;
}

export interface TargetInput {
  /** The value of the Timeline Scope select: full, stale, selected, clip or loop. */
  scope: string;
  /** Clips that a button of a table row names. They replace the scope. */
  explicit?: string[];
  /** The ticked clips. */
  selected: Iterable<string>;
  /** The clips and their segment state. */
  clips: ClipRenderState[];
  /** The clips of the timeline with their spans. */
  entries: TargetEntry[];
  /** The duration of the whole edit (s). */
  duration: number;
  /** The loop range (s), or null. */
  loop: [number, number] | null;
  /** The clip under the playhead, or ''. */
  currentClip: string;
}

/**
 * What to render. `whole`: the whole edit. `clips`: the segments of `clips`. `loop`: one span. `none`: nothing, see `reason`.
 * `ranges` are the spans (s) in time order. Spans that touch are one span. Two clips with a clip between them give two spans:
 * the clip between them is never in a span.
 */
export interface RenderTargets {
  kind: 'whole' | 'clips' | 'loop' | 'none';
  clips: string[];
  ranges: [number, number][];
  reason?: string;
}

const none = (reason: string): RenderTargets => ({ kind: 'none', clips: [], ranges: [], reason });

/** The spans of the clips `ids` in `entries`, in time order, with touching spans joined. */
export function clipRanges(ids: Iterable<string>, entries: TargetEntry[]): [number, number][] {
  const want = new Set(ids);
  const spans = entries.filter((e) => !e.over && want.has(e.id) && e.end > e.start).map((e) => [e.start, e.end] as [number, number]).sort((a, b) => a[0] - b[0]);
  const out: [number, number][] = [];
  for (const s of spans) {
    const last = out[out.length - 1];
    // (1e-6 s: the same frame edge, written two ways)
    if (last && s[0] <= last[1] + 1e-6) last[1] = Math.max(last[1], s[1]);
    else out.push([s[0], s[1]]);
  }
  return out;
}

/** The targets of a render: the explicit clips, else the clips or span of the scope. An empty choice is `none`, never the whole edit. */
export function renderTargets(i: TargetInput): RenderTargets {
  const clipsOf = (ids: string[], empty: string): RenderTargets => {
    const ranges = clipRanges(ids, i.entries);
    return ranges.length ? { kind: 'clips', clips: ids, ranges } : none(empty);
  };
  if (i.explicit?.length) return clipsOf(i.explicit, `The scene ${i.explicit.join(', ')} is not on the timeline.`);
  switch (i.scope) {
    case 'full':
      return i.duration > 0 ? { kind: 'whole', clips: [], ranges: [[0, i.duration]] } : none('The edit is empty.');
    case 'stale': {
      const ids = i.clips.filter(needsRender).map((c) => c.id);
      return ids.length ? clipsOf(ids, 'The modified scenes are not on the timeline.') : none('Every scene is rendered and up to date: nothing to render.');
    }
    case 'selected': {
      const ids = [...i.selected];
      return ids.length ? clipsOf(ids, 'The selected scenes are not on the timeline.') : none('No scene is selected: tick the scenes to render.');
    }
    case 'clip':
      return i.currentClip ? clipsOf([i.currentClip], `The scene ${i.currentClip} is not on the timeline.`) : none('No scene is active.');
    case 'loop':
      return i.loop && i.loop[1] > i.loop[0] ? { kind: 'loop', clips: [], ranges: [[i.loop[0], i.loop[1]]] } : none('No loop range is set.');
    default:
      return none(`Unknown scope '${i.scope}'.`);
  }
}

/** The two export engines of the dialog. `webcodecs`: the page encodes H.264. `ffmpeg`: the master pipeline (pve render). */
export type RenderPipeline = 'webcodecs' | 'ffmpeg';

/** The scales (values of the Resolution Scale select) that each pipeline renders. pve render takes whole scales only. */
export const PIPELINE_SCALES: Record<RenderPipeline, readonly string[]> = { webcodecs: ['0.5', '1', '2'], ffmpeg: ['1', '2'] };

/**
 * The scale to use: `wanted` (the saved choice of the person) when `pipeline` renders it, else 1. The saved choice stays as
 * it is, so it comes back with a pipeline that renders it.
 */
export function scaleFor(pipeline: RenderPipeline, wanted: string | null): string {
  return wanted !== null && PIPELINE_SCALES[pipeline].includes(wanted) ? wanted : '1';
}
