// The movie page (app/swf.html): every converted Flash movie of every project (GET /api/swf), to see how the
// conversion went. A movie plays alone, without a project edit: its frames to play (`playRange`) from the movie folder,
// with its mixed sound (sound.webm) as the clock, drawn by the GPU renderer (swfkit/gpu.ts) or the Canvas2D reference
// (swfkit/draw.ts). Live playback does not wait for video decode: it shows the newest decoded frame, as the studio does.
// When `pve swf oracle` wrote the Flash Player frames of the movie, View shows them in place of the pve frame or next
// to it, at the same place and size. ?m=<project>/<name> opens a movie. Keys: Space play/pause, Left/Right 5 s,
// Up/Down the movie before/after, F pve / Flash Player.
import '../ui/soulwindow';
import * as THREE from 'three';
import { SOUND_FILE, type Rgba } from 'swfkit/format/doc';
import { FSPass } from '@pve/engine/gl';
import { SwfRenderer } from 'swfkit/draw';
import { fitView } from 'swfkit/geom';
import { SwfGpuRenderer } from 'swfkit/gpu';
import { loadSwfMovie, videoFrames, type SwfMedia } from 'swfkit/library';
import { clipPlayback, frameAt, type SwfPlayer } from 'swfkit/play';
import { fmtTime, ICON, timeSeek } from '../ui/fs-controls';
import type { SwfMovieSummary } from './movies';

const W = 1920, H = 1080;
const BG: Rgba = [0, 0, 0, 255];
/** Video frames decoded ahead of the shown one during playback. */
const VIDEO_AHEAD = 3;

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);

const gpuCanvas = $<HTMLCanvasElement>('c-gpu');
const c2d = $<HTMLCanvasElement>('c-2d');
const ctx2d = c2d.getContext('2d')!;
const oracleCanvas = $<HTMLCanvasElement>('c-oracle');
const ctxOracle = oracleCanvas.getContext('2d')!;
const viewBox = gpuCanvas.parentElement!;
const viewSel = $<HTMLSelectElement>('view');
const status = $('status');
const list = $<HTMLUListElement>('list');
const filter = $<HTMLInputElement>('filter');
const rendererSel = $<HTMLSelectElement>('renderer');
const autoNext = $<HTMLInputElement>('auto-next');
const btnPlay = $<HTMLButtonElement>('btn-play');

const gl = new THREE.WebGLRenderer({ canvas: gpuCanvas, antialias: false, alpha: false });
gl.setPixelRatio(1);
gl.setSize(W, H, false);
const out = new THREE.WebGLRenderTarget(W, H, { type: THREE.HalfFloatType, depthBuffer: false });
// the renderer writes linear colour with straight alpha; the screen takes sRGB over black
const screen = new FSPass(/* glsl */ `
uniform sampler2D src;
void main() {
  vec4 c = texture(src, vUv);
  vec3 l = clamp(c.rgb, 0.0, 1.0);
  vec3 s = mix(l * 12.92, 1.055 * pow(l, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, l));
  fragColor = vec4(s * c.a, 1.0);
}`, { src: { value: out.texture } });

interface Open {
  movie: SwfMovieSummary;
  player: SwfPlayer;
  offset: number;
  media: SwfMedia;
  view: { a: number; b: number; c: number; d: number; tx: number; ty: number };
  /** The stage in twips. */
  stage: { x: number; y: number; width: number; height: number };
  px: number;
  gpu: SwfGpuRenderer | null;
  ref: SwfRenderer | null;
  audio: HTMLAudioElement | null;
  /** Video streams with a decode under way. */
  decoding: Set<number>;
}

let movies: SwfMovieSummary[] = [];
let shown: SwfMovieSummary[] = [];
let open: Open | null = null;
let loadSeq = 0;
let playing = false;
/** Without sound: song time at `clockAt` (performance.now ms). */
let clockT = 0, clockAt = 0;
let lastTick = -1;
/** The tick of the Flash Player frame asked for last. */
let oracleTick = -1;
let frameTimes: number[] = [];
let renderMs = 0;

const duration = () => (open ? open.movie.play.frames / open.movie.fps : 0);
const keyOf = (m: SwfMovieSummary) => `${m.project}/${m.name}`;

