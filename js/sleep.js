// sleep.js: sleep length from saved records (nights and naps). Pure functions.
//
// A record is a night unless kind === 'nap'. manual === true marks one entered by hand (times only, no sound data).
// Bed and wake times can be corrected after the fact (bedStart / bedEnd); start / end stay the recording's own,
// because re-scoring a recording depends on them.
//
// The day rule: a night counts toward the day it ends (the morning after its "night of" date); a nap counts
// toward its own date. So a day = the night that ended that morning + that day's naps.

import { nightOf, mean, WEEKDAYS } from './stats.js';

export const isNap = (n) => n?.kind === 'nap';
export const isManual = (n) => n?.manual === true;
/** Records that belong in snoring numbers: recorded or imported nights, not naps or hand entries. */
export const isSnoreNight = (n) => !isNap(n) && !isManual(n);

/** In bed → up: the corrected times when set, otherwise the recording's own. */
export function bedTimes(n) {
  const start = Number.isFinite(n.bedStart) ? n.bedStart : n.start;
  const end = Number.isFinite(n.bedEnd) ? n.bedEnd : n.end;
  return { start, end: Number.isFinite(end) && end > start ? end : start };
}
export function inBedSec(n) {
  const t = bedTimes(n);
  return (t.end - t.start) / 1000;
}
export const timesEdited = (n) => Number.isFinite(n.bedStart) || Number.isFinite(n.bedEnd);

const p2 = (v) => String(v).padStart(2, '0');
/** A local date as 'YYYY-MM-DD'. */
export const dateKey = (d) => `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}`;
/** 'YYYY-MM-DD' → local midnight (a Date), or null. */
export function parseKey(key) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(key || '');
  if (!m) return null;
  const d = new Date(+m[1], +m[2] - 1, +m[3]);
  return d.getMonth() === +m[2] - 1 ? d : null;
}

/** The day a record counts toward (local midnight). */
export function dayOf(n) {
  const s = bedTimes(n).start;
  if (isNap(n)) { const d = new Date(s); d.setHours(0, 0, 0, 0); return d; }
  const d = nightOf(s);
  d.setDate(d.getDate() + 1);
  return d;
}
export const dayKeyOf = (n) => dateKey(dayOf(n));

/** Total length of a set of [start, end] intervals, overlaps counted once (seconds). */
export function unionSec(intervals) {
  const xs = intervals.filter((t) => t.end > t.start).sort((a, b) => a.start - b.start);
  let total = 0, s = null, e = null;
  for (const t of xs) {
    if (e === null || t.start > e) { if (e !== null) total += e - s; s = t.start; e = t.end; }
    else if (t.end > e) e = t.end;
  }
  if (e !== null) total += e - s;
  return total / 1000;
}

/**
 * One entry per day that has any sleep, oldest first:
 * { key, date (ms, local midnight), records, totalSec, nightSec, napSec, naps, hasNight, byHand }.
 * Overlapping records (a bedside night and an imported one for the same night, or a split recording) count once.
 * napSec is the nap time outside any night.
 */
export function sleepDays(records) {
  const map = new Map();
  for (const n of records) {
    const t = bedTimes(n);
    if (!(t.end > t.start)) continue;
    const key = dayKeyOf(n);
    let d = map.get(key);
    if (!d) map.set(key, (d = { key, date: parseKey(key).getTime(), records: [] }));
    d.records.push(n);
  }
  for (const d of map.values()) {
    d.records.sort((a, b) => bedTimes(a).start - bedTimes(b).start);
    const nights = d.records.filter((r) => !isNap(r));
    d.totalSec = unionSec(d.records.map(bedTimes));
    d.nightSec = unionSec(nights.map(bedTimes));
    d.napSec = Math.max(0, d.totalSec - d.nightSec);
    d.naps = d.records.length - nights.length;
    d.hasNight = nights.length > 0;
    d.byHand = d.records.some(isManual);
  }
  return [...map.values()].sort((a, b) => a.date - b.date);
}

/** The longest night record of a day, or null. */
export function mainNight(day) {
  let best = null;
  for (const r of day.records) if (!isNap(r) && (!best || inBedSec(r) > inBedSec(best))) best = r;
  return best;
}

/** Start of the diary row for a day: 18:00 the evening before. */
export function rowStart(dayMs) {
  const d = new Date(dayMs);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() - 1, 18).getTime();
}

/**
 * Sleep-diary rows, newest first: one per day from `toDay` back `count` days, each a 24-hour window from 18:00 the
 * evening before. Every record is drawn where it really happened, cut at the row edges:
 * { key, date, segs: [{ a, b (minutes from the row start, 0..1440), nap, manual, id }] }.
 */
export function diaryRows(records, toDay, count) {
  const rows = [];
  const end = new Date(toDay);
  for (let i = 0; i < count; i++) {
    const d = new Date(end.getFullYear(), end.getMonth(), end.getDate() - i);
    rows.push({ key: dateKey(d), date: d.getTime(), w0: rowStart(d.getTime()), segs: [] });
  }
  const first = rows.length ? rows[rows.length - 1].w0 : 0;
  const last = rows.length ? rows[0].w0 + 86400000 : 0;
  for (const n of records) {
    const t = bedTimes(n);
    if (!(t.end > t.start) || t.end <= first || t.start >= last) continue;
    for (const r of rows) {
      const a = Math.max(0, (t.start - r.w0) / 60000);
      const b = Math.min(1440, (t.end - r.w0) / 60000);
      if (b > a) r.segs.push({ a, b, nap: isNap(n), manual: isManual(n), id: n.id });
    }
  }
  return rows.map(({ w0, ...r }) => r);
}

