// Desktop chrome on a Canvas2D: a window with a title bar, a dialog with an icon and buttons, an admin shield, a
// context menu, keycaps, a mouse pointer and a file-name pill. The inks and the font families come in a `Chrome`.
import { springImpulse } from './util';
import { circle, fillLabel, inkRect, polyline, type Box2D } from './draw2d';

/** The inks and the font families of the chrome (CSS). */
export interface Chrome {
  /** The edges, the type on paper and the default title bar. */
  ink: string;
  /** The window ground and the type on a bar or on a lit item. */
  paper: string;
  /** A pressed button, a lit menu item, the error icon and the shield. */
  accent: string;
  /** The font family of titles, title-bar buttons, the error icon and keycaps. */
  ui: string;
  /** The font family of dialog lines, buttons, menu items and file names. */
  text: string;
  /** The font family of the glyph on the shield. */
  glyph: string;
}

/** A window: its box, its title and what it shows (`body` draws over the paper, under the edge). */
export interface ChromeWindow extends Box2D {
  title: string;
  body?: (c: CanvasRenderingContext2D, w: ChromeWindow) => void;
}

/** A window: paper, a title bar 44 px high in `bar` (default ink) with the title and the three buttons, the body,
 *  then a 5 px edge. */
export function win(c: CanvasRenderingContext2D, s: Chrome, w: ChromeWindow, bar: string = s.ink) {
  c.fillStyle = s.paper; c.fillRect(w.x, w.y, w.w, w.h);
  c.fillStyle = bar; c.fillRect(w.x, w.y, w.w, 44);
  fillLabel(c, w.title, w.x + 16, w.y + 31, { size: 24, family: s.ui, color: s.paper });
  ['✕', '□', '_'].forEach((g, i) => {
    const bx = w.x + w.w - 44 - i * 40;
    inkRect(c, bx, w.y + 8, 32, 28, s.paper, 2.5, s.ink);
    fillLabel(c, g, bx + 16, w.y + 30, { size: 20, align: 'center', family: s.ui, color: s.ink });
  });
  w.body?.(c, w);
  c.lineWidth = 5; c.strokeStyle = s.ink; c.strokeRect(w.x, w.y, w.w, w.h);
}

/** The centre of button i of n of a dialog box (right-aligned along the bottom of the box). */
export const dialogButton = (d: Box2D, n: number, i: number): [number, number] => [d.x + d.w - 24 - (n - i) * 180 + 80, d.y + d.h - 52];

/** The options of a `dialog`: the pressed button, the colour of the title bar (default ink) and the icon (a ✕ in
 *  accent, or a shield with a glyph). */
export interface DialogOpts {
  hot?: number;
  bar?: string;
  icon?: 'err' | { shield: string };
}

/** A dialog: a window with an icon, its lines (the first bold) and its buttons (`hot` is pressed). */
export function dialog(c: CanvasRenderingContext2D, s: Chrome, d: Box2D, title: string, lines: readonly string[], buttons: readonly string[], o: DialogOpts = {}) {
  win(c, s, { ...d, title }, o.bar ?? s.ink);
  if (o.icon === 'err') {
    circle(c, d.x + 70, d.y + 110, 36); c.fillStyle = s.accent; c.fill(); c.lineWidth = 4; c.strokeStyle = s.ink; c.stroke();
    fillLabel(c, '✕', d.x + 70, d.y + 126, { size: 44, align: 'center', family: s.ui, color: s.paper });
  } else if (o.icon) shield(c, s, d.x + 70, d.y + 116, 1.3, o.icon.shield);
  lines.forEach((t, i) => fillLabel(c, t, d.x + 130, d.y + 104 + 48 * i, { size: 32, family: s.text, weight: i === 0 ? 900 : 700, color: s.ink }));
  buttons.forEach((t, i) => {
    const [bx, by] = dialogButton(d, buttons.length, i), hot = o.hot === i;
    inkRect(c, bx - 80, by - 28, 160, 56, hot ? s.accent : s.paper, 4, s.ink);
    fillLabel(c, t, bx, by + 11, { size: 28, family: s.text, weight: 900, align: 'center', color: hot ? s.paper : s.ink });
  });
}

