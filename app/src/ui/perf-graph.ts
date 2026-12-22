// app/src/ui/perf-graph.ts
// Real-time Frametime (ms) & FPS rolling graph docked side pane for pve Studio NLE.
// Deterministic ring buffer, sub-millisecond precision, 16.7ms (60fps) and 33.3ms (30fps) budget thresholds.
// Positioned outside preview as a dedicated dock pane, matching Notes pane lifecycle.
// Per frame it keeps the JS time of the render, the GPU time of its WebGL work and the interval between frames.
// The Profile button samples the page's JS for a few seconds while it plays, shows the costs in the pane and saves
// the report to `projects/<id>/out/perf/` (dev server).

import { readTokens } from 'soulwindow/runtime';
import { onTheme } from './soulwindow';
import { envOf, GpuTimer, profilerAvailable, reportText, startProfile, verdictOf, type FrameStats, type ProfileReport, type ProfileRow } from './perf-probe';

export type PerfGraphMode = 'frametime' | 'fps';

/** The `--perf-*` tokens the graph paints with (styles/tokens.css). */
const PERF_KEYS = [
  'bg', 'ok', 'warn', 'err', 'ref60', 'ref60Text', 'ref30', 'ref30Text', 'refOk', 'refOkText', 'scaleText', 'stalk', 'gpu',
] as const;
type PerfPalette = Record<(typeof PERF_KEYS)[number], string>;

/** Walks every stylesheet: call it only at start and on a theme / accent change. */
function readPalette(): PerfPalette {
  const t = readTokens('--perf-');
  for (const k of PERF_KEYS) if (!t[k]) throw new Error(`perf graph token --perf-${k} is missing`);
  return t as PerfPalette;
}

/** Chip classes by tone (SoulWindow `.daw-chip`). */
const CHIP = { ok: 'daw-chip daw-chip--ok', warn: 'daw-chip daw-chip--warn', err: 'daw-chip daw-chip--err' } as const;
/** Text colours by tone, for stat values. */
const TEXT = { ok: 'var(--sw-ok)', warn: 'var(--sw-warn)', err: 'var(--sw-err)', plain: 'var(--sys-control-text)' } as const;

export class PerfGraph {
  private static STORAGE_KEY = 'pve.studio.graph';
  private static STORAGE_MODE_KEY = 'pve.studio.graph.mode';
  private static BUFFER_SIZE = 180; // ~3 seconds at 60fps, ~6 seconds at 30fps
  /** How long the Profile button samples (ms). */
  private static PROFILE_MS = 5000;

  private enabled = false;
  private mode: PerfGraphMode = 'frametime';

  // Ring buffers
  private renderTimes = new Float32Array(PerfGraph.BUFFER_SIZE);
  private frameTimes = new Float32Array(PerfGraph.BUFFER_SIZE);
  /** GPU ms of the WebGL work of each frame (NaN: not rendered, or no result yet). */
  private gpuTimes = new Float32Array(PerfGraph.BUFFER_SIZE).fill(NaN);
  /** 1 for a frame the engine rendered (0: paused and nothing changed). */
  private rendered = new Uint8Array(PerfGraph.BUFFER_SIZE);
  private head = 0;
  private count = 0;
  /** Frames recorded since start: the key of a GPU query, so a late result finds its slot. */
  private seq = 0;
  private gpu: GpuTimer;
  /** The profile run in progress: its first frame and playhead, the function that ends it, and the measures of the
   *  frames that showed a new time (JS ms, ms to the next such frame, GPU ms as the results come). */
  private run: { seq0: number; t0: number; stop: ReturnType<typeof startProfile>['stop']; render: number[]; gaps: number[]; gpu: number[] } | null = null;
  private t = 0;
  // DOM Elements
  private containerEl: HTMLElement | null = null;
  private canvasEl: HTMLCanvasElement | null = null;
  private ctx: CanvasRenderingContext2D | null = null;
  private modeBtn: HTMLButtonElement | null = null;
  private chipFps: HTMLElement | null = null;
  private chipCpu: HTMLElement | null = null;
  private btnClose: HTMLButtonElement | null = null;
  private btnProfile: HTMLButtonElement | null = null;
  private profileEl: HTMLElement | null = null;
  private footerEl: HTMLElement | null = null;
  private menuBtn: HTMLElement | null = null;
  private monitorFpsEl: HTMLElement | null = null;
  private monitorMsEl: HTMLElement | null = null;

