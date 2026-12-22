// `pve live`: the cost of the studio as a person sees it. `perf` plays one clip on the export page with the software
// 2D canvas. The studio is another page: every clip loaded, the timeline, the transport, the panes, and the GPU 2D
// canvas of a normal Chrome. There the limit is often outside the JS of the render: Chrome's GPU process rasters the
// 2D canvases and the page's DOM, and a page that repaints its DOM every frame starves the video.
//
// For each start time it loads the studio in a headed Chrome (the GPU canvas, the ANGLE backend of PVE_ANGLE or
// --angle), plays, and runs the profile of the studio's performance pane (the JS Self-Profiling API; the report is
// also saved to <project>/out/perf/). Options add three passes, each on a fresh load at the same time:
//   --trace  busy time of the Chrome threads (GPU process, renderer) and their top trace events
//   --paint  layouts and paints per frame and the elements that invalidate them (invalidation tracking)
//   --ops    Canvas2D calls per frame on the engine's big canvases, by method and by calling source line
import { chromium, type Browser, type Page } from 'playwright-core';
import { reportText, type ProfileReport } from '../../../app/src/ui/perf-probe';
import { angleOf, ensureServer, READY_MS } from './browser';
import { chromeLaunch } from './chrome';

export interface LiveOptions {
  project: string;
  /** Start times (s). */
  times: number[];
  seconds: number;
  angle: string;
  headless: boolean;
  /** A running dev server; else a private one starts. */
  url?: string;
  trace: boolean;
  paint: boolean;
  ops: boolean;
}

/** [name, ms, share of the run in %] */
type Row = [string, number, number];

export interface LiveTrace { threads: Row[]; gpuMain: Row[]; rendererMain: Row[] }
export interface LivePaint { perFrame: Record<string, number>; invalidations: [string, number][] }
export interface LiveOps { frames: number; perFrame: number; methods: [string, number][]; callers: [string, number][] }

export interface LiveRun {
  t: number;
  report: ProfileReport | null;
  trace?: LiveTrace;
  paint?: LivePaint;
  ops?: LiveOps;
}

const READY = () => /FPS/.test(document.getElementById('monitor-fps')?.textContent ?? '');

/** Loads the studio at `t`, waits until it settles, and starts playback. */
async function load(page: Page, url: string, project: string, t: number): Promise<void> {
  await page.goto(`${url}/?project=${encodeURIComponent(project)}&t=${t}`, { timeout: READY_MS });
  await page.waitForFunction(READY, null, { timeout: READY_MS });
  // the first frames compile shaders and paint pictures: let them pass before playing
  await page.waitForTimeout(3000);
  // Space toggles playback; nothing has the focus yet, so the key goes to the studio
  await page.keyboard.press('Space');
  await page.waitForTimeout(1000);
}

async function profile(page: Page, ms: number): Promise<ProfileReport | null> {
  return page.evaluate((ms) => {
    const w = window as unknown as { __pvePerf?: { profile(ms: number): Promise<ProfileReport | null> } };
    if (!w.__pvePerf) throw new Error('the studio has no performance pane hook (window.__pvePerf): is this the studio page?');
    return w.__pvePerf.profile(ms);
  }, ms);
}

type TraceEvent = { ph: string; name: string; pid: number; tid: number; ts: number; dur?: number; args?: { name?: string; data?: { nodeName?: string; reason?: string } } };

/** Records a browser-wide trace of `ms` with these categories. */
async function record(browser: Browser, page: Page, ms: number, categories: string[]): Promise<TraceEvent[]> {
  const cdp = await browser.newBrowserCDPSession();
  const events: TraceEvent[] = [];
  cdp.on('Tracing.dataCollected', (e) => { events.push(...(e.value as unknown as TraceEvent[])); });
  const { promise: done, resolve } = Promise.withResolvers<void>();
  cdp.once('Tracing.tracingComplete', () => resolve());
  await cdp.send('Tracing.start', { traceConfig: { includedCategories: categories }, transferMode: 'ReportEvents' });
  await page.waitForTimeout(ms);
  await cdp.send('Tracing.end');
  await done;
  await cdp.detach();
  return events;
}

const top = (m: Map<string, number>, n: number, runMs: number): Row[] =>
  [...m].sort((a, b) => b[1] - a[1]).slice(0, n).map(([k, v]) => [k, +v.toFixed(1), +((100 * v) / runMs).toFixed(1)]);

