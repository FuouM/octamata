// `POST /api/project/<id>/perf` (no id: PVE_PROJECT): a profile report of the studio's performance pane. It is
// written to `<project>/out/perf/studio-<time>.json` and to `studio-latest.json`, so an agent can read the run.
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { projectDir } from '@pve/core/projects';
import { errorText, json, readBody, routeProject, type ApiHandler } from './api';

const PERF_ROUTE = /^\/api\/project(?:\/([^/?#]*))?\/perf(?:[?#].*)?$/;

export const perfApi: ApiHandler = async (req, res, url) => {
  const m = PERF_ROUTE.exec(url);
  if (!m || req.method !== 'POST') return false;
  const id = routeProject(m[1]);
  if (!id) {
    json(res, { error: 'no project id' }, 400);
    return true;
  }
  try {
    const body = await readBody(req);
    const report = JSON.parse(body) as { at?: string };
    const dir = path.join(projectDir(id), 'out', 'perf');
    mkdirSync(dir, { recursive: true });
    const name = `studio-${(report.at ?? new Date().toISOString()).replace(/[:.]/g, '-')}.json`;
    const text = JSON.stringify(report, null, 2);
    writeFileSync(path.join(dir, name), text, 'utf8');
    writeFileSync(path.join(dir, 'studio-latest.json'), text, 'utf8');
    json(res, { ok: true, file: `projects/${id}/out/perf/${name}` });
  } catch (err) {
    json(res, { error: errorText(err) }, 500);
  }
  return true;
};
