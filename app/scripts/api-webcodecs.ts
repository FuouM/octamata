// `POST /api/project/<id>/render/webcodecs/<action>`: the page encodes H.264 with WebCodecs and uploads it here. ffmpeg
// muxes the stream with the mix into a preview MP4 (no re-encode): out/render/preview/<id>-<w>x<h>-f<f0>-<f1>-<run>.mp4
// (renderOutput in @pve/core). An upload never writes a master. ffmpeg writes a temporary sibling, and finish renames it to
// the preview only after ffprobe accepts it. A failed or cancelled upload leaves no file.
// start (?f0&f1&rate&scale: frames [f0, f1) at the rate num/den) answers a session id. The older form ?fps&from&to (seconds)
// is rounded to frames first. Both the video and the audio window come from the frames and the rate: the audio starts at
// sample f0 * den / num * rate of the mix, so a range that starts between two frames never moves the sound against the
// picture. chunk, finish and cancel take ?session=<id>.
import type { IncomingMessage, ServerResponse } from 'node:http';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, rmSync, statSync } from 'node:fs';
import path from 'node:path';
import type { Subprocess } from 'bun';
import { newRunId, parseRate, rationalRate, renderOutput, tempOutput } from '@pve/core';
import { loadSong } from '@pve/core/load';
import { REPO, projectDir } from '@pve/core/projects';
import { promoteOutput } from '@pve/core/renderfiles';
import { errorText, json } from './api';

/** The frames [f0, f1) and the rate [num, den] of a start request. Throws on a request without a valid range. */
export function uploadRange(params: URLSearchParams): { f0: number; f1: number; rate: [number, number] } {
  const rate = parseRate(params.get('rate')) ?? rationalRate(Number(params.get('fps')) || 30);
  const frame = (key: string, seconds: string) => {
    const v = params.get(key);
    if (v !== null) return Number(v);
    // (the older form: seconds, rounded to the nearest frame, as the page rounds them)
    return Math.round((Number(params.get(seconds)) || 0) * rate[0] / rate[1]);
  };
  const f0 = frame('f0', 'from'), f1 = frame('f1', 'to');
  if (!Number.isInteger(f0) || !Number.isInteger(f1) || f0 < 0 || f1 <= f0) throw new Error(`bad frame range ${f0}..${f1}`);
  return { f0, f1, rate };
}

/** The sample rate of an audio file (ffprobe). */
function sampleRate(file: string): number {
  const r = spawnSync('ffprobe', ['-v', 'error', '-select_streams', 'a:0', '-show_entries', 'stream=sample_rate', '-of', 'csv=p=0', file], { encoding: 'utf8' });
  const sr = Number(r.stdout.trim());
  if (r.status !== 0 || !(sr > 0)) throw new Error(`cannot read the sample rate of ${path.basename(file)}: ${(r.stderr || '').trim()}`);
  return sr;
}

interface Session {
  ff: Subprocess<'pipe', 'ignore', 'pipe'>;
  /** The temporary file that ffmpeg writes. */
  tmp: string;
  /** The preview MP4. */
  outFile: string;
}

/** The handler of the WebCodecs upload sessions. It returns false for an unknown action. `dirOf` finds the project folder. */
export function webcodecsApi(dirOf: (id: string) => string = projectDir) {
  const sessions = new Map<string, Session>();
  return async (req: IncomingMessage, res: ServerResponse, id: string, action: string | undefined, params: URLSearchParams): Promise<boolean> => {
    if (action === 'start') {
      try {
        const { f0, f1, rate: [num, den] } = uploadRange(params);
        const dir = dirOf(id);
        const song = await loadSong(dir);
        const mixWav = song.prompt.mixPath;
        const absMixWav = path.isAbsolute(mixWav) ? mixWav : path.resolve(REPO, mixWav);
        const scale = parseFloat(params.get('scale') ?? '1') || 1;
        const runId = newRunId();
        const out = renderOutput({ project: id, purpose: 'preview', scale, f0, f1, frames: f1, runId });
        const outFile = path.join(dir, out.file);
        const tmp = tempOutput(outFile, runId);
        mkdirSync(path.dirname(outFile), { recursive: true });

        const args = ['ffmpeg', '-y', '-loglevel', 'error', '-f', 'h264', '-r', `${num}/${den}`, '-i', 'pipe:0'];
        if (existsSync(absMixWav)) {
          // the audio of frames [f0, f1): samples from f0 * den / num s, cut in samples (no rounding of seconds)
          const sr = sampleRate(absMixWav);
          const s0 = Math.round((f0 * den * sr) / num), s1 = Math.round((f1 * den * sr) / num);
          args.push('-i', absMixWav, '-map', '0:v', '-map', '1:a', '-af', `atrim=start_sample=${s0}:end_sample=${s1},asetpts=PTS-STARTPTS`, '-c:a', 'aac', '-b:a', '320k');
        } else {
          args.push('-map', '0:v');
        }
        args.push('-c:v', 'copy', '-movflags', '+faststart', tmp);

        const ff = Bun.spawn(args, { stdin: 'pipe', stdout: 'ignore', stderr: 'pipe' });
        const sessionId = `wc_${runId}`;
        sessions.set(sessionId, { ff, tmp, outFile });
        json(res, { ok: true, sessionId });
      } catch (err) {
        json(res, { error: errorText(err) }, 500);
      }
      return true;
    }

    const sessionId = params.get('session') ?? '';
    const session = sessions.get(sessionId);

    if (action === 'chunk') {
      if (!session) {
        json(res, { error: 'WebCodecs session not found or expired' }, 404);
        return true;
      }
      req.on('data', (chunk: Buffer) => {
        session.ff.stdin.write(chunk);
      });
      req.on('end', () => json(res, { ok: true }));
      req.on('error', (err) => json(res, { error: err.message }, 500));
      return true;
    }

    if (action === 'finish') {
      if (!session) {
        json(res, { error: 'WebCodecs session not found' }, 404);
        return true;
      }
      sessions.delete(sessionId);
      try {
        session.ff.stdin.end();
        const exitCode = await session.ff.exited;
        if (exitCode !== 0) {
          const errText = await new Response(session.ff.stderr).text();
          throw new Error(`ffmpeg stream copy failed: ${errText.trim() || `exit code ${exitCode}`}`);
        }
        promoteOutput(session.tmp, session.outFile);
        json(res, { ok: true, outputFile: path.relative(REPO, session.outFile).replace(/\\/g, '/'), size: statSync(session.outFile).size });
      } catch (err) {
        rmSync(session.tmp, { force: true });
        json(res, { error: errorText(err) }, 500);
      }
      return true;
    }

    if (action === 'cancel') {
      if (session) {
        sessions.delete(sessionId);
        try { session.ff.kill(); } catch {}
        await session.ff.exited.catch(() => {});
        rmSync(session.tmp, { force: true });
      }
      json(res, { ok: true, cancelled: true });
      return true;
    }
    return false;
  };
}
