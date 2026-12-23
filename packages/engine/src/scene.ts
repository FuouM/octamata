// Scene API. A scene owns a time window of the song and renders HDR linear colour
// into the render target it is given. Everything must be a deterministic function of
// time (plus internal state advanced only through render() calls, see `stateful`).
import type * as THREE from 'three';
import type { AudioData, AudioSample } from './audio';
import type { Lyrics } from './lyrics';
import type { Compositor } from './gl';
import type { PostParams } from './post';

export interface SceneCtx {
  renderer: THREE.WebGLRenderer;
  audio: AudioData;
  lyrics: Lyrics;
  comp: Compositor;
  W: number;
  H: number;
  /** Timeline entry id and its free-form params (lets one scene module serve several entries). */
  id: string;
  params: Record<string, any>;
  /** Entry window (song seconds). */
  start: number;
  end: number;
  /** URL of the project's video/assets/ folder, with a trailing slash. */
  assets: string;
  /**
   * For a `moving` entry of Scene.tileMasked, before drawing into it in a sub-frame: its texel at uv is read
   * on screen at uv * map.xy + map.zw this sub-frame (a zoom or pan), so its tile mask is mapped there; null
   * draws it whole. A no-op outside masked sub-frames.
   */
  mapTileMask(rt: THREE.WebGLRenderTarget, map: THREE.Vector4 | null): void;
  /** Ensure timeline entry `id` is loaded and initialized (for transitions/scenes that render a neighbor clip). */
  ensureClip(id: string): Promise<void>;
  /** Render already-loaded timeline entry `id` at song time `t` into `target` and return `target.texture`. */
  renderClip(id: string, t: number, target: THREE.WebGLRenderTarget, dt?: number): THREE.Texture | null;
  /**
   * Await between heavy steps of init(): `await this.ctx.slice()`. In the studio a clip that reloads (an edited scene)
   * stops there until the next frame has time to spare. Exports and the loading screen never wait.
   */
  slice(): Promise<void> | void;
  /**
   * The result of `compute` from an earlier load of this clip (the studio keeps it between page loads), or `compute()`.
   * Use it for slow, pure work in init(): bakes, built geometry as typed arrays. The value must be structured-clonable
   * (plain objects, arrays, typed arrays: no class instances, no three.js objects). A stored value is used only while
   * the code of the scene (with the files it imports and the engine), the project inputs, the asset files and the
   * clip params are the same. Exports, and a clip without a code version, always compute.
   */
  memo<T>(name: string, compute: () => T | Promise<T>): Promise<T>;
}

/**
 * A page singleton: the returned getter makes its value once per renderer with `make` and gives every clip of the
 * page the same promise. A new renderer (a new page engine) makes it again.
 */
export function perRenderer<T>(make: (ctx: SceneCtx) => Promise<T>): (ctx: SceneCtx) => Promise<T> {
  let shared: Promise<T> | null = null;
  let owner: THREE.WebGLRenderer | null = null;
  return (ctx) => {
    if (!shared || owner !== ctx.renderer) {
      owner = ctx.renderer;
      shared = make(ctx);
    }
    return shared;
  };
}

export interface Frame {
  /** Song time (s). In sub-frame rendering (motion blur), this is the sub-frame's time. */
  t: number;
  /** Output frame center time (constant across all motion-blur sub-frames of this frame; equals t in single-sample mode). */
  ft?: number;
  /** Time since the previous rendered frame (1/fps on export; 0 after a seek). */
  dt: number;
  /** Local time since this scene's start, and 0..1 progress through its window. */
  lt: number;
  p: number;
  start: number;
  end: number;
  /** True when time jumped (scrub/seek) — stateful scenes should reset. */
  seeked: boolean;
  /** True while the engine fast-forwards a stateful scene after a seek (skip non-essential work). */
  preroll: boolean;
  /** Continuous beat/bar indices from the analysed grid, and their fractional phases. */
  beat: number;
  bar: number;
  beatPhase: number;
  barPhase: number;
  /** Audio features at t (envelopes 0..1 and decaying hit pulses). */
  a: AudioSample;
  /**
   * When this scene overlaps the previous one (a transition), the previous scene's
   * output texture for this frame; otherwise null. Scenes that set
   * `handlesTransition = true` composite it themselves.
   */
  under: THREE.Texture | null;
  /** 0..1 progress through the overlap with the previous scene (1 when not overlapping). */
  tin: number;
  /** 0..1 progress through the overlap with the next scene (0 when not overlapping). */
  tout: number;
}

export type PostOverrides = Partial<PostParams>;

export abstract class Scene {
  /** Optional opaque, full-frame source for live playback without intermediate targets. */
  drawLayer?(f: Frame): { layer: import('./gl').Layer2D; post: PostOverrides };
  /** If true, the engine fast-forwards (calls render with preroll=true) after seeks. */
  stateful = false;
  /** Max seconds of history the engine re-simulates when seeking into a stateful scene. */
  prerollMax = 6;
  /** If true, this scene composites `f.under` itself during its incoming transition. */
  handlesTransition = false;
  /**
   * The scene's own render targets (with a depth buffer) that adaptive per-tile refinement may mask like
   * `out`: once a tile has converged, later sub-frames skip shading it there too. Only for a target whose
   * texels are read back at their own screen position, or at most a few px off it (`margin: 1` widens the
   * mask by a tile, 32 logical px), or, if `moving`, at a place the scene gives with ctx.mapTileMask before
   * each sub-frame's draws. Targets read elsewhere (warped, blurred far) must not be listed.
   */
  tileMasked: { rt: THREE.WebGLRenderTarget; margin: 0 | 1; moving?: boolean }[] = [];

  constructor(protected ctx: SceneCtx) {}

  /** Load/create resources. Called once before first render. */
  init(): Promise<void> | void {}

  /** Reset internal state (called on seeks for stateful scenes). */
  reset(): void {}

  /**
   * Optional async work that the frames at local times lt0..lt1 need before render(): decoded video frames. Stills and
   * exports await it (Engine.prepare); live playback does not wait, so render() then shows the newest data that is
   * ready.
   */
  prepare?(lt0: number, lt1: number): Promise<void>;

  /** Render into `out` (HalfFloat, linear HDR). Must fully overwrite/clear it. Return post-processing overrides. */
  abstract render(f: Frame, out: THREE.WebGLRenderTarget): PostOverrides | void;

  dispose(): void {}
}

export type SceneClass = new (ctx: SceneCtx) => Scene;

export interface OverlayState {
  /** 0..1: the plate is light (bone paper). */
  paper: number;
  /** Values from the active scene's post overrides (`overlay`). */
  params: Record<string, unknown>;
}

/**
 * The project overlay (video.json `overlay`): 2D drawing over every clip, in the HUD layer that the post
 * chain composites over the graded frame. One instance for the whole song. A pure function of `t` and `st`.
 */
export abstract class Overlay {
  constructor(protected ctx: SceneCtx) {}

  /** Load/create resources. Called once before the first draw. */
  init(): Promise<void> | void {}

  /** Draw into the HUD layer `c` (logical 1920x1080 px; globalAlpha holds the HUD opacity). */
  abstract draw(c: CanvasRenderingContext2D, t: number, st: OverlayState): void;
}

export type OverlayClass = new (ctx: SceneCtx) => Overlay;
