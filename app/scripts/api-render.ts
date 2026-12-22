// `/api/project/<id>/render[/<sub>[/<action>]]` (no id: PVE_PROJECT): the render dialog of the studio.
// GET (or sub status, ?scale): the clips with their segment state (renderStatus) and the final MP4. POST cancel: stops the render.
// POST delete `{ clipId | all, scale }`: removes segment files of the master job at that scale, nothing else (no MP4). It is
// refused while a render runs. POST webcodecs/<action>: see api-webcodecs.ts.
// POST: starts `pve render --progress-json` and sends its progress lines to the page (event pve:render-progress). The output
// comes from renderOutput (@pve/core): the whole edit is the master, a loop range is a preview with its own file.
import { execSync } from 'node:child_process';
import { existsSync, readFileSync, rmSync, statSync } from 'node:fs';
import path from 'node:path';
import type { ViteDevServer } from 'vite';
import { isMasterScale, newRunId, renderMp4Name, renderName, renderOutput, resolveVideo, segmentName, segmentRecordName, TimingData, type ResolvedVideo, type VideoJson } from '@pve/core';
import { loadSong, type Song } from '@pve/core/load';
import { segmentSignatures } from '@pve/core/versions';
import { REPO, VIDEO_FILE, projectDir } from '@pve/core/projects';
import { clearSegments } from '@pve/core/renderfiles';
import { errorText, json, readBody, routeProject, type ApiHandler } from './api';
import { webcodecsApi } from './api-webcodecs';