  // Stat rows
  private valCpu: HTMLElement | null = null;
  private valAvg: HTMLElement | null = null;
  private valPeak: HTMLElement | null = null;
  private valSlow: HTMLElement | null = null;
  private valGpu: HTMLElement | null = null;
  private valWait: HTMLElement | null = null;

  // Throttled DOM stats update
  private lastDomUpdateT = 0;
  private C: PerfPalette = readPalette();

  constructor(private projectId: string, private gl: WebGL2RenderingContext) {
    this.gpu = new GpuTimer(gl);
    this.containerEl = document.getElementById('perf-pane');
    this.canvasEl = document.getElementById('perf-graph-canvas') as HTMLCanvasElement | null;
    this.modeBtn = document.getElementById('perf-graph-mode') as HTMLButtonElement | null;
    this.chipFps = document.getElementById('perf-graph-fps');
    this.chipCpu = document.getElementById('perf-graph-cpu');
    this.btnClose = document.getElementById('perf-graph-close') as HTMLButtonElement | null;
    this.btnProfile = document.getElementById('perf-profile-btn') as HTMLButtonElement | null;
    this.profileEl = document.getElementById('perf-profile');
    this.footerEl = document.getElementById('perf-graph-footer');
    this.menuBtn = document.getElementById('menu-graph');
    this.monitorFpsEl = document.getElementById('monitor-fps');
    this.monitorMsEl = document.getElementById('monitor-ms');

    this.valCpu = document.getElementById('perf-val-cpu');
    this.valAvg = document.getElementById('perf-val-avg');
    this.valPeak = document.getElementById('perf-val-peak');
    this.valSlow = document.getElementById('perf-val-slow');
    this.valGpu = document.getElementById('perf-val-gpu');
    this.valWait = document.getElementById('perf-val-wait');

    if (this.canvasEl) {
      this.ctx = this.canvasEl.getContext('2d');
    }

    // Restore mode
    try {
      const savedMode = localStorage.getItem(PerfGraph.STORAGE_MODE_KEY);
      if (savedMode === 'fps' || savedMode === 'frametime') {
        this.mode = savedMode;
      }
    } catch {}

    // Restore enabled state
    try {
      const saved = localStorage.getItem(PerfGraph.STORAGE_KEY);
      if (saved === 'true') {
        this.setEnabled(true);
      } else {
        this.setEnabled(false);
      }
    } catch {
      this.setEnabled(false);
    }

    this.bindEvents();
    onTheme(() => {
      this.C = readPalette();
      if (this.enabled) this.redrawLast();
    });

    this.updateModeButton();
    // `pve live` (packages/cli/src/live.ts) runs the same profile from the command line
    (window as unknown as { __pvePerf?: { profile(ms: number): Promise<ProfileReport | null> } }).__pvePerf = { profile: (ms) => this.profile(ms) };
  }

  private bindEvents() {
    // Monitor FPS/MS in groupbox title
    this.monitorFpsEl?.addEventListener('click', () => this.toggle());
    this.monitorMsEl?.addEventListener('click', () => this.toggle());

    // Close button
    this.btnClose?.addEventListener('click', (e) => {
      e.stopPropagation();
      this.setEnabled(false);
    });

    // Mode toggle button
    this.modeBtn?.addEventListener('click', (e) => {
      e.stopPropagation();
      this.toggleMode();
    });

    this.btnProfile?.addEventListener('click', (e) => {
      e.stopPropagation();
      void this.profile(PerfGraph.PROFILE_MS);
    });
    if (this.btnProfile && !profilerAvailable()) {
      this.btnProfile.disabled = true;
      this.btnProfile.title = 'No JS Self-Profiling API: open the studio from the dev server (it sends Document-Policy: js-profiling)';
    }
  }

