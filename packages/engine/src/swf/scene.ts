// A scene that plays a converted Flash movie (video/assets/swf/<movie>/ from `pve swf import`). The clip start shows
// root frame `from`, and the root moves one frame per movie frame of clip time until `to`. The clip that `pve swf init`
// writes starts at song time 0, so it plays in time with the movie's sound (the song). Other clips can cut, reorder and
// repeat parts of the movie (a clip per segment with its own `from` and `to`).
// Clip params: `movie` (the folder name), `from` and `to` (0-based root frames; default: the frames that
// `pve swf info` prints as `play`), `background` (CSS colour around the stage, default black), `renderer` ("gpu", the
// default, or "2d": the parked Canvas2D renderer of swfkit/draw.ts, to compare the two with `pve diff`).
import * as THREE from 'three';
import type { Rgba } from 'swfkit/format/doc';
import { Scene, type Frame, type PostOverrides } from '../scene';
import { clearRT, Layer2D, PH, PW } from '../gl';
import { NO_FILM_POST } from '../post';
import { clipPlayback, frameAt, SwfPlayer } from 'swfkit/play';
import { SwfRenderer } from 'swfkit/draw';
import { SwfGpuRenderer } from 'swfkit/gpu';
import { fitView } from 'swfkit/geom';
import { releaseSwfMovie, shareSwfMovie, videoFrames, type SwfMedia } from 'swfkit/library';

/** A CSS colour as sRGB bytes. */
export function cssRgba(css: string): Rgba {
  const c = new THREE.Color(css).getRGB({ r: 0, g: 0, b: 0 }, THREE.SRGBColorSpace);
  return [Math.round(c.r * 255), Math.round(c.g * 255), Math.round(c.b * 255), 255];
}

export class SwfScene extends Scene {
  private player!: SwfPlayer;
  private offset = 0;
  private gpu: SwfGpuRenderer | null = null;
  private ref: { r: SwfRenderer; layer: Layer2D } | null = null;
  private view = { a: 1, b: 0, c: 0, d: 1, tx: 0, ty: 0 };
  private px = 1;
  private bg = '#000';
  private bgRgba: Rgba = [0, 0, 0, 255];
  private media: SwfMedia = { images: new Map(), videos: new Map() };
  /** The movie folder that this clip shares with the other clips of the movie. */
  private url = '';

  override async init() {
    const p = this.ctx.params;
    if (typeof p.movie !== 'string') throw new Error('swf scene: the clip needs params.movie (a folder of video/assets/swf/)');
    if (p.renderer !== undefined && p.renderer !== 'gpu' && p.renderer !== '2d') throw new Error(`swf scene: params.renderer is "gpu" or "2d", not ${JSON.stringify(p.renderer)}`);
    if (typeof p.background === 'string') this.bg = p.background;
    this.bgRgba = cssRgba(this.bg);
    // the clip does not change the movie: all clips of one movie share its data and its meshes
    const url = `${this.ctx.assets}swf/${p.movie}/`;
    const { doc, media } = await shareSwfMovie(url);
    this.url = url;
    this.media = media;
    const pb = clipPlayback(doc, typeof p.from === 'number' ? p.from : undefined, typeof p.to === 'number' ? p.to : undefined);
    this.player = pb.player;
    this.offset = pb.offset;
    if (p.renderer === '2d') this.ref = { r: new SwfRenderer(this.player, media), layer: new Layer2D(PW, PH, 1) };
    else {
      this.gpu = new SwfGpuRenderer(this.ctx.renderer, this.player, media, PW, PH);
      this.gpu.warm();
    }
    this.view = fitView(doc.stage, PW, PH);
    this.px = this.view.a * 20;
  }

  /** Decodes the video frames that the frames at local times lt0..lt1 show. */
  override async prepare(lt0: number, lt1: number) {
    if (!this.media.videos.size) return;
    const fps = this.player.doc.fps, need = new Map<number, Set<number>>();
    for (let k = frameAt(lt0, fps); k <= frameAt(lt1, fps); k++) videoFrames(this.player.doc, this.player.at(this.offset + k), need);
    await Promise.all([...need].map(([id, ns]) => this.media.videos.get(id)?.load([...ns])));
  }

  render(f: Frame, out: THREE.WebGLRenderTarget): PostOverrides {
    const tick = this.offset + frameAt(f.lt, this.player.doc.fps);
    if (this.gpu) {
      this.gpu.begin(this.bgRgba);
      this.gpu.draw(tick, this.view, this.px);
      this.gpu.end(out);
    } else if (this.ref) {
      this.ref.layer.clear(this.bg);
      this.ref.r.draw(this.ref.layer.ctx, tick, this.view, this.px);
      clearRT(this.ctx.renderer, out);
      this.ctx.comp.draw(this.ctx.renderer, this.ref.layer.upload(), out);
    }
    return { ...NO_FILM_POST, hud: 0, tone: 0 };
  }

  override dispose() {
    this.gpu?.dispose();
    this.ref?.layer.dispose();
    for (const v of this.media.videos.values()) v.dispose();
    if (this.url) releaseSwfMovie(this.url);
  }
}

export default SwfScene;
