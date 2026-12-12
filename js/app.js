// app.js: screens and wiring. All text is set with textContent (never innerHTML).

import { Detector } from './detector.js';
import { Recorder, recoverUnfinishedNight } from './recorder.js';
import { db } from './db.js';
import { parseImport, upgradeNight, mergeImported, nightsToCsv, makeBackup, readBackup, sanitizeSettings, backupAge } from './io.js';
import { nightTimeline, soundChart, clipWave, trendChart, weekdayChart, sleepTrendChart, diaryChart, HOURS, ring, weekBars, spark, icon, classAt } from './charts.js';
import { rolling, byWeekday, tagComparison, headline, inRange, nightOf, WEEKDAYS } from './stats.js';
import {
  isNap, isManual, isSnoreNight, bedTimes, inBedSec, timesEdited, dateKey, parseKey, dayKeyOf, sleepDays, diaryRows, mainNight,
  regularity, clockFrom6pm, byWeekdaySleep, weekendSplit, sleepSummary, manualId, manualRecord, checkTimes, tagSleep,
} from './sleep.js';
import { DEFAULTS, rescore, soundTrace } from './night.js';
import { diagnose } from './diagnose.js';
import { modelBoostDb, wavPeaks } from './dsp.js';
import { watchViewport } from './viewport.js';
import { sleepBand, bandRanges, bandLegend, bandCounts, BANDS, BAND_NAMES, BAND_COLORS, GOAL_DEFAULT, goalOf, longFrom, hoursText, snoreStep, SNORE_RANGES } from './bands.js';

export const VERSION = '0.1.21';
// test mode (sample sounds instead of the mic) only on the developer's own machine, never on the live site
const TEST = new URLSearchParams(location.search).has('test') && ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname);

const SETTING_DEFAULTS = {
  ...DEFAULTS,
  batterySaver: true,
  gateDb: 3,
  clipsPerNight: 12,
  clipDays: 30,
  tagSet: ['Late meal', 'Congested', 'Allergies', 'Slept on back', 'Very tired', 'Exercise'],
  sleepGoal: GOAL_DEFAULT, // hours a day; colours the calendar, charts and cards (js/bands.js)
};
// the list before 0.1.7: a phone that still has exactly this list stored gets the new one
const OLD_TAG_SET = ['Alcohol', 'Late meal', 'Congested', 'Allergies', 'Slept on back', 'Very tired', 'Exercise', 'Weekend'];
// 0.1.14 took Weekend off the list (Trends already compares weekends with weekdays); see loadSettings

const app = {
  settings: { ...SETTING_DEFAULTS },
  detector: null,
  detectorP: null,
  recorder: null,
  urls: [], // blob URLs to revoke on navigation
};

// ---------- tiny DOM helper ----------
function h(tag, attrs = {}, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === null || v === undefined || v === false) continue;
    if (k === 'class') e.className = v;
    else if (k.startsWith('on')) { if (typeof v === 'function') e.addEventListener(k.slice(2), v); } // never an on* attribute string
    else if (k === 'text') e.textContent = v;
    else e.setAttribute(k, v === true ? '' : String(v));
  }
  for (const k of kids.flat()) {
    if (k === null || k === undefined || k === false) continue;
    e.append(k instanceof Node ? k : document.createTextNode(String(k)));
  }
  return e;
}
const view = () => document.getElementById('view');
const setView = (...kids) => view().replaceChildren(...kids.flat().filter((k) => k !== null && k !== undefined && k !== false));

function toast(msg, ms = 4000) {
  const t = document.getElementById('toast');
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => { t.hidden = true; }, ms);
}