function sd(xs) {
  if (xs.length < 2) return null;
  const m = mean(xs);
  return Math.sqrt(xs.reduce((a, x) => a + (x - m) ** 2, 0) / (xs.length - 1));
}

/**
 * Regularity over a set of days (each day's longest night): average bedtime and wake time as minutes after 18:00
 * the evening before, and how far wake time and bedtime spread (standard deviation, minutes).
 */
export function regularity(days) {
  const bed = [], wake = [];
  for (const d of days) {
    const m = mainNight(d);
    if (!m) continue;
    const t = bedTimes(m);
    const w0 = rowStart(d.date);
    bed.push((t.start - w0) / 60000);
    wake.push((t.end - w0) / 60000);
  }
  return { n: bed.length, bedMin: mean(bed), wakeMin: mean(wake), bedSd: sd(bed), wakeSd: sd(wake) };
}

/** Minutes after 18:00 → a clock time like "22:40". */
export function clockFrom6pm(min) {
  if (!Number.isFinite(min)) return '–';
  const m = (((Math.round(min) + 18 * 60) % 1440) + 1440) % 1440;
  return `${p2(Math.floor(m / 60))}:${p2(m % 60)}`;
}

/**
 * Sleep a day with and without each tag. A day carries a tag when any of its records (the night or a nap) does,
 * and its sleep is the whole day's (night + naps, as everywhere else). Averages in hours; most-used tags first:
 * [{ tag, nWith, avgWith, nWithout, avgWithout }].
 */
export function tagSleep(days) {
  const tagged = days.map((d) => ({ h: d.totalSec / 3600, tags: new Set(d.records.flatMap((r) => r.tags || [])) }));
  const names = new Set(tagged.flatMap((x) => [...x.tags]));
  const rows = [];
  for (const tag of names) {
    const w = tagged.filter((x) => x.tags.has(tag)).map((x) => x.h);
    const wo = tagged.filter((x) => !x.tags.has(tag)).map((x) => x.h);
    rows.push({ tag, nWith: w.length, avgWith: mean(w), nWithout: wo.length, avgWithout: mean(wo) });
  }
  return rows.sort((a, b) => b.nWith - a.nWith || a.tag.localeCompare(b.tag));
}

/** Average sleep per day (hours) by weekday of the day (the morning the night ended). */
export function byWeekdaySleep(days) {
  const buckets = WEEKDAYS.map(() => []);
  for (const d of days) buckets[new Date(d.date).getDay()].push(d.totalSec / 3600);
  return buckets.map((b, i) => ({ day: WEEKDAYS[i], avg: mean(b), n: b.length }));
}

/** Weekend days (Sat, Sun: the mornings after Friday and Saturday nights) against Mon–Fri. Hours. */
export function weekendSplit(days) {
  const we = [], wd = [];
  for (const d of days) {
    const wday = new Date(d.date).getDay();
    (wday === 0 || wday === 6 ? we : wd).push(d.totalSec / 3600);
  }
  return { weekend: { avg: mean(we), n: we.length }, weekdays: { avg: mean(wd), n: wd.length } };
}

/** Average sleep per day (hours) and how many days had any; null average when none. */
export function sleepSummary(days) {
  const nights = days.filter((d) => d.hasNight);
  return {
    days: days.length,
    avgHours: mean(days.map((d) => d.totalSec / 3600)),
    avgNightHours: mean(nights.map((d) => d.nightSec / 3600)),
    napDays: days.filter((d) => d.naps).length,
    avgNapMin: mean(days.filter((d) => d.napSec > 0).map((d) => d.napSec / 60)),
  };
}

/** A new id for a hand-entered record: 'm-YYYYMMDD-HHMM', with '-2', '-3'… if taken. */
export function manualId(startMs, taken) {
  const d = new Date(startMs);
  const base = `m-${d.getFullYear()}${p2(d.getMonth() + 1)}${p2(d.getDate())}-${p2(d.getHours())}${p2(d.getMinutes())}`;
  let id = base;
  for (let i = 2; taken.has(id); i++) id = `${base}-${i}`;
  return id;
}

/** A hand-entered night or nap (times only). */
export function manualRecord({ kind, start, end, id }) {
  return {
    id, source: 'bedside', manual: true, ...(kind === 'nap' ? { kind: 'nap' } : {}),
    start, end, monitoredSec: null, snoreSec: null, snorePct: null, tags: [], rating: null, notes: '',
  };
}

/** Checks a pair of times for a night or nap; returns an error message or null. */
export function checkTimes(start, end, kind, now = Date.now()) {
  if (!Number.isFinite(start) || !Number.isFinite(end)) return 'Enter both times.';
  if (end <= start) return 'The end must be after the start.';
  if (end > now + 5 * 60000) return 'The end is in the future.';
  const h = (end - start) / 3600000;
  if (kind === 'nap' && h > 6) return 'A nap over 6 hours: save it as a night instead.';
  if (h > 20) return 'Over 20 hours: check the dates.';
  return null;
}
