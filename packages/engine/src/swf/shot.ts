// The base of an ejected shot (`pve swf eject`): a scene that rebuilds a part of a Flash movie from the symbol library
// with keyframe tracks, one layer per object. It is plain scene code: edit the keys, add or drop layers, or override
// `layersAt()` to change any layer on any frame (beats, lyrics, other scenes). Frame k of the shot is clip time
// k / fps; a layer shows on shot frames `in`..`out`.
import * as THREE from 'three';
import type { BlendMode, ColorTransform, Filter } from 'swfkit/format/doc';
import { Scene, type Frame, type PostOverrides } from '../scene';
import { Layer2D, PH, PW } from '../gl';
import { NO_FILM_POST } from '../post';
import { box, fitView } from 'swfkit/geom';
import { frameAt } from 'swfkit/play';
import { SwfLibrary, type Layer, type Place, type SymbolRef } from 'swfkit/library';

/** Keys of a track: [shot frame, value]. Numbers and places blend linearly between keys; a key on the next frame is a jump. */
export type Keys<T> = [number, T][];

export interface ShotLayer {
  sym: SymbolRef;
  depth: number;
  /** Shot frames where the layer shows, both included. */
  in: number;
  out: number;
  /** Sprites: the tick of the sprite's own timeline on frame `in` (its age when it enters the shot). */
  age?: number;
  at: Keys<Place>;
  /** 0..1. */
  alpha?: Keys<number>;
  /** Held from each key to the next (a tint, a colour fade frame by frame). */
  cx?: Keys<ColorTransform>;
  /** Morph shapes, 0..1. */
  ratio?: Keys<number>;
  /** Held from each key to the next. */
  filters?: Keys<Filter[]>;
  blend?: BlendMode;
  /** This layer masks the depths above it up to `mask`. */
  mask?: number;
}

/** The key index at or before frame `f` (keys sorted by frame). -1 before the first key. */
function keyAt<T>(keys: Keys<T>, f: number): number {
  let i = -1;
  for (let k = 0; k < keys.length && keys[k]![0] <= f; k++) i = k;
  return i;
}

/** A number track at frame `f`. */
export function sampleNumber(keys: Keys<number>, f: number): number {
  const i = keyAt(keys, f);
  if (i < 0) return keys[0]![1];
  const a = keys[i]!, b = keys[i + 1];
  if (!b) return a[1];
  return a[1] + ((b[1] - a[1]) * (f - a[0])) / (b[0] - a[0]);
}

/** A place track at frame `f` (each field blends; a missing field is its default). */
export function samplePlace(keys: Keys<Place>, f: number): Place {
  const i = keyAt(keys, f);
  const a = keys[Math.max(0, i)]!, b = keys[i + 1];
  if (i < 0 || !b) return a[1];
  const u = (f - a[0]) / (b[0] - a[0]);
  const mix = (k: keyof Place, d: number) => (a[1][k] ?? d) + ((b[1][k] ?? d) - (a[1][k] ?? d)) * u;
  return { x: mix('x', 0), y: mix('y', 0), sx: mix('sx', 1), sy: mix('sy', 1), rot: mix('rot', 0), skew: mix('skew', 0) };
}

/** A held track at frame `f`: the value of the key at or before it. */
export function sampleHeld<T>(keys: Keys<T>, f: number): T {
  return keys[Math.max(0, keyAt(keys, f))]![1];
}

export abstract class SwfShot extends Scene {
  /** The movie folder of video/assets/swf/. */
  abstract movie: string;
  /** Shot length in frames. */
  abstract frames: number;
  abstract layers: ShotLayer[];
  /** Symbol names (video/swf/<movie>.names.json). */
  names: Record<string, number> = {};
  /** Draw the movie's stage colour behind the layers and clip to the stage, as the movie shows. */
  stage = true;
  protected lib!: SwfLibrary;
  protected view = { a: 1, b: 0, c: 0, d: 1, tx: 0, ty: 0 };
  protected px = 1;
  /** The canvas of `drawOver` (made when a subclass overrides it). */
  private over: Layer2D | null = null;

  override async init() {
    this.lib = await SwfLibrary.load(this.ctx.renderer, PW, PH, `${this.ctx.assets}swf/${this.movie}/`, this.names);
    this.view = fitView(this.lib.doc.stage, PW, PH);
    this.px = this.view.a * 20;
    if (this.drawOver !== SwfShot.prototype.drawOver) this.over = new Layer2D(PW, PH, 1);
  }

  /** The shot frame of a scene frame (frames past the end hold the last one). */
  frameOf(f: Frame): number {
    return Math.min(this.frames - 1, Math.max(0, frameAt(f.lt, this.lib.doc.fps)));
  }

  /** The library layers on shot frame `k`. Override it to change layers per frame. */
  layersAt(k: number): Layer[] {
    const out: Layer[] = [];
    for (const l of this.layers) {
      if (k < l.in || k > l.out) continue;
      out.push({
        sym: l.sym, depth: l.depth, at: samplePlace(l.at, k),
        ...(l.alpha ? { alpha: sampleNumber(l.alpha, k) } : {}),
        ...(l.cx ? { cx: sampleHeld(l.cx, k) } : {}),
        ...(l.ratio ? { ratio: sampleNumber(l.ratio, k) } : {}),
        ...(l.filters ? { filters: sampleHeld(l.filters, k) } : {}),
        ...(l.blend ? { blend: l.blend } : {}),
        ...(l.mask !== undefined ? { mask: l.mask } : {}),
        tick: (l.age ?? 0) + k - l.in,
      });
    }
    return out;
  }

  /** Draws over the layers (canvas px, `this.view` maps stage twips; the canvas starts transparent). Override it for
   *  extra drawing. */
  drawOver(_c: CanvasRenderingContext2D, _k: number, _f: Frame) {}

  /** Decodes the video frames of the shot frames at local times lt0..lt1. */
  override async prepare(lt0: number, lt1: number) {
    const fps = this.lib.doc.fps;
    for (let k = Math.max(0, frameAt(lt0, fps)); k <= Math.min(this.frames - 1, frameAt(lt1, fps)); k++) await this.lib.prepare(this.layersAt(k));
  }

  render(f: Frame, out: THREE.WebGLRenderTarget): PostOverrides | void {
    const k = this.frameOf(f);
    const r = this.lib.renderer;
    r.begin([0, 0, 0, 255]);
    if (this.stage) {
      const st = this.lib.doc.stage;
      const b = box(this.view, { xmin: st.x, xmax: st.x + st.width, ymin: st.y, ymax: st.y + st.height });
      r.clip(b);
      r.fillRect(b, this.lib.doc.background);
    }
    this.lib.draw(this.layersAt(k), this.view, this.px);
    r.clip(null);
    r.end(out);
    if (this.over) {
      this.over.clear();
      this.drawOver(this.over.ctx, k, f);
      this.ctx.comp.draw(this.ctx.renderer, this.over.upload(), out);
    }
    return { ...NO_FILM_POST, hud: 0, tone: 0 };
  }

  override dispose() {
    this.lib.dispose();
    this.over?.dispose();
  }
}
