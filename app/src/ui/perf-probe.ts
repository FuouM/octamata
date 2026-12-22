// app/src/ui/perf-probe.ts
// Measures for the performance pane: the GPU time of the WebGL work of each frame (EXT_disjoint_timer_query_webgl2)
// and a sampled profile of the page's JavaScript (the JS Self-Profiling API; the dev server sends the
// `Document-Policy: js-profiling` header that turns it on).

/** The constants of EXT_disjoint_timer_query_webgl2 that the timer uses. */
interface TimerQueryExt { TIME_ELAPSED_EXT: number; GPU_DISJOINT_EXT: number }

/**
 * One TIME_ELAPSED query around the WebGL work of each rendered frame. The result comes 1-3 frames later: `poll`
 * hands each finished query to `done` with the key that `end` got.
 */
export class GpuTimer {
  private ext: TimerQueryExt | null;
  private open: WebGLQuery | null = null;
  private pending: { q: WebGLQuery; key: number }[] = [];
  private free: WebGLQuery[] = [];

  constructor(private gl: WebGL2RenderingContext) {
    this.ext = gl.getExtension('EXT_disjoint_timer_query_webgl2') as TimerQueryExt | null;
  }

  get available(): boolean {
    return this.ext !== null;
  }

  begin() {
    if (!this.ext || this.open) return;
    const q = this.free.pop() ?? this.gl.createQuery();
    if (!q) return;
    this.gl.beginQuery(this.ext.TIME_ELAPSED_EXT, q);
    this.open = q;
  }

  end(key: number) {
    if (!this.ext || !this.open) return;
    this.gl.endQuery(this.ext.TIME_ELAPSED_EXT);
    this.pending.push({ q: this.open, key });
    this.open = null;
  }

  /** Hand the finished queries, oldest first, to `done` (ms). A disjoint GPU (a reset, a clock change) drops them. */
  poll(done: (key: number, ms: number) => void) {
    if (!this.ext) return;
    const gl = this.gl;
    const disjoint = gl.getParameter(this.ext.GPU_DISJOINT_EXT) as boolean;
    while (this.pending.length) {
      const p = this.pending[0]!;
      if (!gl.getQueryParameter(p.q, gl.QUERY_RESULT_AVAILABLE)) break;
      this.pending.shift();
      if (!disjoint) done(p.key, (gl.getQueryParameter(p.q, gl.QUERY_RESULT) as number) / 1e6);
      this.free.push(p.q);
    }
  }
}

/** The JS Self-Profiling API (Chrome). Only a page with `Document-Policy: js-profiling` can construct it. */
interface ProfilerTrace {
  resources: string[];
  frames: { name: string; resourceId?: number; line?: number }[];
  stacks: { frameId: number; parentId?: number }[];
  samples: { timestamp: number; stackId?: number }[];
}
interface JsProfiler { stop(): Promise<ProfilerTrace> }
type ProfilerCtor = new (o: { sampleInterval: number; maxBufferSize: number }) => JsProfiler;

/** One row of a profile table: a name, its ms over the run, its share of the run in %. */
export type ProfileRow = [name: string, ms: number, pct: number];

/** Over the rendered frames of a window: mean and p90 of the JS of the render, mean GPU time of the WebGL work,
 *  mean and p90 of the interval between frames (the rate the meter shows). Means, not medians: the engine draws new
 *  content once per video frame, and the cheap frames between hide the heavy ones in a median. */
export interface FrameStats { frames: number; renderMs: number; renderP90: number; gpuMs: number | null; intervalMs: number; intervalP90: number; fps: number }

export interface ProfileReport {
  at: string;
  project: string;
  /** Playhead at the start and the end of the run (s). */
  from: number;
  to: number;
  runMs: number;
  /** Share of the run in which the main thread ran JavaScript (the rest: idle, or native work outside JS). */
  busyPct: number;
  /** Over the rendered frames of the run. */
  frames: FrameStats;
  /** The browser: WebGL renderer, user agent, device pixel ratio, window and screen size (px). */
  env: { gl: string; ua: string; dpr: number; window: string; screen: string };
  /** Self time per source file and per function (file:line). */
  files: ProfileRow[];
  functions: ProfileRow[];
  /** Total time (self and callees) per function, without the page's frame loop. */
  totals: ProfileRow[];
  /** What bounds the frame rate, in one line. */
  verdict: string;
}

/** The browser facts of a report, read from the engine's WebGL context. */
export function envOf(gl: WebGL2RenderingContext): ProfileReport['env'] {
  const info = gl.getExtension('WEBGL_debug_renderer_info');
  return {
    gl: String(gl.getParameter(info ? info.UNMASKED_RENDERER_WEBGL : gl.RENDERER)),
    ua: navigator.userAgent,
    dpr: devicePixelRatio,
    window: `${innerWidth}x${innerHeight}`,
    screen: `${screen.width}x${screen.height}`,
  };
}

