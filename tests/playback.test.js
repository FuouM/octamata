// Run with bun test tests/playback.test.js. Keep media clocks deterministic.
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { StudioAudioEngine } from '../app/src/ui/audio.ts';

let element, context, starts, original;
class Media extends EventTarget {
  paused = true;
  currentTime = 0;
  duration = 42;
  src = '';
  constructor() { super(); element = this; }
  async play() { this.paused = false; }
  pause() { this.paused = true; }
}
class Context {
  state = 'running';
  currentTime = 0;
  constructor() { context = this; }
  createGain() {
    return { connect() {}, gain: { setValueAtTime() {}, cancelScheduledValues() {}, linearRampToValueAtTime() {} } };
  }
  createBufferSource() {
    return { connect() {}, disconnect() {}, start() { starts++; }, stop() {}, playbackRate: { setValueAtTime() {} } };
  }
  async decodeAudioData() { return { duration: 42 }; }
  async close() {}
}
beforeEach(() => {
  starts = 0;
  const mocks = { window: globalThis, Audio: Media, AudioContext: Context, fetch: async () => new Response('mix') };
  original = Object.keys(mocks).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]);
  Object.assign(globalThis, mocks);
});
afterEach(() => {
  for (const [key, descriptor] of original) {
    if (descriptor) Object.defineProperty(globalThis, key, descriptor);
    else delete globalThis[key];
  }
});

test('native audio starts inside the gesture and the clock advances even without seeked', async () => {
  const audio = new StudioAudioEngine('mix', undefined, undefined, undefined, true);
  audio.seek(11);
  const starting = audio.play();
  expect(element.paused).toBe(false);
  await starting;
  element.currentTime = 11.74;
  expect(audio.currentTime).toBe(11.74);
  audio.pause();
  element.play = async () => { throw new DOMException('interrupted', 'AbortError'); };
  await expect(audio.play()).rejects.toThrow('interrupted');
  expect(audio.playing).toBe(false);
});

test('a delayed resume cannot restart audio after pause', async () => {
  const audio = new StudioAudioEngine('mix');
  await audio.ready;
  expect(element.src).toBe('');
  context.state = 'suspended';
  const resumed = Promise.withResolvers();
  context.resume = () => resumed.promise;
  const starting = audio.play();
  audio.pause();
  resumed.resolve();
  await starting;
  expect(starts).toBe(0);
});

test('looping follows the audio clock even if no frame renders across the boundary', async () => {
  const audio = new StudioAudioEngine('mix');
  await audio.ready;
  audio.setLoop([0, 42]);
  await audio.play();
  context.currentTime = 42.75;
  expect(audio.currentTime).toBe(.75);
  expect(starts).toBe(1);
  audio.setLoop(null);
  context.currentTime = 43;
  expect(audio.currentTime).toBe(1);
  audio.pause();
});

test('stalled decode falls back once, then reports a native media failure', async () => {
  const late = Promise.withResolvers();
  const audio = new StudioAudioEngine('mix', undefined, undefined, undefined, false, 30);
  context.decodeAudioData = () => late.promise;
  await audio.ready;
  expect(element.src).toBe('mix');
  late.resolve({ duration: 90 });
  await Bun.sleep(1);
  expect(audio.duration).toBe(42);
  await audio.play();
  let reported;
  audio.onPlaybackError = e => { reported = e; };
  element.error = new Error('interrupted');
  element.dispatchEvent(new Event('error'));
  expect(reported).toBe(element.error);
  expect(audio.playing).toBe(false);
});
