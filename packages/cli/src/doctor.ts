// pve doctor (DESIGN 8.2): the toolchain that the commands need, and what this machine's GPU supports.
// It starts each tool as `pve render` starts it: the same Chrome (PVE_CHROME), the same Vite command, and a short
// encode with the encoder of the render.
import { lstatSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright-core';
import { ANGLE, angleOf, APP, chromeArgs, gpuInfo, REVIEW_ANGLE, ROOT, VITE_CMD } from './browser';
import { vram } from './serve';
import { chromeLaunch, launchExcerpt } from './chrome';
import { probeEncoder, type Encoder } from './render';

export interface Finding {
  name: string;
  ok: boolean;
  detail: string;
}

function run(cmd: string[], cwd?: string): { ok: boolean; out: string } {
  try {
    const r = Bun.spawnSync(cmd, { cwd, stdout: 'pipe', stderr: 'pipe', timeout: 60_000 });
    return { ok: r.exitCode === 0, out: r.stdout.toString() + r.stderr.toString() };
  } catch (e) {
    return { ok: false, out: e instanceof Error ? e.message : String(e) };
  }
}

export interface DoctorOptions {
  /** The encoder to check with a short encode, as `pve render --encoder` (default nvenc, the default of render). */
  encoder?: Encoder;
}

export async function doctor(o: DoctorOptions = {}): Promise<Finding[]> {
  const encoder = o.encoder ?? 'nvenc';
  const out: Finding[] = [{ name: 'bun', ok: true, detail: Bun.version }];

  const ff = run(['ffmpeg', '-hide_banner', '-version']);
  if (!ff.ok) out.push({ name: 'ffmpeg', ok: false, detail: `not found on PATH: ${ff.out.trim().split('\n')[0]}` });
  else {
    const enc = run(['ffmpeg', '-hide_banner', '-encoders']).out;
    const missing = ['libx264', 'aac'].filter((e) => !new RegExp(`\\s${e}\\s`).test(enc));
    out.push({ name: 'ffmpeg', ok: !missing.length, detail: `${ff.out.split('\n')[0]!.trim()}${missing.length ? `; missing encoders: ${missing.join(', ')}` : '; libx264, aac'}` });
    out.push(encoderFinding(encoder));
  }
  // verify-export and first-frame read files with ffprobe
  const fp = run(['ffprobe', '-hide_banner', '-version']);
  out.push(fp.ok
    ? { name: 'ffprobe', ok: true, detail: fp.out.split('\n')[0]!.trim() }
    : { name: 'ffprobe', ok: false, detail: `not found on PATH: ${fp.out.trim().split('\n')[0]}. Install it with ffmpeg` });

  let launch: ReturnType<typeof chromeLaunch> | null = null;
  try {
    launch = chromeLaunch();
  } catch (e) {
    out.push({ name: 'chrome', ok: false, detail: e instanceof Error ? e.message : String(e) });
  }
  if (launch) {
    try {
      const browser = await chromium.launch({ ...launch, headless: true, args: chromeArgs() });
      try {
        const page = await browser.newPage();
        const g = await gpuInfo(page);
        out.push({ name: 'chrome', ok: true, detail: `${browser.version()} headless, ${chromeArgs()[0]}${'executablePath' in launch ? `, PVE_CHROME ${launch.executablePath}` : ''}` });
        out.push({ name: 'gpu', ok: true, detail: g.gpu });
        out.push({ name: 'timer query', ok: g.timerQuery, detail: g.timerQuery ? 'EXT_disjoint_timer_query_webgl2: benchmarks measure GPU time (timer-query)' : 'no EXT_disjoint_timer_query_webgl2: pve bench and pve render cannot measure GPU time' });
      } finally {
        await browser.close();
      }
    } catch (e) {
      const why = launchExcerpt(e instanceof Error ? e.message : String(e));
      const fix = process.env.PVE_CHROME ? 'Check the Chrome at PVE_CHROME' : 'Install Google Chrome, or set PVE_CHROME to a Chrome or Chromium executable';
      out.push({ name: 'chrome', ok: false, detail: `Chrome does not start: ${why}. ${fix}` });
    }
  }

  out.push(angleFinding());
  const v = vram();
  if (v) out.push({ name: 'vram', ok: v.used < 0.9 * v.total, detail: `${v.used} of ${v.total} MiB in use${v.used < 0.9 * v.total ? '' : ': the GPU is almost full. pve serve status lists the warm pages; pve serve stop frees them'}` });

  const link = path.join(ROOT, 'packages/core/node_modules/lyricsync');
  try {
    const target = realpathSync(link);
    const isLink = lstatSync(link).isSymbolicLink();
    Bun.resolveSync('lyricsync/song-folder', path.join(ROOT, 'packages/core'));
    out.push({ name: 'lyric-sync', ok: isLink, detail: `${isLink ? 'linked' : 'a copy, not a link'}: ${target}` });
  } catch (e) {
    out.push({ name: 'lyric-sync', ok: false, detail: `lyricsync does not resolve (${e instanceof Error ? e.message.split('\n')[0] : e}). Run bun link in Lyric-Sync/packages/lyricsync, then bun install here` });
  }

  try {
    const pkg = Bun.resolveSync('vite/package.json', APP);
    const version: string = (await Bun.file(pkg).json()).version;
    // the command that the commands start Vite with (browser.ts ensureServer)
    const v = run([...VITE_CMD, '--version'], APP);
    const cmd = `bun ${VITE_CMD.slice(1).join(' ')}`;
    out.push(v.ok
      ? { name: 'vite', ok: true, detail: `${version}, starts with ${cmd}` }
      : { name: 'vite', ok: false, detail: `${version} resolves, but ${cmd} --version fails in app/: ${v.out.trim().split('\n')[0]}` });
  } catch {
    out.push({ name: 'vite', ok: false, detail: 'vite does not resolve from app/: run bun install' });
  }
  return out;
}

/** The ANGLE backends of the commands: the review commands, and the goldens, benchmarks and renders. */
export function angleFinding(): Finding {
  const review = process.env.PVE_ANGLE ?? REVIEW_ANGLE[process.platform] ?? angleOf();
  const exact = process.env.PVE_ANGLE ?? ANGLE[process.platform] ?? 'default';
  const slow = exact === 'd3d11' ? '. D3D11 compiles large shaders through FXC (minutes on a first run, then cached in the profile)' : '';
  return { name: 'angle', ok: true, detail: `review commands (still, look, probe, board, rig, ...): ${review}; golden, bench, perf, render, rig regress: ${exact}${slow}` };
}

/** The short encode of `encoder` (`probeEncoder`). When it fails, the detail names the other encoder if that one encodes. */
export function encoderFinding(encoder: Encoder, ffmpeg: readonly string[] = ['ffmpeg']): Finding {
  const name = `encoder ${encoder}`;
  const p = probeEncoder({ encoder }, ffmpeg);
  if (p.ok) return { name, ok: true, detail: `${p.detail} (pve render --encoder ${encoder})` };
  const other: Encoder = encoder === 'nvenc' ? 'x264' : 'nvenc';
  const alt = probeEncoder({ encoder: other }, ffmpeg);
  return { name, ok: false, detail: `${p.detail}. ${alt.ok ? `${alt.detail}: render with --encoder ${other}, or check with pve doctor --encoder ${other}` : `${alt.detail} too`}` };
}
