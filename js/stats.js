// stats.js: trend maths over saved nights. Pure functions.

export const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

/** The calendar night a session belongs to: a start before noon counts as the previous evening. */
export function nightOf(ms) {
  const d = new Date(ms);
  if (d.getHours() < 12) d.setDate(d.getDate() - 1);
  d.setHours(0, 0, 0, 0);
  return d;
}

export function mean(xs) {
  const v = xs.filter((x) => Number.isFinite(x));
  return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null;
}

/** Rolling mean of y over the previous `days` calendar days (inclusive) for each point. */
export function rolling(points, days = 14) {
  const sorted = [...points].sort((a, b) => a.x - b.x);
  const out = [];
  let j = 0;
  let sum = 0;
  let n = 0;
  for (let i = 0; i < sorted.length; i++) {
    sum += sorted[i].y; n++;
    while (sorted[i].x - sorted[j].x > days * 86400000) { sum -= sorted[j].y; n--; j++; }
    out.push({ x: sorted[i].x, y: sum / n, n });
  }
  return out;
}

/** Average snore % by the weekday of the evening the night started. */
export function byWeekday(nights) {
  const buckets = WEEKDAYS.map(() => []);
  for (const n of nights) if (Number.isFinite(n.snorePct)) buckets[nightOf(n.start).getDay()].push(n.snorePct);
  return buckets.map((b, i) => ({ day: WEEKDAYS[i], avg: mean(b), n: b.length }));
}

/** For each tag: average snore % on nights with it vs without it (only nights that have any tags data). */
export function tagComparison(nights) {
  const tagged = nights.filter((n) => Number.isFinite(n.snorePct));
  const tags = new Map();
  for (const n of tagged) for (const t of n.tags || []) tags.set(t, (tags.get(t) || 0) + 1);
  const rows = [];
  for (const [tag, count] of tags) {
    const withT = tagged.filter((n) => (n.tags || []).includes(tag)).map((n) => n.snorePct);
    const without = tagged.filter((n) => !(n.tags || []).includes(tag)).map((n) => n.snorePct);
    rows.push({ tag, nWith: count, avgWith: mean(withT), nWithout: without.length, avgWithout: mean(without) });
  }
  return rows.sort((a, b) => b.nWith - a.nWith);
}

/** Headline numbers for a set of nights. */
export function headline(nights) {
  const pct = nights.map((n) => n.snorePct).filter(Number.isFinite);
  const hours = nights.map((n) => n.monitoredSec).filter(Number.isFinite).map((s) => s / 3600); // a missing value is not 0 hours
  return { count: nights.length, avgPct: mean(pct), avgHours: mean(hours) };
}

export function inRange(nights, days) {
  if (!days) return nights;
  const cutoff = Date.now() - days * 86400000;
  return nights.filter((n) => n.start >= cutoff);
}
