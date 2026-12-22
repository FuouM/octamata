// WinForms / DAW Render & Export Dialog for pve-next NLE
// Triggers WebCodecs direct GPU video encoding or headless backend render with live progress.
import { rationalRate } from '@pve/core';
import type { Engine, TimelineEntry } from '@pve/engine/engine';
import { apiJson, apiUrl, postJson } from './api';
import { needsRender, PIPELINE_SCALES, renderTargets, scaleFor, type RenderPipeline, type RenderTargets } from './render-options';
import { WebCodecsUpload } from './webcodecs-session';

export interface ClipProgressItem {
  id: string;
  f0: number;
  f1: number;
  total: number;
  rendered?: number;
  percent?: number;
  status: 'pending' | 'rendering' | 'done' | 'stale' | 'unknown';
  hasSegment?: boolean;
  isStale?: boolean;
  /** The segment has no evidence of what made it (no render record), or its scene cannot be read. */
  isUnknown?: boolean;
  /** Why the segment is stale or unknown. */
  reason?: string | null;
  sizeBytes?: number;
  segFile?: string | null;
}

export interface RenderProgressPayload {
  projectId?: string;
  status: 'starting' | 'rendering' | 'encoding' | 'complete' | 'error' | 'aborted';
  totalFrames?: number;
  renderedFrames?: number;
  fps?: number;
  elapsedS?: number;
  etaS?: number;
  activeClip?: string;
  clips?: ClipProgressItem[];
  allRendered?: boolean;
  finalMp4?: { path: string; size: number; mtime: number } | null;
  outputFile?: string;
  error?: string;
}

export interface RenderStateNotification {
  active: boolean;
  stage?: 'rendering' | 'encoding' | 'complete' | 'error' | 'aborted' | 'idle';
  percent?: number;
  fps?: number;
  etaS?: number;
  outputFile?: string;
  error?: string;
}

export interface RenderDialogOptions {
  projectId: string;
  getLoopRange: () => [number, number] | null;
  getCurrentClip: () => string;
  onProgressUpdate: (progressMap: Map<string, { percent: number; status: 'pending' | 'rendering' | 'done' }>) => void;
  onRenderStateChange?: (state: RenderStateNotification) => void;
  engine?: Engine;
  canvas?: HTMLCanvasElement;
  fps?: number;
  duration?: number;
  timelineEntries?: TimelineEntry[];
}

