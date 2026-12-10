// bands.js: colour bands for sleep length (judged against a goal) and steps for snoring %. Pure functions.
//
// Sleep per day, in bands around the goal (hours; default 7, settable from 6 to 9):
//   under 6 h = short · 6 h up to the goal = a bit short · the goal to 9 h = on target · over 9 h = long.
// When the goal is past 8 h, "long" starts an hour after the goal instead of at 9 h.
// Colours on the dark surface: near-black text reads at 5.9:1 or better on every fill; each pair of band colours
// is apart by OKLab ΔE ≥ 23 in normal vision and ≥ 10.9 with red-green colour blindness (protan and deutan
// simulation). A bit short and long share the yellow: the legend and the hours in each cell tell them apart.
//
// Snoring %: five steps of one orange-red hue, darkest = least snoring (an ordinal ramp: lightness rises step by
// step, the darkest step still 2.1:1 against the surface). Steps 1–2 take light text, 3–5 dark text.

export const GOAL_MIN = 6, GOAL_MAX = 9, GOAL_DEFAULT = 7;
export const BAND_COLORS = { short: '#e76624', low: '#ffd23f', ok: '#2fc48a', long: '#ffd23f' };
export const BAND_NAMES = { short: 'Short', low: 'A bit short', ok: 'On target', long: 'Long' };
export const BANDS = ['short', 'low', 'ok', 'long'];

/** The goal in hours, kept within 6–9 (the default when missing). */
export const goalOf = (g) => (typeof g === 'number' && Number.isFinite(g) ? Math.min(GOAL_MAX, Math.max(GOAL_MIN, g)) : GOAL_DEFAULT);
/** Where "long" starts, in hours: 9, or an hour past the goal when that is later. */
export const longFrom = (goal) => Math.max(9, goalOf(goal) + 1);

/** "7 h", "7 h 30". */
export function hoursText(x) {
  const m = Math.round(x * 60);
  return m % 60 ? `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, '0')}` : `${m / 60} h`;
}

/** The band for an amount of sleep in seconds, judged to the minute (as the app shows it); null when not a number. */
export function sleepBand(sec, goal) {
  if (typeof sec !== 'number' || !Number.isFinite(sec)) return null;
  const min = Math.round(sec / 60);
  if (min < 6 * 60) return 'short';
  if (min < Math.round(goalOf(goal) * 60)) return 'low';
  if (min <= Math.round(longFrom(goal) * 60)) return 'ok';
  return 'long';
}

/** Each band's hours as text, e.g. { short: 'under 6 h', low: '6 h – 7 h', ok: '7 h – 9 h', long: 'over 9 h' }. */
export function bandRanges(goal) {
  const g = goalOf(goal), lf = longFrom(goal);
  return { short: 'under 6 h', low: g > 6 ? `6 h – ${hoursText(g)}` : null, ok: `${hoursText(g)} – ${hoursText(lf)}`, long: `over ${hoursText(lf)}` };
}

/** Legend rows: [{ band, name, range }], leaving out a band with no room (a bit short, when the goal is 6 h). */
export function bandLegend(goal) {
  const r = bandRanges(goal);
  return BANDS.filter((b) => r[b]).map((b) => ({ band: b, name: BAND_NAMES[b], range: r[b] }));
}

/** How many days fall in each band: { short, low, ok, long, n }. days: sleepDays() entries. */
export function bandCounts(days, goal, secOf = (d) => d.totalSec) {
  const c = { short: 0, low: 0, ok: 0, long: 0, n: 0 };
  for (const d of days) { const b = sleepBand(secOf(d), goal); if (b) { c[b]++; c.n++; } }
  return c;
}

export const SNORE_STEPS = [5, 10, 20, 30]; // snoring % at which steps 2, 3, 4 and 5 begin
export const SNORE_COLORS = ['#8d2f04', '#b84006', '#e55108', '#ff7948', '#fdb399'];
export const SNORE_RANGES = ['under 5%', '5–10%', '10–20%', '20–30%', '30% or more'];

/** Step 1–5 for a snoring percentage, judged on the value rounded to 0.1 (as shown); null when not a number. */
export function snoreStep(p) {
  if (typeof p !== 'number' || !Number.isFinite(p)) return null;
  const v = Math.round(p * 10) / 10;
  let i = 0;
  while (i < SNORE_STEPS.length && v >= SNORE_STEPS[i]) i++;
  return i + 1;
}