const seek = timeSeek({ id: 'seek', onSeek: (t) => setTime(t), onScrubStart: () => {}, onScrubEnd: () => {} });
$('controls').prepend(seek.el);
$('btn-prev').innerHTML = ICON.prev;
$('btn-next').innerHTML = ICON.next;

function showStatus(text: string, error = false) {
  status.textContent = text;
  status.classList.toggle('error', error);
  status.hidden = !text;
}

function tags(m: SwfMovieSummary): string {
  const t: string[] = [`${fmtTime(m.play.frames / m.fps)}`, `${m.fps} fps`, `${m.stage[0]}x${m.stage[1]}`];
  if (m.video) t.push('<span class="swf-tag-warn">video</span>');
  if (m.held) t.push('<span class="swf-tag-warn">held</span>');
  if (!m.sound) t.push('<span class="swf-tag-err">silent</span>');
  if (m.warnings.length) t.push(`<span class="swf-tag-err">${m.warnings.length} warn</span>`);
  return t.join('<span>&middot;</span>');
}

function matches(m: SwfMovieSummary, q: string): boolean {
  return q.split(/\s+/).filter(Boolean).every((w) => {
    if (w === 'video') return m.video;
    if (w === 'held') return m.held;
    if (w === 'silent') return !m.sound;
    if (w === 'warn') return m.warnings.length > 0;
    return `${m.project} ${m.name} ${m.file}`.toLowerCase().includes(w);
  });
}

function renderList() {
  const q = filter.value.trim().toLowerCase();
  shown = movies.filter((m) => matches(m, q));
  list.innerHTML = shown.map((m, i) => `<li class="swf-item" data-i="${i}" ${open && keyOf(open.movie) === keyOf(m) ? 'aria-current="true"' : ''}>
    <span class="swf-item-name" title="${esc(m.file)}">${esc(m.name)}</span>
    <span class="swf-item-meta"><span>${esc(m.project)}</span><span>&middot;</span>${tags(m)}</span></li>`).join('');
  $('count').textContent = `${shown.length} of ${movies.length} movies`;
}

function renderInfo(o: Open) {
  const m = o.movie;
  const unsupported = (o.gpu ?? o.ref)?.unsupported ?? [];
  const rows: [string, string][] = [
    ['File', m.file],
    ['Folder', m.url],
    ['Stage', `${m.stage[0]} x ${m.stage[1]} px, ${m.fps} fps, ${m.frames} root frames, ${m.characters} characters`],
    ['Plays', m.held ? `root holds on frame ${m.play.to} for ${m.play.frames} frames (a clip plays the movie)` : `root frames ${m.play.from}..${m.play.to} (${m.play.frames} frames)`],
    ['Sound', m.sound ? 'sound.webm (streams and event sounds, mixed)' : 'none'],
    ['Video', m.video ? 'embedded video: pixels, not editable art' : 'none'],
    ['Not drawn', unsupported.length ? unsupported.join(', ') : 'nothing'],
    ['Warnings', m.warnings.length ? m.warnings.join('\n') : 'none'],
  ];
  $('info').innerHTML = rows.map(([k, v]) => `<dt>${k}</dt><dd>${esc(v).replaceAll('\n', '<br>')}</dd>`).join('');
}

function close() {
  if (!open) return;
  open.audio?.pause();
  open.audio?.removeAttribute('src');
  open.gpu?.dispose();
  for (const v of open.media.videos.values()) v.dispose();
  open = null;
}

async function openMovie(m: SwfMovieSummary) {
  const seq = ++loadSeq;
  setPlaying(false);
  close();
  history.replaceState(null, '', `?m=${encodeURIComponent(keyOf(m))}`);
  $('title').textContent = `${m.project} / ${m.name}`;
  renderList();
  showStatus('Loading...');
  try {
    const { doc, media } = await loadSwfMovie(m.url);
    if (seq !== loadSeq) { for (const v of media.videos.values()) v.dispose(); return; }
    const pb = clipPlayback(doc);
    const view = fitView(doc.stage, W, H);
    const o: Open = { movie: m, player: pb.player, offset: pb.offset, media, view, stage: doc.stage, px: view.a * 20, gpu: null, ref: null, audio: null, decoding: new Set() };
    if (rendererSel.value === '2d') o.ref = new SwfRenderer(pb.player, media);
    else {
      o.gpu = new SwfGpuRenderer(gl, pb.player, media, W, H);
      o.gpu.warm();
    }
    if (m.sound) {
      o.audio = new Audio(`${m.url}${SOUND_FILE}`);
      o.audio.preload = 'auto';
      o.audio.onended = () => ended();
    }
    open = o;
    seek.setSong(duration(), []);
    clockT = 0;
    lastTick = -1;
    applyView();
    showStatus('');
    renderInfo(o);
    draw(0, true);
  } catch (e) {
    if (seq === loadSeq) showStatus(String((e as Error).message ?? e), true);
  }
}

