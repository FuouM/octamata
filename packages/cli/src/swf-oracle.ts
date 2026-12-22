// pve swf oracle: the frames of a Flash movie as Adobe Flash Player draws them (`captureOracle` of swfkit/node/oracle),
// written to the project folder `out/swf-oracle/<name>/` (docs/SWF.md).
import path from 'node:path';
import { oracleDir } from 'swfkit/format';
import { captureOracle, type OracleRun } from 'swfkit/node/oracle';
import { REPO } from '@pve/core/projects';
import { CliError } from './out';
import type { ProjectRef } from './project';

/** The browser profile of the oracle: in the repository, so the browser's own profile stays as it is. */
const PROFILE_DIR = path.join(REPO, 'out/cache/palemoon-profile');

/** Captures the oracle frames of the SWF as `<project>/out/swf-oracle/<name>/<tick>.png`, with `oracle.json`. */
export function swfOracle(ref: ProjectRef, file: string, name: string, o: { browser: string; plugins: string; from?: number; to?: number; step?: number; quality?: string }): Promise<OracleRun> {
  if (!/^[a-z0-9][a-z0-9_-]*$/.test(name)) throw new CliError({ rule: 'swf', message: `bad movie name '${name}' (a-z, 0-9, _ and -)` });
  return captureOracle(file, { ...o, profile: PROFILE_DIR, out: path.join(ref.dir, oracleDir(name)) });
}
