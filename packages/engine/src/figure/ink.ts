// The ink context of one figure draw: the painters of `figure/paint2d` and of the parts take it in place of module
// state. `g` is the ink factor (a line of w units is w * g units wide on the figure, so the line keeps its sheet width
// when the figure is small or large), `px` the sheet px per unit of the figure (its level of detail), `style` the inks.
import { inkScale } from '../puppet';
import type { FigureStyle } from './style';

export interface Ink {
  readonly g: number;
  readonly px: number;
  readonly style: FigureStyle;
}

/** The ink context of a figure drawn at `scale` sheet px a unit. */
export const inkAt = (style: FigureStyle, scale: number): Ink => ({ g: inkScale(scale), px: scale, style });

/** The width of a line of `w` units on the figure (times the ink factor). */
export const lw = (k: Ink, w: number) => w * k.g;