// ---------- formatting ----------
const pad = (n) => String(n).padStart(2, '0');
const hm = (ms) => { const d = new Date(ms); return pad(d.getHours()) + ':' + pad(d.getMinutes()); };
const dur = (sec) => { if (!Number.isFinite(sec)) return '–'; if (sec > 0 && sec < 60) return Math.round(sec) + 's'; const m = Math.round(sec / 60); return m >= 60 ? `${Math.floor(m / 60)}h ${pad(m % 60)}m` : `${m}m`; };
const nightLabel = (ms) => nightOf(ms).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' });
const pct = (v) => (Number.isFinite(v) ? v.toFixed(1) + '%' : '–');
const dayLabel = (ms) => new Date(ms).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' });
const shortDay = (ms) => new Date(ms).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' });
const what = (n) => (isNap(n) ? 'nap' : 'night');
const bedWord = (n) => (isNap(n) ? 'nap' : 'in bed');
/** h:mm for small spaces, e.g. 7:05 */
const hmm = (sec) => { const m = Math.round(sec / 60); return `${Math.floor(m / 60)}:${pad(m % 60)}`; };
/** For <input type="datetime-local">: local time to the minute. */
const toInput = (ms) => { const d = new Date(ms); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`; };
const fromInput = (v) => { const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(v || ''); return m ? new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]).getTime() : NaN; };
const nightHref = (n) => '#night/' + encodeURIComponent(n.id);
const goal = () => goalOf(app.settings.sleepGoal);
/** A coloured dot + the band's name and hours for an amount of sleep, e.g. "● On target · 7 h – 9 h"; null when none. */
function bandTag(sec) {
  const b = sleepBand(sec, goal());
  return b ? h('span', { class: 'band-tag b-' + b }, h('i'), `${BAND_NAMES[b]} · ${bandRanges(goal())[b]}`) : null;
}

// ---------- settings ----------
async function loadSettings() {
  const s = await db.get('settings', {});
  app.settings = sanitizeSettings(s, SETTING_DEFAULTS); // stored settings are checked too, so a bad value can't lock up the app
  if (app.settings.tagSet.join('|') === OLD_TAG_SET.join('|')) app.settings.tagSet = [...SETTING_DEFAULTS.tagSet];
  // Weekend comes off a stored list once, even an edited one; added back later in Settings, it stays.
  // Nights already tagged Weekend keep the tag.
  if (!(await db.get('weekendTagDropped', false))) {
    if (app.settings.tagSet.includes('Weekend')) {
      app.settings.tagSet = app.settings.tagSet.filter((t) => t !== 'Weekend');
      await saveSettings();
    }
    await db.set('weekendTagDropped', true);
  }
}
async function saveSettings() { await db.set('settings', app.settings); }

// ---------- detector (loaded once) ----------
function getDetector() {
  if (!app.detectorP) {
    app.detectorP = (async () => {
      for (let i = 0; i < 100 && !globalThis.tf; i++) await new Promise((r) => setTimeout(r, 50));
      const d = await new Detector('model/yamnet/').load();
      app.detector = d;
      return d;
    })();
    app.detectorP.catch(() => { app.detectorP = null; });
  }
  return app.detectorP;
}

// ---------- router ----------
const routes = { tonight: renderTonight, nights: renderNights, night: renderNight, day: renderDay, add: renderAdd, trends: renderTrends, settings: renderSettings };

async function route() {
  for (const u of app.urls) URL.revokeObjectURL(u);
  app.urls = [];
  const [name, arg] = (location.hash.slice(1) || 'tonight').split('/');
  const fn = Object.hasOwn(routes, name) ? routes[name] : renderTonight;
  document.querySelectorAll('#tabs a').forEach((a) => {
    const on = a.dataset.tab === name || (['night', 'day', 'add'].includes(name) && a.dataset.tab === 'nights');
    if (on) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
  });
  try {
    await fn(arg ? decodeURIComponent(arg) : undefined);
  } catch (e) {
    view().replaceChildren(h('h1', { text: 'Something went wrong' }), h('p', { class: 'muted', text: String(e && e.message || e) }));
  }
  // a new page starts at the top; the same page drawn again (after a save) keeps its place
  if (location.hash !== app.lastRoute) window.scrollTo(0, 0);
  app.lastRoute = location.hash;
  view().focus({ preventScroll: true });
}

// ---------- Tonight ----------
async function renderTonight() {
  const nights = await db.allNights();
  const standalone = matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
  const isIOS = /iPhone|iPad|iPod/.test(navigator.userAgent);
  const status = h('span', { id: 'model-status', role: 'status', text: app.detector ? 'Sound model ready.' : 'Loading the sound model…' });
  // Start waits for the model, so the tap itself asks for the microphone and the wake lock (iOS wants a tap for those).
  const startBtn = h('button', { class: 'primary', type: 'button', id: 'start-btn', disabled: !app.detector, onclick: () => startNight(startBtn) }, 'Start night');
  const napBtn = h('button', { type: 'button', id: 'nap-btn', disabled: !app.detector, onclick: () => startNight(napBtn, false, 'nap') }, 'Start nap');
  const days = sleepDays(nights);
  setView(
    h('div', { class: 'top' }, h('h1', { text: 'Tonight' }), h('span', { text: `${shortDay(Date.now())} · goal ${hoursText(goal())}` })),
    isIOS && !standalone ? h('div', { class: 'card warn' }, 'For a full night, add bedside to your Home Screen first: Share → Add to Home Screen, then open it from there.') : null,
    h('div', { class: 'start' }, startBtn, napBtn),
    h('p', { class: 'status' }, status),
    // the checklist starts open until the first night is saved
    h('details', { class: 'checklist', open: nights.length ? null : true },
      h('summary', { text: 'Bedtime checklist' }),
      h('ul', {},
        h('li', { text: 'Phone plugged in, by the bed, microphone facing you.' }),
        h('li', { text: 'Leave bedside open. The screen goes black but stays on; locking the phone pauses recording.' }),
        h('li', { text: 'Sleep Focus or Do Not Disturb on, so calls and alerts don’t interrupt.' }),
      ),
    ),
    TEST ? h('button', { type: 'button', class: 'small', onclick: () => startNight(startBtn, true) }, 'Test: simulate with sample sounds') : null,
    // before the first night: just the welcome line and the nap log, not empty charts
    h('div', { class: 'grid2' }, heroCard(days), days.length ? [weekCard(days), ...statCards(days)] : null, napsCard(nights)),
    nights.length ? h('p', { class: 'hint backup-line' }, h('a', { href: '#settings' }, backupWords(await lastBackup(), nights))) : null,
  );
  getDetector().then(() => { status.textContent = 'Sound model ready.'; }).catch((e) => {
    status.textContent = 'The sound model could not be loaded (' + e.message + '). Check the connection, then tap Start night to try again.';
  }).finally(() => { if (!app.recorder) { startBtn.disabled = false; napBtn.disabled = false; } });
}

/** How a day's sleep compares with the goal, in words: "22m under goal", "goal met", "1h 05m over 9 h". */
function goalWords(sec) {
  const g = goal() * 3600, long = longFrom(goal()) * 3600;
  const m = Math.round(sec / 60) * 60;
  if (m < g) return `${dur(g - m)} under goal`;
  if (m <= long) return 'goal met';
  return `${dur(m - long)} over ${hoursText(longFrom(goal()))}`;
}

/** The last backup made on this device: { at, nights } or null. Kept apart from the settings, so it isn't in backups. */
async function lastBackup() {
  const b = await db.get('lastBackup', null);
  return b && Number.isFinite(b.at) ? b : null;
}

/** "Last backup: Aug 3, 2026 · 129 days ago · 87 nights since", or a line saying there is none. */
function backupWords(b, all) {
  if (!b) return 'No backup made on this phone yet.';
  const since = all.filter((n) => !isNap(n) && n.start > b.at).length;
  const date = new Date(b.at).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
  return `Last backup: ${date} · ${backupAge(b.at).ago}` + (since ? ` · ${since} night${since === 1 ? '' : 's'} since` : '');
}

/**
 * Makes a backup file. On a phone it opens the share menu (Save to Files, a cloud drive, AirDrop…); elsewhere, or if
 * the menu can't open, it downloads the file. Cancelling the menu saves nothing and isn't counted as a backup.
 */
async function backUp(btn) {
  btn.disabled = true;
  try {
    const all = await db.allNights();
    const text = makeBackup(all, app.settings, await db.allFrames());
    const name = `bedside-backup-${stamp()}.json`;
    let shared = false;
    if (matchMedia('(pointer: coarse)').matches && typeof File === 'function' && navigator.canShare) {
      const file = new File([text], name, { type: 'application/json' });
      if (navigator.canShare({ files: [file] })) {
        try { await navigator.share({ files: [file] }); shared = true; } catch (e) { if (e && e.name === 'AbortError') return; }
      }
    }
    if (!shared) download(name, text, 'application/json');
    await db.set('lastBackup', { at: Date.now(), nights: all.filter((n) => !isNap(n)).length });
    toast(shared ? 'Backup made. Check it arrived where you sent it.' : `Backup downloaded (${name}). Keep a copy off this device.`);
    route();
  } finally { btn.disabled = false; }
}

/** Last night: the night that ended this morning (or the latest night before it), with the day's total on a ring. */
function heroCard(days) {
  const todayKey = dateKey(new Date());
  const day = days.find((d) => d.key === todayKey && d.hasNight) || [...days].reverse().find((d) => d.hasNight);
  if (!day) return h('div', { class: 'card span2' }, h('p', { class: 'muted', text: 'Your nights will appear here: record one tonight, add one by hand, or import your history in Settings.' }));
  const n = mainNight(day);
  const t = bedTimes(n);
  const isToday = day.key === todayKey;
  const band = sleepBand(day.totalSec, goal());
  const warns = diagnose(n).filter((d) => d.level === 'warn').length;
  const snore = daySnore(day); // bedside's own count when it recorded the night, as on the calendar
  return h('div', { class: 'card span2' }, h('a', { class: 'hero-link', href: nightHref(n) },
    h('div', { class: 'herorow' },
      ring({
        nightSec: day.nightSec, napSec: day.napSec, goal: goal(), band, center: hmm(day.totalSec), sub: isToday ? 'today' : shortDay(day.date),
        label: `${isToday ? 'Today' : shortDay(day.date)}: ${dur(day.totalSec)} of sleep against a ${hoursText(goal())} goal, ${BAND_NAMES[band].toLowerCase()}`,
      }),
      h('div', { class: 'herotext' },
        h('span', { class: 'lab', text: isToday ? 'Last night' : 'Latest night · ' + nightLabel(t.start).replace(/, \d{4}$/, '') }),
        h('span', { class: 'num', text: dur(day.nightSec) }),
        h('span', { class: 'band-tag b-' + band }, h('i'), goalWords(day.totalSec)),
        h('span', { class: 'time', text: `${hm(t.start)} → ${hm(t.end)}` }),
      ),
    ),
    h('div', { class: 'mini' },
      h('div', {}, h('b', { text: day.naps ? dur(day.totalSec) : '–' }), h('span', { text: day.naps ? `with ${day.naps === 1 ? 'the nap' : 'naps'}` : 'no naps' })),
      h('div', {}, h('b', { text: snore ? pct(snore.snorePct) : '–' }), h('span', { text: 'snoring' })),
      h('div', {}, h('b', { text: dur(n.monitoredSec) }), h('span', { text: n.source === 'imported' ? 'recorded (imported)' : 'recorded' })),
    ),
    warns ? h('p', { class: 'warn-line', text: warns === 1 ? `One thing worth a look: open the night.` : `${warns} things worth a look: open the night.` }) : null,
  ), tagStrip(day, isToday));
}

/**
 * One-tap tags for a day's night, right on Tonight. A tag goes on every night record of the day (a bedside recording
 * and an imported one of the same night both get it), so both the sleep and the snoring comparisons see it.
 */
function tagStrip(day, isToday) {
  const recs = day.records.filter((r) => !isNap(r));
  const on = new Set(recs.flatMap((r) => r.tags || []));
  const list = [...new Set([...app.settings.tagSet, ...on])];
  if (!list.length) return null;
  const chips = h('div', { class: 'chips', role: 'group', 'aria-label': 'Tags for this night' });
  for (const t of list) {
    const b = h('button', { type: 'button', class: 'chip', 'aria-pressed': on.has(t) ? 'true' : 'false', text: t });
    b.addEventListener('click', async () => {
      const add = !on.has(t);
      if (add) on.add(t); else on.delete(t);
      b.setAttribute('aria-pressed', add ? 'true' : 'false');
      for (const r of recs) {
        const tags = new Set(r.tags || []);
        if (add) tags.add(t); else tags.delete(t);
        r.tags = [...tags];
        await db.putNight(r);
      }
    });
    chips.append(b);
  }
  return h('div', { class: 'tagstrip' },
    h('div', { class: 'card-h' }, h('b', { text: isToday ? 'What applied last night?' : 'Tags for this night' }), h('a', { href: '#settings', text: 'Edit list' })),
    chips);
}

/** The last 7 days (today included) as bars against the goal. */
function weekCard(days) {
  const byKey = new Map(days.map((d) => [d.key, d]));
  const today = new Date(); today.setHours(0, 0, 0, 0);
  const week = [];
  for (let i = 6; i >= 0; i--) {
    const d = new Date(today.getFullYear(), today.getMonth(), today.getDate() - i);
    const k = dateKey(d);
    week.push({ key: k, date: d.getTime(), totalSec: byKey.has(k) ? byKey.get(k).totalSec : null, today: i === 0 });
  }
  const have = week.filter((d) => d.totalSec > 0);
  const ok = have.filter((d) => sleepBand(d.totalSec, goal()) === 'ok').length;
  const box = h('div', { class: 'bars7' });
  requestAnimationFrame(() => weekBars(box, week, goal()));
  return h('div', { class: 'card span2' },
    h('div', { class: 'card-h' }, h('b', { text: 'Last 7 days' }),
      h('span', { text: have.length ? `average ${dur(have.reduce((a, d) => a + d.totalSec, 0) / have.length)} · ${ok} of ${have.length} on target` : 'nothing recorded' })),
    box,
  );
}

/** Snoring and bedtime over the last 7 days' nights, each with a small trend line. */
function statCards(days) {
  const cutoff = new Date(); cutoff.setHours(0, 0, 0, 0); cutoff.setDate(cutoff.getDate() - 6);
  const recent = days.filter((d) => d.date >= cutoff.getTime() && d.hasNight);
  // one number a day, as on the calendar: bedside's own count when it recorded the night, otherwise the imported one
  const week = recent.map(daySnore).filter(Boolean);
  const avg = week.length ? week.reduce((a, n) => a + n.snorePct, 0) / week.length : null;
  const reg = regularity(recent);
  const beds = recent.map((d) => (bedTimes(mainNight(d)).start - (d.date - 6 * 3600000)) / 60000); // minutes after 18:00 the evening before
  return [
    h('div', { class: 'card stat' }, h('div', { class: 'card-h' }, h('b', { text: 'Snoring, 7 nights' })),
      h('b', { class: 'v', text: week.length ? pct(avg) : '–' }),
      h('span', { class: 's', text: week.length ? `average · last ${pct(week[week.length - 1].snorePct)}` : 'no recorded nights' }),
      spark(week.map((n) => n.snorePct), 'snore')),
    h('div', { class: 'card stat' }, h('div', { class: 'card-h' }, h('b', { text: 'Bedtime, 7 nights' })),
      h('b', { class: 'v', text: reg.n ? clockFrom6pm(reg.bedMin) : '–' }),
      h('span', { class: 's', text: reg.n ? `average · up ${clockFrom6pm(reg.wakeMin)}` : 'no nights' }),
      spark(beds, 'neutral')),
  ];
}

/** Today's naps, and a one-tap log for a nap that wasn't recorded. */
function napsCard(all) {
  const key = dateKey(new Date());
  const naps = all.filter((n) => isNap(n) && dayKeyOf(n) === key).sort((a, b) => bedTimes(a).start - bedTimes(b).start);
  const chips = h('div', { class: 'chips five' });
  for (const [label, min] of [['20 min', 20], ['45 min', 45], ['1 h', 60], ['1 h 30', 90]]) {
    chips.append(h('button', { type: 'button', class: 'chip', onclick: (e) => logNap(e.currentTarget, min) }, label));
  }
  chips.append(h('a', { class: 'chip btn', href: '#add/nap' }, 'Other…'));
  return h('div', { class: 'card span2' },
    h('div', { class: 'card-h' }, h('b', { text: 'Today’s naps' }), h('a', { href: '#add/night', text: 'Add a missed night or nap' })),
    naps.length ? h('div', { class: 'rows' }, naps.map((n) => h('a', { href: nightHref(n) },
      h('span', {}, `${hm(bedTimes(n).start)} – ${hm(bedTimes(n).end)}`, isManual(n) ? h('span', { class: 'badge', text: 'by hand' }) : null),
      h('b', { text: dur(inBedSec(n)) }),
    ))) : null,
    h('p', { class: 'hint', text: 'Napped without recording? Tap how long; it’s saved as ending now.' }),
    chips,
  );
}

/** One tap: a nap of `min` minutes that ended now, entered by hand. */
async function logNap(btn, min) {
  if (btn.disabled) return;
  btn.closest('.chips').querySelectorAll('button').forEach((b) => { b.disabled = true; }); // no double entries from a double tap
  const end = Math.floor(Date.now() / 60000) * 60000;
  const start = end - min * 60000;
  const ids = new Set((await db.allNights()).map((n) => n.id));
  await db.putNight(manualRecord({ kind: 'nap', start, end, id: manualId(start, ids) }));
  toast(`Nap saved: ${hm(start)} – ${hm(end)}. Tap it under Today’s naps to change the times.`);
  route();
}
/** The same night from the other source (bedside or an imported history), as a card: for checking one against the other. */
function sameNightOther(n, all) {
  const ov = (x) => Math.min(x.end, n.end) - Math.max(x.start, n.start);
  const o = all.filter((x) => x.source !== n.source && isSnoreNight(x) && ov(x) > 0).sort((a, b) => ov(b) - ov(a))[0];
  if (!o) return null;
  return h('a', { class: 'card', href: nightHref(o) },
    h('div', { class: 'card-h' }, h('h2', { text: o.source === 'imported' ? 'Same night, imported' : 'Same night in bedside' }), h('span', { text: '›' })),
    h('div', { class: 'mini flat' }, mini(pct(o.snorePct), 'snoring'), mini(dur(o.snoreSec), 'snore time'), mini(dur(o.monitoredSec), 'recorded')),
    h('p', { class: 'hint', text: `${hm(o.start)} – ${hm(o.end)}, overlapping this one by ${dur(ov(o) / 1000)}` }));
}

async function loadTestBuffer() {
  const base = '.private/testdata/';
  const rows = (await (await fetch(base + 'manifest.csv')).text()).trim().split('\n').slice(1).map((l) => l.split(','));
  const pick = [...rows.filter((r) => r[1] === 'snoring').slice(0, 6), ...rows.filter((r) => r[1] !== 'snoring').slice(0, 6)];
  const ctx = new OfflineAudioContext(1, 1, 44100);
  const parts = [];
  for (const r of pick.sort(() => 0.5 - Math.random())) {
    const ab = await ctx.decodeAudioData(await (await fetch(base + r[0])).arrayBuffer());
    parts.push(ab.getChannelData(0));
    parts.push(new Float32Array(44100 * 2).map(() => (Math.random() - 0.5) * 0.002)); // room hiss between clips
  }
  const total = parts.reduce((a, p) => a + p.length, 0);
  const buf = new AudioBuffer({ length: total, numberOfChannels: 1, sampleRate: 44100 });
  const data = buf.getChannelData(0);
  let o = 0;
  for (const p of parts) { data.set(p, o); o += p.length; }
  return buf;
}

async function startNight(btn, test = false, kind = 'night') {
  if (app.recorder) return;
  const label = btn.textContent;
  btn.disabled = true;
  btn.textContent = 'Starting…';
  app.lastGap = null; // last night's messages don't belong on tonight's screen
  app.lastError = null;
  try {
    const detector = await getDetector();
    const testBuffer = test ? await loadTestBuffer() : null;
    app.recorder = new Recorder({ detector, settings: app.settings, testBuffer, kind });
    app.recorder.addEventListener('tick', (e) => updateDark(e.detail));
    app.recorder.addEventListener('gap', (e) => { app.lastGap = e.detail.reason; });
    app.recorder.addEventListener('error', (e) => { app.lastError = e.detail.message; });
    app.recorder.addEventListener('wakelock', () => { if (app.recorder) updateDark(app.recorder.stats()); });
    await app.recorder.start();
    if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
    showDark();
  } catch (e) {
    app.recorder = null;
    btn.disabled = false;
    btn.textContent = label;
    const msg = e && e.name === 'NotAllowedError' ? 'bedside needs the microphone to hear snoring. Tap Start night again and choose Allow. If it doesn’t ask, allow the microphone for this site in the phone’s Settings.'
      : e && e.name === 'NotFoundError' ? 'No microphone was found.'
        : 'Could not start: ' + (e && e.message || e);
    toast(msg, 10000);
  }
}

// ---------- the dark screen ----------
// While the night screen is up, the page behind it can't be reached by keyboard or screen reader.
function setBackgroundInert(on) {
  for (const e of [view(), document.getElementById('tabs')]) e.inert = on;
}

function showDark() {
  const d = document.getElementById('dark');
  d.hidden = false;
  setBackgroundInert(true);
  // Go dark straight away, unless there is something to read first (no wake lock: the screen would lock and stop the recording).
  const st = app.recorder.stats();
  app.revealDark(!st.wakeLock);
  updateDark(st);
}

function updateDark(st) {
  const clock = document.getElementById('dark-clock');
  const status = document.getElementById('dark-status');
  const live = document.getElementById('dark-live');
  const s = st.summary || {};
  // only touch the page when the text changes: this runs every second, all night
  const set = (e, text) => { if (e.textContent !== text) e.textContent = text; };
  set(clock, hm(Date.now()));
  set(status, (app.recorder && app.recorder.kind === 'nap' ? 'Nap · ' : '') + (st.gapOpen ? 'Paused' : 'Recording') + ` ${dur(st.elapsedSec)} · snoring ${dur(s.snoreSec || 0)}`);
  if (document.getElementById('dark-controls').hidden) return; // the details aren't on screen
  const alerts = [];
  if (!st.wakeLock) alerts.push('Screen may lock: keep bedside open and set Auto-Lock to Never tonight.');
  if (st.gapOpen) alerts.push('Not recording right now (' + (app.lastGap || 'paused') + ').');
  if (app.lastError) alerts.push('Problem: ' + app.lastError);
  const kids = [
    levelBar(st),
    h('div', { text: `Level ${st.level} dB · room ${st.floor ?? '–'} dB` + (st.boostDb ? ` · boost +${st.boostDb} dB` : '') }),
    h('div', { text: `Hearing: ${st.top || '…'}` }),
    h('div', { text: `Checked ${st.analysedFrames} · skipped as quiet ${st.skippedFrames} · pauses ${st.gaps}` }),
    ...alerts.map((a) => h('div', { class: 'alert', text: a })),
  ];
  live.replaceChildren(...kids);
}

/**
 * The sound right now on a bar from -100 to -20 dBFS, with the room's quiet level (grey mark) and the level at which
 * the model hears well (line). The line sits where the boosted model input reaches -50 dBFS: in the 12/10 bench
 * the model caught about half of the snoring clips at that input level, and most of them 10 dB above it.
 * It uses the boost the room's floor calls for, not the last window's (a loud moment lowers that one), so it stays put.
 */
function levelBar(st) {
  const lo = -100, hi = -20;
  const pos = (d) => Math.max(0, Math.min(100, ((d - lo) / (hi - lo)) * 100)) + '%';
  const bar = h('div', { class: 'level', role: 'img', 'aria-label': `Sound level ${st.level} dB` });
  const fill = h('i', { class: 'fill' });
  fill.style.width = pos(st.level); // set through the style object: the page's security policy blocks style attributes
  bar.append(fill);
  if (Number.isFinite(st.floor)) { const r = h('i', { class: 'room' }); r.style.left = pos(st.floor); bar.append(r); }
  const need = h('i', { class: 'need' });
  need.style.left = pos(-50 - (Number.isFinite(st.floor) ? modelBoostDb(st.floor) : 0));
  bar.append(need);
  return h('div', {}, bar, h('div', { class: 'level-key', text: 'bar = sound now · grey = room · line = loud enough for the model' }));
}

function setupDark() {
  const d = document.getElementById('dark');
  const controls = document.getElementById('dark-controls');
  const btn = document.getElementById('stop-btn');
  let hideTimer = null;
  const reveal = (on) => {
    d.classList.toggle('show', on);
    controls.hidden = !on;
    clearTimeout(hideTimer);
    if (on) {
      if (app.recorder) updateDark(app.recorder.stats());
      hideTimer = setTimeout(() => reveal(false), 15000);
    }
  };
  app.revealDark = reveal;
  // any key brings the controls up, so the night can be stopped without a touch screen
  document.addEventListener('keydown', () => { if (!d.hidden && controls.hidden) { reveal(true); btn.focus({ preventScroll: true }); } });
  d.addEventListener('click', (e) => {
    if (e.target === btn) return;
    reveal(controls.hidden);
  });
  let holdTimer = null;
  let stopping = false;
  const cancel = () => {
    if (!holdTimer) return;
    clearTimeout(holdTimer);
    holdTimer = null;
    btn.classList.remove('holding');
    btn.textContent = 'Hold to stop';
    reveal(true); // let go early: start the 15 s countdown to dark again
  };
  const stop = async () => {
    holdTimer = null;
    btn.classList.remove('holding');
    if (stopping || !app.recorder) return;
    stopping = true;
    btn.textContent = 'Saving…';
    const rec = await app.recorder.stop().catch((err) => { toast('The night could not be saved (' + err.message + '). bedside will try to save it the next time it opens.', 10000); return null; });
    app.recorder = null;
    stopping = false;
    d.hidden = true;
    reveal(false);
    setBackgroundInert(false);
    btn.textContent = 'Hold to stop';
    if (rec) location.hash = '#night/' + encodeURIComponent(rec.id);
    else route();
  };
  const hold = () => {
    if (stopping || holdTimer) return;
    clearTimeout(hideTimer); // don't darken under a finger that is holding
    btn.classList.add('holding');
    btn.textContent = 'Keep holding…';
    holdTimer = setTimeout(stop, 2000);
  };
  btn.addEventListener('pointerdown', (e) => { e.preventDefault(); hold(); });
  ['pointerup', 'pointerleave', 'pointercancel', 'blur'].forEach((ev) => btn.addEventListener(ev, cancel));
  // the same hold from a keyboard: Space or Enter held for 2 seconds
  btn.addEventListener('keydown', (e) => { if (e.key === ' ' || e.key === 'Enter') { e.preventDefault(); if (!e.repeat) hold(); } });
  btn.addEventListener('keyup', cancel);
  btn.addEventListener('contextmenu', (e) => e.preventDefault());
}

// ---------- Nights: calendar and list ----------
const NIGHTS_VIEWS = [['sleep', 'Sleep'], ['night', 'Night'], ['snoring', 'Snoring'], ['list', 'List']];

async function renderNights(arg) {
  const all = await db.allNights();
  const mode = NIGHTS_VIEWS.some(([k]) => k === arg) ? arg : app.nightsMode || 'sleep';
  app.nightsMode = mode;
  const seg = h('div', { class: 'seg', role: 'group', 'aria-label': 'Show' });
  for (const [k, label] of NIGHTS_VIEWS) seg.append(h('button', { type: 'button', 'aria-pressed': mode === k ? 'true' : 'false', text: label, onclick: () => { location.hash = '#nights/' + k; } }));
  const head = [h('div', { class: 'top' }, h('h1', { text: 'Nights' }), mode === 'snoring' || mode === 'list' ? null : h('span', { text: `goal ${hoursText(goal())}` })), seg];
  const add = h('p', {}, h('a', { href: '#add/night', text: 'Add a missed night or nap' }));
  if (!all.length) {
    setView(...head, h('p', { class: 'muted', text: 'No nights yet. Record one from Tonight, or import your history from another app in Settings.' }), add);
    return;
  }
  setView(...head, ...(mode === 'list' ? nightList(all) : calendar(all, mode)), add);
}

function nightList(all) {
  const groups = new Map();
  for (const n of all) {
    const k = nightOf(bedTimes(n).start).toLocaleDateString(undefined, { month: 'long', year: 'numeric' });
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(n);
  }
  const kids = [];
  for (const [month, list] of groups) {
    kids.push(h('h2', { text: month }));
    kids.push(h('ul', { class: 'list' }, list.map((n) => h('li', {},
      h('a', { href: nightHref(n) },
        h('span', {}, isNap(n) ? 'Nap · ' + shortDay(bedTimes(n).start) : nightLabel(bedTimes(n).start).replace(/, \d{4}$/, ''),
          n.source === 'imported' ? h('span', { class: 'badge imp', text: 'imported' }) : null,
          isManual(n) ? h('span', { class: 'badge', text: 'by hand' }) : null,
          (n.gapSec || 0) > 600 ? h('span', { class: 'badge', text: 'gaps' }) : null),
        h('small', { text: `${dur(inBedSec(n))} ${bedWord(n)}` + (Number.isFinite(n.snorePct) ? ` · ${pct(n.snorePct)}` : '') }),
      ),
    ))));
  }
  return kids;
}

/** The snoring number for a day: bedside's own recording of the night when there is one, otherwise the imported one. */
function daySnore(d) {
  const ns = d.records.filter((r) => isSnoreNight(r) && Number.isFinite(r.snorePct));
  return ns.find((r) => r.source === 'bedside') || ns[0] || null;
}

/** Month grids, newest first. mode: 'sleep' (night + naps), 'night' (night only) or 'snoring'. */
function calendar(all, mode) {
  const days = sleepDays(all);
  const byKey = new Map(days.map((d) => [d.key, d]));
  const today = new Date(); today.setHours(0, 0, 0, 0);
  const oldest = days.length ? new Date(days[0].date) : today;
  const months = app.calMonths || 3;
  const value = (d) => {
    if (!d) return null;
    if (mode === 'snoring') { const r = daySnore(d); return r ? { num: r.snorePct, text: pct(r.snorePct).replace('.0%', '%') } : null; }
    if (mode === 'night') return d.hasNight ? { num: d.nightSec / 3600, text: hmm(d.nightSec), night: d.nightSec, nap: 0 } : null;
    return { num: d.totalSec / 3600, text: hmm(d.totalSec), night: d.nightSec, nap: d.napSec };
  };
  const hint = {
    sleep: `Each day: the night that ended that morning + that day’s naps (time in bed), coloured against your ${hoursText(goal())} goal (change it in Settings).`,
    night: `Each day: time in bed for the night that ended that morning, coloured against your ${hoursText(goal())} goal (change it in Settings).`,
    snoring: 'Each day: snoring in the night that ended that morning. bedside’s count when it recorded the night, otherwise the imported app’s (not the same scale).',
  }[mode];
  const keys = h('div', { class: 'legend cal-legend' });
  const addKey = (cls, label) => keys.append(h('span', {}, h('i', { class: 'key ' + cls }), label));
  if (mode === 'snoring') SNORE_RANGES.forEach((r, i) => addKey(`fill s${i + 1}`, r));
  else {
    for (const b of bandLegend(goal())) addKey('fill b-' + b.band, `${b.name} (${b.range})`);
    if (mode === 'sleep') addKey('dot', 'nap that day');
  }
  const kids = [h('p', { class: 'hint', text: hint }), keys];
  const short = (ms) => new Date(ms).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  const fmt = (num) => (mode === 'snoring' ? pct(num) : hmm(num * 3600));
  const fillOf = (num) => (mode === 'snoring' ? 's' + snoreStep(num) : 'b-' + sleepBand(num * 3600, goal()));
  let m = 0;
  for (; m < months; m++) {
    const first = new Date(today.getFullYear(), today.getMonth() - m, 1);
    if (first < new Date(oldest.getFullYear(), oldest.getMonth(), 1)) break;
    const y = first.getFullYear(), mo = first.getMonth();
    const n = new Date(y, mo + 1, 0).getDate();
    const vals = []; // { num, date }
    const weeks = []; // one per calendar row: { from, to, nums }
    let onTarget = 0;
    const cells = WEEKDAYS.map((w) => h('span', { class: 'dow', text: w }));
    for (let i = 0; i < first.getDay(); i++) cells.push(h('span', { class: 'pad' }));
    for (let day = 1; day <= n; day++) {
      const date = new Date(y, mo, day);
      if (day === 1 || date.getDay() === 0) weeks.push({ from: day, to: day, nums: [] });
      const wk = weeks[weeks.length - 1];
      wk.to = day;
      const key = dateKey(date);
      const d = byKey.get(key);
      const v = value(d);
      const cls = 'day' + (date > today ? ' future' : '') + (date.getTime() === today.getTime() ? ' today' : '');
      if (!v) { cells.push(h('span', { class: cls }, h('span', { class: 'd', text: String(day) }))); continue; }
      vals.push({ num: v.num, date: date.getTime() });
      wk.nums.push(v.num);
      const band = mode === 'snoring' ? null : sleepBand(v.num * 3600, goal());
      if (band === 'ok') onTarget++;
      const napped = mode === 'sleep' && d.naps > 0;
      const label = `${dayLabel(date.getTime())}: ` + (mode === 'snoring' ? `snoring ${v.text}, ${SNORE_RANGES[snoreStep(v.num) - 1]}`
        : `${dur(mode === 'night' ? d.nightSec : d.totalSec)} ${mode === 'night' ? 'in bed' : 'sleep'}, ${BAND_NAMES[band].toLowerCase()}`) + (napped ? `, ${d.naps} nap${d.naps === 1 ? '' : 's'}` : '');
      cells.push(h('a', { class: `${cls} has fill ${fillOf(v.num)}`, href: '#day/' + key, 'aria-label': label },
        h('span', { class: 'd', text: String(day) }), h('b', { text: v.text }), napped ? h('i', { class: 'nap-dot' }) : null));
    }
    const monthName = first.toLocaleDateString(undefined, { month: 'long', year: 'numeric' });
    const noun = mode === 'sleep' ? 'day' : 'night';
    const card = h('div', { class: 'card' },
      h('div', { class: 'card-h' }, h('h2', { text: monthName }), h('span', { text: vals.length ? `${vals.length} ${noun}${vals.length === 1 ? '' : 's'}` : 'nothing recorded' })));
    if (vals.length) {
      const avg = vals.reduce((a, v) => a + v.num, 0) / vals.length;
      const pick = vals.reduce((a, v) => (mode === 'snoring' ? (v.num > a.num ? v : a) : (v.num < a.num ? v : a)));
      card.append(h('div', { class: 'mini top0' },
        h('div', {}, h('b', { text: fmt(avg) }), h('span', { text: mode === 'snoring' ? 'average' : `average a ${noun}` })),
        mode === 'snoring'
          ? h('div', {}, h('b', { text: String(vals.length) }), h('span', { text: 'nights' }))
          : h('div', {}, h('b', { text: `${onTarget} of ${vals.length}` }), h('span', { text: 'on target' })),
        h('div', {}, h('b', { text: fmt(pick.num) }), h('span', { text: `${mode === 'snoring' ? 'most' : 'shortest'} · ${short(pick.date)}` })),
      ));
    }
    card.append(h('div', { class: 'cal' }, cells));
    if (vals.length) {
      // each calendar row's average, in the same colours
      card.append(h('div', { class: 'weeks' }, weeks.filter((w) => new Date(y, mo, w.from) <= today).map((w) => {
        const range = w.from === w.to ? String(w.from) : `${w.from}–${w.to}`;
        if (!w.nums.length) return h('span', { role: 'img', 'aria-label': `${short(new Date(y, mo, w.from).getTime())}–${w.to}: nothing recorded` }, h('b', { text: '–' }), range);
        const a = w.nums.reduce((x, v) => x + v, 0) / w.nums.length;
        return h('span', { class: 'fill ' + fillOf(a), role: 'img', 'aria-label': `${short(new Date(y, mo, w.from).getTime())}–${w.to}: average ${mode === 'snoring' ? pct(a) : dur(a * 3600)}` }, h('b', { text: fmt(a) }), range);
      })), h('p', { class: 'hint', text: `Week averages (${noun}s recorded), by date.` }));
    }
    kids.push(card);
  }
  // one tap shows every earlier month, and they stay shown until the app is closed
  const earlier = (today.getFullYear() - oldest.getFullYear()) * 12 + today.getMonth() - oldest.getMonth() + 1 - m;
  if (m === months && earlier > 0) {
    kids.push(h('button', { type: 'button', onclick: () => { app.calMonths = Infinity; route(); } }, `Show ${earlier} earlier month${earlier === 1 ? '' : 's'}`));
  }
  return kids;
}

// ---------- One night ----------
/** "Wed, Dec 9", with the year only when it isn't this year (so a title fits on one line). */
function dayName(ms) {
  const d = new Date(ms);
  const o = { weekday: 'short', month: 'short', day: 'numeric' };
  if (d.getFullYear() !== new Date().getFullYear()) o.year = 'numeric';
  return d.toLocaleDateString(undefined, o);
}
/** A number over its caption, for a .mini row. */
const mini = (big, small) => h('div', {}, h('b', { text: big }), h('span', { text: small }));

/**
 * One night or nap (0.1.18: built like the dashboard). Hero card with the main numbers, notes and warnings, the night's
 * sound picture with the threshold preview folded under it, the clips, the owner's notes, the times (folded) and,
 * apart from the rest, delete.
 */
async function renderNight(id) {
  const n = await db.getNight(id);
  if (!n) { setView(h('h1', { text: 'Not found' }), h('a', { href: '#nights', text: 'Back to nights' })); return; }
  const all = await db.allNights();
  const t = bedTimes(n);
  const nap = isNap(n), manual = isManual(n), imported = n.source === 'imported';
  const dk = dayKeyOf(n);
  const day = sleepDays(all.filter((x) => dayKeyOf(x) === dk))[0];
  const editor = timesEditor(n);
  const src = [manual ? 'entered by hand' : imported ? 'imported from another app' : 'recorded by bedside'];
  if (timesEdited(n)) src.push(`times fixed (recorded ${hm(n.start)} – ${hm(n.end)})`);
  const kids = [
    h('a', { href: '#nights', class: 'back', text: '‹ Nights' }),
    h('div', { class: 'top stack' },
      h('h1', { text: nap ? 'Nap · ' + dayName(t.start) : 'Night of ' + dayName(nightOf(t.start).getTime()) }),
      h('span', { class: 'src', text: src.join(' · ') })),
  ];

  // hero: time in bed and, for a recording, snoring; then the day it counts toward
  const bedHero = h('div', { class: 'herotext' },
    h('span', { class: 'lab', text: nap ? 'Nap' : 'In bed' }), h('span', { class: 'num', text: dur(inBedSec(n)) }),
    h('span', { class: 'time', text: `${hm(t.start)} → ${hm(t.end)}` }));
  const dayWord = shortDay(parseKey(dk).getTime());
  const counts = h('div', { class: 'rows in-card' }, h('a', { href: '#day/' + dk, 'aria-label': `Counts toward ${dayWord}` + (day ? `: ${dur(day.totalSec)} of sleep that day` : '') },
    h('span', {}, 'Counts toward ', h('b', { text: dayWord })),
    h('span', { class: 'go', text: (day ? `${dur(day.totalSec)} in all ` : '') + '›' })));
  const hero = h('div', { class: 'card' });
  if (manual) {
    hero.append(bedHero, counts, h('p', { class: 'hint', text: 'Entered by hand: times only, so no snoring numbers, and left out of the snoring averages.' }));
  } else {
    const step = snoreStep(n.snorePct);
    hero.append(h('div', { class: 'pair' }, bedHero, h('div', { class: 'herotext' },
      h('span', { class: 'lab', text: 'Snoring' }), h('span', { class: 'num', text: pct(n.snorePct) }),
      h('span', { class: 'band-tag small-tag' + (step ? ' s' + step : '') }, h('i'), `${dur(n.snoreSec)} of snoring`))));
    if (imported) {
      hero.append(
        h('div', { class: 'mini' },
          mini(Number.isFinite(n.appScore) ? n.appScore.toFixed(1) : '–', 'app’s score'),
          mini(n.breathLabel || '–', 'breathing'),
          mini(Number.isFinite(n.bdi) && n.bdi > 0 ? n.bdi.toFixed(1) : '–', 'breathing dist./h')),
        counts,
        h('p', { class: 'hint', text: `Recorded ${dur(n.monitoredSec)}. Imported nights bring numbers only: no sound picture and no clips.` }));
    } else {
      const thr = (n.settings && n.settings.threshold) || DEFAULTS.threshold;
      hero.append(
        h('div', { class: 'mini' },
          mini(dur(n.monitoredSec), 'recorded'), mini(dur(n.gapSec), 'not recording'),
          mini(Number.isFinite(n.index) ? n.index.toFixed(1) : '–', 'snore index')),
        counts,
        h('details', { class: 'more' }, h('summary', { text: 'More numbers' }),
          h('div', { class: 'mini flat' }, mini(dur(n.mildSec), 'mild'), mini(dur(n.loudSec), 'loud'), mini(dur(n.epicSec), 'epic')),
          h('div', { class: 'mini' },
            mini(String(n.coughEvents ?? 0), 'coughs'),
            mini(Number.isFinite(n.noiseFloorDb) ? `${n.noiseFloorDb} dB` : '–', 'room noise'),
            mini(Math.round(thr * 100) + '%', 'threshold used')),
          h('p', { class: 'hint', text: 'Snore index: minutes of snoring per hour recorded, with loud counted twice and epic three times. Room noise: the quiet level the phone hears in the room, which loudness is measured from (not calibrated, so compare nights, not other apps).' })));
    }
  }
  kids.push(hero);

  for (const d of diagnose(n)) {
    kids.push(h('div', { class: 'card notice' + (d.level === 'warn' ? ' warn' : '') }, h('span', { text: d.text }),
      d.action === 'times' ? h('button', { type: 'button', class: 'small', onclick: () => editor.focus() }, 'Fix the times') : null));
  }
  if (!nap && !manual) { const twin = sameNightOther(n, all); if (twin) kids.push(twin); }

  if (!manual && !imported) {
    const log = await db.getFrames(n.id);
    const clips = await db.clipsFor(n.id);
    const player = clipPlayer(clips);
    const chart = h('div', { class: 'chart' });
    const note = h('span');
    let pic = null; // the sound picture now drawn, which marks the clip that is playing
    player.onState((i, on) => { if (pic) pic.playing(i, on); });
    // the sound picture when the frame log is there to replay; the per-minute bars for nights from before 0.1.2
    const draw = (rec, overrides = {}) => {
      const tr = soundTrace(n, log, 170, overrides);
      if (tr) {
        pic = soundChart(chart, tr, { clips, counts: rec, onClip: (i) => player.toggle(i) });
        player.classify((t) => classAt(tr, t));
        if (player.now() !== null) pic.playing(player.now(), true);
      } else { pic = null; nightTimeline(chart, rec); }
      note.textContent = tr ? 'sound above the room' : 'snoring per minute';
    };
    kids.push(h('div', { class: 'card' },
      h('div', { class: 'card-h' }, h('h2', { text: nap ? 'Through the nap' : 'Through the night' }), note),
      chart,
      log && log.n ? thresholdPreview(n, log, draw) : null));
    requestAnimationFrame(() => draw(n));
    kids.push(h('div', { class: 'card' },
      h('div', { class: 'card-h' }, h('h2', { text: 'Loudest moments' }), h('span', { text: clips.length ? `${clips.length} clip${clips.length === 1 ? '' : 's'} · 10 s each` : '' })),
      clips.length ? player.rows : h('p', { class: 'hint', text: `No snoring clips saved for this ${what(n)}.` })));
  }

  // the owner's notes: how rested, tags, notes; each saves at once
  const seg = h('div', { class: 'seg rate', role: 'group', 'aria-labelledby': 'rest-l' });
  for (let i = 1; i <= 5; i++) {
    const b = h('button', { type: 'button', 'aria-pressed': n.rating === i ? 'true' : 'false', text: String(i) });
    b.addEventListener('click', async () => { n.rating = n.rating === i ? null : i; await db.putNight(n); seg.querySelectorAll('button').forEach((x, j) => x.setAttribute('aria-pressed', n.rating === j + 1 ? 'true' : 'false')); });
    seg.append(b);
  }
  const tags = new Set(n.tags || []);
  const chipBox = h('div', { class: 'chips', role: 'group', 'aria-label': 'Tags' });
  const saveTags = async () => { n.tags = [...tags]; await db.putNight(n); };
  for (const tg of [...new Set([...app.settings.tagSet, ...tags])]) {
    const b = h('button', { type: 'button', class: 'chip', 'aria-pressed': tags.has(tg) ? 'true' : 'false', text: tg });
    b.addEventListener('click', async () => { if (tags.has(tg)) tags.delete(tg); else tags.add(tg); b.setAttribute('aria-pressed', tags.has(tg) ? 'true' : 'false'); await saveTags(); });
    chipBox.append(b);
  }
  const newTag = h('input', { type: 'text', placeholder: 'New tag', maxlength: 40, 'aria-label': 'New tag' });
  const addTag = h('button', { type: 'button', text: 'Add' });
  addTag.addEventListener('click', async () => {
    const tg = newTag.value.trim();
    if (!tg) return;
    tags.add(tg); await saveTags();
    if (!app.settings.tagSet.includes(tg)) { app.settings.tagSet.push(tg); await saveSettings(); }
    route();
  });
  const notes = h('textarea', { id: 'night-notes', maxlength: 2000 });
  notes.value = n.notes || '';
  notes.addEventListener('change', async () => { n.notes = notes.value; await db.putNight(n); toast('Saved'); });
  kids.push(h('div', { class: 'card' },
    h('div', { class: 'card-h' }, h('h2', { text: 'Your notes' }), h('span', { text: 'saved as you go' })),
    h('span', { class: 'sub', id: 'rest-l', text: 'How rested?' }), seg,
    h('div', { class: 'ends' }, h('span', { text: '1 = worn out' }), h('span', { text: '5 = fresh' })),
    h('span', { class: 'sub', text: 'Tags' }), chipBox, h('div', { class: 'tag-new' }, newTag, addTag),
    h('label', { class: 'sub', for: 'night-notes', text: 'Notes' }), notes));

  kids.push(editor.el);
  const clipsToo = !manual && !imported;
  kids.push(h('details', { class: 'more quiet danger-zone' }, h('summary', { text: `Delete this ${what(n)}…` }),
    h('p', { text: `Removes this ${what(n)}${clipsToo ? ' and its clips' : ''} from this phone. This cannot be undone.` }),
    h('button', { type: 'button', class: 'danger', onclick: async () => {
      if (!confirm(`Delete this ${what(n)}${clipsToo ? ' and its clips' : ''}? This cannot be undone.`)) return;
      await db.deleteNight(n.id); location.hash = '#nights';
    } }, `Delete ${what(n)}`)));
  setView(...kids);
}

/**
 * Bed and wake times, and night or nap, as a card that folds away (open from the start on a hand entry). A recording
 * keeps its own start and end (re-scoring needs them): fixed times are stored next to them (bedStart, bedEnd). A hand
 * entry has no recording, so its own times change.
 */
function timesEditor(n) {
  const manual = isManual(n);
  const kind = isNap(n) ? 'nap' : 'night';
  const t = bedTimes(n);
  const s0 = toInput(t.start), e0 = toInput(t.end);
  const sIn = h('input', { type: 'datetime-local', id: 'bed-start', value: s0 });
  const eIn = h('input', { type: 'datetime-local', id: 'bed-end', value: e0 });
  const msg = h('p', { class: 'warn-line', role: 'status', hidden: true });
  const reset = timesEdited(n) && !manual ? h('button', { type: 'button', onclick: async () => {
    delete n.bedStart; delete n.bedEnd;
    await db.putNight(n); toast('Back to the recorded times.'); route();
  } }, 'Use the recorded times') : null;
  const save = h('button', { type: 'button', class: reset ? 'primary' : 'primary wide', onclick: async () => {
    const s = fromInput(sIn.value), e = fromInput(eIn.value);
    const err = checkTimes(s, e, kind);
    if (err) { msg.textContent = err; msg.hidden = false; return; }
    const minute = (ms) => Math.floor(ms / 60000) * 60000;
    if (manual) { n.start = s; n.end = e; } else {
      // only a field that was changed is stored; one set back to the recording's own minute goes back to the recording
      if (sIn.value !== s0) { if (s === minute(n.start)) delete n.bedStart; else n.bedStart = s; }
      if (eIn.value !== e0) { if (e === minute(n.end)) delete n.bedEnd; else n.bedEnd = e; }
    }
    await db.putNight(n);
    toast('Times saved.');
    route();
  } }, 'Save times');
  const seg = h('div', { class: 'seg', role: 'group', 'aria-label': 'Night or nap' });
  for (const [k, label] of [['night', 'Night'], ['nap', 'Nap']]) {
    seg.append(h('button', { type: 'button', 'aria-pressed': kind === k ? 'true' : 'false', text: label, onclick: async () => {
      if (kind === k) return;
      if (k === 'nap') n.kind = 'nap'; else delete n.kind;
      await db.putNight(n); toast(k === 'nap' ? 'Saved as a nap.' : 'Saved as a night.'); route();
    } }));
  }
  const el = h('details', { class: 'card', open: manual ? true : null },
    h('summary', {}, h('h2', { text: 'Times' }), h('span', {}, `${hm(t.start)} – ${hm(t.end)} · ${kind}`, h('b', {}, h('i', { text: ' · ' }), 'Change'))),
    h('span', { class: 'sub', text: 'This was a' }), seg,
    h('div', { class: 'field' }, h('label', { for: 'bed-start', text: kind === 'nap' ? 'Nap start' : 'In bed' }), sIn),
    h('div', { class: 'field' }, h('label', { for: 'bed-end', text: kind === 'nap' ? 'Nap end' : 'Up' }), eIn),
    msg,
    reset ? h('div', { class: 'grid2' }, save, reset) : save,
    h('p', { class: 'hint', text: manual ? 'Entered by hand, so these are its only times.'
      : `For when bedside was started late, or left running after you got up. The recording stays as it was; only the ${kind === 'nap' ? 'nap' : 'sleep'} times change.` }),
  );
  return { el, focus() { el.open = true; el.scrollIntoView({ block: 'center' }); eIn.focus({ preventScroll: true }); } };
}

/** A night or nap as a row for the day page. */
function recordRow(n) {
  const t = bedTimes(n);
  return h('a', { href: nightHref(n) },
    h('span', {}, h('b', { text: `${isNap(n) ? 'Nap' : 'Night'} ${hm(t.start)} – ${hm(t.end)}` }),
      n.source === 'imported' ? h('span', { class: 'badge imp', text: 'imported' }) : null,
      isManual(n) ? h('span', { class: 'badge', text: 'by hand' }) : null,
      timesEdited(n) ? h('span', { class: 'badge', text: 'times fixed' }) : null,
      h('small', { text: `${dur(inBedSec(n))} ${bedWord(n)}` + (Number.isFinite(n.snorePct) ? ` · snoring ${pct(n.snorePct)}` : '') })),
    h('span', { class: 'go', text: '›' }));
}

// ---------- One day ----------
async function renderDay(key) {
  const date = parseKey(key);
  if (!date) { setView(h('h1', { text: 'Day not found' }), h('a', { href: '#nights', text: 'Back to nights' })); return; }
  const recs = (await db.allNights()).filter((n) => dayKeyOf(n) === key).sort((a, b) => bedTimes(a).start - bedTimes(b).start);
  const d = sleepDays(recs)[0];
  const prev = new Date(date.getFullYear(), date.getMonth(), date.getDate() - 1);
  const next = new Date(date.getFullYear(), date.getMonth(), date.getDate() + 1);
  const today = new Date(); today.setHours(0, 0, 0, 0);
  const nav = h('div', { class: 'nav' },
    h('a', { href: '#day/' + dateKey(prev), 'aria-label': 'Previous day, ' + dayName(prev.getTime()), text: '‹' }),
    next <= today ? h('a', { href: '#day/' + dateKey(next), 'aria-label': 'Next day, ' + dayName(next.getTime()), text: '›' }) : h('span', { 'aria-hidden': 'true', text: '›' }));
  let hero;
  if (d) {
    const band = sleepBand(d.totalSec, goal());
    const parts = [];
    if (d.hasNight) parts.push(`night ${dur(d.nightSec)}`);
    if (d.naps) parts.push(`${d.naps === 1 ? 'nap' : d.naps + ' naps'} ${dur(d.napSec)}`);
    hero = h('div', { class: 'card' }, h('div', { class: 'herorow' },
      ring({ nightSec: d.nightSec, napSec: d.napSec, goal: goal(), band, center: hmm(d.totalSec), sub: 'of ' + hoursText(goal()),
        label: `${dur(d.totalSec)} of sleep against a ${hoursText(goal())} goal, ${BAND_NAMES[band].toLowerCase()}` }),
      h('div', { class: 'herotext' },
        h('span', { class: 'lab', text: 'Sleep in all' }), h('span', { class: 'num', text: dur(d.totalSec) }),
        bandTag(d.totalSec), h('span', { class: 'time', text: parts.join(' + ') }))));
  } else {
    hero = h('div', { class: 'card' }, h('p', { class: 'muted', text: 'Nothing recorded for this day.' }));
  }
  const nights = recs.filter((n) => !isNap(n)).length, naps = recs.length - nights;
  const count = [nights ? `${nights} night${nights === 1 ? '' : 's'}` : '', naps ? `${naps} nap${naps === 1 ? '' : 's'}` : ''].filter(Boolean).join(' · ');
  setView(
    h('a', { href: '#nights', class: 'back', text: '‹ Nights' }),
    h('div', { class: 'top' }, h('h1', { text: dayName(date.getTime()) }), nav),
    hero,
    h('div', { class: 'card' },
      h('div', { class: 'card-h' }, h('h2', { text: 'What counted' }), h('span', { text: count })),
      recs.length ? h('div', { class: 'rows stacked' }, recs.map(recordRow)) : null,
      h('a', { class: 'btn wide', href: '#add/night', text: '+ Add a missed night or nap' }),
      h('details', { class: 'more' }, h('summary', { text: 'How a day is counted' }),
        h('p', { text: 'A day = the night that ended that morning + that day’s naps, as time in bed. Time two records share (two apps recording the same night) counts once.' }))),
  );
}

// ---------- Add a night or nap by hand ----------
async function renderAdd(arg) {
  const kind = arg === 'nap' ? 'nap' : 'night';
  const all = await db.allNights();
  const now = new Date();
  let s, e, fromAvg = false;
  if (kind === 'nap') {
    e = Math.floor(now.getTime() / 60000) * 60000;
    s = e - 45 * 60000;
  } else {
    // last night, at the usual times of the past 30 days (or 21:00 → 05:00 when there's no history)
    const r = regularity(sleepDays(all.filter((n) => n.start > Date.now() - 30 * 86400000)));
    fromAvg = r.n >= 3;
    const bedMin = fromAvg ? Math.round(r.bedMin / 5) * 5 : 180;
    const wakeMin = fromAvg ? Math.round(r.wakeMin / 5) * 5 : 660;
    let back = 1;
    const at = (m) => new Date(now.getFullYear(), now.getMonth(), now.getDate() - back, 18, m).getTime();
    if (at(wakeMin) > now.getTime()) back = 2;
    s = at(bedMin); e = at(wakeMin);
  }
  const seg = h('div', { class: 'seg', role: 'group', 'aria-label': 'Night or nap' });
  for (const [k, label] of [['night', 'Night'], ['nap', 'Nap']]) seg.append(h('button', { type: 'button', 'aria-pressed': kind === k ? 'true' : 'false', text: label, onclick: () => { location.hash = '#add/' + k; } }));
  const sIn = h('input', { type: 'datetime-local', id: 'add-start', value: toInput(s) });
  const eIn = h('input', { type: 'datetime-local', id: 'add-end', value: toInput(e) });
  const msg = h('p', { class: 'warn-line', role: 'status', hidden: true });
  // "7h 15m in bed · counts toward Thu, Dec 10", kept up to date as the times change
  const sum = h('p', { class: 'sum-line', role: 'status' });
  const update = () => {
    const a = fromInput(sIn.value), b = fromInput(eIn.value);
    if (!(b > a)) { sum.replaceChildren(); return; }
    const key = dayKeyOf(manualRecord({ kind, start: a, end: b, id: 'preview' }));
    sum.replaceChildren(h('b', { text: dur((b - a) / 1000) }), kind === 'nap' ? ' nap · counts toward ' : ' in bed · counts toward ', h('b', { text: shortDay(parseKey(key).getTime()) }));
  };
  sIn.addEventListener('input', update);
  eIn.addEventListener('input', update);
  update();
  const save = h('button', { type: 'button', class: 'primary wide', onclick: async () => {
    const a = fromInput(sIn.value), b = fromInput(eIn.value);
    const err = checkTimes(a, b, kind);
    if (err) { msg.textContent = err; msg.hidden = false; return; }
    const clash = all.find((n) => { const t = bedTimes(n); return Math.min(t.end, b) - Math.max(t.start, a) > 0; });
    if (clash) {
      const t = bedTimes(clash);
      if (!confirm(`This overlaps a ${what(clash)} already saved (${shortDay(t.start)}, ${hm(t.start)} – ${hm(t.end)}). Save it anyway? Overlapping time counts once.`)) return;
    }
    const rec = manualRecord({ kind, start: a, end: b, id: manualId(a, new Set(all.map((n) => n.id))) });
    await db.putNight(rec);
    toast(`${kind === 'nap' ? 'Nap' : 'Night'} saved: ${hm(a)} – ${hm(b)}.`);
    location.hash = '#day/' + dayKeyOf(rec);
  } }, kind === 'nap' ? 'Save nap' : 'Save night');
  setView(
    h('a', { href: '#nights', class: 'back', text: '‹ Nights' }),
    h('div', { class: 'top' }, h('h1', { text: 'Add a night or nap' }), h('span', { text: 'by hand' })),
    h('div', { class: 'card' },
      seg,
      h('div', { class: 'field' }, h('label', { for: 'add-start', text: kind === 'nap' ? 'Nap start' : 'In bed' }), sIn),
      h('div', { class: 'field' }, h('label', { for: 'add-end', text: kind === 'nap' ? 'Nap end' : 'Up' }), eIn),
      msg, sum, save,
      h('p', { class: 'hint', text: kind === 'nap' ? 'The times start at the last 45 minutes.'
        : fromAvg ? 'The times start at your usual bed and wake times of the past 30 days.' : 'The times start at 21:00 – 05:00 last night.' }),
      h('details', { class: 'more' }, h('summary', { text: 'What “by hand” means' }),
        h('p', { text: 'For sleep bedside didn’t record. It’s marked as entered by hand: times only, left out of the snoring numbers.' }))),
  );
}

/** Preview this night at another snore threshold (from its frame log), folded under the night's picture. Nothing is saved unless the button is used. */
function thresholdPreview(n, log, redraw) {
  const saved = (n.settings && n.settings.threshold) || DEFAULTS.threshold;
  const p100 = (v) => Math.round(v * 100) + '%';
  const range = h('input', { type: 'range', id: 'thr-try', min: 0.2, max: 0.9, step: 0.05, value: saved });
  const val = h('b', { class: 'val' });
  const out = h('p', { class: 'sum-line', role: 'status' });
  const apply = h('button', { type: 'button', class: 'wide', disabled: true });
  let frame = 0;
  const show = (draw = true) => {
    const thr = Math.round(Number(range.value) * 100) / 100;
    const same = Math.abs(thr - saved) < 0.001;
    const r = same ? n : rescore(n, log, { threshold: thr });
    if (draw) redraw(r, same ? {} : { threshold: thr });
    const diff = r.snoreSec - n.snoreSec;
    val.textContent = p100(thr);
    out.textContent = same ? `Counted at ${p100(saved)}: snoring ${pct(n.snorePct)} (${dur(n.snoreSec)}).`
      : `At ${p100(thr)}: snoring ${pct(r.snorePct)} (${dur(r.snoreSec)}), ` + (diff === 0 ? `the same as at ${p100(saved)}` : `${dur(Math.abs(diff))} ${diff < 0 ? 'less' : 'more'} than at ${p100(saved)}`) + '. Preview only: the picture above shows it.';
    apply.textContent = `Use ${p100(thr)} for all nights`;
    apply.disabled = same;
  };
  range.addEventListener('input', () => { cancelAnimationFrame(frame); frame = requestAnimationFrame(show); });
  apply.addEventListener('click', async () => { if ((await rescoreAll(Number(range.value))) !== null) route(); });
  show(false); // the chart is drawn once the page is on screen
  return h('details', { class: 'more' }, h('summary', { text: 'Try another snore threshold' }),
    h('p', { class: 'set-row' }, h('label', { class: 'what', for: 'thr-try', text: 'Count as snoring when the model is this sure' }), val),
    range,
    h('div', { class: 'ends' }, h('span', { text: 'Catches more' }), h('span', { text: 'Catches less' })),
    out, apply);
}

/**
 * The saved clips as rows: a play button, the clip's sound wave (tap it to play from there), its time and loudness
 * (with a dot in the colour of the snoring there). One plays at a time. The first few show; "Show all N" brings the
 * rest. toggle(i) plays or pauses clip i (a marker on the night's chart); onState(f) hears every start and stop.
 */
function clipPlayer(clips, first = 5) {
  let current = null;
  const listeners = [];
  const items = clips.map((c, i) => {
    const url = URL.createObjectURL(c.audio);
    app.urls.push(url);
    const audio = h('audio', { preload: 'none', src: url, hidden: true }); // in the row, so leaving the page stops it
    const btn = h('button', { type: 'button', class: 'play', 'aria-label': `Play the clip from ${hm(c.t)}` }, icon('play'));
    const wave = h('div', { class: 'wave' });
    const dot = h('i', { class: 'cdot', hidden: true }); // the kind of snoring there, once the sound picture is drawn
    const row = h('div', { class: 'clip' }, btn, wave,
      h('div', { class: 'when' }, h('b', { text: hm(c.t) }), h('small', {}, dot, Number.isFinite(c.rel) ? `+${c.rel} dB` : '')), audio);
    const it = { row, audio, dot, wave: null };
    let frame = 0;
    const tick = () => { if (it.wave) it.wave.progress(audio.currentTime / (audio.duration || 10)); if (!audio.paused) frame = requestAnimationFrame(tick); };
    const show = (on) => {
      row.classList.toggle('on', on);
      btn.replaceChildren(icon(on ? 'pause' : 'play'));
      btn.setAttribute('aria-label', `${on ? 'Pause' : 'Play'} the clip from ${hm(c.t)}`);
      for (const f of listeners) f(i, on);
    };
    audio.addEventListener('play', () => { show(true); cancelAnimationFrame(frame); tick(); });
    audio.addEventListener('pause', () => { show(false); cancelAnimationFrame(frame); tick(); });
    audio.addEventListener('ended', () => { audio.currentTime = 0; if (it.wave) it.wave.progress(0); });
    it.start = (from = null) => {
      if (current && current !== it) current.audio.pause();
      current = it;
      if (from !== null) {
        const at = () => { audio.currentTime = from * (audio.duration || 10); };
        if (Number.isFinite(audio.duration)) at(); else audio.addEventListener('loadedmetadata', at, { once: true });
      }
      audio.play().catch(() => toast('This clip could not be played.'));
    };
    btn.addEventListener('click', () => (audio.paused ? it.start() : audio.pause()));
    c.audio.arrayBuffer().then((buf) => {
      const p = wavPeaks(buf, 90);
      if (p) it.wave = clipWave(wave, p.peaks, { onSeek: (f) => it.start(f) });
    }).catch(() => {});
    return it;
  });
  // the first few rows, then "Show all N" for the rest (they follow on in time order)
  const rest = items.slice(first);
  const more = rest.length ? h('button', { type: 'button', class: 'show-all', text: `Show all ${items.length}` }) : null;
  const expand = () => { for (const it of rest) it.row.hidden = false; if (more) more.remove(); };
  for (const it of rest) it.row.hidden = true;
  if (more) more.addEventListener('click', expand);
  return {
    rows: [...items.map((it) => it.row), more],
    /** Play clip i, or pause it if it is playing; a row behind "Show all" comes out first. */
    toggle(i) {
      const it = items[i];
      if (!it) return;
      if (it.row.hidden) expand();
      if (it.audio.paused) it.start(); else it.audio.pause();
    },
    /** f(i, on) whenever a clip starts or stops. */
    onState(f) { listeners.push(f); },
    /** The clip playing now, or null. */
    now() { const k = items.findIndex((it) => !it.audio.paused); return k < 0 ? null : k; },
    /** Colour each row's dot by the kind of snoring at its moment: kindAt(t) gives 0–3, or null for no dot. */
    classify(kindAt) {
      items.forEach((it, i) => { const k = kindAt(clips[i].t); it.dot.hidden = k === null; it.dot.className = 'cdot c' + (k ?? 0); });
    },
  };
}

/** Count every re-scorable night again at this threshold, and use it for future nights. Returns how many, or null if cancelled. */
async function rescoreAll(threshold) {
  const thr = Math.round(threshold * 100) / 100;
  const ids = new Set(await db.frameIds());
  const bedside = (await db.allNights()).filter((x) => x.source === 'bedside' && !isManual(x));
  const can = bedside.filter((x) => ids.has(x.id));
  const cannot = bedside.length - can.length;
  if (!confirm(`Count snoring at ${Math.round(thr * 100)}% for future nights and re-score ${can.length} saved night${can.length === 1 ? '' : 's'}?`
    + (cannot ? ` ${cannot} older night${cannot === 1 ? '' : 's'} (recorded before version 0.1.2) can’t be re-scored and keep their numbers.` : '')
    + ' You can change it back the same way.')) return null;
  for (const x of can) await db.putNight(rescore(x, await db.getFrames(x.id), { threshold: thr }));
  app.settings.threshold = thr;
  await saveSettings();
  toast(`Snore threshold ${Math.round(thr * 100)}%: ${can.length} night${can.length === 1 ? '' : 's'} re-scored.`);
  return can.length;
}

// ---------- Trends ----------
const hrs = (hours) => (Number.isFinite(hours) ? dur(hours * 3600) : '–');

async function renderTrends(rangeArg) {
  const all = await db.allNights();
  const key = ['30', '90', '365', 'all'].includes(rangeArg) ? rangeArg : 'all';
  const days = { '30': 30, '90': 90, '365': 365, all: 0 }[key];
  const recs = inRange(all, days);
  const seg = h('div', { class: 'seg', role: 'group', 'aria-label': 'Time range' });
  for (const [k, label] of [['30', '30 days'], ['90', '90 days'], ['365', '1 year'], ['all', 'All']]) {
    seg.append(h('button', { type: 'button', 'aria-pressed': key === k ? 'true' : 'false', text: label, onclick: () => { location.hash = '#trends/' + k; } }));
  }
  const title = (sub) => h('div', { class: 'top' }, h('h1', { text: 'Trends' }), sub ? h('span', { text: sub }) : null);
  if (!recs.length) { setView(title(), seg, h('p', { class: 'muted', text: 'No nights in this range.' })); return; }

  // sleep: every night and nap, recorded, imported or entered by hand
  const sdays = sleepDays(recs);
  const sum = sleepSummary(sdays);
  const rowCount = key === '30' ? 30 : 60;
  const lastDay = sdays.length ? sdays[sdays.length - 1].date : Date.now();
  const rows = diaryRows(all, lastDay, rowCount);
  let diaryDays = rows.length; // the diary leaves off the empty days before the first one with sleep
  while (diaryDays > 1 && !rows[diaryDays - 1].segs.length) diaryDays--;
  const rowKeys = new Set(rows.map((r) => r.key));
  const reg = regularity(sleepDays(all).filter((d) => rowKeys.has(d.key))); // the diary's days, for its own note
  const usual = regularity(sdays); // the chosen range, for the Usual hours tile
  const wkend = weekendSplit(sdays);
  const sleepChartBox = h('div'), diary = h('div'), wkSleep = h('div');
  const counts = bandCounts(sdays, goal());
  const split = h('div', { class: 'split', role: 'img', 'aria-label': 'Days by band: ' + BANDS.filter((b) => counts[b]).map((b) => `${BAND_NAMES[b]} ${counts[b]}`).join(', ') });
  const splitKey = h('div', { class: 'legend' });
  for (const b of BANDS) {
    if (!counts[b]) continue;
    const seg = h('i', { class: 'b-' + b });
    seg.style.flexGrow = String(counts[b]); // set through the style object (security policy)
    split.append(seg);
    splitKey.append(h('span', {}, h('i', { class: 'key fill b-' + b }), `${BAND_NAMES[b]} ${Math.round((counts[b] / counts.n) * 100)}% (${counts[b]})`));
  }
  const card = (head, side, ...kids) => h('div', { class: 'card span2' }, h('div', { class: 'card-h' }, h('b', { text: head }), side ? h('span', { text: side }) : null), ...kids);
  const stat = (head, v, sub, extra, small) => h('div', { class: 'card stat' }, h('div', { class: 'card-h' }, h('b', { text: head })),
    h('b', { class: small ? 'v sm' : 'v', text: v }), sub ? h('span', { class: 's', text: sub }) : null, extra || null);
  const byKey = new Map(sleepDays(all).map((d) => [d.key, d]));
  const bandOf = (k) => { const d = byKey.get(k); return d ? sleepBand(d.totalSec, goal()) : null; };

  // snoring: recorded and imported nights only (not naps, not hand entries)
  const nights = recs.filter(isSnoreNight);
  const hd = headline(nights);
  const bySource = {};
  for (const src of ['imported', 'bedside']) {
    const pts = nights.filter((n) => n.source === src && Number.isFinite(n.snorePct)).map((n) => ({ x: n.start, y: n.snorePct }));
    bySource[src] = rolling(pts, 14);
  }
  const trend = h('div');
  const wk = h('div');
  // tags: sleep a day (every day in the range) and snoring (recorded nights), each with and without the tag
  const snoreByTag = new Map(tagComparison(nights).map((r) => [r.tag, r]));
  const sleepByTag = new Map(tagSleep(sdays).map((r) => [r.tag, r]));
  const tagNames = [...new Set([...sleepByTag.keys(), ...snoreByTag.keys()])]
    .sort((a, b) => (sleepByTag.get(b)?.nWith || 0) - (sleepByTag.get(a)?.nWith || 0) || a.localeCompare(b));
  const both = (big, small) => [h('b', { text: big }), h('small', { text: small })];
  const tagRow = (t) => {
    const sl = sleepByTag.get(t), sn = snoreByTag.get(t);
    const n = sl ? sl.nWith : sn.nWith;
    return h('tr', {},
      h('td', {}, both(t, `${n} day${n === 1 ? '' : 's'}`)),
      h('td', { class: 'num' }, sl ? both(hrs(sl.avgWith), `without ${hrs(sl.avgWithout)}`) : both('–', '')),
      h('td', { class: 'num' }, sn ? both(pct(sn.avgWith), `without ${pct(sn.avgWithout)}` + (sn.nWith !== n ? ` · ${sn.nWith} night${sn.nWith === 1 ? '' : 's'}` : '')) : both('–', 'not recorded')),
    );
  };
  const spread = Number.isFinite(usual.wakeSd) ? `wake time varies ±${Math.round(usual.wakeSd)} min` : '';
  const rangeName = { '30': 'last 30 days', '90': 'last 90 days', '365': 'last year', all: 'all time' }[key];
  setView(
    title(`${rangeName} · to ${shortDay(lastDay)}`),
    seg,
    h('h2', { text: 'Sleep' }),
    h('div', { class: 'grid2' },
      stat('Average sleep a day', hrs(sum.avgHours), `${sum.days} ${sum.days === 1 ? 'day' : 'days'} with sleep`, spark(sdays.slice(-60).map((d) => d.totalSec / 3600), 'sleep')),
      stat('On target', `${counts.ok || 0} of ${counts.n}`,
        BANDS.filter((b) => b !== 'ok' && counts[b]).map((b) => `${counts[b]} ${BAND_NAMES[b].toLowerCase()}`).join(' · ') || 'every day', split),
      stat('Usual hours', usual.n ? `${clockFrom6pm(usual.bedMin)} → ${clockFrom6pm(usual.wakeMin)}` : '–', usual.n ? spread || 'in bed → up' : 'no nights', null, true),
      stat('Naps', sum.napDays ? hrs(sum.avgNapMin / 60) : '–', sum.napDays ? `average, on ${sum.napDays} day${sum.napDays === 1 ? '' : 's'} with naps` : 'none in this range'),
      card(`Days against your ${hoursText(goal())} goal`, `${counts.n} days`, splitKey),
      card('Sleep per day', null, sleepChartBox,
        h('p', { class: 'hint', text: 'A day = the night that ended that morning + that day’s naps. It’s time in bed, so it includes falling asleep and any time awake; days with nothing recorded are left out, not counted as zero.' })),
      card('Sleep diary', `${diaryDays} days · total at right`, diary,
        reg.n ? h('p', { class: 'hint', text: `Over these ${reg.n} night${reg.n === 1 ? '' : 's'}: usually in bed ${clockFrom6pm(reg.bedMin)}, up ${clockFrom6pm(reg.wakeMin)}` + (Number.isFinite(reg.wakeSd) ? `; wake time varies by about ±${Math.round(reg.wakeSd)} min (standard deviation: about 2 days in 3 fall within it).` : '.') }) : null),
      card('Sleep by weekday', null, wkSleep,
        wkend.weekend.n && wkend.weekdays.n ? h('p', { class: 'hint', text: `Weekends (Sat and Sun, after Friday and Saturday nights): ${hrs(wkend.weekend.avg)} a day over ${wkend.weekend.n} days. Mon–Fri: ${hrs(wkend.weekdays.avg)} over ${wkend.weekdays.n} days.` }) : null),
    ),
    h('h2', { text: 'Snoring' }),
    nights.length ? h('div', { class: 'grid2' },
      stat('Average snoring', pct(hd.avgPct), `${hd.count} night${hd.count === 1 ? '' : 's'}`),
      stat('Recorded a night', Number.isFinite(hd.avgHours) ? hd.avgHours.toFixed(1) + ' h' : '–', 'average'),
      card('Snoring per night', null, trend,
        nights.some((n) => n.source === 'imported') && nights.some((n) => n.source === 'bedside')
          ? h('p', { class: 'hint', text: 'Different detectors: compare each source’s trend, not their levels.' }) : null),
      card('Snoring by weekday', 'evening the night started', wk),
    ) : h('p', { class: 'muted', text: 'No recorded nights in this range.' }),
    h('h2', { text: 'Tags' }),
    tagNames.length ? h('div', { class: 'card' },
      h('div', { class: 'card-h' }, h('b', { text: 'With the tag, and without it' })),
      h('table', { class: 'tags-table' },
        h('thead', {}, h('tr', {}, h('th', { text: 'Tag' }), h('th', { class: 'num', text: 'Sleep a day' }), h('th', { class: 'num', text: 'Snoring' }))),
        h('tbody', {}, tagNames.map(tagRow)),
      ),
      h('p', { class: 'hint', text: 'Sleep a day counts the whole day the tagged night or nap belongs to (night + naps). Snoring counts recorded nights only. A pattern, not proof: few days, or days that differ in other ways, can mislead.' }),
    ) : h('p', { class: 'muted', text: 'Tag nights (late meal, congestion, slept on back…) to compare them here.' }),
  );
  requestAnimationFrame(() => {
    sleepTrendChart(sleepChartBox, sdays, { goal: goal() });
    diaryChart(diary, rows, { bandOf, goal: goal(), totalOf: (k) => byKey.get(k)?.totalSec || 0 });
    weekdayChart(wkSleep, byWeekdaySleep(sdays), {
      ...HOURS, goal: goal(), colorOf: (avg) => BAND_COLORS[sleepBand(avg * 3600, goal())],
    });
    if (nights.length) { trendChart(trend, nights, bySource); weekdayChart(wk, byWeekday(nights)); }
  });
}

// ---------- Settings ----------
async function renderSettings() {
  const s = app.settings;
  const nights = await db.allNights();
  let est = null;
  try { est = navigator.storage && navigator.storage.estimate ? await navigator.storage.estimate() : null; } catch { est = null; }
  let persisted = null;
  try { persisted = navigator.storage && navigator.storage.persisted ? await navigator.storage.persisted() : null; } catch { persisted = null; }
  const saved = () => toast('Saved.');
  // one setting per row: its name (and a line of help) on the left, the control on the right
  const what = (name, help) => h('span', { class: 'what' }, name, help ? h('small', { text: help }) : null);
  const cardH = (title, side) => h('div', { class: 'card-h' }, h('h2', { text: title }), side ? h('span', { text: side }) : null);
  const more = (summary, ...paras) => h('details', { class: 'more' }, h('summary', { text: summary }), ...paras.map((t) => (typeof t === 'string' ? h('p', { text: t }) : t)));
  // a file picker that looks like the other buttons: the real input sits inside the label, hidden from sight only
  const filePick = (text, input) => h('label', { class: 'btn file' }, text, input);

  const p100 = (v) => Math.round(v * 100) + '%';
  const thr = h('input', { type: 'range', id: 'thr', min: 0.2, max: 0.9, step: 0.05, value: s.threshold });
  const thrLabel = h('b', { class: 'val', text: p100(s.threshold) });
  thr.addEventListener('input', () => { thrLabel.textContent = p100(Number(thr.value)); });
  thr.addEventListener('change', async () => { s.threshold = Math.round(Number(thr.value) * 100) / 100; await saveSettings(); toast('Saved. Applies from the next night.'); route(); });
  const frameIds = await db.frameIds();
  const rescoreBtn = frameIds.length ? h('button', { type: 'button', class: 'small', onclick: async () => { if ((await rescoreAll(s.threshold)) !== null) route(); } }, `Re-score saved nights at ${p100(s.threshold)}`) : null;

  const goalSel = h('select', { id: 'goal' });
  for (let g = 6; g <= 9; g += 0.5) goalSel.append(h('option', { value: String(g), text: hoursText(g) + (g === GOAL_DEFAULT ? ' (default)' : '') }));
  goalSel.value = String(goal());
  goalSel.addEventListener('change', async () => { s.sleepGoal = goalOf(Number(goalSel.value)); await saveSettings(); saved(); route(); });
  const goalKey = h('div', { class: 'legend' });
  for (const b of bandLegend(goal())) goalKey.append(h('span', {}, h('i', { class: 'key fill b-' + b.band }), `${b.name} (${b.range})`));

  const saver = h('input', { type: 'checkbox', id: 'saver', class: 'switch', role: 'switch' });
  saver.checked = s.batterySaver !== false;
  saver.addEventListener('change', async () => { s.batterySaver = saver.checked; await saveSettings(); saved(); });

  const clips = h('input', { type: 'number', id: 'clips', inputmode: 'numeric', min: 0, max: 40, value: s.clipsPerNight });
  clips.addEventListener('change', async () => { s.clipsPerNight = Math.max(0, Math.min(40, Math.round(Number(clips.value) || 0))); clips.value = s.clipsPerNight; await saveSettings(); saved(); });
  const keep = h('input', { type: 'number', id: 'keep', inputmode: 'numeric', min: 1, max: 3650, value: s.clipDays });
  keep.addEventListener('change', async () => { s.clipDays = Math.max(1, Math.min(3650, Math.round(Number(keep.value) || 30))); keep.value = s.clipDays; await saveSettings(); saved(); });

  const impFile = h('input', { type: 'file', accept: '.csv,text/csv', 'aria-label': 'Import a CSV file from another app' });
  impFile.addEventListener('change', async () => {
    const f = impFile.files && impFile.files[0];
    impFile.value = ''; // so picking the same file again (after a cancel) still works
    if (!f) return;
    if (f.size > 20 * 1024 * 1024) { toast('That file is too large to import.'); return; }
    try {
      const { nights: imported, skipped } = parseImport(await f.text());
      const have = new Map((await db.allNights()).map((n) => [n.id, n]));
      const fresh = imported.filter((n) => !have.has(n.id)).length;
      const again = imported.length - fresh;
      if (!confirm(`Import ${imported.length} night${imported.length === 1 ? '' : 's'} from this file?` + (again ? ` ${fresh} new; ${again} already here are updated and keep your tags, notes and ratings.` : '') + (skipped ? ` ${skipped} rows can’t be read and will be skipped.` : ''))) return;
      await db.putNights(imported.map((n) => mergeImported(have.get(n.id), n)));
      toast(`Imported ${imported.length} nights` + (skipped ? ` (${skipped} rows skipped)` : '') + '.', 6000);
      route();
    } catch (e) { toast(e.message, 8000); }
  });

  const restore = h('input', { type: 'file', accept: '.json,application/json', 'aria-label': 'Restore from a backup file' });
  restore.addEventListener('change', async () => {
    const f = restore.files && restore.files[0];
    restore.value = ''; // so picking the same file again (after a cancel) still works
    if (!f) return;
    if (f.size > 200 * 1024 * 1024) { toast('That file is too large for a bedside backup.'); return; }
    try {
      const { nights: list, frames, settings, skipped } = readBackup(await f.text());
      if (!confirm(`Restore ${list.length} nights` + (settings ? ' and the settings' : '') + ' from this backup? Nights with the same date are replaced.')) return;
      await db.putNights(list);
      if (frames.length) await db.putFramesList(frames);
      if (settings) { app.settings = sanitizeSettings(settings, SETTING_DEFAULTS); await saveSettings(); }
      toast(`Restored ${list.length} nights` + (skipped ? `, skipped ${skipped}` : '') + '.');
      route();
    } catch (e) { toast(e.message, 8000); }
  });

  // the tag list offered on each night's page: tap a tag to take it off the list (nights already tagged keep it)
  const tagChips = h('div', { class: 'chips' });
  for (const t of s.tagSet) {
    tagChips.append(h('button', { type: 'button', class: 'chip', 'aria-label': `Remove ${t} from the tag list`, onclick: async () => {
      s.tagSet = s.tagSet.filter((x) => x !== t); await saveSettings();
      toast(`Removed “${t}” from the list. Nights already tagged with it keep it.`); route();
    } }, t, h('span', { class: 'x', 'aria-hidden': 'true', text: '×' })));
  }
  const newTag = h('input', { type: 'text', class: 'grow', placeholder: 'New tag', maxlength: 40, 'aria-label': 'New tag' });
  const add = async () => {
    const t = newTag.value.trim().slice(0, 40);
    if (!t) return;
    if (s.tagSet.some((x) => x.toLowerCase() === t.toLowerCase())) { toast(`“${t}” is already in the list.`); return; }
    s.tagSet.push(t); await saveSettings(); toast(`Added “${t}”.`); route();
  };
  newTag.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); add(); } });

  const mb = (b) => (b / 1048576).toFixed(1) + ' MB';
  const del = h('button', { type: 'button', class: 'danger', onclick: async () => {
    if (!confirm('Delete ALL nights, clips and settings from this device? This cannot be undone.')) return;
    if (!confirm('Really delete everything?')) return;
    await db.clearAll(); await loadSettings(); toast('Everything deleted.'); route();
  } }, 'Delete everything on this phone');

  setView(
    h('div', { class: 'top' }, h('h1', { text: 'Settings' }), h('span', { text: 'bedside ' + VERSION })),
    h('div', { class: 'card' }, cardH('Sleep goal', 'colours every day'),
      h('label', { class: 'set-row', for: 'goal' }, what('Hours a day'), goalSel),
      goalKey,
    ),
    h('div', { class: 'card' }, cardH('Snore detection', 'from the next night'),
      h('label', { class: 'set-row', for: 'thr' }, what('How sure before it counts', 'Default ' + p100(DEFAULTS.threshold)), thrLabel),
      thr,
      h('div', { class: 'ends', 'aria-hidden': 'true' }, h('span', { text: '← Catches more, more false alarms' }), h('span', { text: 'Catches less →' })),
      rescoreBtn,
      h('label', { class: 'set-row', for: 'saver' }, what('Battery saver', 'Skip analysis when the room is quiet'), saver),
    ),
    h('div', { class: 'card' }, cardH('Snoring clips', 'the loudest moments, as audio'),
      h('div', { class: 'grid2' },
        h('div', { class: 'field' }, h('label', { for: 'clips', text: 'Keep per night' }), h('div', { class: 'unit' }, clips, h('span', { text: 'clips' }))),
        h('div', { class: 'field' }, h('label', { for: 'keep', text: 'Delete after' }), h('div', { class: 'unit' }, keep, h('span', { text: 'days' }))),
      ),
    ),
    h('div', { class: 'card' }, cardH('Tags', `${s.tagSet.length} offered on each night`),
      s.tagSet.length ? tagChips : h('p', { class: 'muted', text: 'No tags in the list.' }),
      h('div', { class: 'row gap-top' }, newTag, h('button', { type: 'button', onclick: add }, 'Add')),
      h('p', { class: 'hint', text: 'Tap a tag to take it off the list. Nights already tagged keep it.' }),
    ),
    h('div', { class: 'card' }, cardH('Backup'),
      h('p', { class: 'lead', text: backupWords(await lastBackup(), nights) }),
      h('div', { class: 'grid2' }, h('button', { type: 'button', onclick: (e) => backUp(e.currentTarget) }, 'Back up now'), filePick('Restore…', restore)),
      more('What a backup holds, and where it goes',
        'Nights, tags, settings and the moment-by-moment scores used for re-scoring. Not audio clips.',
        'On a phone, Back up opens the share menu (Save to Files, a cloud drive, AirDrop…). Keep the file off the phone: deleting bedside from your Home Screen may delete its data too.',
        'Restore asks first, then replaces nights that have the same date.'),
    ),
    h('div', { class: 'card' }, cardH('Import and export', 'CSV files'),
      h('div', { class: 'set-row' }, what('Import snore history', 'The CSV from another app’s data export'), filePick('Choose file', impFile)),
      h('div', { class: 'set-row' }, what('Export nights', 'For a spreadsheet. Not a backup.'),
        h('button', { type: 'button', onclick: () => download(`bedside-nights-${stamp()}.csv`, nightsToCsv(nights), 'text/csv') }, 'Export CSV')),
    ),
    h('div', { class: 'card' }, cardH('Privacy', 'nothing leaves this phone'),
      h('p', { class: 'lead', text: 'No account, no server, no analytics, no ads.' }),
      h('p', { class: 'hint', text: 'bedside is not a medical device and cannot detect sleep apnea. If you have loud snoring with gasping or pauses, see a doctor.' }),
      more('How that is enforced',
        'The app’s security policy only lets the page load and fetch from its own site, so it has no way to send recordings or results to anyone else.',
        'Snore detection uses Google’s open YAMNet sound model, running on the phone.'),
    ),
    h('div', { class: 'card' }, cardH('On this phone'),
      h('div', { class: 'mini top0 flat' },
        h('div', {}, h('b', { text: String(nights.length) }), h('span', { text: nights.length === 1 ? 'night stored' : 'nights stored' })),
        h('div', {}, h('b', { text: est ? mb(est.usage || 0) : '–' }), h('span', { text: 'used' })),
        persisted === null ? null : h('div', {}, h('b', { text: persisted ? 'Yes' : 'Not yet' }), h('span', { text: 'protected from clearing' })),
      ),
      persisted === false ? h('p', { class: 'hint', text: 'Browsers may clear a site’s data that isn’t protected when the device runs low on space. bedside asks for protection when you start a night; a backup covers you either way.' }) : null,
      h('details', { class: 'more quiet' }, h('summary', { text: 'Delete all data…' }),
        h('p', { text: 'Removes every night, clip and setting from this phone. It can’t be undone, and it asks twice. Backup files you saved elsewhere are not touched.' }),
        h('p', {}, del)),
    ),
  );
}

function stamp() { const d = new Date(); return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}`; }

