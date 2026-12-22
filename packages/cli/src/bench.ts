// pve bench (DESIGN 12): runs the GPU benchmarks in headless Chrome (window.__pve.bench) and appends one
// line per benchmark to out/bench/results.jsonl, or with --record to the tracked bench/results.jsonl.
//   no names:        every engine effect and every clip of the project (the reference workload on pdoom_original)
//   clip ids:        scene.<clip> of those clips only (the page loads only them)
//   other names:     the benchmarks whose id contains the name (`post`, `lines.10k`)
import path from 'node:path';
import type { BenchOptions, BenchRecord } from '@pve/engine/bench/types';
import { addBoard, BOARD_T0 } from './board';
import { chromeVersion, withPages, type PveWindow } from './browser';
import { table } from './out';
import { appendRecords, compare, formatCompare, gitState, LOCAL_RESULTS, machine, RESULTS } from './records';

/** Median scene cost at preview scale for 60 fps live preview (DESIGN 12.4). */
export const BUDGET_MS = 1000 / 60;

export interface BenchArgs {
  project: string;
  /** Clip ids of the project, and effect id parts. */
  names: string[];
  clipIds: string[];
  n?: number;
  scenes?: boolean;
  scale?: number;
  dry?: boolean;
  compareRef?: string;
  out?: string;
  /** Append to the tracked bench/results.jsonl (a reference run), not to the local out/bench/results.jsonl. */
  record?: boolean;
  /** Scene files that video.json does not name (pve board scenes): `src` is the path on the dev server. */
  boards?: { src: string; id: string }[];
}

export interface BenchRun {
  records: BenchRecord[];
  marks: number;
}

/** Runs the benchmarks and prints the table, the budget lines and the compare. Appends unless `dry`. */
export async function runBench(a: BenchArgs): Promise<BenchRun> {
  const boards = a.boards ?? [];
  const clips = a.names.filter((x) => a.clipIds.includes(x));
  const filter = [...a.names.map((x) => (clips.includes(x) ? `scene.${x}` : x)), ...boards.map((b) => `scene.${b.id}`)];
  const opts: BenchOptions = { n: a.n ?? 30, scenes: a.scenes ?? true, ...(filter.length ? { filter } : {}) };
  // only clips named: load only them (faster boot, no other scene compiles). Only boards named: load no clip.
  const only = boards.length && !clips.length ? 'none' : clips.length && clips.length === a.names.length ? clips.join(',') : undefined;
  const { commit, dirty } = gitState();
  const out = a.out ?? (a.record ? RESULTS : LOCAL_RESULTS);

  // withPages prints the browser log and fails on a page error before any record is made (a broken shader measures nothing)
  const { res, chrome } = await withPages(a.project, { scale: a.scale ?? 1, only }, async (pages) => {
    const { browser, page } = await pages.open();
    // boards: scene files that video.json does not name, each a one-second clip 10 s after the one before
    for (const [i, b] of boards.entries()) await addBoard(page, b.src, b.id, BOARD_T0 + 10 * i);
    const chrome = chromeVersion(browser);
    return { chrome, res: await page.evaluate((o) => (window as unknown as PveWindow).__pve!.bench(o), opts) };
  });
  if (!res.results.length) throw new Error(`no benchmark matches ${a.names.join(', ') || '(all)'}`);
  const ts = new Date().toISOString();
  const records: BenchRecord[] = res.results.map((r) => ({ ...r, ts, commit, dirty, machine: machine(res.gpu, chrome), project: a.project, scale: res.scale }));

  console.log(`${res.gpu} | chrome ${chrome} | ${res.method} | scale ${res.scale} | ${a.project}`);
  console.log(table(
    records.map((r) => [r.id, r.method, String(r.n), r.medianMs.toFixed(3), r.p90Ms.toFixed(3), r.wallMedianMs.toFixed(3), r.compileMs.toFixed(3)]),
    ['id', 'method', 'n', 'median', 'p90', 'wall med', 'compile'],
  ));
  const scenes = records.filter((r) => r.kind === 'scene');
  if (scenes.length && res.scale === 1) {
    console.log(`\nbudget: median scene cost under ${BUDGET_MS.toFixed(1)} ms (60 fps preview)`);
    console.log(table(scenes.map((r) => [r.id, `${r.medianMs.toFixed(2)} ms`, `${((100 * r.medianMs) / BUDGET_MS).toFixed(0)} %`, r.medianMs > BUDGET_MS ? 'OVER BUDGET' : 'ok'])));
  }
  let marks = 0;
  if (a.compareRef) {
    const c = compare(a.compareRef, records);
    marks = c.rows.filter((r) => r.mark).length;
    console.log(`\n${formatCompare(a.compareRef, c)}`);
  }
  if (a.dry) console.log('dry run: nothing written');
  else {
    appendRecords(records, out);
    console.log(`appended ${records.length} lines to ${path.relative(process.cwd(), out)}`);
  }
  return { records, marks };
}