/** A report as plain text (for the clipboard). */
export function reportText(r: ProfileReport): string {
  const f = r.frames;
  const rows = (title: string, xs: ProfileRow[]) => [`${title}:`, ...xs.map(([n, ms, pct]) => `  ${pct.toFixed(1).padStart(5)}%  ${ms.toFixed(0).padStart(6)} ms  ${n}`)];
  return [
    `pve studio profile · ${r.project} · ${r.at}`,
    `playhead ${r.from.toFixed(1)}–${r.to.toFixed(1)} s · run ${r.runMs} ms · ${f.frames} frames`,
    `fps ${f.fps.toFixed(1)} · frame ${f.intervalMs.toFixed(1)} ms (p90 ${f.intervalP90.toFixed(1)}) · JS ${f.renderMs.toFixed(1)} ms (p90 ${f.renderP90.toFixed(1)}) · `
      + `WebGL GPU ${f.gpuMs === null ? 'n/a' : `${f.gpuMs.toFixed(1)} ms`} · JS ran ${r.busyPct.toFixed(0)}% of the run`,
    `verdict: ${r.verdict}`,
    `gl: ${r.env.gl}`,
    `ua: ${r.env.ua}`,
    `dpr ${r.env.dpr} · window ${r.env.window} · screen ${r.env.screen}`,
    ...rows('self time by file', r.files),
    ...rows('self time', r.functions),
    ...rows('total time', r.totals),
  ].join('\n');
}

export const profilerAvailable = (): boolean => typeof (window as unknown as { Profiler?: ProfilerCtor }).Profiler === 'function';

/** Starts a sampled profile of the page's JavaScript. `stop` returns the self and total time tables. */
export function startProfile(): { stop(): Promise<{ runMs: number; busyMs: number; files: ProfileRow[]; functions: ProfileRow[]; totals: ProfileRow[] }> } {
  const Ctor = (window as unknown as { Profiler?: ProfilerCtor }).Profiler;
  if (!Ctor) throw new Error('no JS Self-Profiling API: the page needs the Document-Policy: js-profiling header (dev server)');
  const p = new Ctor({ sampleInterval: 1, maxBufferSize: 100_000 });
  const t0 = performance.now();
  return {
    async stop() {
      const tr = await p.stop();
      const runMs = performance.now() - t0;
      const file = (f: ProfilerTrace['frames'][number]) => (f.resourceId === undefined ? '(native)' : tr.resources[f.resourceId]!.replace(/[?#].*$/, '').replace(/^.*\//, ''));
      const fn = (f: ProfilerTrace['frames'][number]) => `${f.name || '(anonymous)'} ${file(f)}${f.line ? `:${f.line}` : ''}`;
      const self = new Map<string, number>(), files = new Map<string, number>(), totals = new Map<string, number>();
      let busy = 0;
      const s = tr.samples;
      for (let i = 0; i < s.length; i++) {
        // a sample stands for the time up to the next one
        const dt = i + 1 < s.length ? s[i + 1]!.timestamp - s[i]!.timestamp : 0;
        const id = s[i]!.stackId;
        if (id === undefined) continue;
        busy += dt;
        const top = tr.frames[tr.stacks[id]!.frameId]!;
        self.set(fn(top), (self.get(fn(top)) ?? 0) + dt);
        files.set(file(top), (files.get(file(top)) ?? 0) + dt);
        const seen = new Set<string>();
        for (let k: number | undefined = id; k !== undefined; k = tr.stacks[k]!.parentId) {
          const key = fn(tr.frames[tr.stacks[k]!.frameId]!);
          if (seen.has(key)) continue;
          seen.add(key);
          totals.set(key, (totals.get(key) ?? 0) + dt);
        }
      }
      const rows = (m: Map<string, number>, n: number, skip?: (k: string) => boolean): ProfileRow[] =>
        [...m].filter(([k]) => !skip?.(k)).sort((a, b) => b[1] - a[1]).slice(0, n)
          .map(([k, v]) => [k, +v.toFixed(1), +((100 * v) / runMs).toFixed(1)]);
      // the frame loop and the engine's entry points hold every frame: they say nothing about the cost
      const loop = (k: string) => /^(tick|render|composite|renderEntry|\(anonymous\)) (nle|engine|main)\.ts/.test(k);
      return { runMs, busyMs: busy, files: rows(files, 12), functions: rows(self, 20), totals: rows(totals, 20, loop) };
    },
  };
}

/** One line on what bounds the frame rate, from the frame stats of a run and the share of it in which JS ran. */
export function verdictOf(f: FrameStats, busyPct: number): string {
  const outside = f.intervalMs - f.renderMs;
  if (f.frames === 0) return 'No frame rendered in the run: start playback, then press Profile.';
  if (f.intervalMs <= 18) return 'Real time at 60 fps.';
  if (f.gpuMs !== null && f.gpuMs > 0.7 * f.intervalMs) return `WebGL GPU work (${f.gpuMs.toFixed(1)} ms) fills the frame: lighter passes or fewer pixels.`;
  if (f.renderMs > 0.7 * f.intervalMs) return `The JS of the render (${f.renderMs.toFixed(1)} ms of ${f.intervalMs.toFixed(1)} ms) fills the frame: see the tables.`;
  if (busyPct < 75) {
    return `Each frame waits ${outside.toFixed(1)} ms outside the JS of the render, and JS ran only ${busyPct.toFixed(0)}% of the run: `
      + 'the GPU process is the limit (Canvas2D raster on the GPU, uploads, compositing). Fewer or simpler Canvas2D calls per frame help.';
  }
  return `JS ran ${busyPct.toFixed(0)}% of the run: the JS render (${f.renderMs.toFixed(1)} ms) plus ${outside.toFixed(1)} ms of other page work (UI, layout, GC).`;
}