  toggle(): boolean {
    this.setEnabled(!this.enabled);
    return this.enabled;
  }

  setEnabled(val: boolean) {
    this.enabled = val;
    this.containerEl?.classList.toggle('sw-hidden', !this.enabled);
    this.menuBtn?.classList.toggle('active', this.enabled);
    this.menuBtn?.setAttribute('aria-pressed', String(this.enabled));

    try {
      localStorage.setItem(PerfGraph.STORAGE_KEY, String(this.enabled));
    } catch {}

    if (this.enabled) {
      this.draw(0, 16.67);
    }
  }

  get isEnabled(): boolean {
    return this.enabled;
  }

  toggleMode() {
    this.mode = this.mode === 'frametime' ? 'fps' : 'frametime';
    try {
      localStorage.setItem(PerfGraph.STORAGE_MODE_KEY, this.mode);
    } catch {}
    this.updateModeButton();
    if (this.enabled) this.redrawLast();
  }

  private redrawLast() {
    const lastIdx = (this.head - 1 + PerfGraph.BUFFER_SIZE) % PerfGraph.BUFFER_SIZE;
    this.draw(this.renderTimes[lastIdx] ?? 0, this.frameTimes[lastIdx] ?? 16.67);
  }

  private updateModeButton() {
    if (this.modeBtn) {
      this.modeBtn.textContent = this.mode === 'frametime' ? 'ms' : 'fps';
      this.modeBtn.title = `Mode: ${this.mode === 'frametime' ? 'Frametime (ms)' : 'FPS'} · Click to switch`;
    }
  }

  /** Start the GPU query of a frame: call it right before the engine renders. */
  beginFrame() {
    this.gpu.begin();
  }

  /**
   * Record one frame metrics and redraw graph if visible. `rendered`: the engine rendered this frame (after
   * `beginFrame`). `t`: the playhead (s).
   * Minimal overhead: typed array push is ~0.0005 ms.
   */
  record(renderMs: number, intervalMs: number, currentFps: number | undefined, rendered: boolean, t: number) {
    const seq = this.seq++;
    this.t = t;
    if (rendered) this.gpu.end(seq);
    this.renderTimes[this.head] = renderMs;
    this.frameTimes[this.head] = intervalMs;
    this.gpuTimes[this.head] = NaN;
    this.rendered[this.head] = rendered ? 1 : 0;
    if (this.run && rendered) {
      this.run.render.push(renderMs);
      this.run.gaps.push(intervalMs);
    }
    this.head = (this.head + 1) % PerfGraph.BUFFER_SIZE;
    if (this.count < PerfGraph.BUFFER_SIZE) this.count++;
    // a result belongs to the frame `seq - key` frames back, while that slot still holds it
    this.gpu.poll((key, ms) => {
      const back = this.seq - key;
      if (back <= this.count) this.gpuTimes[(this.head - back + PerfGraph.BUFFER_SIZE) % PerfGraph.BUFFER_SIZE] = ms;
      if (this.run && key >= this.run.seq0) this.run.gpu.push(ms);
    });

    if (this.enabled) {
      this.draw(renderMs, intervalMs, currentFps);
    }
  }

  /** The stats of the rendered frames among the last `n` frames (at most the buffer). */
  private stats(n: number): FrameStats {
    n = Math.min(n, this.count);
    const r: number[] = [], g: number[] = [], iv: number[] = [];
    for (let i = 0; i < n; i++) {
      const idx = (this.head - 1 - i + PerfGraph.BUFFER_SIZE) % PerfGraph.BUFFER_SIZE;
      if (!this.rendered[idx]) continue;
      r.push(this.renderTimes[idx]!);
      iv.push(this.frameTimes[idx]!);
      if (!Number.isNaN(this.gpuTimes[idx]!)) g.push(this.gpuTimes[idx]!);
    }
    return frameStats(r, iv, g);
  }

