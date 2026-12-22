// Lyric lines on a Canvas2D, from the written units and phrases of a line (`lyrics.ts`): a sung line whose glyphs
// appear one by one on their syllables and land with a small knock, its English that appears phrase by phrase, and
// the count of characters that show at a time. Each one holds song time on the 1/fps grid of its layer (`fps`). The
// font family, the weight, the size and the colour come in as arguments.
import type { Line } from './lyrics';
import { clamp01, ease, rnd, springImpulse, stepT } from './util';

/** How many characters of a streamed text show at t: it starts at t0 and runs at `cps` characters a second, with t
 *  held on the 1/fps grid. */
export const streamed = (text: string, t: number, t0: number, cps: number, fps: number) => Math.max(0, Math.min(text.length, Math.floor((stepT(t, fps, 0) - t0) * cps)));

/** How many characters of the written units of a line are sung at t (held on the 1/fps grid). */
export function sungChars(L: Line, t: number, fps: number): number {
  if (!L.written) throw new Error(`lyricline: line ${L.i} has no written units (lyrics.map.json)`);
  const th = stepT(t, fps, 0);
  return L.written.units.reduce((n, u) => n + (u.start <= th ? u.glyph.length : 0), 0);
}

export interface SungLineOpts {
  /** The font family (CSS). */
  family: string;
  weight: number;
  /** The font size (px). */
  size: number;
  color: string;
  /** The frame rate that the glyphs appear on. */
  fps: number;
  /** Glyphs run down the page instead of across. */
  vertical?: boolean;
  /** The line is centred on x (across) or on y (down) instead of starting there. */
  center?: boolean;
  /** Px each glyph sits off the line, seeded by the line index (default 5 % of the size). */
  jitter?: number;
  /** Extra px between glyphs. */
  gap?: number;
  /** Show the whole line at once, with no knock. */
  all?: boolean;
}

/**
 * A sung line: each written unit appears on its own syllable and lands with a small knock (a spring of 7 Hz that
 * lifts it 10 % of the size and turns it a little). Each glyph sits a seeded jitter off the line. (x, y) is the
 * baseline start, or the centre with `center`.
 */
export function sungLine(c: CanvasRenderingContext2D, L: Line, t: number, x: number, y: number, o: SungLineOpts) {
  if (!L.written) throw new Error(`lyricline: line ${L.i} has no written units (lyrics.map.json)`);
  const size = o.size, th = stepT(t, o.fps, 0), gap = o.gap ?? 0, jit = o.jitter ?? size * 0.05;
  const us = L.written.units;
  c.save();
  c.font = `${o.weight} ${size}px ${o.family}`;
  c.textBaseline = 'alphabetic';
  c.textAlign = o.vertical ? 'center' : 'left';
  c.fillStyle = o.color;
  const adv = us.map((u) => (o.vertical ? size * 1.02 : c.measureText(u.glyph).width) + gap);
  const total = adv.reduce((s, v) => s + v, 0);
  let pos = o.center ? -total / 2 : 0;
  const r = rnd(L.i * 7 + 3);
  us.forEach((u, i) => {
    const jx = (r() - 0.5) * jit, jy = (r() - 0.5) * jit, rot = (r() - 0.5) * 0.07;
    const age = th - u.start;
    if (o.all || age >= 0) {
      const k = o.all ? 0 : springImpulse(age, 7, 0.45);
      c.save();
      if (o.vertical) c.translate(x + jx, y + pos + size * 0.88 + jy - k * size * 0.1);
      else c.translate(x + pos + jx, y + jy - k * size * 0.1);
      c.rotate(rot + k * 0.05);
      c.fillText(u.glyph, 0, 0);
      c.restore();
    }
    pos += adv[i]!;
  });
  c.restore();
}

export interface GlossLineOpts {
  /** The font family (CSS). */
  family: string;
  weight: number;
  /** The font size (px). */
  size: number;
  color: string;
  /** The frame rate that the phrases appear on. */
  fps: number;
  align?: 'left' | 'center';
  /** Show every phrase at once. */
  all?: boolean;
  /** Turned 90° (reads down, for a vertical line). */
  down?: boolean;
}

/**
 * The English of a sung line (its written phrases), a little open (5 % of the size between letters). Each phrase
 * appears whole when it is sung and settles up 15 % of the size in 0.3 s. Every phrase has its place in the whole
 * line from the start, so a phrase sung early but read late never moves the others. (x, y) is the baseline start,
 * or the centre with align `center`. A line with no phrases draws nothing.
 */
export function glossLine(c: CanvasRenderingContext2D, L: Line, t: number, x: number, y: number, o: GlossLineOpts) {
  const ps = L.written?.phrases ?? [];
  if (!ps.length) return;
  const size = o.size, th = stepT(t, o.fps, 0);
  c.save();
  c.font = `${o.weight} ${size}px ${o.family}`;
  c.letterSpacing = `${(size * 0.05).toFixed(1)}px`;
  c.textBaseline = 'alphabetic';
  c.textAlign = 'left';
  c.fillStyle = o.color;
  const space = c.measureText(' ').width;
  const adv = ps.map((p) => c.measureText(p.text).width);
  const total = adv.reduce((s, v) => s + v, 0) + space * (ps.length - 1);
  c.translate(x, y);
  if (o.down) c.rotate(Math.PI / 2);
  let pos = o.align === 'center' ? -total / 2 : 0;
  ps.forEach((p, i) => {
    const age = th - p.start;
    if (o.all || age >= 0) c.fillText(p.text, pos, o.all ? 0 : (1 - ease.outCubic(clamp01(age / 0.3))) * size * 0.15);
    pos += adv[i]! + space;
  });
  c.restore();
}
