// High-Performance Zero-Latency Audio Engine for pve-next NLE Studio
// Uses Web Audio API (AudioBuffer in memory) with HTML5 Audio fallback.
// Eliminates demuxer seek stalls, buffer underruns, backward clock flicker, and clip jump hitches.


declare global {
  interface Window {
    webkitAudioContext?: typeof AudioContext;
  }
}
// Decoding and AudioContext.resume() can remain pending even if the element
// player works. The studio keeps its existing unbounded import of large mixes.
async function bounded<T>(task: Promise<T>, ms: number): Promise<T> {
  if (!ms) return task;
  let timer: number | undefined;
  try {
    return await Promise.race([task, new Promise<never>((_, reject) => {
      timer = window.setTimeout(() => reject(new Error('Web Audio timed out')), ms);
    })]);
  } finally {
    clearTimeout(timer);
  }
}

export class StudioAudioEngine {
  private ctx: AudioContext | null = null;
  private buffer: AudioBuffer | null = null;
  private source: AudioBufferSourceNode | null = null;
  private gainNode: GainNode | null = null;
  private master: GainNode | null = null;
  private volume = 1;

  // HTML5 Audio fallback for immediate playback while buffer decodes
  private fallbackAudio: HTMLAudioElement;

  private isPlaying = false;
  private currentT = 0;
  private startTime = 0;
  private startOffset = 0;
  private rate = 1.0;
  private loopRange: [number, number] | null = null;
  private isBufferReady = false;
  private playId = 0;
  private mediaStarted = false;
  private loading: AbortController | null = null;
  private disposed = false;
  /** Errors after native playback started. Initial play failures reject play(). */
  onPlaybackError?: (error: unknown) => void;

  /** Resolves when the mix is decoded to a buffer (or Web Audio failed and the HTML5 element plays on). */
  readonly ready: Promise<void>;
  /** A Web Audio failure is recoverable through the separate media element. */
  loadError: unknown = null;

  constructor(
    private url: string,
    public onTimeUpdate?: (t: number) => void,
    public onEndedCb?: () => void,
    /** Download progress of the mix, 0..1. */
    private onLoad?: (fraction: number) => void,
    nativeMedia = false,
    private webAudioTimeoutMs = 0,
  ) {
    // Assign the URL only when native playback is needed. Assigning two URLs
    // eagerly starts a competing media range request alongside the buffer fetch.
    const media = this.fallbackAudio = new Audio();
    media.addEventListener('ended', () => {
      if (!this.isPlaying || this.isBufferReady) return;
      this.pause();
      this.currentT = 0;
      this.onEndedCb?.();
    });
    media.addEventListener('error', () => {
      if (!this.mediaStarted || !this.isPlaying || this.isBufferReady || !media.error) return;
      this.pause();
      this.onPlaybackError?.(media.error);
    });
    media.addEventListener('pause', () => {
      // The OS can interrupt media playback without going through pause().
      if (this.mediaStarted && media.paused && !media.ended && !media.error && !this.isBufferReady && this.isPlaying) this.pause();
    });
    if (nativeMedia) this.prepareMedia();
    this.ready = nativeMedia ? Promise.resolve() : this.initWebAudio();
  }

  private prepareMedia() {
    const media = this.fallbackAudio;
    if (media.src && !media.error) return;
    media.preload = 'auto';
    media.src = this.url;
  }

  private useMedia(error: unknown) {
    this.loadError = error;
    this.isBufferReady = false;
    this.buffer = null;
    this.stopBufferSource();
    this.ctx?.close().catch(() => {});
    this.ctx = null;
    this.master = this.gainNode = null;
    if (!this.disposed) this.prepareMedia();
  }

  private async initWebAudio() {
    const controller = this.loading = new AbortController();
    try {
      const AudioCtx = window.AudioContext ?? window.webkitAudioContext;
      if (!AudioCtx) return this.prepareMedia();
      const ctx = this.ctx = new AudioCtx();
      this.master = ctx.createGain();
      this.master.gain.value = this.volume;
      this.master.connect(ctx.destination);
      this.gainNode = ctx.createGain();
      this.gainNode.connect(this.master);

      const decode = async () => {
        const res = await fetch(this.url, { signal: controller.signal });
        if (!res.ok) throw new Error(`HTTP ${res.status} for ${new URL(this.url, location.href).href}`);
        return ctx.decodeAudioData(await this.download(res));
      };
      const decoded = await bounded(decode(), this.webAudioTimeoutMs);
      if (this.disposed) return;
      this.buffer = decoded;
      this.isBufferReady = true;
      if (this.isPlaying) {
        const cur = this.fallbackAudio.currentTime;
        this.fallbackAudio.pause();
        this.playAt(cur);
      }
    } catch (e) {
      controller.abort();
      if (!this.disposed) this.useMedia(e);
    } finally {
      this.loading = null;
    }
  }

