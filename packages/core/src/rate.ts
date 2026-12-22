// Frame rates as ffprobe writes them ("30/1", "2997/100", "30000/1001") and as video.json gives them (a number).
// pve compares rates as numbers, never as text: "2997/100" and the fps 29.97 are the same rate.

/**
 * The largest relative difference between two rates that are the same rate.
 * ffmpeg stores a decimal fps as a fraction, so 29.97 and 30000/1001 differ by 1.0e-6 relative.
 * 30 and 29.97 differ by 1.0e-3 relative: that is a different rate.
 * At 1e-5 the frame counts of two equal rates differ by less than 1 frame in 100000 frames (55 min at 30 fps).
 */
export const RATE_TOLERANCE = 1e-5;

/**
 * Parses a rate: "num/den" or a decimal number. The two parts of a fraction can be decimal ("29.97/1").
 * Returns undefined for text that is not a rate, a zero denominator ("0/0" is ffprobe's unknown rate) and a rate <= 0.
 */
export function parseRate(text: string | number | undefined): number | undefined {
  if (typeof text === 'number') return Number.isFinite(text) && text > 0 ? text : undefined;
  if (typeof text !== 'string') return undefined;
  const parts = text.trim().split('/');
  if (parts.length > 2) return undefined;
  const num = parseNumber(parts[0]!);
  const den = parts.length === 2 ? parseNumber(parts[1]!) : 1;
  if (num === undefined || den === undefined || den === 0) return undefined;
  const rate = num / den;
  return Number.isFinite(rate) && rate > 0 ? rate : undefined;
}

const NUMBER = /^[+-]?(\d+(\.\d*)?|\.\d+)([eE][+-]?\d+)?$/;

function parseNumber(text: string): number | undefined {
  const t = text.trim();
  return NUMBER.test(t) ? Number(t) : undefined;
}

/** True when the two rates parse and differ by at most RATE_TOLERANCE, relative to `want`. */
export function ratesMatch(got: string | number | undefined, want: string | number | undefined, tolerance = RATE_TOLERANCE): boolean {
  const g = parseRate(got), w = parseRate(want);
  return g !== undefined && w !== undefined && Math.abs(g - w) <= tolerance * w;
}
