// `GET /api/swf`: every converted Flash movie of every project (the movie folders of `video/assets/swf/` that
// `pve swf import` and `pve swf init` write), for the movie page (swf.html). One summary per movie, cached by the
// modification time of its movie.json.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { listProjects, projectDir } from '@pve/core/projects';
import { playRange, type SwfDoc } from 'swfkit/format/doc';
import { ORACLE_FILE, oracleDir, type SwfOracle } from 'swfkit/format/oracle';
import type { SwfMovieSummary } from '../src/swf/movies';
import { errorText, json, type ApiHandler } from './api';

const SWF_DIR = 'video/assets/swf';

const cache = new Map<string, { mtime: number; summary: SwfMovieSummary }>();

function summary(project: string, name: string, file: string): SwfMovieSummary {
  const mtime = statSync(file).mtimeMs;
  const hit = cache.get(file);
  if (hit && hit.mtime === mtime) return hit.summary;
  const doc = JSON.parse(readFileSync(file, 'utf8')) as SwfDoc;
  const play = playRange(doc);
  const s: SwfMovieSummary = {
    project, name, url: `/projects/${project}/${SWF_DIR}/${name}/`, file: doc.source.file,
    stage: [doc.stage.width / 20, doc.stage.height / 20], fps: doc.fps, frames: doc.root.frames.length, play,
    held: play.frames > play.to - play.from + 1, video: doc.video === true, sound: doc.sound !== undefined,
    characters: Object.keys(doc.characters).length, warnings: doc.warnings,
  };
  cache.set(file, { mtime, summary: s });
  return s;
}

/** The Flash Player frames of movie `name` (`pve swf oracle`), when the project has them. */
function oracle(project: string, name: string): SwfMovieSummary['oracle'] {
  const file = path.join(projectDir(project), oracleDir(name), ORACLE_FILE);
  if (!existsSync(file)) return undefined;
  const o = JSON.parse(readFileSync(file, 'utf8')) as SwfOracle;
  return { url: `/projects/${project}/${oracleDir(name)}/`, from: o.from, to: o.to };
}

export const swfApi: ApiHandler = async (req, res, url) => {
  if (!/^\/api\/swf(?:[?#].*)?$/.test(url) || req.method !== 'GET') return false;
  try {
    const movies: SwfMovieSummary[] = [];
    for (const project of listProjects()) {
      const dir = path.join(projectDir(project), SWF_DIR);
      if (!existsSync(dir)) continue;
      for (const name of readdirSync(dir).sort()) {
        const file = path.join(dir, name, 'movie.json');
        if (!existsSync(file)) continue;
        const o = oracle(project, name);
        movies.push(o ? { ...summary(project, name, file), oracle: o } : summary(project, name, file));
      }
    }
    json(res, movies);
  } catch (err) {
    json(res, { error: errorText(err) }, 500);
  }
  return true;
};
