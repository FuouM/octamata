// `/api/project/<id>/chat[/<room>]` (no id: PVE_PROJECT): the agent chat rooms of `pve chat` (packages/cli/src/chat.ts),
// read-only, for the studio chat panel. GET with no room lists the rooms; GET with a room answers its messages after
// `?after=<seq>` (default 0) and its last seq (lower than the panel's last seq: the room was cleared).
import { existsSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { projectDir } from '@pve/core/projects';
import { CHAT_DIR, openRoom, readMessages } from '../../packages/cli/src/chat';
import { errorText, json, routeProject, type ApiHandler } from './api';

const CHAT_ROUTE = /^\/api\/project(?:\/([^/?#]*))?\/chat(?:\/([^/?#]+))?(?:\?([^#]*))?$/;

export const chatApi: ApiHandler = async (req, res, url) => {
  const m = CHAT_ROUTE.exec(url);
  if (!m || req.method !== 'GET') return false;
  const id = routeProject(m[1]);
  if (!id) {
    json(res, { error: 'no project id' }, 400);
    return true;
  }
  const dir = projectDir(id);
  try {
    if (!m[2]) {
      const chatDir = path.join(dir, CHAT_DIR);
      const rooms = existsSync(chatDir) ? readdirSync(chatDir).filter((f) => f.endsWith('.jsonl')).map((f) => f.slice(0, -'.jsonl'.length)).sort() : [];
      json(res, { rooms, dir: `projects/${id}/${CHAT_DIR}` });
      return true;
    }
    const after = Number(new URLSearchParams(m[3] ?? '').get('after') ?? 0) || 0;
    const all = readMessages(openRoom(dir, decodeURIComponent(m[2])));
    json(res, { messages: all.filter((x) => x.seq > after), last: all.at(-1)?.seq ?? 0 });
  } catch (err) {
    json(res, { error: errorText(err) }, 400);
  }
  return true;
};