function time(): number {
  if (!open) return 0;
  if (!playing) return clockT;
  if (open.audio) return open.audio.currentTime;
  return clockT + (performance.now() - clockAt) / 1000;
}

function setTime(t: number) {
  t = Math.min(Math.max(0, t), duration());
  clockT = t;
  clockAt = performance.now();
  if (open?.audio) open.audio.currentTime = t;
  if (!playing) draw(t, true);
}

function setPlaying(on: boolean) {
  if (on && !open) return;
  if (on && time() >= duration() - 1e-3) setTime(0);
  // the clock keeps the time it reached
  clockT = time();
  clockAt = performance.now();
  playing = on;
  if (open?.audio) {
    if (on) void open.audio.play().catch((e: unknown) => showStatus(`Sound: ${String(e)}`, true));
    else { open.audio.pause(); clockT = open.audio.currentTime; }
  }
  btnPlay.innerHTML = on ? ICON.pause : ICON.play;
  frameTimes = [];
}

function ended() {
  if (!open) return;
  setPlaying(false);
  clockT = duration();
  if (autoNext.checked) step(1);
}

function step(d: number) {
  if (!shown.length) return;
  const i = open ? shown.findIndex((m) => keyOf(m) === keyOf(open!.movie)) : -1;
  const next = shown[(i + d + shown.length) % shown.length]!;
  void openMovie(next).then(() => { if (autoNext.checked && d === 1) setPlaying(true); });
}

/** Decodes the video frames of tick `tick` and a few after it; a stream with a decode under way waits for it. */
function feedVideo(o: Open, tick: number, wait: boolean) {
  if (!o.media.videos.size) return Promise.resolve();
  const need = new Map<number, Set<number>>();
  const last = o.offset + o.movie.play.frames - 1;
  for (let k = tick; k <= Math.min(last, tick + (wait ? 0 : VIDEO_AHEAD)); k++) videoFrames(o.player.doc, o.player.at(k), need);
  return Promise.all([...need].map(async ([id, ns]) => {
    const v = o.media.videos.get(id);
    if (!v || (!wait && o.decoding.has(id))) return;
    o.decoding.add(id);
    try { await v.load([...ns]); } finally { o.decoding.delete(id); }
  }));
}

function draw(t: number, still: boolean) {
  const o = open;
  if (!o) return;
  const tick = o.offset + Math.min(frameAt(t, o.movie.fps), o.movie.play.frames - 1);
  if (still) {
    // a paused frame waits for its video frames, then draws once more
    void feedVideo(o, tick, true).then(() => { if (open === o && !playing) paint(o, tick); });
  } else void feedVideo(o, tick, false);
  if (tick === lastTick && !still && !o.media.videos.size) return;
  paint(o, tick);
}

function paint(o: Open, tick: number) {
  const t0 = performance.now();
  if (o.gpu) {
    o.gpu.begin(BG);
    o.gpu.draw(tick, o.view, o.px);
    o.gpu.end(out);
    screen.render(gl, null);
  } else if (o.ref) {
    ctx2d.setTransform(1, 0, 0, 1, 0, 0);
    ctx2d.fillStyle = 'black';
    ctx2d.fillRect(0, 0, W, H);
    o.ref.draw(ctx2d, tick, o.view, o.px);
  }
  renderMs = performance.now() - t0;
  lastTick = tick;
  const k = tick - o.offset;
  $('frame').textContent = `frame ${k + 1} / ${o.movie.play.frames} (root ${o.player.at(tick).frame + 1})${oracleNote(o, tick)}`;
  paintOracle(o, tick);
}

/** The view that can show: pve alone when the movie has no Flash Player frames. */
function viewOf(o: Open): string {
  return o.movie.oracle ? viewSel.value : 'pve';
}

