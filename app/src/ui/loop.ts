// The loop range of the studio. All loop gestures (Shift-click on a clip, double-click on a clip, the Loop button,
// the L key and the Loop menu item) go through StudioLoop.set. It gives the range to the audio clock, the timeline
// and the loop controls before the gesture seeks, so the indicator and the audio always show the same loop.

export type LoopRange = [number, number];

export interface LoopSinks {
  /** The audio clock: it wraps the playback at the end of the range. */
  audio: { setLoop(range: LoopRange | null): void };
  /** The timeline: it draws the range. */
  timeline: { setLoop(range: LoopRange | null): void };
  /** The Loop buttons of the transport bar and the fullscreen controls. */
  controls(on: boolean): void;
  seek(t: number): void;
}

export interface LoopClip {
  start: number;
  end: number;
}

export class StudioLoop {
  private current: LoopRange | null = null;

  constructor(private sinks: LoopSinks) {}

  /** The loop range, or null when the loop is off. */
  get range(): LoopRange | null {
    return this.current;
  }

  /** Sets the loop range (null: loop off) in the audio clock, the timeline and the controls. It does not seek. */
  set(range: LoopRange | null): void {
    this.current = range && range[1] > range[0] ? [range[0], range[1]] : null;
    this.sinks.audio.setLoop(this.current);
    this.sinks.timeline.setLoop(this.current);
    this.sinks.controls(this.current !== null);
  }

  /** Shift-click and double-click on a clip: loop the clip, then go to its start. Another loop moves to this clip. */
  loopClip(clip: LoopClip): void {
    this.set([clip.start, clip.end]);
    this.sinks.seek(clip.start);
  }

  /** The Loop button and the L key: stop the loop, or loop the clip at time t. The playhead does not move. */
  toggle(t: number, clips: readonly LoopClip[]): void {
    if (this.current) {
      this.set(null);
      return;
    }
    const clip = clips.find((c) => t >= c.start && t < c.end);
    if (clip) this.set([clip.start, clip.end]);
  }
}