const RENDER_ROUTE = /^\/api\/project(?:\/([^/?#]*))?\/render(?:\/([^/?#]+)(?:\/([^/?#]+))?)?(?:[?#].*)?$/;

interface ActiveRenderJob {
  proc: { pid: number; exited: Promise<number>; stdout: ReadableStream<Uint8Array>; kill: (signal?: number) => void };
  status: Record<string, unknown>;
}

/** The song and the edit of the project in `dir`, resolved on its song. */
async function resolvedProject(dir: string): Promise<{ song: Song; resolved: ResolvedVideo }> {
  const song = await loadSong(dir);
  const video = JSON.parse(readFileSync(path.join(dir, VIDEO_FILE), 'utf8')) as VideoJson;
  return { song, resolved: resolveVideo(video, new TimingData(song.timing)) };
}

/** The record of a segment (packages/cli/src/render.ts SegmentRecord): the fields that the status reads. */
interface SegmentRecord {
  fps: number;
  scale: number;
  signature: string | null;
}

function readRecord(file: string): SegmentRecord | null {
  try {
    return JSON.parse(readFileSync(file, 'utf8')) as SegmentRecord;
  } catch {
    return null;
  }
}

/** The message of a request for segments at a scale that has no master job. */
const NO_MASTER_SCALE = (scale: number) => `the master pipeline renders whole scales (1, 2): scale ${scale} has no segments`;

/**
 * The clips with the state of their segment at `scale`. done: the record of the segment has the signature of the current
 * code and data (segmentSignatures). stale: the signature differs. unknown: the segment has no record (a render of an
 * older pve) or its scene has no signature. pending: no segment. `allRendered` is true only when every segment is done.
 */
async function renderStatus(id: string, dir: string, scale = 1) {
  try {
    const { song, resolved } = await resolvedProject(dir);
    const fps = resolved.fps;
    // (a scale under 1 has no master job: its folder name would be the one of scale 1)
    const master = isMasterScale(scale);
    const out = path.join(dir, 'out/render', renderName(scale));
    const refs = resolved.clips.map((c) => ({ clip: c.id, f0: Math.round(c.start * fps), f1: Math.round(c.end * fps) }));
    const signatures = master ? segmentSignatures(dir, resolved, song, refs) : refs.map(() => null);
    const clips = resolved.clips.map((c, i) => {
      const { f0, f1 } = refs[i]!;
      const segFile = path.join(out, 'frames', segmentName(f0, f1));
      const hasSegment = master && existsSync(segFile);
      const segStat = hasSegment ? statSync(segFile) : null;
      const rec = hasSegment ? readRecord(path.join(out, 'frames', segmentRecordName(f0, f1))) : null;
      const signature = signatures[i] ?? null;
      const reason = !hasSegment ? null
        : !rec ? 'no render record: rendered by an older pve, or not complete'
        : rec.fps !== fps || rec.scale !== scale ? 'rendered at another frame rate or scale'
        : rec.signature === null || signature === null ? 'the scene or one of its imports cannot be read'
        : rec.signature !== signature ? 'the scene, its imports, the assets, the song or the edit changed since the render'
        : null;
      const status: 'stale' | 'unknown' | 'done' | 'pending' = !hasSegment ? 'pending'
        : reason === null ? 'done'
        : rec && rec.signature !== null && signature !== null && rec.fps === fps && rec.scale === scale ? 'stale' : 'unknown';
      return {
        id: c.id,
        scene: c.scene ?? null,
        start: c.start,
        end: c.end,
        f0,
        f1,
        total: f1 - f0,
        hasSegment,
        isStale: status === 'stale',
        isUnknown: status === 'unknown',
        reason,
        sizeBytes: segStat?.size ?? 0,
        status,
      };
    });
    const allRendered = clips.length > 0 && clips.every((c) => c.status === 'done');
    const mp4Path = path.join(out, renderMp4Name(id, scale));
    const finalMp4 = master && existsSync(mp4Path) ? {
      path: path.relative(REPO, mp4Path).replace(/\\/g, '/'),
      size: statSync(mp4Path).size,
      mtime: statSync(mp4Path).mtimeMs,
    } : null;
    return { clips, allRendered, finalMp4 };
  } catch (e) {
    return { clips: [], allRendered: false, finalMp4: null, error: String(e) };
  }
}

/** What the render route uses. Tests replace it to work in a temporary folder. */
export interface RenderApiDeps {
  /** The project folder of an id (default projectDir). */
  dirOf?: (id: string) => string;
  /** The command that runs the CLI (default bun packages/cli/src/main.ts). */
  cli?: string[];
}

/** The handler of the render route. It keeps the one render that can run at a time. */
export function renderApi(server: Pick<ViteDevServer, 'ws'>, deps: RenderApiDeps = {}): ApiHandler {
  let currentRender: ActiveRenderJob | null = null;
  const dirOf = deps.dirOf ?? projectDir;
  const cli = deps.cli ?? ['bun', path.join(REPO, 'packages/cli/src/main.ts')];
  const webcodecs = webcodecsApi(dirOf);
  const progress = (data: Record<string, unknown>) => server.ws.send({ type: 'custom', event: 'pve:render-progress', data });

  return async (req, res, url) => {
    const m = RENDER_ROUTE.exec(url);
    if (!m) return false;
    const id = routeProject(m[1]);
    const sub = m[2];
    const action = m[3];
    const params = new URL(req.url ?? '', 'http://localhost').searchParams;
    if (!id) {
      json(res, { error: 'project id required' }, 400);
      return true;
    }
    if (req.method === 'GET' || sub === 'status') {
      const scale = parseFloat(params.get('scale') ?? '1') || 1;
      json(res, { active: !!currentRender, status: currentRender?.status ?? null, ...(await renderStatus(id, dirOf(id), scale)) });
      return true;
    }
    if (req.method === 'POST' && sub === 'cancel') {
      if (currentRender) {
        try {
          if (process.platform === 'win32') execSync(`taskkill /PID ${currentRender.proc.pid} /T /F`);
          else currentRender.proc.kill(9);
        } catch {}
        currentRender = null;
        progress({ projectId: id, status: 'aborted' });
      }
      json(res, { ok: true, canceled: true });
      return true;
    }
    if (req.method === 'POST' && sub === 'delete') {
      try {
        const raw = await readBody(req);
        const data = (raw ? JSON.parse(raw) : {}) as { clipId?: string; all?: boolean; scale?: number };
        const scale = data.scale || 1;
        if (currentRender) {
          json(res, { error: 'A render is in progress: cancel it before you delete segments' }, 409);
          return true;
        }
        if (!isMasterScale(scale)) {
          json(res, { error: NO_MASTER_SCALE(scale) }, 400);
          return true;
        }
        const dir = dirOf(id);
        const framesDir = path.join(dir, 'out/render', renderName(scale), 'frames');
        const removed: string[] = [];
        if (data.all) {
          // only the segment files: the MP4s and other files of the folder stay
          removed.push(...clearSegments(framesDir));
        } else if (data.clipId) {
          const { resolved } = await resolvedProject(dir);
          const clip = resolved.clips.find((c) => c.id === data.clipId);
          if (clip) {
            const fps = resolved.fps;
            const name = segmentName(Math.round(clip.start * fps), Math.round(clip.end * fps));
            for (const f of [name, `${name}.part`, segmentRecordName(Math.round(clip.start * fps), Math.round(clip.end * fps))]) {
              if (existsSync(path.join(framesDir, f))) { rmSync(path.join(framesDir, f), { force: true }); removed.push(f); }
            }
          }
        }
        json(res, { ok: true, removed, ...(await renderStatus(id, dir, scale)) });
      } catch (err) {
        json(res, { error: errorText(err) }, 500);
      }
      return true;
    }
    if (req.method === 'POST' && sub === 'webcodecs' && (await webcodecs(req, res, id, action, params))) return true;
    if (req.method !== 'POST') return false;
    if (currentRender) {
      json(res, { error: 'A render is already in progress' }, 409);
      return true;
    }
    try {
      const raw = await readBody(req);
      const data = (raw ? JSON.parse(raw) : {}) as {
        from?: number;
        to?: number;
        clips?: string[];
        samples?: number | string;
        scale?: number;
        encodeOnly?: boolean;
        resume?: boolean;
      };
      const scale = data.scale || 1;
      if (!isMasterScale(scale)) {
        json(res, { error: NO_MASTER_SCALE(scale) }, 400);
        return true;
      }
      if (data.clips && !data.clips.length) {
        json(res, { error: 'no clips to render: the list of clips is empty' }, 400);
        return true;
      }
      const cliArgs = [...cli, 'render', '-p', id, '--progress-json'];
      if (scale !== 1) cliArgs.push('--scale', String(scale));
      const master = renderName(scale);
      let outputFile: string | undefined;
      if (data.encodeOnly) {
        // the final encode takes only segments that are rendered from the current code and data
        const st = await renderStatus(id, dirOf(id), scale);
        if (!st.allRendered) {
          const open = st.clips.filter((c) => c.status !== 'done');
          json(res, { error: `${open.length} segment(s) are not rendered from the current code and data (${open.slice(0, 5).map((c) => `${c.id}: ${c.status}`).join(', ')}): render them first` }, 409);
          return true;
        }
        cliArgs.push('--encode-only', '--name', master);
      } else {
        const ranged = data.from !== undefined || data.to !== undefined;
        if (ranged) {
          // a range is a preview: its own render folder and its own MP4, never the master
          const dir = dirOf(id);
          const { resolved } = await resolvedProject(dir);
          const fps = resolved.fps;
          const f0 = Math.round((data.from ?? 0) * fps), f1 = Math.round((data.to ?? resolved.duration) * fps);
          const out = renderOutput({ project: id, purpose: 'preview', scale, f0, f1, frames: Math.round(resolved.duration * fps), runId: newRunId() });
          outputFile = path.join(dir, out.file);
          cliArgs.push('--from', String(data.from ?? 0));
          if (data.to !== undefined) cliArgs.push('--to', String(data.to));
          cliArgs.push('--name', out.job, '--out', outputFile);
        } else {
          cliArgs.push('--name', master);
        }
        if (data.clips && data.clips.length) cliArgs.push('--clips', data.clips.join(','), '--no-encode');
        if (data.resume) cliArgs.push('--resume');
        if (data.samples !== undefined) cliArgs.push('--samples', String(data.samples));
      }
      const proc = Bun.spawn(cliArgs, { cwd: REPO, stdout: 'pipe', stderr: 'pipe' });
      currentRender = { proc, status: { status: data.encodeOnly ? 'encoding' : 'starting' } };

      void (async () => {
        const reader = proc.stdout.getReader();
        const decoder = new TextDecoder();
        let buf = '';
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          buf += decoder.decode(value, { stream: true });
          const lines = buf.split('\n');
          buf = lines.pop() ?? '';
          for (const line of lines) {
            const trimmed = line.trim();
            if (!trimmed.startsWith('PROGRESS: ')) continue;
            try {
              const prog = JSON.parse(trimmed.slice('PROGRESS: '.length));
              if (currentRender?.proc === proc) currentRender.status = prog;
              progress({ projectId: id, ...prog });
            } catch {}
          }
        }
        const code = await proc.exited;
        if (currentRender?.proc === proc) {
          if (code !== 0 && currentRender.status?.status !== 'complete') {
            progress({ projectId: id, status: 'error', error: `Render failed with exit code ${code}` });
          }
          currentRender = null;
        }
      })();

      json(res, { ok: true, started: true, ...(outputFile ? { outputFile: path.relative(REPO, outputFile).replace(/\\/g, '/') } : {}) });
    } catch (err) {
      json(res, { error: errorText(err) }, 500);
    }
    return true;
  };
}