function download(name, text, type) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = h('a', { href: url, download: name });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}

// ---------- housekeeping ----------
async function pruneOldClips() {
  const days = app.settings.clipDays || 30;
  const cutoff = Date.now() - days * 86400000;
  const meta = await db.allClipMeta();
  for (const c of meta) if (c.t < cutoff) await db.deleteClip(c.id);
}

function registerSW() {
  if (!('serviceWorker' in navigator)) return;
  if (TEST) { // test mode always runs the files on disk, never a cached copy
    navigator.serviceWorker.getRegistrations().then((rs) => rs.forEach((r) => r.unregister())).catch(() => {});
    return;
  }
  navigator.serviceWorker.register('sw.js').then((reg) => {
    const offer = (w) => {
      if (!w) return;
      const apply = () => {
        if (app.recorder) return; // never reload mid-night
        w.postMessage('skipWaiting');
      };
      toast('An update is ready. It installs the next time you open bedside.', 6000);
      document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') apply(); }, { once: true });
    };
    if (reg.waiting) offer(reg.waiting);
    reg.addEventListener('updatefound', () => {
      const w = reg.installing;
      w && w.addEventListener('statechange', () => { if (w.state === 'installed' && navigator.serviceWorker.controller) offer(w); });
    });
  }).catch(() => {});
  // Reload for an update only. The very first install also changes the controller, and a reload then
  // would interrupt someone who has just tapped Start night.
  const hadController = !!navigator.serviceWorker.controller;
  let reloaded = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => { if (hadController && !reloaded && !app.recorder) { reloaded = true; location.reload(); } });
}