  /** Sample the page's JS for `ms` while it plays, then show the report, save it and return it (null: a run is busy
   *  or the profiler is missing). */
  async profile(ms: number): Promise<ProfileReport | null> {
    if (this.run) return null;
    try {
      this.run = { seq0: this.seq, t0: this.t, stop: startProfile().stop, render: [], gaps: [], gpu: [] };
    } catch (e) {
      this.showProfileError(String((e as Error).message ?? e));
      return null;
    }
    const label = this.btnProfile?.textContent ?? '';
    if (this.btnProfile) {
      this.btnProfile.textContent = '● REC';
      this.btnProfile.disabled = true;
    }
    const { promise, resolve } = Promise.withResolvers<void>();
    setTimeout(resolve, ms);
    await promise;
    const run = this.run!;
    this.run = null;
    if (this.btnProfile) {
      this.btnProfile.textContent = label;
      this.btnProfile.disabled = false;
    }
    const p = await run.stop();
    const frames = frameStats(run.render, run.gaps, run.gpu);
    const busyPct = (100 * p.busyMs) / p.runMs;
    const report: ProfileReport = {
      at: new Date().toISOString(), project: this.projectId, from: +run.t0.toFixed(2), to: +this.t.toFixed(2),
      runMs: Math.round(p.runMs), busyPct: +busyPct.toFixed(1), frames, files: p.files, functions: p.functions, totals: p.totals,
      verdict: verdictOf(frames, busyPct), env: envOf(this.gl),
    };
    this.showProfile(report);
    try {
      const res = await fetch(`/api/project/${encodeURIComponent(this.projectId)}/perf`, { method: 'POST', body: JSON.stringify(report) });
      const saved = (await res.json()) as { file?: string; error?: string };
      this.setProfileNote(saved.file ? `saved ${saved.file}` : `not saved: ${saved.error ?? res.status}`);
    } catch (e) {
      this.setProfileNote(`not saved: ${String((e as Error).message ?? e)}`);
    }
    return report;
  }

  private showProfileError(text: string) {
    if (!this.profileEl) return;
    this.profileEl.replaceChildren(Object.assign(document.createElement('p'), { textContent: text }));
  }

  private setProfileNote(text: string) {
    const el = this.profileEl?.querySelector('.nle-perf-profile-note');
    if (el) el.textContent = text;
  }

  private showProfile(r: ProfileReport) {
    const el = this.profileEl;
    if (!el) return;
    const f = r.frames;
    const head = document.createElement('p');
    head.textContent = `${r.from.toFixed(1)}–${r.to.toFixed(1)} s · ${f.fps.toFixed(1)} fps · frame ${f.intervalMs.toFixed(1)} ms (p90 ${f.intervalP90.toFixed(1)}) · `
      + `JS ${f.renderMs.toFixed(1)} ms (p90 ${f.renderP90.toFixed(1)}) · WebGL GPU ${f.gpuMs === null ? 'n/a' : `${f.gpuMs.toFixed(1)} ms`} · JS ran ${r.busyPct.toFixed(0)}% of the run`;
    const verdict = Object.assign(document.createElement('p'), { className: 'nle-perf-profile-verdict', textContent: r.verdict });
    const table = (title: string, rows: ProfileRow[], n: number) => {
      const t = document.createElement('table');
      t.className = 'nle-perf-profile-table';
      const cap = t.createCaption();
      cap.textContent = title;
      for (const [name, ms, pct] of rows.slice(0, n)) {
        const tr = t.insertRow();
        tr.insertCell().textContent = `${pct.toFixed(1)}%`;
        tr.insertCell().textContent = name;
        tr.title = `${ms.toFixed(0)} ms over the run`;
      }
      return t;
    };
    const note = Object.assign(document.createElement('p'), { className: 'nle-perf-profile-note', textContent: 'saving…' });
    const copy = Object.assign(document.createElement('button'), { className: 'win-button ds-btn-xs', textContent: 'Copy', title: 'Copy the report as text' });
    copy.addEventListener('click', (e) => {
      e.stopPropagation();
      navigator.clipboard.writeText(reportText(r)).then(
        () => { copy.textContent = 'Copied'; },
        (err: unknown) => { copy.textContent = `Copy failed: ${String((err as Error).message ?? err)}`; },
      );
    });
    el.replaceChildren(copy, head, verdict, table('Self time by file', r.files, 8), table('Self time', r.functions, 12), table('Total time', r.totals, 12), note);
  }

