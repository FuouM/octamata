// The answer of `GET /api/swf` (app/scripts/api-swf.ts): one summary per converted Flash movie, for the movie page.
import type { PlayRange } from 'swfkit/format/doc';

export interface SwfMovieSummary {
  project: string;
  name: string;
  /** The movie folder URL, with a trailing slash. */
  url: string;
  /** The SWF file name. */
  file: string;
  /** Stage size in px. */
  stage: [number, number];
  fps: number;
  /** Root frames. */
  frames: number;
  /** The frames to play (`playRange`). */
  play: PlayRange;
  /** The root holds on one frame while a clip on it plays the movie (an interactive movie). */
  held: boolean;
  video: boolean;
  sound: boolean;
  characters: number;
  warnings: string[];
  /** The Flash Player frames of the movie (`pve swf oracle`): `<url><tick>.png` for ticks `from`..`to`. */
  oracle?: { url: string; from: number; to: number };
}