/** Busy time per thread (union of its complete events) and the top events of the GPU and renderer main threads. */
function traceSummary(events: TraceEvent[], ms: number): LiveTrace {
  const threads = new Map<string, string>(), procs = new Map<number, string>();
  for (const e of events) {
    if (e.ph === 'M' && e.name === 'thread_name') threads.set(`${e.pid}:${e.tid}`, e.args!.name!);
    if (e.ph === 'M' && e.name === 'process_name') procs.set(e.pid, e.args!.name!);
  }
  const byThread = new Map<string, TraceEvent[]>();
  for (const e of events) {
    if (e.ph !== 'X' || !e.dur) continue;
    const k = `${e.pid}:${e.tid}`;
    (byThread.get(k) ?? byThread.set(k, []).get(k)!).push(e);
  }
  const busy = new Map<string, number>(), gpuMain = new Map<string, number>(), rendererMain = new Map<string, number>();
  for (const [k, list] of byThread) {
    list.sort((a, b) => a.ts - b.ts);
    let sum = 0, end = 0;
    for (const e of list) {
      const s = Math.max(e.ts, end), f = e.ts + e.dur!;
      if (f > s) { sum += f - s; end = f; }
    }
    const name = `${procs.get(Number(k.split(':')[0])) ?? '?'} / ${threads.get(k) ?? k}`;
    busy.set(name, (busy.get(name) ?? 0) + sum / 1000);
    const into = threads.get(k) === 'CrGpuMain' ? gpuMain : threads.get(k) === 'CrRendererMain' ? rendererMain : null;
    if (into) for (const e of list) into.set(e.name, (into.get(e.name) ?? 0) + e.dur! / 1000);
  }
  // the scheduler's wrappers hold every task: they say nothing about the cost
  const wrapper = /^(RunTask|ThreadControllerImpl::RunTask|Scheduler::RunTask|ThreadPool_RunTask)$/;
  for (const m of [gpuMain, rendererMain]) for (const k of [...m.keys()]) if (wrapper.test(k)) m.delete(k);
  return { threads: top(busy, 8, ms), gpuMain: top(gpuMain, 14, ms), rendererMain: top(rendererMain, 10, ms) };
}

/** Layouts and paints per frame, and the invalidations by kind, reason and element. */
function paintSummary(events: TraceEvent[], frames: number): LivePaint {
  const counts = new Map<string, number>(), inv = new Map<string, number>();
  for (const e of events) {
    if (/^(Layout|Paint|PrePaint|UpdateLayoutTree|RasterTask)$/.test(e.name)) counts.set(e.name, (counts.get(e.name) ?? 0) + 1);
    if (/InvalidationTracking$/.test(e.name)) {
      const d = e.args?.data;
      const k = `${e.name.replace('InvalidationTracking', '')}: ${d?.reason ?? '?'}: ${d?.nodeName ?? '?'}`;
      inv.set(k, (inv.get(k) ?? 0) + 1);
    }
  }
  const per = (n: number) => +(n / Math.max(1, frames)).toFixed(1);
  return {
    perFrame: Object.fromEntries([...counts].map(([k, n]) => [k, per(n)])),
    invalidations: [...inv].sort((a, b) => b[1] - a[1]).slice(0, 20).map(([k, n]) => [k, per(n)]),
  };
}

/** Counts the Canvas2D calls on the engine's big canvases for `ms` while the studio plays. */
async function countOps(page: Page, ms: number): Promise<LiveOps> {
  await page.evaluate(() => {
    const w = window as unknown as { __ops: Map<string, number>; __callers: Map<string, number>; __frames: number; __n: number };
    w.__ops = new Map();
    w.__callers = new Map();
    w.__frames = 0;
    w.__n = 0;
    const P = CanvasRenderingContext2D.prototype as unknown as Record<string, unknown>;
    for (const k of Object.getOwnPropertyNames(P)) {
      const d = Object.getOwnPropertyDescriptor(P, k);
      if (!d || typeof d.value !== 'function' || k === 'constructor' || k.startsWith('get') || k.startsWith('isPointIn') || k === 'measureText') continue;
      const f = d.value as (...a: unknown[]) => unknown;
      P[k] = function (this: CanvasRenderingContext2D, ...a: unknown[]) {
        // the engine's layers and sheets, not the studio's small UI canvases
        if (this.canvas.width >= 1280 && this.canvas.height >= 720) {
          w.__ops.set(k, (w.__ops.get(k) ?? 0) + 1);
          // one call in 64 gets its calling source line (a stack costs)
          if ((++w.__n & 63) === 0) {
            const m = new Error().stack!.split('\n').slice(2).map((l) => /\/([^/?]+\.ts)[^:]*:(\d+)/.exec(l)).find((x) => x && !/^gl\.ts$/.test(x[1]!));
            const key = m ? `${m[1]}:${m[2]}` : '?';
            w.__callers.set(key, (w.__callers.get(key) ?? 0) + 64);
          }
        }
        return f.apply(this, a);
      };
    }
    const tick = () => { w.__frames++; requestAnimationFrame(tick); };
    requestAnimationFrame(tick);
  });
  await page.waitForTimeout(ms);
  const r = await page.evaluate(() => {
    const w = window as unknown as { __ops: Map<string, number>; __callers: Map<string, number>; __frames: number };
    return { frames: w.__frames, ops: [...w.__ops], callers: [...w.__callers] };
  });
  const per = (n: number) => +(n / Math.max(1, r.frames)).toFixed(1);
  const total = r.ops.reduce((s, [, n]) => s + n, 0);
  return {
    frames: r.frames,
    perFrame: per(total),
    methods: r.ops.sort((a, b) => b[1] - a[1]).slice(0, 15).map(([k, n]) => [k, per(n)]),
    callers: r.callers.sort((a, b) => b[1] - a[1]).slice(0, 20).map(([k, n]) => [k, per(n)]),
  };
}

