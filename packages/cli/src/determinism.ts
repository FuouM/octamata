// pve determinism: seek determinism on a project. N seeded random times rendered in time order, then in a seeded shuffled order.
// Each time must give the same pixels both times (SHA-256 of the engine's RGBA readback). A time whose hashes differ is rendered again on a new
// page (in time order, then in the shuffled order) and the two pictures are compared: more than 1 level of difference is a difference.
//
// The check runs at two precisions of the lit HDR targets (packages/engine/src/litview.ts):
//   float  32-bit. A difference here is a true order fault (a frame reads state that another frame left): the check fails.
//   half   16-bit, the precision of the renders. The GPU does not always round an additive blend the same way at 16 bits, so a frame can
//          differ by one dither step from one render to the next. With `--precision both` (the default) a difference here, at a time that
//          is right at 32 bits, is reported as a precision difference and does not fail the check. With `--precision half` alone it fails
//          (the command cannot tell it from an order fault).
// To find the cause of a difference: pve order -p <id> <time> --seed <seed> --chain [--precision float] (see `pve order --help`).
import { existsSync } from 'node:fs';
import path from 'node:path';
import { closure } from '@pve/core/versions';
import { mulberry32 } from '@pve/engine/util';
import { ROOT, withPages, type Pages, type PveWindow } from './browser';
import { changedPaths } from './commit';
import type { Project } from './project';

/** Sources that every clip runs: a change in them touches every clip. */
const SHARED = ['packages/engine/', 'packages/core/', 'app/src/', 'app/index.html'];

/**
 * The clips that the changes of the work tree (git status, without .pveignore) can touch. A change in the engine, the core or
 * the app, in a project file that is not a module or a markdown file (video.json, the song data, an asset), or in the overlay
 * scene touches every clip. A change in a project module touches the clips whose scene imports it (directly or through other
 * modules), and the clips under an Over transition whose scene imports it.
 */
export function changedClips(p: Project): string[] {
  const own = path.relative(ROOT, p.dir).replaceAll('\\', '/');
  const files = changedPaths(ROOT, ['.']);
  const all = p.resolved.clips.map((c) => c.id);
  if (files.some((f) => SHARED.some((s) => f.startsWith(s)))) return all;
  const mine = new Set(files.filter((f) => f.startsWith(`${own}/`)).map((f) => path.resolve(ROOT, f)));
  if ([...mine].some((f) => !/\.(ts|md)$/.test(f))) return all;
  // a scene that is not a project file (an engine scene such as swf) changes with the engine only
  const touched = (scene: string | undefined) => {
    const file = scene && path.join(p.dir, 'video/scenes', `${scene}.ts`);
    return !!file && existsSync(file) && closure(file).some((f) => mine.has(f));
  };
  if (touched(p.resolved.overlay)) return all;
  const over = p.resolved.transitions.filter((t) => touched(t.scene));
  return p.resolved.clips.filter((c) => touched(c.scene) || over.some((t) => t.end > c.start && t.start < c.end)).map((c) => c.id);
}

/**
 * The times of the determinism check: `n` seeded random times in time order, and the same times shuffled. With `ranges`
 * ([start, end) of clips) the times fall in those ranges only, spread over their total length.
 */
export function seededTimes(seed: number, n: number, duration: number, ranges?: [number, number][]): { times: number[]; shuffled: number[] } {
  const rand = mulberry32(seed);
  const spans = ranges?.length ? ranges : [[0, duration] as [number, number]];
  const total = spans.reduce((s, [a, b]) => s + (b - a), 0);
  const at = (u: number) => {
    let x = u * total;
    for (const [a, b] of spans) {
      if (x < b - a) return a + x;
      x -= b - a;
    }
    return spans[spans.length - 1]![0];
  };
  const times = Array.from({ length: n }, () => Math.round(at(rand()) * 1000) / 1000).sort((a, b) => a - b);
  const shuffled = [...times];
  for (let i = shuffled.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [shuffled[i], shuffled[j]] = [shuffled[j]!, shuffled[i]!];
  }
  return { times, shuffled };
}

export type Precision = 'both' | 'float' | 'half';
type Hdr = 'half' | 'float';
interface Diff { t: number; maxDiff: number; count: number }

export interface DeterminismOptions {
  project: string;
  n: number;
  seed: number;
  precision: Precision;
  /** The clips of the check: the page loads only these, and the times fall in their ranges. Absent: every clip. */
  clips?: { ids: string[]; ranges: [number, number][] };
}