  private draw(renderMs: number, intervalMs: number, currentFps?: number) {
    const cv = this.canvasEl;
    const ctx = this.ctx;
    if (!cv || !ctx) return;

    const rect = cv.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    const w = Math.round(rect.width * dpr);
    const h = Math.round(rect.height * dpr);
    if (w <= 0 || h <= 0) return;

    if (cv.width !== w || cv.height !== h) {
      cv.width = w;
      cv.height = h;
    }

    // Clear background
    const C = this.C;
    ctx.fillStyle = C.bg;
    ctx.fillRect(0, 0, w, h);

    const now = performance.now();
    const font = `${Math.round(8 * dpr)}px Cascadia Mono, Consolas, monospace`;

    if (this.mode === 'frametime') {
      // Find peak render time in buffer for scale
      let peakMs = 0;
      let sumMs = 0;
      let missed33 = 0;

      for (let i = 0; i < this.count; i++) {
        const idx = (this.head - 1 - i + PerfGraph.BUFFER_SIZE) % PerfGraph.BUFFER_SIZE;
        const v = this.renderTimes[idx]!;
        if (v > peakMs) peakMs = v;
        sumMs += v;
        if (v > 33.33) missed33++;
      }

      const avgMs = this.count > 0 ? sumMs / this.count : 0;
      const maxScale = Math.max(40, Math.ceil((peakMs * 1.15) / 10) * 10);

      // Reference line: 16.7 ms (60 FPS target)
      const y60 = h - (16.67 / maxScale) * h;
      ctx.strokeStyle = C.ref60;
      ctx.lineWidth = 1 * dpr;
      ctx.setLineDash([2 * dpr, 2 * dpr]);
      ctx.beginPath();
      ctx.moveTo(0, y60);
      ctx.lineTo(w, y60);
      ctx.stroke();

      ctx.fillStyle = C.ref60Text;
      ctx.font = font;
      ctx.fillText('16.7ms (60fps)', 4 * dpr, y60 - 2 * dpr);

      // Reference line: 33.3 ms (30 FPS budget)
      const y30 = h - (33.33 / maxScale) * h;
      ctx.strokeStyle = C.ref30;
      ctx.beginPath();
      ctx.moveTo(0, y30);
      ctx.lineTo(w, y30);
      ctx.stroke();

      ctx.fillStyle = C.ref30Text;
      ctx.fillText('33.3ms (30fps)', 4 * dpr, y30 - 2 * dpr);
      ctx.setLineDash([]);

      // Top scale indicator
      ctx.fillStyle = C.scaleText;
      ctx.fillText(`${maxScale.toFixed(0)}ms`, w - 24 * dpr, 9 * dpr);

      // Draw bars
      const barW = w / PerfGraph.BUFFER_SIZE;
      const startIdx = (this.head - this.count + PerfGraph.BUFFER_SIZE) % PerfGraph.BUFFER_SIZE;

      for (let i = 0; i < this.count; i++) {
        const idx = (startIdx + i) % PerfGraph.BUFFER_SIZE;
        const rMs = this.renderTimes[idx]!;
        const iMs = this.frameTimes[idx]!;
        const x = i * barW;
        const barH = Math.min(h, (rMs / maxScale) * h);
        const y = h - barH;

        ctx.fillStyle = rMs <= 16.67 ? C.ok : rMs <= 33.33 ? C.warn : C.err;

        ctx.fillRect(x, y, Math.max(1, Math.ceil(barW)), barH);

        // GPU time of the frame's WebGL work: a tick at its height
        const gMs = this.gpuTimes[idx]!;
        if (!Number.isNaN(gMs)) {
          ctx.fillStyle = C.gpu;
          ctx.fillRect(x, h - Math.min(h, (gMs / maxScale) * h) - dpr, Math.max(1, Math.ceil(barW)), 2 * dpr);
        }

        // Frame interval stalk if significantly delayed
        if (iMs > rMs + 4) {
          const iH = Math.min(h, (iMs / maxScale) * h);
          ctx.fillStyle = C.stalk;
          ctx.fillRect(x, h - iH, Math.max(1, Math.ceil(barW)), 1 * dpr);
        }
      }

      // Throttled DOM text update
      if (now - this.lastDomUpdateT > 100) {
        this.lastDomUpdateT = now;
        const fpsVal = currentFps ?? (intervalMs > 0 ? 1000 / intervalMs : 60);
        const fpsTone = fpsVal >= 55 ? 'ok' : fpsVal >= 30 ? 'warn' : 'err';
        const cpuTone = renderMs <= 16.67 ? 'ok' : renderMs <= 33.33 ? 'warn' : 'err';
        if (this.chipFps) {
          this.chipFps.textContent = `${fpsVal.toFixed(1)} FPS`;
          this.chipFps.className = CHIP[fpsTone];
        }
        if (this.chipCpu) {
          this.chipCpu.textContent = `${renderMs.toFixed(1)} ms`;
          this.chipCpu.className = CHIP[cpuTone];
        }

        // Stats grid rows
        if (this.valCpu) {
          this.valCpu.textContent = `${renderMs.toFixed(1)} ms`;
          this.valCpu.style.color = TEXT[cpuTone];
        }
        if (this.valAvg) this.valAvg.textContent = `${avgMs.toFixed(1)} ms`;
        if (this.valPeak) {
          this.valPeak.textContent = `${peakMs.toFixed(1)} ms`;
          this.valPeak.style.color = peakMs <= 33.33 ? TEXT.plain : TEXT.err;
        }
        if (this.valSlow) {
          this.valSlow.textContent = String(missed33);
          this.valSlow.style.color = missed33 > 0 ? TEXT.err : TEXT.plain;
        }
        const st = this.stats(60);
        if (this.valGpu) this.valGpu.textContent = st.gpuMs === null ? 'n/a' : `${st.gpuMs.toFixed(1)} ms`;
        if (this.valWait) {
          const wait = Math.max(0, st.intervalMs - st.renderMs);
          this.valWait.textContent = `${wait.toFixed(1)} ms`;
          this.valWait.style.color = wait > 16.67 ? TEXT.err : TEXT.plain;
        }

        if (this.footerEl) {
          const tag = missed33 === 0 ? '● REAL-TIME' : '▲ SPOTS DETECTED';
          const tone = missed33 === 0 ? 'ok' : 'warn';
          this.footerEl.innerHTML = `<span>180 frames · ~3.0s</span><span class="nle-perf-status" id="perf-status-tag" data-tone="${tone}">${tag}</span>`;
        }
      }
    } else {
      // FPS Mode
      const maxFps = 90;
      const y60 = h - (60 / maxFps) * h;
      const y30 = h - (30 / maxFps) * h;

      // 60 FPS reference line
      ctx.strokeStyle = C.refOk;
      ctx.lineWidth = 1 * dpr;
      ctx.setLineDash([2 * dpr, 2 * dpr]);
      ctx.beginPath();
      ctx.moveTo(0, y60);
      ctx.lineTo(w, y60);
      ctx.stroke();

      ctx.fillStyle = C.refOkText;
      ctx.font = font;
      ctx.fillText('60 FPS', 4 * dpr, y60 - 2 * dpr);

      // 30 FPS reference line
      ctx.strokeStyle = C.ref30;
      ctx.beginPath();
      ctx.moveTo(0, y30);
      ctx.lineTo(w, y30);
      ctx.stroke();

      ctx.fillStyle = C.ref30Text;
      ctx.fillText('30 FPS', 4 * dpr, y30 - 2 * dpr);
      ctx.setLineDash([]);

      const barW = w / PerfGraph.BUFFER_SIZE;
      const startIdx = (this.head - this.count + PerfGraph.BUFFER_SIZE) % PerfGraph.BUFFER_SIZE;

      let sumFps = 0;
      let minFps = 999;

      for (let i = 0; i < this.count; i++) {
        const idx = (startIdx + i) % PerfGraph.BUFFER_SIZE;
        const iMs = this.frameTimes[idx]!;
        const fps = iMs > 0 ? Math.min(maxFps, 1000 / iMs) : 60;
        sumFps += fps;
        if (fps < minFps) minFps = fps;

        const x = i * barW;
        const barH = (fps / maxFps) * h;
        const y = h - barH;

        ctx.fillStyle = fps >= 55 ? C.ok : fps >= 30 ? C.warn : C.err;

        ctx.fillRect(x, y, Math.max(1, Math.ceil(barW)), barH);
      }

      const avgFps = this.count > 0 ? sumFps / this.count : 60;

      if (now - this.lastDomUpdateT > 100) {
        this.lastDomUpdateT = now;
        const fpsVal = currentFps ?? (intervalMs > 0 ? 1000 / intervalMs : 60);
        const fpsTone = fpsVal >= 55 ? 'ok' : fpsVal >= 30 ? 'warn' : 'err';
        const cpuTone = renderMs <= 16.67 ? 'ok' : renderMs <= 33.33 ? 'warn' : 'err';
        if (this.chipFps) {
          this.chipFps.textContent = `${fpsVal.toFixed(1)} FPS`;
          this.chipFps.className = CHIP[fpsTone];
        }
        if (this.chipCpu) {
          this.chipCpu.textContent = `${renderMs.toFixed(1)} ms`;
          this.chipCpu.className = CHIP[cpuTone];
        }

        if (this.valCpu) {
          this.valCpu.textContent = `${fpsVal.toFixed(1)} FPS`;
          this.valCpu.style.color = TEXT[fpsTone];
        }
        if (this.valAvg) this.valAvg.textContent = `${avgFps.toFixed(1)} FPS`;
        if (this.valPeak) this.valPeak.textContent = `${minFps.toFixed(1)} FPS`;
        if (this.valSlow) this.valSlow.textContent = `${(this.renderTimes[this.head] ?? 0).toFixed(1)} ms`;

        if (this.footerEl) {
          this.footerEl.innerHTML = `<span>Avg: <strong>${avgFps.toFixed(1)}</strong> FPS</span><span>Min: <strong>${minFps.toFixed(1)}</strong> FPS</span>`;
        }
      }
    }
  }
}

/** Means and p90 of the JS ms and the frame intervals, the mean GPU ms (none: null). */
function frameStats(render: number[], gaps: number[], gpu: number[]): FrameStats {
  const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
  const p90 = (xs: number[]) => (xs.length ? [...xs].sort((a, b) => a - b)[Math.floor(0.9 * (xs.length - 1))]! : 0);
  const intervalMs = mean(gaps);
  return {
    frames: gaps.length, renderMs: mean(render), renderP90: p90(render), gpuMs: gpu.length ? mean(gpu) : null,
    intervalMs, intervalP90: p90(gaps), fps: intervalMs > 0 ? 1000 / intervalMs : 0,
  };
}
