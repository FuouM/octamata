// The Chrome that the commands launch. Every launch site (browser.ts openPage, doctor, live, serve) spreads
// chromeLaunch() into its Playwright launch options, so one setting selects the binary everywhere.
//   PVE_CHROME unset or empty: Google Chrome where Playwright finds it (the `chrome` channel).
//   PVE_CHROME set: the Chrome or Chromium executable at that path.
import { accessSync, constants, statSync } from 'node:fs';
import path from 'node:path';

/** The part of Playwright's launch options that selects the browser binary. */
export type ChromeLaunch = { channel: 'chrome' } | { executablePath: string };

type Env = Record<string, string | undefined>;

/**
 * The launch options that select the Chrome binary. With `PVE_CHROME` set and not empty: `executablePath` (made absolute
 * from the current folder). Else: `channel: 'chrome'`. Throws an error that names the path when `PVE_CHROME` names no
 * executable file, before Playwright tries to start it.
 */
export function chromeLaunch(env: Env = process.env): ChromeLaunch {
  const raw = env.PVE_CHROME;
  if (!raw) return { channel: 'chrome' };
  const file = path.resolve(raw);
  let isFile: boolean;
  try {
    isFile = statSync(file).isFile();
  } catch (e) {
    throw new Error(`PVE_CHROME is "${raw}", but ${file} does not exist (${errorCode(e)}). Set PVE_CHROME to the Chrome executable, or unset it to use the installed Google Chrome`);
  }
  if (!isFile) throw new Error(`PVE_CHROME is "${raw}", but ${file} is not a file. Set PVE_CHROME to the Chrome executable, not to its folder`);
  if (process.platform !== 'win32') {
    try {
      accessSync(file, constants.X_OK);
    } catch (e) {
      throw new Error(`PVE_CHROME is "${raw}", but ${file} is not executable (${errorCode(e)}). Give it the execute permission, or set PVE_CHROME to another file`);
    }
  }
  return { executablePath: file };
}

/** The selected binary as text: `chrome` (the channel) or the path. Part of the identity of the render server. */
export function chromeId(env: Env = process.env): string {
  const o = chromeLaunch(env);
  return 'executablePath' in o ? o.executablePath : o.channel;
}

function errorCode(e: unknown): string {
  return e instanceof Error && 'code' in e && typeof e.code === 'string' ? e.code : String(e);
}

/**
 * A short part of a failed launch's message for a diagnostic: its first line, then the stderr lines of the browser
 * (`[pid=…][err] …` in the browser log that Playwright appends) and its exit line. Leaves out the launch command and the
 * call log. At most `max` lines, each at most 200 characters, joined with ` | `.
 */
export function launchExcerpt(message: string, max = 4): string {
  const text = message.replace(/\u001b\[[0-9;]*m/g, '').split(/\nCall log:/)[0]!;
  const lines = text.split('\n').map((l) => l.trim()).filter(Boolean);
  const picked: string[] = [lines[0] ?? ''];
  for (const l of lines.slice(1)) {
    const err = /^\[pid=\d+\]\[err\]\s*(.*)$/.exec(l)?.[1];
    const exit = /^\[pid=\d+\]\s*<(process did exit[^>]*)>/.exec(l)?.[1];
    const keep = err ?? exit;
    if (keep && !picked.includes(keep)) picked.push(keep);
  }
  return picked.slice(0, max).map((l) => (l.length > 200 ? `${l.slice(0, 197)}...` : l)).join(' | ');
}