/** The times whose picture differs by more than 1 level between the two orders, at one precision. */
async function check(pages: Pages, o: DeterminismOptions, hdr: Hdr): Promise<Diff[]> {
  const first = await pages.open({ hdr });
  const { page } = first;
  const duration = await page.evaluate(() => (window as unknown as PveWindow).__pve!.duration);
  const { times, shuffled } = seededTimes(o.seed, o.n, duration, o.clips?.ranges);
  const renderPass = (order: number[]) => page.evaluate(async (order) => {
    const p = (window as unknown as PveWindow).__pve!;
    const hashes: string[] = [];
    for (const t of order) {
      await p.still(t, 1, 0.5);
      const px = await p.engine.readPixelsAsync();
      hashes.push(Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', px)), (b) => b.toString(16).padStart(2, '0')).join(''));
    }
    return hashes;
  }, order);
  const t0 = performance.now();
  const inOrder = await renderPass(times);
  const byTime = new Map(times.map((t, i) => [t, inOrder[i]!]));
  const again = await renderPass(shuffled);
  const suspects = [...new Set(shuffled.filter((t, i) => again[i]! !== byTime.get(t)!))].sort((a, b) => a - b).slice(0, 40);
  const bad: Diff[] = [];
  if (suspects.length) {
    // a new page: the pictures of the suspects in time order are the reference; then the whole shuffled order again
    const second = await pages.open({ hdr });
    try {
      const diffs = await second.page.evaluate(async ({ suspects, shuffled }) => {
        const p = (window as unknown as PveWindow).__pve!;
        const ref = new Map<number, Uint8Array>();
        for (const t of suspects) {
          await p.still(t, 1, 0.5);
          ref.set(t, new Uint8Array(await p.engine.readPixelsAsync()).slice());
        }
        const out: { t: number; maxDiff: number; count: number }[] = [];
        for (const t of shuffled) {
          await p.still(t, 1, 0.5);
          const a = ref.get(t);
          if (!a) continue;
          const b = new Uint8Array(await p.engine.readPixelsAsync());
          let maxDiff = 0, count = 0;
          for (let j = 0; j < a.length; j += 4) {
            const m = Math.max(Math.abs(a[j]! - b[j]!), Math.abs(a[j + 1]! - b[j + 1]!), Math.abs(a[j + 2]! - b[j + 2]!));
            if (m > maxDiff) maxDiff = m;
            if (m > 0) count++;
          }
          out.push({ t, maxDiff, count });
        }
        return out;
      }, { suspects, shuffled });
      diffs.sort((a, b) => a.t - b.t);
      const rounding = diffs.filter((d) => d.maxDiff <= 1);
      for (const d of diffs) {
        if (d.maxDiff > 1) { bad.push(d); console.log(`${hdr}  t=${d.t.toFixed(3)}  differs: maxDiff=${d.maxDiff}, differing px=${d.count}`); }
      }
      if (rounding.length) console.log(`${hdr}  ${rounding.length} times differ by 1 level only (GPU float rounding, at most ${Math.max(...rounding.map((d) => d.count))} px): ${rounding.slice(0, 8).map((d) => d.t.toFixed(3)).join(' ')}${rounding.length > 8 ? ' ...' : ''}`);
    } finally {
      await pages.close(second);
    }
  }
  console.log(`${hdr}  ${o.n} times (seed ${o.seed}, duration ${duration.toFixed(2)} s), ${new Set(inOrder).size} distinct frames, ${bad.length} different, ${((performance.now() - t0) / 1000).toFixed(1)} s`);
  await pages.close(first);
  return bad;
}

/** Runs the check and prints the report. Returns true when no frame depends on the frames before it. */
export async function runDeterminism(o: DeterminismOptions): Promise<boolean> {
  if (o.clips) console.log(`clips ${o.clips.ids.join(', ')}`);
  const failed = await withPages(o.project, o.clips ? { only: o.clips.ids.join(',') } : {}, async (pages) => {
    const float = o.precision === 'half' ? [] : await check(pages, o, 'float');
    const half = o.precision === 'float' ? [] : await check(pages, o, 'half');
    // a difference at 32 bits is an order fault. A difference at 16 bits only is the blend rounding of the GPU, when the 32-bit pass ran
    const precision = o.precision === 'both' ? half.filter((d) => !float.some((f) => f.t === d.t)) : [];
    const faults = o.precision === 'half' ? half : float;
    for (const d of faults) console.log(`FAIL  t=${d.t.toFixed(3)}  the frame depends on the frames before it (maxDiff=${d.maxDiff}, ${d.count} px)`);
    if (precision.length) console.log(`precision: ${precision.length} frames differ at 16 bits and not at 32 bits (max diff ${Math.max(...precision.map((d) => d.maxDiff))}): the blend rounding of the GPU, not an order fault`);
    return faults.length > 0;
  });
  console.log(failed ? 'determinism: FAIL' : 'determinism: pass');
  return !failed;
}