/** The status chip of a clip row. A segment is shown as rendered only when the server found it current (status done). */
function statusBadge(c: ClipProgressItem, hasOnDisk: boolean, pct: number): string {
  const why = (c.reason ?? '').replace(/"/g, '&quot;');
  if (c.status === 'rendering') return `<span class="daw-chip daw-chip--accent">⚡ ${pct}%</span>`;
  if (!hasOnDisk) return '<span class="daw-chip">○ Not Rendered</span>';
  if (c.status === 'stale' || c.isStale) return `<span class="daw-chip daw-chip--warn" title="${why || 'Changed since the segment was rendered'}">⚠ Modified</span>`;
  if (c.status === 'unknown' || c.isUnknown) return `<span class="daw-chip daw-chip--warn" title="${why || 'Not known to be current'}">? Unknown</span>`;
  return '<span class="daw-chip daw-chip--ok" title="Rendered from the current code and data">✓ Rendered</span>';
}

const STORAGE_KEY_PIPELINE = 'pve:render-pipeline';
const STORAGE_KEY_QUALITY = 'pve:render-quality';
const STORAGE_KEY_SCALE = 'pve:render-scale';

/** The dialog texts at the start of each kind of run (RenderDialog.beginRun). */
const RUN_START = {
  webcodecs: { chip: 'daw-chip--accent', status: '⚡ WEBCODECS STARTING...', badge: '● WEBCODECS 0%', pill: 'WebCodecs GPU: Starting...', stage: 'rendering', percent: 0 },
  backend: { chip: 'daw-chip--warn', status: 'STARTING...', badge: '● RENDERING 0%', pill: 'Backend render: Starting...', stage: 'rendering', percent: 0 },
  encode: { chip: 'daw-chip--warn', status: 'ENCODING FINAL MP4...', badge: '● ENCODING FINAL MP4', pill: 'Encoding Final MP4 with audio...', stage: 'encoding', percent: 100 },
} as const;

export class RenderDialog {
  private overlayEl: HTMLElement;
  private dialogEl: HTMLElement;
  private floatingPillEl: HTMLElement;
  private pillTextEl: HTMLElement;
  private headerBadgeEl: HTMLElement;
  private btnClose: HTMLButtonElement;
  private btnMinimize: HTMLButtonElement;
  private btnHide: HTMLButtonElement;
  private isOpen = false;
  private isRendering = false;
  private webCodecsActive = false;
  private cancelRequested = false;
  private pipelineSelect: HTMLSelectElement;
  private rangeSelect: HTMLSelectElement;
  private qualitySelect: HTMLSelectElement;
  private scaleSelect: HTMLSelectElement;
  private btnStart: HTMLButtonElement;
  private btnEncode: HTMLButtonElement;
  private btnCancel: HTMLButtonElement;
  private progressSection: HTMLElement;
  private overallBar: HTMLElement;
  private overallText: HTMLElement;
  private statusText: HTMLElement;
  private clipTableBody: HTMLElement;
  private resultSection: HTMLElement;
  private mp4Banner: HTMLElement;
  private mp4Text: HTMLElement;
  private selectAllCb: HTMLInputElement;
  private clipsData: ClipProgressItem[] = [];
  private selectedClipIds = new Set<string>();
  private initializedSelections = false;
  private pollTimer: number | null = null;
  private pillDismissTimer: number | null = null;
  /** The last output of a run, from the repository root (`projects/<id>/out/render/...`). */
  private lastOutputFile: string | null = null;
  /** The master MP4 at the selected scale, from the repository root. */
  private finalMp4Path: string | null = null;
  /** The scale that the person chose (saved). The select shows it when the pipeline renders it, else 1×. */
  private preferredScale = '1';

  constructor(private opts: RenderDialogOptions) {
    this.overlayEl = document.createElement('div');
    this.overlayEl.className = 'ds-modal-backdrop sw-hidden';
    this.overlayEl.id = 'render-modal-overlay';

    this.overlayEl.innerHTML = `
      <div class="ds-modal-window nle-render-window" id="render-dialog" role="dialog" aria-labelledby="render-title" tabindex="-1">
        <div class="ds-modal-header">
          <div class="ds-modal-title nle-render-title" id="render-title">
            <span class="nle-rec-dot">●</span>
            <span>RENDER & EXPORT — ${opts.projectId}</span>
            <span id="render-header-badge" class="daw-chip daw-chip--accent sw-hidden">● RENDERING</span>
          </div>
          <div class="nle-header-controls">
            <button class="win-button ds-btn-icon-sm" id="btn-render-minimize" title="Minimize dialog (render continues in background)" aria-label="Minimize">─</button>
            <button class="win-button ds-btn-icon-sm" id="btn-render-close" title="Close (Escape)" aria-label="Close">✕</button>
          </div>
        </div>

        <div class="ds-modal-body nle-render-body">
          <!-- Final MP4 Banner -->
          <div class="ds-banner ds-banner--ok nle-mp4-banner sw-hidden" id="render-mp4-banner">
            <span class="daw-chip daw-chip--ok">✓ FINAL MP4 READY</span>
            <span id="render-mp4-text" class="nle-mp4-text"></span>
            <div class="ds-banner-actions">
              <button class="win-button ds-btn-sm" id="btn-open-final-mp4" title="Open MP4 in new browser tab">Play ↗</button>
            </div>
          </div>

          <!-- Setup Options -->
          <div class="group-box" id="render-setup-box">
            <div class="group-box-title">EXPORT CONFIGURATION</div>
            <div class="nle-render-form">
              <div class="nle-form-row">
                <label for="render-pipeline-select">Export Engine:</label>
                <select id="render-pipeline-select" class="input-field ds-select">
                  <option value="webcodecs">⚡ WebCodecs Hardware (Direct GPU Encode · Fast MP4)</option>
                  <option value="ffmpeg">Master Pipeline (Lossless FFV1 Segments + FFmpeg)</option>
                </select>
              </div>

              <div class="nle-form-row">
                <label for="render-range-select">Timeline Scope:</label>
                <select id="render-range-select" class="input-field ds-select">
                  <option value="full">Full Video (All Scenes)</option>
                  <option value="stale">Only Modified / Stale Scenes</option>
                  <option value="selected">Selected Scenes (via checkboxes)</option>
                  <option value="clip">Active Scene</option>
                  <option value="loop">Loop Range (In / Out)</option>
                </select>
              </div>

              <div class="nle-form-row">
                <label for="render-quality-select">Quality / Samples:</label>
                <select id="render-quality-select" class="input-field ds-select">
                  <option value="12">Production Fast (12 fixed samples · 15+ FPS with motion blur)</option>
                  <option value="auto">Production Master (Auto adaptive 4–324 samples · Motion blur)</option>
                  <option value="1">Draft (1 sample/frame · 30+ FPS Real-time)</option>
                </select>
              </div>

              <div class="nle-form-row">
                <label for="render-scale-select">Resolution Scale:</label>
                <select id="render-scale-select" class="input-field ds-select">
                  <option value="2">2.0× 4K Ultra HD (3840 × 2160)</option>
                  <option value="1">1.0× Full HD (1920 × 1080)</option>
                  <option value="0.5">0.5× Half HD (960 × 540)</option>
                </select>
              </div>

              <div class="nle-form-actions">
                <button class="win-button daw-btn-err" id="btn-render-start">
                  <span class="nle-rec-dot">●</span> Render Video
                </button>
                <button class="win-button daw-btn-ok" id="btn-render-encode" disabled title="Encodes all rendered scene segments into the final MP4 with audio">
                  ★ Render Final MP4
                </button>
                <button class="win-button sw-hidden" id="btn-render-hide" title="Keep rendering in background and close dialog">
                  Run in Background
                </button>
                <button class="win-button daw-btn-err" id="btn-render-cancel" disabled>
                  ✕ Cancel
                </button>
              </div>
            </div>
          </div>

          <!-- Scenes Status Table (Always visible) -->
          <div class="group-box" id="render-scenes-box">
            <div class="group-box-title">PROJECT SCENES & SEGMENTS</div>
            <div class="nle-scenes-toolbar">
              <span id="render-scenes-summary" class="nle-scenes-summary">Loading status...</span>
              <div class="nle-scenes-actions">
                <button class="win-button ds-btn-xs" id="btn-render-select-stale" title="Select only modified / unrendered scenes">Select Modified</button>
                <button class="win-button ds-btn-xs" id="btn-render-refresh" title="Re-check disk for deleted/new render files">⟳ Refresh</button>
                <button class="win-button ds-btn-xs daw-btn-err daw-btn-ghost" id="btn-render-clear-all" title="Delete the rendered segments of this scale from disk (the MP4 files stay)">Clear Segments</button>
              </div>
            </div>
            <div class="nle-scene-table-container">
              <table class="nle-scene-table">
                <thead>
                  <tr>
                    <th style="width:32px;text-align:center"><input type="checkbox" id="render-select-all" checked title="Select All"></th>
                    <th style="width:120px">SCENE</th>
                    <th style="width:140px">FRAMES</th>
                    <th style="width:90px">ON DISK</th>
                    <th>PROGRESS</th>
                    <th style="width:95px">STATUS</th>
                    <th style="width:85px;text-align:right">ACTIONS</th>
                  </tr>
                </thead>
                <tbody id="render-clip-tbody">
                  <!-- Populated dynamically from disk check -->
                </tbody>
              </table>
            </div>
          </div>

          <!-- Progress Section -->
          <div class="group-box sw-hidden" id="render-progress-box">
            <div class="group-box-title">PROGRESS & METRICS</div>
            <div class="nle-progress-info">
              <span id="render-status-label" class="daw-chip daw-chip--ok">READY</span>
              <span id="render-progress-stats" class="nle-progress-stats">0 / 0 frames (0%)</span>
            </div>
            <div class="ds-progress-track">
              <div class="ds-progress-fill" id="render-overall-fill" style="width:0%"></div>
            </div>
          </div>

          <!-- Output Result Section -->
          <div class="nle-render-result sw-hidden" id="render-result-box">
            <div class="nle-render-result-row">
              <div class="daw-chip daw-chip--ok" id="render-result-chip">✓ RENDER COMPLETE</div>
              <div class="nle-btn-row">
                <button class="win-button ds-btn-sm" id="btn-copy-result-path" title="Copy output path to clipboard">Copy Path</button>
                <button class="win-button ds-btn-sm" id="btn-play-result" title="Open in browser">Play ↗</button>
              </div>
            </div>
            <div class="nle-render-result-path" id="render-result-path"></div>
          </div>
        </div>
      </div>
    `;

    document.body.appendChild(this.overlayEl);

    // Floating background render pill
    this.floatingPillEl = document.createElement('div');
    this.floatingPillEl.className = 'nle-render-floating-pill sw-hidden';
    this.floatingPillEl.id = 'render-floating-pill';
    this.floatingPillEl.innerHTML = `
      <span class="nle-pill-dot">⚡</span>
      <span class="nle-pill-text" id="render-pill-text">Exporting: 0%</span>
      <div class="nle-pill-actions">
        <button class="win-button ds-btn-xs" id="btn-pill-open" title="Open Render Dialog">View ↗</button>
        <button class="win-button ds-btn-xs daw-btn-err daw-btn-ghost" id="btn-pill-cancel" title="Cancel Export">✕</button>
      </div>
    `;
    document.body.appendChild(this.floatingPillEl);

    this.dialogEl = this.overlayEl.querySelector('#render-dialog')!;
    this.pipelineSelect = this.overlayEl.querySelector('#render-pipeline-select') as HTMLSelectElement;
    this.rangeSelect = this.overlayEl.querySelector('#render-range-select') as HTMLSelectElement;
    this.qualitySelect = this.overlayEl.querySelector('#render-quality-select') as HTMLSelectElement;
    this.scaleSelect = this.overlayEl.querySelector('#render-scale-select') as HTMLSelectElement;
    this.btnStart = this.overlayEl.querySelector('#btn-render-start') as HTMLButtonElement;
    this.btnEncode = this.overlayEl.querySelector('#btn-render-encode') as HTMLButtonElement;
    this.btnCancel = this.overlayEl.querySelector('#btn-render-cancel') as HTMLButtonElement;
    this.btnHide = this.overlayEl.querySelector('#btn-render-hide') as HTMLButtonElement;
    this.btnClose = this.overlayEl.querySelector('#btn-render-close') as HTMLButtonElement;
    this.btnMinimize = this.overlayEl.querySelector('#btn-render-minimize') as HTMLButtonElement;
    this.headerBadgeEl = this.overlayEl.querySelector('#render-header-badge')!;
    this.progressSection = this.overlayEl.querySelector('#render-progress-box')!;
    this.overallBar = this.overlayEl.querySelector('#render-overall-fill')!;
    this.overallText = this.overlayEl.querySelector('#render-progress-stats')!;
    this.statusText = this.overlayEl.querySelector('#render-status-label')!;
    this.clipTableBody = this.overlayEl.querySelector('#render-clip-tbody')!;
    this.resultSection = this.overlayEl.querySelector('#render-result-box')!;
    this.mp4Banner = this.overlayEl.querySelector('#render-mp4-banner')!;
    this.mp4Text = this.overlayEl.querySelector('#render-mp4-text')!;
    this.selectAllCb = this.overlayEl.querySelector('#render-select-all') as HTMLInputElement;
    this.pillTextEl = this.floatingPillEl.querySelector('#render-pill-text')!;

    this.initSavedSettings();
    this.bindEvents();
    this.attachHmr();
    this.startAutoRefresh();
  }

  isWebCodecsRendering(): boolean {
    return this.isRendering && this.webCodecsActive;
  }

  private initSavedSettings() {
    try {
      const savedPipeline = localStorage.getItem(STORAGE_KEY_PIPELINE);
      if (savedPipeline && (savedPipeline === 'webcodecs' || savedPipeline === 'ffmpeg')) {
        this.pipelineSelect.value = savedPipeline;
      } else {
        this.pipelineSelect.value = typeof VideoEncoder !== 'undefined' ? 'webcodecs' : 'ffmpeg';
      }

      const savedQuality = localStorage.getItem(STORAGE_KEY_QUALITY);
      if (savedQuality) this.qualitySelect.value = savedQuality;

      const savedScale = localStorage.getItem(STORAGE_KEY_SCALE);
      if (savedScale && ['0.5', '1', '2'].includes(savedScale)) {
        this.preferredScale = savedScale;
      } else {
        const urlScale = typeof location !== 'undefined' ? new URLSearchParams(location.search).get('scale') : null;
        this.preferredScale = urlScale === '2' ? '2' : '1';
      }
    } catch {}
    this.syncScaleOptions();

    this.pipelineSelect.addEventListener('change', () => {
      try { localStorage.setItem(STORAGE_KEY_PIPELINE, this.pipelineSelect.value); } catch {}
      this.syncScaleOptions();
      void this.fetchStatus();
    });
    this.qualitySelect.addEventListener('change', () => {
      try { localStorage.setItem(STORAGE_KEY_QUALITY, this.qualitySelect.value); } catch {}
    });
    this.scaleSelect.addEventListener('change', () => {
      this.preferredScale = this.scaleSelect.value;
      try { localStorage.setItem(STORAGE_KEY_SCALE, this.scaleSelect.value); } catch {}
      void this.fetchStatus();
    });
  }

  /** True when a run would use WebCodecs: the pipeline select says so and the page can encode. Else the run uses pve render. */
  private canWebCodecs(): boolean {
    return this.pipelineSelect.value === 'webcodecs' && typeof VideoEncoder !== 'undefined' && !!this.opts.engine && !!this.opts.canvas;
  }

  /** The pipeline that a run uses (the select, or the master pipeline when the page cannot encode). */
  private pipeline(): RenderPipeline {
    return this.canWebCodecs() ? 'webcodecs' : 'ffmpeg';
  }

  /** Disables the scales that the pipeline of a run does not render, and selects the preferred scale or 1×. */
  private syncScaleOptions() {
    const pipeline = this.pipeline();
    const allowed = PIPELINE_SCALES[pipeline];
    for (const opt of Array.from(this.scaleSelect.options)) {
      opt.disabled = !allowed.includes(opt.value);
      opt.title = opt.disabled ? 'The Master Pipeline renders whole scales only (1×, 2×)' : '';
    }
    this.scaleSelect.value = scaleFor(pipeline, this.preferredScale);
    this.scaleSelect.title = this.scaleSelect.value !== this.preferredScale ? `The ${pipeline === 'ffmpeg' ? 'Master Pipeline' : 'WebCodecs export'} does not render ${this.preferredScale}×: it uses 1×` : '';
  }

  private bindEvents() {
    // Closing never aborts the render: it hides dialog and continues in background
    this.btnClose.addEventListener('click', () => this.close());
    this.btnMinimize.addEventListener('click', () => this.close());
    this.btnHide.addEventListener('click', () => this.close());

    this.overlayEl.addEventListener('click', (e) => {
      if (e.target === this.overlayEl) this.close();
    });
    window.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && this.isOpen) {
        e.preventDefault();
        e.stopPropagation();
        this.close();
      }
    });

    this.btnStart.addEventListener('click', () => {
      void this.startRender();
    });

    this.btnEncode.addEventListener('click', () => {
      void this.startEncode();
    });

    this.btnCancel.addEventListener('click', () => {
      void this.cancelRender();
    });

    this.selectAllCb.addEventListener('change', () => {
      const isChecked = this.selectAllCb.checked;
      this.selectAllCb.indeterminate = false;
      if (isChecked) {
        for (const c of this.clipsData) this.selectedClipIds.add(c.id);
      } else {
        this.selectedClipIds.clear();
      }
      const cbs = this.clipTableBody.querySelectorAll<HTMLInputElement>('.nle-clip-cb');
      for (const cb of cbs) cb.checked = isChecked;
    });

    this.overlayEl.querySelector('#btn-render-select-stale')?.addEventListener('click', (e) => {
      e.stopPropagation();
      this.selectedClipIds.clear();
      for (const c of this.clipsData) {
        if (needsRender(c)) this.selectedClipIds.add(c.id);
      }
      const cbs = this.clipTableBody.querySelectorAll<HTMLInputElement>('.nle-clip-cb');
      for (const cb of cbs) {
        const cid = cb.getAttribute('data-clip');
        cb.checked = cid ? this.selectedClipIds.has(cid) : false;
      }
      this.syncSelectAllCheckbox();
    });

    this.overlayEl.querySelector('#btn-render-refresh')?.addEventListener('click', (e) => {
      e.stopPropagation();
      void this.fetchStatus();
    });

    this.overlayEl.querySelector('#btn-render-clear-all')?.addEventListener('click', async (e) => {
      e.stopPropagation();
      if (!confirm('Delete the rendered scene segments of this scale from disk? The MP4 files stay.')) return;
      try {
        const scale = parseFloat(this.scaleSelect.value) || 1;
        await apiJson(this.opts.projectId, 'render/delete', postJson({ all: true, scale }));
        void this.fetchStatus();
      } catch {}
    });

    this.overlayEl.querySelector('#btn-copy-result-path')?.addEventListener('click', (e) => {
      e.stopPropagation();
      const pathEl = this.overlayEl.querySelector('#render-result-path');
      const text = pathEl?.textContent || '';
      if (text) {
        navigator.clipboard.writeText(text).then(() => {
          const btn = this.overlayEl.querySelector('#btn-copy-result-path') as HTMLButtonElement;
          if (btn) {
            const old = btn.textContent;
            btn.textContent = '✓ Copied';
            setTimeout(() => { btn.textContent = old; }, 2000);
          }
        }).catch(() => {});
      }
    });

    this.overlayEl.querySelector('#btn-play-result')?.addEventListener('click', (e) => {
      e.stopPropagation();
      if (this.lastOutputFile) window.open(`/${this.lastOutputFile}`, '_blank');
    });

    this.overlayEl.querySelector('#btn-open-final-mp4')?.addEventListener('click', (e) => {
      e.stopPropagation();
      if (this.finalMp4Path) window.open(`/${this.finalMp4Path}`, '_blank');
    });

    // Floating pill controls
    this.floatingPillEl.addEventListener('click', (e) => {
      const target = e.target as HTMLElement;
      if (target.id === 'btn-pill-cancel') {
        e.stopPropagation();
        void this.cancelRender();
        return;
      }
      this.open();
    });
  }

  private startAutoRefresh() {
    window.addEventListener('focus', () => {
      if (this.isOpen && !this.isRendering) void this.fetchStatus();
    });
  }

  private startPolling() {
    this.stopPolling();
    this.pollTimer = window.setInterval(() => {
      if (this.isOpen || this.isRendering) void this.fetchStatus();
    }, 2000);
  }

  private stopPolling() {
    if (this.pollTimer !== null) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
  }

  private attachHmr() {
    if (import.meta.hot) {
      import.meta.hot.on('pve:render-progress', (data: RenderProgressPayload) => {
        if (data.projectId && data.projectId !== this.opts.projectId) return;
        this.updateProgress(data);
      });
    }
  }

  toggle() {
    if (this.isOpen) this.close();
    else this.open();
  }

  open() {
    this.isOpen = true;
    this.overlayEl.classList.remove('sw-hidden');
    this.hideFloatingPill();

    const loop = this.opts.getLoopRange();
    const loopOpt = this.rangeSelect.querySelector('option[value="loop"]') as HTMLOptionElement;
    if (loopOpt) {
      if (loop) {
        loopOpt.disabled = false;
        loopOpt.textContent = `Loop Range (${loop[0].toFixed(2)}s – ${loop[1].toFixed(2)}s)`;
      } else {
        loopOpt.disabled = true;
        loopOpt.textContent = 'Loop Range (No loop set)';
      }
    }

    const curClip = this.opts.getCurrentClip();
    const clipOpt = this.rangeSelect.querySelector('option[value="clip"]') as HTMLOptionElement;
    if (clipOpt) {
      clipOpt.textContent = curClip ? `Active Scene (${curClip})` : 'Active Scene (None)';
      clipOpt.disabled = !curClip;
    }

    this.syncScaleOptions();
    void this.fetchStatus();
    this.startPolling();
    this.updateControls();
    this.dialogEl.focus();
  }

  close() {
    this.isOpen = false;
    this.overlayEl.classList.add('sw-hidden');

    if (this.isRendering) {
      this.showFloatingPill();
    } else {
      this.stopPolling();
      this.hideFloatingPill();
    }
  }

  dispose() {
    this.stopPolling();
    this.overlayEl.remove();
    this.floatingPillEl.remove();
  }

  private showFloatingPill() {
    if (this.pillDismissTimer !== null) {
      clearTimeout(this.pillDismissTimer);
      this.pillDismissTimer = null;
    }
    this.floatingPillEl.classList.remove('sw-hidden');
  }

  private hideFloatingPill() {
    if (this.pillDismissTimer !== null) {
      clearTimeout(this.pillDismissTimer);
      this.pillDismissTimer = null;
    }
    this.floatingPillEl.classList.add('sw-hidden');
  }

  private updateControls() {
    if (this.isRendering) {
      this.btnStart.disabled = true;
      this.btnEncode.disabled = true;
      this.btnCancel.disabled = false;
      this.btnHide.classList.remove('sw-hidden');
      this.progressSection.classList.remove('sw-hidden');
      this.headerBadgeEl.classList.remove('sw-hidden');
      this.btnClose.title = 'Hide dialog (render continues in background)';
      this.btnMinimize.title = 'Hide dialog (render continues in background)';
    } else {
      this.btnStart.disabled = false;
      this.btnEncode.disabled = !this.clipsData.length || !this.clipsData.every((c) => c.status === 'done');
      this.btnCancel.disabled = true;
      this.btnHide.classList.add('sw-hidden');
      this.headerBadgeEl.classList.add('sw-hidden');
      this.btnClose.title = 'Close (Escape)';
      this.btnMinimize.title = 'Minimize dialog';
    }
  }

  async fetchStatus() {
    try {
      const scale = parseFloat(this.scaleSelect?.value) || 1;
      const data = await apiJson<{
        active: boolean;
        status: RenderProgressPayload | null;
        clips?: ClipProgressItem[];
        allRendered?: boolean;
        finalMp4?: { path: string; size: number; mtime: number } | null;
      }>(this.opts.projectId, `render/status?scale=${scale}`);

      if (data.clips && data.clips.length) {
        this.clipsData = data.clips;
        this.renderClipsTable(data.clips);
      }

      if (data.finalMp4) {
        this.mp4Banner.classList.remove('sw-hidden');
        const sizeMb = (data.finalMp4.size / (1024 * 1024)).toFixed(1);
        this.mp4Text.textContent = `${data.finalMp4.path} (${sizeMb} MB)`;
        this.finalMp4Path = data.finalMp4.path;
      } else {
        this.mp4Banner.classList.add('sw-hidden');
        this.finalMp4Path = null;
      }

      const allReady = !!data.allRendered;
      this.btnEncode.disabled = !allReady || this.isRendering;
      if (allReady && !this.isRendering) {
        this.btnEncode.title = 'All scenes rendered! Click to encode the final MP4 with audio.';
      }

      // If backend reports an active render, sync up
      if (data.active && data.status) {
        this.isRendering = true;
        this.updateControls();
        this.updateProgress(data.status);
      } else if (!data.active && this.isRendering && !this.webCodecsActive) {
        // Backend render completed
        this.isRendering = false;
        this.updateControls();
      }
    } catch {}
  }

  private syncSelectAllCheckbox() {
    const total = this.clipsData.length;
    const count = this.selectedClipIds.size;
    if (count === 0) {
      this.selectAllCb.checked = false;
      this.selectAllCb.indeterminate = false;
    } else if (count === total && total > 0) {
      this.selectAllCb.checked = true;
      this.selectAllCb.indeterminate = false;
    } else {
      this.selectAllCb.checked = false;
      this.selectAllCb.indeterminate = true;
    }
  }

  private bindTableActionButtons() {
    this.clipTableBody.querySelectorAll<HTMLButtonElement>('[data-render-clip]').forEach((btn) => {
      btn.onclick = (e) => {
        e.stopPropagation();
        const cid = btn.getAttribute('data-render-clip');
        if (cid) void this.startRender([cid]);
      };
    });

    this.clipTableBody.querySelectorAll<HTMLButtonElement>('[data-delete-clip]').forEach((btn) => {
      btn.onclick = async (e) => {
        e.stopPropagation();
        const cid = btn.getAttribute('data-delete-clip');
        if (!cid) return;
        try {
          const scale = parseFloat(this.scaleSelect.value) || 1;
          await apiJson(this.opts.projectId, 'render/delete', postJson({ clipId: cid, scale }));
          void this.fetchStatus();
        } catch {}
      };
    });
  }

  private renderClipsTable(clips: ClipProgressItem[]) {
    if (!this.initializedSelections) {
      for (const c of clips) {
        if (needsRender(c)) this.selectedClipIds.add(c.id);
      }
      this.initializedSelections = true;
      this.syncSelectAllCheckbox();
    }

    let renderedCount = 0;
    let staleCount = 0;

    // If rows already exist in DOM, update cells in-place so checkbox selections are NEVER reset by polling
    if (this.clipTableBody.children.length === clips.length) {
      for (const c of clips) {
        const hasOnDisk = !!c.hasSegment && (c.sizeBytes ?? 0) > 0;
        if (hasOnDisk && c.status === 'done') renderedCount++;
        if (c.isStale || c.isUnknown) staleCount++;

        const isDone = c.status === 'done';
        const pct = c.percent ?? (isDone ? 100 : 0);

        const row = this.clipTableBody.querySelector(`#row-clip-${c.id}`);
        if (row) {
          const diskEl = row.querySelector('.nle-col-disk');
          if (diskEl) {
            diskEl.innerHTML = hasOnDisk
              ? `<span class="nle-disk-size" title="${c.segFile ?? 'Segment on disk'}">${((c.sizeBytes ?? 0) / (1024 * 1024)).toFixed(1)} MB</span>`
              : '<span class="nle-disk-none">—</span>';
          }
          const fill = row.querySelector<HTMLElement>(`#fill-clip-${c.id}`);
          if (fill) {
            fill.style.width = `${pct}%`;
            fill.classList.toggle('nle-fill-done', isDone);
          }
          const badge = row.querySelector(`#badge-clip-${c.id}`);
          if (badge) {
            badge.innerHTML = statusBadge(c, hasOnDisk, pct);
          }
          const actionsEl = row.querySelector('.nle-col-actions');
          if (actionsEl) {
            const deleteBtn = hasOnDisk
              ? `<button class="win-button ds-btn-xs daw-btn-err daw-btn-ghost" data-delete-clip="${c.id}" title="Delete ${c.id} segment from disk">✕</button>`
              : '';
            actionsEl.innerHTML = `
              <button class="win-button ds-btn-xs" data-render-clip="${c.id}" title="Render only ${c.id}">Render</button>
              ${deleteBtn}
            `;
          }
        }
      }
      this.bindTableActionButtons();
    } else {
      let html = '';
      for (const c of clips) {
        const hasOnDisk = !!c.hasSegment && (c.sizeBytes ?? 0) > 0;
        if (hasOnDisk && c.status === 'done') renderedCount++;
        if (c.isStale || c.isUnknown) staleCount++;

        const isDone = c.status === 'done';
        const pct = c.percent ?? (isDone ? 100 : 0);

        const badgeHtml = statusBadge(c, hasOnDisk, pct);

        const diskSizeText = hasOnDisk
          ? `<span class="nle-disk-size" title="${c.segFile ?? 'Segment on disk'}">${((c.sizeBytes ?? 0) / (1024 * 1024)).toFixed(1)} MB</span>`
          : '<span class="nle-disk-none">—</span>';

        const deleteBtn = hasOnDisk
          ? `<button class="win-button ds-btn-xs daw-btn-err daw-btn-ghost" data-delete-clip="${c.id}" title="Delete ${c.id} segment from disk">✕</button>`
          : '';

        html += `
          <tr class="nle-scene-row" id="row-clip-${c.id}">
            <td style="text-align:center"><input type="checkbox" class="nle-clip-cb" data-clip="${c.id}" ${this.selectedClipIds.has(c.id) ? 'checked' : ''}></td>
            <td class="nle-col-clip"><strong>${c.id}</strong></td>
            <td class="nle-col-frames">${c.f0}–${c.f1} (${c.total}f)</td>
            <td class="nle-col-disk">${diskSizeText}</td>
            <td class="nle-col-prog">
              <div class="ds-progress-track ds-progress-track--thin">
                <div class="ds-progress-fill ${isDone ? 'nle-fill-done' : ''}" id="fill-clip-${c.id}" style="width:${pct}%"></div>
              </div>
            </td>
            <td class="nle-col-status" id="badge-clip-${c.id}">${badgeHtml}</td>
            <td class="nle-col-actions" style="text-align:right">
              <button class="win-button ds-btn-xs" data-render-clip="${c.id}" title="Render only ${c.id}">Render</button>
              ${deleteBtn}
            </td>
          </tr>
        `;
      }

      this.clipTableBody.innerHTML = html;

      this.clipTableBody.querySelectorAll<HTMLInputElement>('.nle-clip-cb').forEach((cb) => {
        cb.addEventListener('change', () => {
          const cid = cb.getAttribute('data-clip');
          if (!cid) return;
          if (cb.checked) {
            this.selectedClipIds.add(cid);
          } else {
            this.selectedClipIds.delete(cid);
          }
          this.syncSelectAllCheckbox();
        });
      });

      this.bindTableActionButtons();
      this.syncSelectAllCheckbox();
    }

    const summaryEl = this.overlayEl.querySelector('#render-scenes-summary');
    if (summaryEl) {
      summaryEl.textContent = `${renderedCount} / ${clips.length} rendered${staleCount > 0 ? ` · ${staleCount} modified or unknown` : ''}`;
    }
  }

  /** What to render: the explicit clips, else those of the scope select (renderTargets). An empty choice is `none`, never the whole edit. */
  private resolveTargets(explicit?: string[]): RenderTargets {
    const scope = this.rangeSelect.value;
    return renderTargets({
      scope,
      explicit,
      selected: this.selectedClipIds,
      clips: this.clipsData,
      entries: this.opts.timelineEntries ?? [],
      duration: this.opts.duration ?? 0,
      loop: scope === 'loop' ? this.opts.getLoopRange() : null,
      currentClip: scope === 'clip' ? this.opts.getCurrentClip() : '',
    });
  }

  /** Shows why a run does not start: the choice holds nothing to render. */
  private showNothingToRender(reason: string) {
    this.progressSection.classList.remove('sw-hidden');
    this.resultSection.classList.add('sw-hidden');
    this.statusText.className = 'daw-chip daw-chip--warn';
    this.statusText.textContent = 'NOTHING TO RENDER';
    this.overallBar.style.width = '0%';
    this.overallText.textContent = reason;
  }

  /** Puts the dialog, the floating pill and the timeline in the start state of a run. */
  private beginRun(kind: keyof typeof RUN_START) {
    const s = RUN_START[kind];
    this.isRendering = true;
    this.webCodecsActive = kind === 'webcodecs';
    this.cancelRequested = false;
    this.updateControls();

    this.resultSection.classList.add('sw-hidden');
    this.statusText.className = `daw-chip ${s.chip}`;
    this.statusText.textContent = s.status;
    this.headerBadgeEl.textContent = s.badge;
    this.overallBar.style.width = `${s.percent}%`;
    this.pillTextEl.textContent = s.pill;
    if (!this.isOpen) this.showFloatingPill();
    this.opts.onRenderStateChange?.({ active: true, stage: s.stage, percent: s.percent });
  }

  /** Ends a run that failed: error chip and error state. Returns the message of `err`. */
  private failRun(err: unknown): string {
    const message = (err as Error).message;
    this.isRendering = false;
    this.webCodecsActive = false;
    this.updateControls();
    this.statusText.className = 'daw-chip daw-chip--err';
    this.statusText.textContent = 'ERROR';
    this.opts.onRenderStateChange?.({ active: false, stage: 'error', error: message });
    return message;
  }

  private async startRender(explicitClips?: string[]) {
    // (the engine and canvas can arrive after the dialog: the pipeline of the run decides the scales again)
    this.syncScaleOptions();
    if (this.canWebCodecs()) {
      await this.startWebCodecsRender(explicitClips);
    } else {
      await this.startBackendRender(explicitClips);
    }
  }

  private async startWebCodecsRender(explicitClips?: string[]) {
    const engine = this.opts.engine;
    const canvas = this.opts.canvas;
    if (!engine || !canvas) return;

    const targets = this.resolveTargets(explicitClips);
    if (targets.kind === 'none') {
      this.showNothingToRender(targets.reason ?? 'Nothing to render.');
      return;
    }
    this.beginRun('webcodecs');
    const fps = this.opts.fps ?? 30;
    // one preview file per span: a clip between two selected clips is never encoded
    const spans = targets.ranges.map(([a, b]) => [Math.round(a * fps), Math.round(b * fps)] as [number, number]).filter(([a, b]) => b > a);
    const totalFrames = Math.max(1, spans.reduce((n, [a, b]) => n + b - a, 0));
    const scale = parseFloat(this.scaleSelect.value) || 1;
    const targetW = Math.round(1920 * scale);
    const targetH = Math.round(1080 * scale);
    const quality = this.qualitySelect.value;
    const samples = quality === 'auto' ? { min: 4, max: 324, tol: 3, refine: 'tiles' as const } : (Number(quality) || 1);

    let upload: WebCodecsUpload | null = null;
    let encoder: VideoEncoder | null = null;
    try {
      const tStart = performance.now();
      let lastUiTime = tStart;
      let lastActiveClipId: string | null = null;
      let done = 0;
      const outputs: { outputFile: string; size: number }[] = [];
      const clipProgressMap = new Map<string, { percent: number; status: 'pending' | 'rendering' | 'done' }>();
      let offscreenCanvas: HTMLCanvasElement | null = null;
      let offscreenCtx: CanvasRenderingContext2D | null = null;
      if (canvas.width !== targetW || canvas.height !== targetH) {
        offscreenCanvas = document.createElement('canvas');
        offscreenCanvas.width = targetW;
        offscreenCanvas.height = targetH;
        offscreenCtx = offscreenCanvas.getContext('2d', { alpha: false });
      }

      for (const [f0, f1] of spans) {
        if (this.cancelRequested) break;
        const span = await WebCodecsUpload.start(this.opts.projectId, rationalRate(fps), f0, f1, scale);
        upload = span;
        const spanEncoder = new VideoEncoder({
          output: (chunk) => span.push(chunk),
          error: (err) => console.error('VideoEncoder error:', err),
        });
        encoder = spanEncoder;

        const codec = scale >= 2 ? 'avc1.640033' : 'avc1.640028';
        const bitrate = scale >= 2 ? 50_000_000 : Math.round(16_000_000 * (scale === 1 ? 1 : 0.6));

        spanEncoder.configure({
          codec,
          width: targetW,
          height: targetH,
          bitrate,
          framerate: fps,
          avc: { format: 'annexb' },
          hardwareAcceleration: 'prefer-hardware',
        });

        for (let n = f0; n < f1; n++) {
          if (this.cancelRequested) break;

          // GPU backpressure
          while (spanEncoder.encodeQueueSize >= 4) {
            const { promise: dqPromise, resolve: dqResolve } = Promise.withResolvers<void>();
            spanEncoder.addEventListener('dequeue', () => dqResolve(), { once: true });
            await dqPromise;
            if (this.cancelRequested) break;
          }
          if (this.cancelRequested) break;

          // Network chunk backpressure
          if (span.pendingBytes >= 1024 * 1024) await span.flush();
          if (this.cancelRequested) break;

          const t = n / fps;
          await engine.prepare(t, 1 / fps);
          engine.render(t, 1 / fps, true, samples, 0.5);
          let frameSource: CanvasImageSource = canvas;
          if (offscreenCanvas && offscreenCtx) {
            offscreenCtx.drawImage(canvas, 0, 0, targetW, targetH);
            frameSource = offscreenCanvas;
          }
          const vf = new VideoFrame(frameSource, { timestamp: Math.round(n * (1_000_000 / fps)) });
          spanEncoder.encode(vf, { keyFrame: (n - f0) % 30 === 0 });
          vf.close();
          done++;
          const now = performance.now();
          if (now - lastUiTime > 120 || n === f1 - 1) {
            lastUiTime = now;
            const pct = Math.min(100, Math.round((done / totalFrames) * 100));
            const elapsedS = (now - tStart) / 1000;
            const curFps = elapsedS > 0 ? (done / elapsedS).toFixed(1) : '0';
            const etaS = elapsedS > 0 ? Math.round((totalFrames - done) / (done / elapsedS)) : 0;

            this.overallBar.style.width = `${pct}%`;
            this.overallText.textContent = `${done} / ${totalFrames} frames (${pct}%) · ${curFps} FPS · ETA ${etaS}s`;
            this.statusText.textContent = `⚡ WEBCODECS (${curFps} FPS)`;
            this.headerBadgeEl.textContent = `● WEBCODECS ${pct}%`;
            this.pillTextEl.textContent = `WebCodecs GPU: ${pct}% · ${curFps} FPS · ETA ${etaS}s`;

            // Track active clip in scenes table & timeline
            const activeEntry = this.opts.timelineEntries?.find((e) => !e.over && t >= e.start && t < e.end);
            if (activeEntry) {
              if (lastActiveClipId && lastActiveClipId !== activeEntry.id) {
                const oldRow = this.clipTableBody.querySelector(`#row-clip-${lastActiveClipId}`);
                oldRow?.classList.remove('nle-scene-row--active');
                const oldBadge = this.clipTableBody.querySelector(`#badge-clip-${lastActiveClipId}`);
                if (oldBadge) oldBadge.innerHTML = '<span class="daw-chip daw-chip--ok">✓ Rendered</span>';
                clipProgressMap.set(lastActiveClipId, { percent: 100, status: 'done' });
              }
              lastActiveClipId = activeEntry.id;
              const clipDuration = Math.max(0.01, activeEntry.end - activeEntry.start);
              const clipElapsed = Math.max(0, t - activeEntry.start);
              const clipPct = Math.min(100, Math.round((clipElapsed / clipDuration) * 100));
              clipProgressMap.set(activeEntry.id, { percent: clipPct, status: 'rendering' });

              const row = this.clipTableBody.querySelector(`#row-clip-${activeEntry.id}`);
              row?.classList.add('nle-scene-row--active');
              const fill = this.clipTableBody.querySelector<HTMLElement>(`#fill-clip-${activeEntry.id}`);
              if (fill) fill.style.width = `${clipPct}%`;
              const badge = this.clipTableBody.querySelector(`#badge-clip-${activeEntry.id}`);
              if (badge) badge.innerHTML = `<span class="daw-chip daw-chip--accent">⚡ ${clipPct}%</span>`;
              this.opts.onProgressUpdate(clipProgressMap);
            }

            this.opts.onRenderStateChange?.({
              active: true,
              stage: 'rendering',
              percent: pct,
              fps: Number(curFps),
              etaS,
            });

            const { promise: yieldPromise, resolve: yieldResolve } = Promise.withResolvers<void>();
            setTimeout(yieldResolve, 0);
            await yieldPromise;
          }
        }
        if (this.cancelRequested) break;

        await spanEncoder.flush();
        spanEncoder.close();
        await span.flush();

        this.statusText.className = 'daw-chip daw-chip--warn';
        this.statusText.textContent = 'FINALIZING MP4...';
        this.headerBadgeEl.textContent = '● FINALIZING';
        this.pillTextEl.textContent = 'Finalizing MP4...';
        this.opts.onRenderStateChange?.({ active: true, stage: 'encoding', percent: Math.round((done / totalFrames) * 100) });

        outputs.push(await span.finish());
        upload = null;
        encoder = null;
      }

      if (this.cancelRequested) {
        if (encoder && encoder.state !== 'closed') encoder.close();
        await upload?.cancel();
        this.statusText.className = 'daw-chip daw-chip--warn';
        this.statusText.textContent = 'CANCELLED';
        this.pillTextEl.textContent = 'Export cancelled';
        this.isRendering = false;
        this.webCodecsActive = false;
        this.updateControls();
        this.opts.onRenderStateChange?.({ active: false, stage: 'aborted' });
        this.pillDismissTimer = window.setTimeout(() => this.hideFloatingPill(), 2500);
        return;
      }

      this.isRendering = false;
      this.webCodecsActive = false;
      this.updateControls();
      this.statusText.className = 'daw-chip daw-chip--ok';
      this.statusText.textContent = 'COMPLETE';
      this.overallBar.style.width = '100%';
      this.overallText.textContent = `Rendered & encoded in ${((performance.now() - tStart) / 1000).toFixed(1)}s`
        + (outputs.length > 1 ? ` · ${outputs.length} separate preview files (one per span)` : ' · preview file');

      this.resultSection.classList.remove('sw-hidden');
      const pathEl = this.resultSection.querySelector('#render-result-path')!;
      const bytes = outputs.reduce((n, o) => n + o.size, 0);
      const mb = (bytes / (1024 * 1024)).toFixed(1);
      pathEl.textContent = outputs.map((o) => `${o.outputFile} (${(o.size / (1024 * 1024)).toFixed(1)} MB)`).join('\n');
      this.lastOutputFile = outputs[0]?.outputFile ?? null;

      // Update floating pill for completed state
      this.floatingPillEl.className = 'nle-render-floating-pill nle-render-floating-pill--done';
      this.pillTextEl.textContent = `✓ Export ready (${mb} MB)`;
      if (!this.isOpen) this.showFloatingPill();
      this.pillDismissTimer = window.setTimeout(() => this.hideFloatingPill(), 8000);

      this.opts.onRenderStateChange?.({
        active: false,
        stage: 'complete',
        percent: 100,
        outputFile: this.lastOutputFile ?? undefined,
      });
      void this.fetchStatus();
    } catch (err) {
      if (encoder && encoder.state !== 'closed') encoder.close();
      void upload?.cancel();
      const message = this.failRun(err);
      this.overallText.textContent = message;
      this.floatingPillEl.className = 'nle-render-floating-pill nle-render-floating-pill--err';
      this.pillTextEl.textContent = `⚠ Export failed: ${message}`;
      this.pillDismissTimer = window.setTimeout(() => this.hideFloatingPill(), 5000);
    }
  }

  private async startBackendRender(explicitClips?: string[]) {
    if (!PIPELINE_SCALES.ffmpeg.includes(this.scaleSelect.value)) {
      this.showNothingToRender(`The Master Pipeline renders whole scales only (1×, 2×), not ${this.scaleSelect.value}×.`);
      return;
    }
    const targets = this.resolveTargets(explicitClips);
    if (targets.kind === 'none') {
      this.showNothingToRender(targets.reason ?? 'Nothing to render.');
      return;
    }
    this.beginRun('backend');
    const body: { from?: number; to?: number; clips?: string[]; samples: string; scale: number } = {
      samples: this.qualitySelect.value,
      scale: parseFloat(this.scaleSelect.value) || 1,
    };
    // clips: the segments of these clips only (each clip is its own segment). loop: one preview of the span.
    if (targets.kind === 'clips') body.clips = targets.clips;
    else if (targets.kind === 'loop') [body.from, body.to] = targets.ranges[0]!;
    try {
      const r = await apiJson<{ outputFile?: string }>(this.opts.projectId, 'render', postJson(body), 'Render failed to start');
      if (r.outputFile) this.lastOutputFile = r.outputFile;
    } catch (err) {
      alert(this.failRun(err));
    }
  }

  private async startEncode() {
    if (!PIPELINE_SCALES.ffmpeg.includes(this.scaleSelect.value)) {
      this.showNothingToRender(`The final MP4 is rendered at a whole scale only (1×, 2×), not ${this.scaleSelect.value}×.`);
      return;
    }
    this.beginRun('encode');
    this.overallText.textContent = 'Joining rendered segments and encoding final MP4 with audio...';
    try {
      const scale = parseFloat(this.scaleSelect.value) || 1;
      await apiJson(this.opts.projectId, 'render', postJson({ encodeOnly: true, scale }), 'Final encode failed to start');
    } catch (err) {
      alert(this.failRun(err));
    }
  }

  private async cancelRender() {
    this.cancelRequested = true;
    this.statusText.textContent = 'CANCELLING...';
    this.btnCancel.disabled = true;
    this.pillTextEl.textContent = 'Cancelling render...';

    try {
      await fetch(apiUrl(this.opts.projectId, 'render/cancel'), { method: 'POST' });
    } catch {}
  }

  private updateProgress(data: RenderProgressPayload) {
    if (data.status === 'aborted') {
      this.isRendering = false;
      this.webCodecsActive = false;
      this.updateControls();
      this.statusText.className = 'daw-chip daw-chip--warn';
      this.statusText.textContent = 'CANCELLED';
      this.pillTextEl.textContent = 'Render cancelled';
      this.opts.onRenderStateChange?.({ active: false, stage: 'aborted' });
      this.pillDismissTimer = window.setTimeout(() => this.hideFloatingPill(), 2500);
      return;
    }

    if (data.status === 'error') {
      this.isRendering = false;
      this.webCodecsActive = false;
      this.updateControls();
      this.statusText.className = 'daw-chip daw-chip--err';
      this.statusText.textContent = 'ERROR';
      if (data.error) this.overallText.textContent = data.error;
      this.floatingPillEl.className = 'nle-render-floating-pill nle-render-floating-pill--err';
      this.pillTextEl.textContent = `⚠ Render error: ${data.error || 'Failed'}`;
      this.opts.onRenderStateChange?.({ active: false, stage: 'error', error: data.error });
      this.pillDismissTimer = window.setTimeout(() => this.hideFloatingPill(), 5000);
      return;
    }

    if (data.status === 'encoding') {
      this.statusText.className = 'daw-chip daw-chip--warn';
      this.statusText.textContent = 'ENCODING FINAL MP4';
      this.headerBadgeEl.textContent = '● ENCODING FINAL MP4';
      this.overallBar.style.width = '100%';
      this.overallText.textContent = 'Joining segments and encoding audio with ffmpeg...';
      this.pillTextEl.textContent = 'Encoding Final MP4 with audio...';
      this.opts.onRenderStateChange?.({ active: true, stage: 'encoding', percent: 100 });
      return;
    }

    if (data.status === 'complete') {
      this.isRendering = false;
      this.webCodecsActive = false;
      this.updateControls();
      this.statusText.className = 'daw-chip daw-chip--ok';
      this.statusText.textContent = 'COMPLETE';
      this.overallBar.style.width = '100%';
      this.overallText.textContent = 'All frames rendered and encoded.';

      this.resultSection.classList.remove('sw-hidden');
      const pathEl = this.resultSection.querySelector('#render-result-path')!;
      if (data.outputFile) this.lastOutputFile = data.outputFile;
      pathEl.textContent = data.outputFile ?? this.lastOutputFile ?? '';

      this.floatingPillEl.className = 'nle-render-floating-pill nle-render-floating-pill--done';
      this.pillTextEl.textContent = '✓ Render Complete';
      if (!this.isOpen) this.showFloatingPill();
      this.pillDismissTimer = window.setTimeout(() => this.hideFloatingPill(), 8000);

      this.opts.onRenderStateChange?.({
        active: false,
        stage: 'complete',
        percent: 100,
        outputFile: data.outputFile,
      });

      void this.fetchStatus();
      return;
    }

    if (data.status === 'rendering') {
      this.isRendering = true;
      this.updateControls();

      this.statusText.className = 'daw-chip daw-chip--accent';
      this.statusText.textContent = `RENDERING (${data.activeClip ?? '...'})`;

      const total = data.totalFrames ?? 1;
      const done = data.renderedFrames ?? 0;
      const pct = Math.min(100, Math.round((done / total) * 100));
      this.overallBar.style.width = `${pct}%`;
      this.overallText.textContent = `${done} / ${total} frames (${pct}%) · ${data.fps ?? 0} FPS · ETA ${data.etaS ?? 0}s`;
      this.headerBadgeEl.textContent = `● RENDERING ${pct}%`;
      this.pillTextEl.textContent = `Rendering: ${pct}% · ${data.fps ?? 0} FPS · ETA ${data.etaS ?? 0}s`;

      const map = new Map<string, { percent: number; status: 'pending' | 'rendering' | 'done' }>();

      if (data.clips && data.clips.length) {
        for (const c of data.clips) {
          map.set(c.id, { percent: c.percent ?? 0, status: (c.status as 'pending' | 'rendering' | 'done') });
          const fill = this.clipTableBody.querySelector<HTMLElement>(`#fill-clip-${c.id}`);
          const badge = this.clipTableBody.querySelector<HTMLElement>(`#badge-clip-${c.id}`);
          const row = this.clipTableBody.querySelector<HTMLElement>(`#row-clip-${c.id}`);

          if (fill) {
            fill.style.width = `${c.percent}%`;
            if (c.status === 'done') fill.classList.add('nle-fill-done');
          }
          if (row) {
            if (c.status === 'rendering') row.classList.add('nle-scene-row--active');
            else row.classList.remove('nle-scene-row--active');
          }
          if (badge) {
            badge.innerHTML =
              c.status === 'done'
                ? '<span class="daw-chip daw-chip--ok">✓ Rendered</span>'
                : c.status === 'rendering'
                ? `<span class="daw-chip daw-chip--accent">⚡ ${c.percent}%</span>`
                : '<span class="daw-chip">○ Not Rendered</span>';
          }
        }
      }

      this.opts.onProgressUpdate(map);
      this.opts.onRenderStateChange?.({
        active: true,
        stage: 'rendering',
        percent: pct,
        fps: data.fps,
        etaS: data.etaS,
      });
    }
  }
}
