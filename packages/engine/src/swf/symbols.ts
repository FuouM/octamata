// The board of `pve swf symbols`: a page of a movie's symbols, one tile each, fitted to the tile and labelled with the
// id, the kind and the name (AS3 class or the project's names file). An agent reads it to name the symbols.
// Params: `movie` (folder of video/assets/swf/), `kinds` (comma list, default "sprite,shape,morph,text"), `page` (0-based),
// `cols`, `rows`, `tick` (the tick of each sprite's own timeline, default 0), `names` (id -> name, from the CLI).
import * as THREE from 'three';
import { Scene, type Frame, type PostOverrides } from '../scene';
import { Layer2D, PH, PW, H, W } from '../gl';
import { NO_FILM_POST } from '../post';
import { SwfLibrary } from 'swfkit/library';
import { bounds, mul } from 'swfkit/geom';

export default class SwfSymbols extends Scene {
  private layer = new Layer2D(PW, PH, 1);
  private lib!: SwfLibrary;
  private ids: number[] = [];

  override async init() {
    const p = this.ctx.params;
    if (typeof p.movie !== 'string') throw new Error('swf symbols: params.movie is needed');
    this.lib = await SwfLibrary.load(this.ctx.renderer, PW, PH, `${this.ctx.assets}swf/${p.movie}/`, (p.names as Record<string, number>) ?? {});
    const kinds = String(p.kinds ?? 'sprite,shape,morph,text').split(',');
    const cols = Number(p.cols ?? 8), rows = Number(p.rows ?? 5), page = Number(p.page ?? 0);
    const all = Object.values(this.lib.doc.characters).filter((c) => kinds.includes(c.kind)).map((c) => c.id).sort((a, b) => a - b);
    this.ids = all.slice(page * cols * rows, (page + 1) * cols * rows);
    (globalThis as Record<string, unknown>).__pveSwfSymbols = { total: all.length, page, shown: this.ids };
  }

  render(_f: Frame, out: THREE.WebGLRenderTarget): PostOverrides {
    const p = this.ctx.params;
    const cols = Number(p.cols ?? 8), rows = Number(p.rows ?? 5), tick = Number(p.tick ?? 0);
    const names = new Map(Object.entries((p.names as Record<string, number>) ?? {}).map(([n, id]) => [id, n]));
    const k = PW / W;
    const r = this.lib.renderer;
    const c = this.layer.ctx;
    this.layer.clear();
    r.begin([58, 58, 58, 255]);
    const tw = W / cols, th = H / rows, label = 22;
    this.ids.forEach((id, i) => {
      const x0 = (i % cols) * tw, y0 = Math.floor(i / cols) * th;
      const tile = { xmin: (x0 + 2) * k, ymin: (y0 + 2) * k, xmax: (x0 + tw - 2) * k, ymax: (y0 + th - label - 2) * k };
      const shade = (i + Math.floor(i / cols)) % 2 ? 200 : 216;
      r.fillRect(tile, [shade, shade, shade, 255]);
      const sprite = this.lib.char(id).kind === 'sprite';
      const inst = sprite ? this.lib.clip(id, tick) : null;
      const b = bounds(r.player, id, inst, { a: 1, b: 0, c: 0, d: 1, tx: 0, ty: 0 }, 1);
      if (b && b.xmax > b.xmin && b.ymax > b.ymin) {
        const s = Math.min((tw - 16) / (b.xmax - b.xmin), (th - label - 16) / (b.ymax - b.ymin));
        const m = mul({ a: s * k, b: 0, c: 0, d: s * k, tx: (x0 + tw / 2) * k, ty: (y0 + (th - label) / 2) * k },
          { a: 1, b: 0, c: 0, d: 1, tx: -(b.xmin + b.xmax) / 2, ty: -(b.ymin + b.ymax) / 2 });
        r.clip(tile);
        this.lib.draw([{ sym: id, at: { a: 1, b: 0, c: 0, d: 1, tx: 0, ty: 0 }, tick }], m, s * k * 20);
        r.clip(null);
      }
      c.setTransform(k, 0, 0, k, 0, 0);
      c.fillStyle = '#f0f0f0';
      c.font = '15px monospace';
      c.textBaseline = 'middle';
      const name = names.get(id) ?? this.lib.doc.symbols[id]?.replace(/^.*\./, '') ?? '';
      c.fillText(`${id} ${this.lib.char(id).kind}${name ? ` ${name}` : ''}`.slice(0, Math.floor(tw / 9)), x0 + 6, y0 + th - label / 2 - 2);
    });
    r.end(out);
    this.ctx.comp.draw(this.ctx.renderer, this.layer.upload(), out);
    return { ...NO_FILM_POST, hud: 0, tone: 0 };
  }

  override dispose() {
    this.layer.dispose();
    this.lib.dispose();
  }
}
