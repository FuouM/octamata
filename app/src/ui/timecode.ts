// Frame numbers and bar.beat of the studio: the transport readout, the frame step (buttons and keys) and the
// review notes use these functions. They use the project frame rate from video.json. The preview performance
// FPS (frames that the browser drew in one second) is a different value and does not go in here.

/** The project frame rate of video.json. 30 when video.json gives no valid rate. */
export function projectFps(video: unknown): number {
  const fps = video && typeof video === 'object' && 'fps' in video ? (video as { fps: unknown }).fps : undefined;
  return typeof fps === 'number' && Number.isFinite(fps) && fps > 0 ? fps : 30;
}

/** The project frame at time t: the nearest frame, as `pve at` and `pve render` count it. */
export function frameAt(t: number, fps: number): number {
  return Math.round(t * fps);
}

/** The start time of frame f. */
export function timeOfFrame(f: number, fps: number): number {
  return f / fps;
}

/** The time n frames after the frame at t (n < 0: before). The result is always on a frame. */
export function stepFrames(t: number, fps: number, n: number): number {
  return timeOfFrame(frameAt(t, fps) + n, fps);
}

/** A beat grid: core TimingData and engine AudioData both have this shape. */
export interface BeatGrid {
  readonly downbeats: readonly number[];
  /** Continuous beat index: 0 at the first beat. */
  beatAt(t: number): number;
  /** Continuous bar index: 0 at the first downbeat. */
  barAt(t: number): number;
}

/** Bar and beat numbers. Bar 1 starts at the first downbeat. Bar 0 is the pickup before it. Beat 1 is the first beat. */
export interface BarBeat {
  bar: number;
  beat: number;
}

/**
 * The bar and the beat of time t, with the rules of `fmtBarBeat` in the CLI: the beat counts from 1 at the downbeat
 * of its bar, so a bar of 3 beats counts 1, 2, 3. Before the first downbeat (a pickup) the bar is 0 and the beat
 * counts from the first beat. A grid without downbeats counts bars of 4 beats.
 */
export function barBeatAt(grid: BeatGrid, t: number): BarBeat {
  // 1e-6 s: a time on a beat counts as that beat, not as the end of the beat before it
  const barIdx = Math.floor(grid.barAt(t + 1e-6));
  const downbeat = barIdx < 0 ? undefined : grid.downbeats[barIdx];
  const beat0 = barIdx < 0 ? 0 : downbeat !== undefined ? Math.round(grid.beatAt(downbeat)) : barIdx * 4;
  const beat = Math.max(0, Math.floor(grid.beatAt(t + 1e-6))) - beat0 + 1;
  return { bar: Math.max(0, barIdx + 1), beat };
}

/** `bar.beat` as the CLI writes it, for example `12.3` (the pickup is `0.2`). */
export function fmtBarBeatText(bb: BarBeat): string {
  return `${bb.bar}.${bb.beat}`;
}

/** `bar.beat` with the bar in 3 digits, for the fixed-width readout of the transport bar, for example `012.3`. */
export function fmtBarBeatLcd(bb: BarBeat): string {
  return `${String(bb.bar).padStart(3, '0')}.${bb.beat}`;
}