function applyView() {
  const o = open;
  const v = o ? viewOf(o) : 'pve';
  viewBox.dataset.view = v;
  viewSel.disabled = !o?.movie.oracle;
  gpuCanvas.hidden = !o?.gpu || v === 'flash';
  c2d.hidden = !o?.ref || v === 'flash';
  oracleCanvas.hidden = v === 'pve';
  oracleTick = -1;
  if (o && lastTick >= 0) paint(o, lastTick);
}

function oracleNote(o: Open, tick: number): string {
  const or = o.movie.oracle;
  if (!or || viewOf(o) === 'pve') return '';
  return tick >= or.from && tick <= or.to ? ` · Flash Player tick ${tick}` : ` · no Flash Player frame (ticks ${or.from}..${or.to})`;
}

function clearOracle() {
  ctxOracle.fillStyle = 'black';
  ctxOracle.fillRect(0, 0, W, H);
}

/** Draws the Flash Player frame of tick `tick` where the pve frame shows the stage. */
function paintOracle(o: Open, tick: number) {
  const or = o.movie.oracle;
  if (!or || viewOf(o) === 'pve' || tick === oracleTick) return;
  oracleTick = tick;
  if (tick < or.from || tick > or.to) { clearOracle(); return; }
  const img = new Image();
  img.onload = () => {
    if (open !== o || oracleTick !== tick) return;
    clearOracle();
    const s = o.view.a;
    ctxOracle.drawImage(img, (W - o.stage.width * s) / 2, (H - o.stage.height * s) / 2, img.width * 20 * s, img.height * 20 * s);
  };
  // a tick that Flash Player did not post (pve swf oracle lists them as missing) shows black
  img.onerror = () => { if (open === o && oracleTick === tick) clearOracle(); };
  img.src = `${or.url}${tick}.png`;
}

function loop(now: number) {
  requestAnimationFrame(loop);
  if (!open) return;
  const t = time();
  if (playing) {
    if (!open.audio && t >= duration()) ended();
    else draw(t, false);
    frameTimes.push(now);
    while (frameTimes.length > 1 && now - frameTimes[0]! > 1000) frameTimes.shift();
    $('mon-fps').textContent = frameTimes.length > 1 ? `${((frameTimes.length - 1) * 1000 / (now - frameTimes[0]!)).toFixed(1)} FPS` : '';
  }
  $('mon-ms').textContent = `${renderMs.toFixed(1)} ms`;
  seek.setTime(t);
  $('time').textContent = `${fmtTime(t)} / ${fmtTime(duration())}`;
}

list.addEventListener('click', (e) => {
  const li = (e.target as HTMLElement).closest<HTMLElement>('.swf-item');
  const m = li ? shown[Number(li.dataset.i)] : undefined;
  if (m) void openMovie(m);
});
filter.addEventListener('input', renderList);
rendererSel.addEventListener('change', () => {
  if (!open) return;
  const t = time(), was = playing;
  void openMovie(open.movie).then(() => { setTime(t); if (was) setPlaying(true); });
});
viewSel.addEventListener('change', applyView);
btnPlay.addEventListener('click', () => setPlaying(!playing));
$('btn-prev').addEventListener('click', () => step(-1));
$('btn-next').addEventListener('click', () => step(1));
addEventListener('keydown', (e) => {
  if (e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement) return;
  if (e.key === ' ') setPlaying(!playing);
  else if (e.key === 'ArrowLeft') setTime(time() - 5);
  else if (e.key === 'ArrowRight') setTime(time() + 5);
  else if (e.key === 'ArrowUp') step(-1);
  else if (e.key === 'ArrowDown') step(1);
  else if (e.key === 'f' && open?.movie.oracle) {
    viewSel.value = viewSel.value === 'flash' ? 'pve' : 'flash';
    applyView();
  } else return;
  e.preventDefault();
});

btnPlay.innerHTML = ICON.play;
requestAnimationFrame(loop);
try {
  const res = await fetch('/api/swf');
  const body = (await res.json()) as SwfMovieSummary[] | { error: string };
  if (!Array.isArray(body)) throw new Error(body.error);
  movies = body;
  renderList();
  const want = new URLSearchParams(location.search).get('m');
  const first = movies.find((m) => keyOf(m) === want) ?? movies[0];
  if (first) await openMovie(first);
  else showStatus('No converted movies: run pve swf import or pve swf init.');
} catch (e) {
  showStatus(`GET /api/swf: ${String((e as Error).message ?? e)}`, true);
}