export async function runLive(o: LiveOptions): Promise<LiveRun[]> {
  const launch = chromeLaunch(); // a bad PVE_CHROME fails here, before Vite starts
  const { url, stop } = await ensureServer(o.url);
  const browser = await chromium.launch({
    ...launch,
    headless: o.headless,
    // the GPU 2D canvas of a normal Chrome (no --disable-accelerated-2d-canvas), sound without a click
    args: [`--use-angle=${o.angle}`, '--autoplay-policy=no-user-gesture-required', '--ignore-gpu-blocklist', '--window-size=1920,1080', '--mute-audio', ...(process.env.PVE_CHROME_FLAGS ?? '').split(/\s+/).filter(Boolean)],
  });
  const runs: LiveRun[] = [];
  try {
    const page = await (await browser.newContext({ viewport: null })).newPage();
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    const ms = o.seconds * 1000;
    for (const t of o.times) {
      const run: LiveRun = { t, report: null };
      await load(page, url, o.project, t);
      run.report = await profile(page, ms);
      if (o.trace || o.paint) {
        await load(page, url, o.project, t);
        const cats = ['toplevel', 'gpu', 'cc', 'viz', 'blink', 'devtools.timeline', 'disabled-by-default-devtools.timeline'];
        if (o.paint) cats.push('disabled-by-default-devtools.timeline.invalidationTracking');
        const events = await record(browser, page, ms, cats);
        const frames = events.filter((e) => e.name === 'BeginMainThreadFrame' || e.name === 'BeginFrame').length || Math.round(o.seconds * 60);
        if (o.trace) run.trace = traceSummary(events, ms);
        if (o.paint) run.paint = paintSummary(events, run.report?.frames.frames || frames);
      }
      if (o.ops) {
        await load(page, url, o.project, t);
        run.ops = await countOps(page, ms);
      }
      runs.push(run);
    }
    if (errors.length) throw new Error(`the studio page threw:\n${errors.slice(0, 10).join('\n')}`);
  } finally {
    await browser.close().catch(() => {});
    stop();
  }
  return runs;
}

/** The runs as text. */
export function formatLive(runs: LiveRun[]): string {
  const out: string[] = [];
  const rows = (title: string, xs: Row[]) => [`${title}:`, ...xs.map(([n, ms, pct]) => `  ${pct.toFixed(1).padStart(5)}%  ${ms.toFixed(0).padStart(6)} ms  ${n}`)];
  const pairs = (title: string, xs: [string, number][], unit: string) => [`${title}:`, ...xs.filter(([, v]) => v > 0).map(([k, v]) => `  ${String(v).padStart(8)} ${unit}  ${k}`)];
  for (const r of runs) {
    out.push(`== ${r.t.toFixed(2)} s`);
    out.push(r.report ? reportText(r.report) : 'no profile: the performance pane was busy or has no profiler (Document-Policy: js-profiling)');
    if (r.trace) out.push('-- trace', ...rows('busy threads', r.trace.threads), ...rows('GPU process main thread', r.trace.gpuMain), ...rows('renderer main thread', r.trace.rendererMain));
    if (r.paint) {
      out.push('-- paint', `per frame: ${Object.entries(r.paint.perFrame).map(([k, v]) => `${k} ${v}`).join(', ') || 'none'}`);
      out.push(...pairs('invalidations', r.paint.invalidations, '/frame'));
    }
    if (r.ops) {
      out.push('-- ops', `${r.ops.perFrame} Canvas2D calls per frame on the engine canvases (${r.ops.frames} frames)`);
      out.push(...pairs('methods', r.ops.methods, '/frame'), ...pairs('callers (sampled)', r.ops.callers, '/frame'));
    }
    out.push('');
  }
  return out.join('\n');
}

/** The ANGLE backend of the studio run: --angle, else PVE_ANGLE, else the platform default. */
export const liveAngle = (opt: string | undefined) => opt ?? angleOf();