  /** The body of `res`, read as a stream so that `onLoad` sees the progress (without a Content-Length it reports 1 at the end). */
  private async download(res: Response): Promise<ArrayBuffer> {
    const total = Number(res.headers.get('content-length')) || 0;
    if (!res.body || !total) {
      const buf = await res.arrayBuffer();
      this.onLoad?.(1);
      return buf;
    }
    const reader = res.body.getReader();
    const chunks: Uint8Array[] = [];
    let n = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      n += value.length;
      this.onLoad?.(Math.min(1, n / total));
    }
    const out = new Uint8Array(n);
    let at = 0;
    for (const c of chunks) {
      out.set(c, at);
      at += c.length;
    }
    return out.buffer;
  }

  get duration(): number {
    if (this.buffer) return this.buffer.duration;
    return this.fallbackAudio.duration || 0;
  }

  get playing(): boolean {
    return this.isPlaying;
  }

  get currentTime(): number {
    if (this.isBufferReady && this.ctx && this.isPlaying) {
      if (!this.source) return this.currentT; // resume() is still pending
      const elapsed = this.ctx.currentTime - this.startTime;
      let t = this.startOffset + elapsed * this.rate;
      // Loop wrap-around
      if (this.loopRange && t >= this.loopRange[1]) {
        if (this.source.loop) {
          const [start, end] = this.loopRange;
          return start + (t - start) % (end - start);
        }
        this.seek(this.loopRange[0]);
        return this.loopRange[0];
      }

      // Stop and jump to 0 at end of song when not looping
      const dur = this.duration;
      if (!this.loopRange && dur > 0 && t >= dur) {
        this.isPlaying = false;
        this.currentT = 0;
        this.stopBufferSource();
        this.onEndedCb?.();
        return 0;
      }
      return t;
    }

    // currentTime already exposes the requested seek destination. Waiting
    // for seeked can pin the picture if the seek was issued before metadata.
    return this.fallbackAudio.paused ? this.currentT : this.fallbackAudio.currentTime;
  }

  get playbackRate(): number {
    return this.rate;
  }

  setPlaybackRate(speed: number) {
    if (speed <= 0) return;
    if (this.isPlaying) {
      this.currentT = this.currentTime;
      this.startOffset = this.currentT;
      if (this.ctx) this.startTime = this.ctx.currentTime;
      if (this.source && this.ctx) {
        this.source.playbackRate.setValueAtTime(speed, this.ctx.currentTime);
      }
    }
    this.rate = speed;

    // HTML5 fallback: disable pitch correction (varispeed / tape style)
    this.fallbackAudio.playbackRate = speed;
    this.fallbackAudio.preservesPitch = false;
    const fb = this.fallbackAudio as unknown as Record<string, unknown>;
    fb.webkitPreservesPitch = false;
    fb.mozPreservesPitch = false;
  }

  setLoop(range: [number, number] | null) {
    // A whole-song loop belongs to the audio clock, even if rendering stalls.
    // Studio clip loops still seek at their selected boundaries.
    if (this.source && this.ctx && this.isPlaying) {
      this.startOffset = this.currentTime;
      this.startTime = this.ctx.currentTime;
    }
    this.loopRange = range;
    this.fallbackAudio.loop = !!range && range[0] === 0 && range[1] >= this.duration - .05;
    if (this.source) this.configureLoop(this.source);
  }

  private configureLoop(source: AudioBufferSourceNode) {
    const range = this.loopRange;
    source.loop = !!range && range[0] === 0 && range[1] > 0 && range[1] >= this.duration - .05;
    if (source.loop && range) source.loopEnd = range[1];
  }

  /** Master volume 0..1 (a muted player is volume 0). */
  setVolume(v: number) {
    this.volume = Math.max(0, Math.min(1, v));
    if (this.master) this.master.gain.value = this.volume;
    this.fallbackAudio.muted = this.volume === 0;
    this.fallbackAudio.volume = this.volume;
  }
  async play() {
    if (this.isPlaying || this.disposed) return;
    const token = ++this.playId;
    const dur = this.duration;
    if (dur > 0 && this.currentT >= dur - 0.05) this.currentT = 0;
    this.isPlaying = true;
    if (this.isBufferReady && this.ctx) {
      try {
        if (this.ctx.state !== 'running') {
          await bounded(this.ctx.resume(), this.webAudioTimeoutMs ? 2000 : 0);
          if (token !== this.playId) return;
        }
        this.playAt(this.currentT);
        return;
      } catch (err) {
        if (token !== this.playId) return;
        this.useMedia(err);
      }
    }
    try {
      // Keep native play() in the original tap handler on mobile.
      this.prepareMedia();
      if (this.fallbackAudio.currentTime !== this.currentT) this.fallbackAudio.currentTime = this.currentT;
      await this.fallbackAudio.play();
      if (token === this.playId) this.mediaStarted = true;
    } catch (err) {
      if (token !== this.playId || this.isBufferReady) return;
      this.isPlaying = false;
      throw err;
    }
  }

  pause() {
    if (!this.isPlaying) return;
    this.playId++;
    this.mediaStarted = false;
    if (this.source && this.ctx) {
      const elapsed = this.ctx.currentTime - this.startTime;
      const t = this.startOffset + elapsed * this.rate;
      this.currentT = this.source.loop && this.loopRange ? t % this.loopRange[1] : Math.min(this.duration || Infinity, t);
      this.stopBufferSource();
    } else if (!this.isBufferReady) {
      this.currentT = this.fallbackAudio.currentTime;
      this.fallbackAudio.pause();
    }
    this.isPlaying = false;
  }

  toggle() {
    if (this.isPlaying) this.pause();
    else void this.play().catch(error => console.error('Audio playback failed', error));
  }

  seek(targetT: number) {
    const dur = this.duration || Infinity;
    this.currentT = Math.max(0, Math.min(dur - 0.001, targetT));

    if (this.isBufferReady && this.buffer && this.ctx) {
      if (this.isPlaying && this.source) {
        // Zero-latency instant buffer jump with fast 3ms crossfade to prevent pops
        this.playAt(this.currentT);
      } else {
        this.startOffset = this.currentT;
      }
    } else {
      if (this.fallbackAudio.src) this.fallbackAudio.currentTime = this.currentT;
    }

    this.onTimeUpdate?.(this.currentT);
  }

  private playAt(offsetSec: number) {
    if (!this.ctx || !this.buffer || !this.gainNode) return;

    // Fast 3ms anti-pop ramp down on previous source
    if (this.source) {
      try {
        const now = this.ctx.currentTime;
        this.gainNode.gain.cancelScheduledValues(now);
        this.gainNode.gain.setValueAtTime(this.gainNode.gain.value, now);
        this.gainNode.gain.linearRampToValueAtTime(0, now + 0.003);
        const old = this.source;
        setTimeout(() => {
          try { old.stop(); old.disconnect(); } catch {}
        }, 5);
      } catch {}
    }

    // Create fresh gain node for the new source to ramp in
    this.gainNode = this.ctx.createGain();
    this.gainNode.connect(this.master ?? this.ctx.destination);
    const now = this.ctx.currentTime;
    this.gainNode.gain.setValueAtTime(0, now);
    this.gainNode.gain.linearRampToValueAtTime(1, now + 0.003);

    this.source = this.ctx.createBufferSource();
    this.source.buffer = this.buffer;
    this.configureLoop(this.source);
    this.source.playbackRate.setValueAtTime(this.rate, this.ctx.currentTime);
    this.source.connect(this.gainNode);

    this.startTime = this.ctx.currentTime;
    this.startOffset = offsetSec;

    this.source.start(0, offsetSec);
  }

  private stopBufferSource() {
    if (this.source && this.ctx && this.gainNode) {
      try {
        const now = this.ctx.currentTime;
        this.gainNode.gain.cancelScheduledValues(now);
        this.gainNode.gain.setValueAtTime(this.gainNode.gain.value, now);
        this.gainNode.gain.linearRampToValueAtTime(0, now + 0.003);
        const s = this.source;
        setTimeout(() => {
          try { s.stop(); s.disconnect(); } catch {}
        }, 5);
      } catch {}
      this.source = null;
    }
  }

  dispose() {
    this.disposed = true;
    this.loading?.abort();
    this.pause();
    this.stopBufferSource();
    this.fallbackAudio.removeAttribute('src');
    this.fallbackAudio.load();
    this.ctx?.close().catch(() => {});
  }
}