/** The admin shield in accent with a glyph on it, centred at (x, y), scaled by k. */
export function shield(c: CanvasRenderingContext2D, s: Chrome, x: number, y: number, k: number, glyph: string) {
  c.save(); c.translate(x, y); c.scale(k, k);
  c.beginPath(); c.moveTo(0, -30); c.lineTo(24, -20); c.quadraticCurveTo(24, 16, 0, 30); c.quadraticCurveTo(-24, 16, -24, -20); c.closePath();
  c.fillStyle = s.accent; c.fill(); c.lineWidth = 4; c.strokeStyle = s.ink; c.stroke();
  fillLabel(c, glyph, 0, 10, { size: 28, family: s.glyph, weight: 900, align: 'center', color: s.paper });
  c.restore();
}

/** A context menu below and right of p, `w` px wide, one 46 px row per item; item `hot` is lit. */
export function menu(c: CanvasRenderingContext2D, s: Chrome, p: readonly [number, number], items: readonly string[], hot: number, w = 296) {
  const x = p[0] + 8, y = p[1] + 8;
  c.fillStyle = s.paper; c.fillRect(x, y, w, 46 * items.length);
  items.forEach((t, i) => {
    if (i === hot) { c.fillStyle = s.accent; c.fillRect(x, y + 46 * i, w, 46); }
    fillLabel(c, t, x + 20, y + 46 * i + 33, { size: 26, family: s.text, weight: 700, color: i === hot ? s.paper : s.ink });
  });
  c.lineWidth = 4; c.strokeStyle = s.ink; c.strokeRect(x, y, w, 46 * items.length);
}

/** Keycaps (Ctrl + `key`) above and right of a pointer at p, `age` s after the press: the caps go down and spring
 *  back. The key cap is in `color`. */
export function keycaps(c: CanvasRenderingContext2D, s: Chrome, p: readonly [number, number], key: string, color: string, age: number) {
  const k = 1 - 0.1 * springImpulse(age, 7, 0.4), x = Math.round(p[0] + 30), y = Math.round(p[1] - 110);
  [['Ctrl', 104], [key, 64]].forEach(([t, w], i) => {
    const bx = x + (i ? 126 : 0), ww = Number(w);
    c.fillStyle = s.ink; c.fillRect(bx, y + 8, ww, 62);
    inkRect(c, bx, Math.round(y + 8 - 8 * k), ww, 62, i ? color : s.paper, 4, s.ink);
    fillLabel(c, String(t), bx + ww / 2, Math.round(y + 50 - 8 * k), { size: 30, align: 'center', family: s.ui, color: i ? s.paper : s.ink });
  });
  fillLabel(c, '+', x + 115, y + 52, { size: 30, align: 'center', family: s.ui, color: s.ink });
}

/** The mouse pointer at p in `fill` (default paper) with an ink edge, turned by rot. `cut` draws only the part above
 *  (1) or below (-1) its break line. */
export function pointer(c: CanvasRenderingContext2D, s: Chrome, p: readonly [number, number], fill: string = s.paper, cut = 0, rot = 0) {
  c.save();
  c.translate(Math.round(p[0]), Math.round(p[1]));
  c.rotate(rot);
  if (cut) { c.beginPath(); c.rect(-20, cut > 0 ? -20 : 44, 100, cut > 0 ? 64 : 60); c.clip(); }
  c.beginPath();
  polyline(c, [[0, 0], [0, 66], [17, 50], [30, 80], [43, 74], [30, 46], [52, 46]]);
  c.closePath();
  c.fillStyle = fill; c.fill();
  c.lineWidth = 6; c.lineJoin = 'miter'; c.strokeStyle = s.ink; c.stroke();
  c.restore();
}

/** A file name under an icon whose foot is at (x, y): a box `w` px wide in `fill` with the name in `color`. */
export function pill(c: CanvasRenderingContext2D, s: Chrome, x: number, y: number, text: string, fill: string, color: string, w = 220) {
  inkRect(c, Math.round(x - w / 2), y + 8, w, 30, fill, 2.5, s.ink);
  fillLabel(c, text, Math.round(x), y + 31, { size: 20, family: s.text, weight: 700, align: 'center', color });
}