/** Imported nights saved before 0.1.4 used another source name and id: convert them once. Returns how many. */
async function upgradeStoredNights() {
  let n = 0;
  for (const old of await db.allNights()) {
    const u = upgradeNight(old);
    if (!u) continue;
    await db.putNight(u); // the new copy first, so a crash here loses nothing
    if (u.id !== old.id) await db.deleteNight(old.id);
    n++;
  }
  return n;
}

async function main() {
  if (window.top !== window.self) { // another site has put bedside in a frame: don't run there
    setView(h('h1', { text: 'bedside' }), h('p', {}, h('a', { href: location.href, target: '_top', rel: 'noopener', text: 'Open bedside in its own tab' })));
    return;
  }
  await loadSettings();
  const upgraded = await upgradeStoredNights().catch(() => 0);
  if (upgraded) toast(`Updated ${upgraded} imported night${upgraded === 1 ? '' : 's'} for this version. To bring back the other app’s score, import its export file again (your tags, ratings and notes stay).`, 10000);
  setupDark();
  watchViewport(); // iOS 26 can leave the tab bar mid-screen after a long scroll; this puts it back
  window.addEventListener('hashchange', route);
  const rec = await recoverUnfinishedNight().catch(() => null);
  if (rec) toast(`Saved an unfinished ${what(rec)} from ` + (isNap(rec) ? shortDay(rec.start) : nightLabel(rec.start)) + ' (the app had closed).', 7000);
  pruneOldClips().catch(() => {});
  registerSW();
  await route();
  if (TEST) globalThis.__bedside = { app, db, VERSION }; // only in test mode, for the automated tests
}

main().catch((e) => {
  // usually storage: private browsing, or storage switched off for this site
  setView(h('h1', { text: 'bedside can’t open' }),
    h('p', { text: 'bedside keeps your nights in this phone’s browser storage, and that storage isn’t available right now. Private Browsing turns it off; so can a full disk.' }),
    h('p', { class: 'muted', text: String(e && e.message || e) }));
});
