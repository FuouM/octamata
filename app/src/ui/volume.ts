// The studio's output volume: one state shared by the transport bar, the fullscreen controls and the keyboard.
// It lives in localStorage, so a reload keeps the level and the mute.
const KEY_LEVEL = 'pve.player.vol';
const KEY_MUTE = 'pve.player.mute';

export class Volume {
  private level_ = 1;
  private muted_ = false;
  private subs: Array<() => void> = [];

  constructor() {
    try {
      const saved = parseFloat(localStorage.getItem(KEY_LEVEL) ?? '');
      if (Number.isFinite(saved)) this.level_ = Math.min(1, Math.max(0, saved));
      this.muted_ = localStorage.getItem(KEY_MUTE) === 'true';
    } catch {
      // storage is blocked: the volume then lasts for this page only
    }
  }

  /** Slider level 0..1, whatever the mute is. */
  get level(): number {
    return this.level_;
  }

  get muted(): boolean {
    return this.muted_;
  }

  /** The gain the audio plays at. */
  get effective(): number {
    return this.muted_ ? 0 : this.level_;
  }

  /** True when nothing is heard (muted or level 0). */
  get silent(): boolean {
    return this.muted_ || this.level_ === 0;
  }

  /** Set the level. A raise above 0 ends the mute. */
  set(level: number) {
    this.level_ = Math.min(1, Math.max(0, level));
    if (this.level_ > 0) this.muted_ = false;
    this.commit();
  }

  /** Move the level by `delta` (rounded to 1/100 so that repeated steps do not drift). */
  step(delta: number) {
    this.set(parseFloat((this.level_ + delta).toFixed(2)));
  }

  toggleMute() {
    this.muted_ = !this.muted_;
    this.commit();
  }

  /** Call `fn` now and after each change. */
  subscribe(fn: () => void) {
    this.subs.push(fn);
    fn();
  }

  private commit() {
    try {
      localStorage.setItem(KEY_LEVEL, String(this.level_));
      localStorage.setItem(KEY_MUTE, String(this.muted_));
    } catch {
      // see constructor
    }
    for (const fn of this.subs) fn();
  }
}
