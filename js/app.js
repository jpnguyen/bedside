// app.js: screens and wiring. All text is set with textContent (never innerHTML).

import { Detector } from './detector.js';
import { Recorder, recoverUnfinishedNight } from './recorder.js';
import { db } from './db.js';
import { parseImport, upgradeNight, mergeImported, nightsToCsv, makeBackup, readBackup, sanitizeSettings } from './io.js';
import { nightTimeline, trendChart, weekdayChart } from './charts.js';
import { rolling, byWeekday, tagComparison, headline, inRange, nightOf } from './stats.js';
import { DEFAULTS, rescore } from './night.js';
import { diagnose } from './diagnose.js';
import { modelBoostDb } from './dsp.js';

export const VERSION = '0.1.4';
// test mode (sample sounds instead of the mic) only on the developer's own machine, never on the live site
const TEST = new URLSearchParams(location.search).has('test') && ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname);

const SETTING_DEFAULTS = {
  ...DEFAULTS,
  batterySaver: true,
  gateDb: 3,
  clipsPerNight: 12,
  clipDays: 30,
  tagSet: ['Alcohol', 'Late meal', 'Congested', 'Allergies', 'Slept on back', 'Very tired', 'Exercise', 'Weekend'],
};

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

// ---------- settings ----------
async function loadSettings() {
  const s = await db.get('settings', {});
  app.settings = sanitizeSettings(s, SETTING_DEFAULTS); // stored settings are checked too, so a bad value can't lock up the app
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
const routes = { tonight: renderTonight, nights: renderNights, night: renderNight, trends: renderTrends, settings: renderSettings };

async function route() {
  for (const u of app.urls) URL.revokeObjectURL(u);
  app.urls = [];
  const [name, arg] = (location.hash.slice(1) || 'tonight').split('/');
  const fn = Object.hasOwn(routes, name) ? routes[name] : renderTonight;
  document.querySelectorAll('#tabs a').forEach((a) => {
    const on = a.dataset.tab === name || (name === 'night' && a.dataset.tab === 'nights');
    if (on) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
  });
  try {
    await fn(arg ? decodeURIComponent(arg) : undefined);
  } catch (e) {
    view().replaceChildren(h('h1', { text: 'Something went wrong' }), h('p', { class: 'muted', text: String(e && e.message || e) }));
  }
  if (name !== app.lastRoute) window.scrollTo(0, 0);
  app.lastRoute = name;
  view().focus({ preventScroll: true });
}

// ---------- Tonight ----------
async function renderTonight() {
  const nights = await db.allNights();
  const last = nights.find((n) => n.source === 'bedside');
  const standalone = matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
  const isIOS = /iPhone|iPad|iPod/.test(navigator.userAgent);
  const status = h('p', { class: 'muted', id: 'model-status', role: 'status', text: app.detector ? 'Sound model ready.' : 'Loading the sound model…' });
  // Start waits for the model, so the tap itself asks for the microphone and the wake lock (iOS wants a tap for those).
  const startBtn = h('button', { class: 'primary big', type: 'button', id: 'start-btn', disabled: !app.detector, onclick: () => startNight(startBtn) }, 'Start night');
  setView(
    h('h1', { text: 'Tonight' }),
    isIOS && !standalone ? h('div', { class: 'card warn' }, 'For a full night, add bedside to your Home Screen first: Share → Add to Home Screen, then open it from there.') : null,
    h('div', { class: 'card' },
      h('p', {}, 'Before you start:'),
      h('ul', {},
        h('li', { text: 'Phone plugged in, by the bed, microphone facing you.' }),
        h('li', { text: 'Leave bedside open. The screen goes black but stays on; locking the phone pauses recording.' }),
        h('li', { text: 'Sleep Focus or Do Not Disturb on, so calls and alerts don’t interrupt.' }),
      ),
      startBtn,
      status,
      TEST ? h('button', { type: 'button', class: 'small', onclick: () => startNight(startBtn, true) }, 'Test: simulate with sample sounds') : null,
    ),
    last ? lastNightCard(last) : h('p', { class: 'muted', text: 'Your nights will appear here.' }),
  );
  getDetector().then(() => { status.textContent = 'Sound model ready.'; }).catch((e) => {
    status.textContent = 'The sound model could not be loaded (' + e.message + '). Check the connection, then tap Start night to try again.';
  }).finally(() => { if (!app.recorder) startBtn.disabled = false; });
}

function lastNightCard(n) {
  const warns = diagnose(n).filter((d) => d.level === 'warn').length;
  return h('a', { class: 'card', href: '#night/' + encodeURIComponent(n.id) },
    h('div', { class: 'muted', text: 'Latest night · ' + nightLabel(n.start) }),
    h('div', { class: 'tiles' },
      tile(pct(n.snorePct), 'snoring'), tile(dur(n.snoreSec), 'snore time'), tile(dur(n.monitoredSec), 'recorded'),
    ),
    warns ? h('p', { class: 'warn-line', text: warns === 1 ? 'One thing worth a look: open the night.' : `${warns} things worth a look: open the night.` }) : null,
  );
}
/** The same night from the other source (bedside or an imported history), as a card: for checking one against the other. */
async function sameNightOther(n) {
  const ov = (x) => Math.min(x.end, n.end) - Math.max(x.start, n.start);
  const o = (await db.allNights()).filter((x) => x.source !== n.source && ov(x) > 0).sort((a, b) => ov(b) - ov(a))[0];
  if (!o) return null;
  const overlap = ov(o) / 1000;
  const name = o.source === 'imported' ? 'the imported history' : 'bedside';
  return h('a', { class: 'card', href: '#night/' + encodeURIComponent(o.id) },
    h('div', { class: 'muted', text: `Same night in ${name}: ${hm(o.start)} – ${hm(o.end)}, overlapping ${dur(overlap)}` }),
    h('div', { class: 'tiles' }, tile(pct(o.snorePct), 'snoring'), tile(dur(o.snoreSec), 'snore time'), tile(dur(o.monitoredSec), 'recorded')),
  );
}
const tile = (big, small) => h('div', { class: 'tile' }, h('b', { text: big }), h('span', { text: small }));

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

async function startNight(btn, test = false) {
  if (app.recorder) return;
  btn.disabled = true;
  btn.textContent = 'Starting…';
  app.lastGap = null; // last night's messages don't belong on tonight's screen
  app.lastError = null;
  try {
    const detector = await getDetector();
    const testBuffer = test ? await loadTestBuffer() : null;
    app.recorder = new Recorder({ detector, settings: app.settings, testBuffer });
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
    btn.textContent = 'Start night';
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
  set(status, (st.gapOpen ? 'Paused' : 'Recording') + ` ${dur(st.elapsedSec)} · snoring ${dur(s.snoreSec || 0)}`);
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

// ---------- Nights ----------
async function renderNights() {
  const nights = await db.allNights();
  if (!nights.length) {
    setView(h('h1', { text: 'Nights' }), h('p', { class: 'muted', text: 'No nights yet. Record one from Tonight, or import your history from another app in Settings.' }));
    return;
  }
  const groups = new Map();
  for (const n of nights) {
    const k = nightOf(n.start).toLocaleDateString(undefined, { month: 'long', year: 'numeric' });
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(n);
  }
  const kids = [h('h1', { text: 'Nights' })];
  for (const [month, list] of groups) {
    kids.push(h('h2', { text: month }));
    kids.push(h('ul', { class: 'list' }, list.map((n) => h('li', {},
      h('a', { href: '#night/' + encodeURIComponent(n.id) },
        h('span', {}, nightLabel(n.start).replace(/, \d{4}$/, ''), n.source === 'imported' ? h('span', { class: 'badge imp', text: 'imported' }) : null, (n.gapSec || 0) > 600 ? h('span', { class: 'badge', text: 'gaps' }) : null),
        h('small', { text: `${pct(n.snorePct)} · ${dur(n.monitoredSec)}` }),
      ),
    ))));
  }
  setView(...kids);
}

// ---------- One night ----------
async function renderNight(id) {
  const n = await db.getNight(id);
  if (!n) { setView(h('h1', { text: 'Night not found' }), h('a', { href: '#nights', text: 'Back to nights' })); return; }
  const kids = [
    h('a', { href: '#nights', class: 'muted', text: '‹ Nights' }),
    h('h1', { text: nightLabel(n.start) }),
    h('p', { class: 'muted', text: `${hm(n.start)} – ${hm(n.end)}` + (n.source === 'imported' ? ' · imported from another app' : '') }),
  ];
  const twin = await sameNightOther(n);
  for (const d of diagnose(n)) kids.push(h('div', { class: d.level === 'warn' ? 'card warn' : 'card note', text: d.text }));
  if (n.source === 'imported') {
    kids.push(h('div', { class: 'tiles' },
      tile(pct(n.snorePct), 'snoring'), tile(dur(n.snoreSec), 'snore time'), tile(dur(n.monitoredSec), 'recorded'),
      tile(Number.isFinite(n.appScore) ? n.appScore.toFixed(1) : '–', 'app’s score'),
      tile(n.breathLabel || '–', 'breathing'), tile(Number.isFinite(n.bdi) && n.bdi > 0 ? n.bdi.toFixed(1) : '–', 'breathing dist./h'),
    ));
    if (twin) kids.push(twin);
  } else {
    kids.push(h('div', { class: 'tiles' },
      tile(pct(n.snorePct), 'snoring'), tile(dur(n.snoreSec), 'snore time'), tile(dur(n.monitoredSec), 'recorded'),
      tile(Number.isFinite(n.index) ? n.index.toFixed(1) : '–', 'snore index'), tile(String(n.coughEvents ?? 0), 'coughs'), tile(dur(n.gapSec), 'not recording'),
    ));
    kids.push(h('p', { class: 'muted', text: `Mild ${dur(n.mildSec)} · loud ${dur(n.loudSec)} · epic ${dur(n.epicSec)} · room noise ${n.noiseFloorDb} dB` }));
    if (twin) kids.push(twin);
    const chart = h('div');
    kids.push(h('h2', { text: 'Through the night' }), chart);
    requestAnimationFrame(() => nightTimeline(chart, n));
    const log = await db.getFrames(n.id);
    if (log && log.n) kids.push(...thresholdPreview(n, log, chart));
    const clips = await db.clipsFor(n.id);
    kids.push(h('h2', { text: `Loudest moments (${clips.length})` }));
    if (!clips.length) kids.push(h('p', { class: 'muted', text: 'No snoring clips saved for this night.' }));
    for (const c of clips) {
      const url = URL.createObjectURL(c.audio);
      app.urls.push(url);
      kids.push(h('div', { class: 'clip' }, h('small', { text: hm(c.t) }), h('audio', { controls: true, preload: 'none', src: url })));
    }
  }
  // tags, rating, notes
  kids.push(h('h2', { text: 'Tags' }));
  const tags = new Set(n.tags || []);
  const all = [...new Set([...app.settings.tagSet, ...tags])];
  const chipBox = h('div', { class: 'chips' });
  const saveTags = async () => { n.tags = [...tags]; await db.putNight(n); };
  for (const t of all) {
    const b = h('button', { type: 'button', class: 'chip', 'aria-pressed': tags.has(t) ? 'true' : 'false', text: t });
    b.addEventListener('click', async () => { if (tags.has(t)) tags.delete(t); else tags.add(t); b.setAttribute('aria-pressed', tags.has(t) ? 'true' : 'false'); await saveTags(); });
    chipBox.append(b);
  }
  const newTag = h('input', { type: 'text', placeholder: 'New tag', maxlength: 40, 'aria-label': 'New tag' });
  const addTag = h('button', { type: 'button', class: 'small', text: 'Add' });
  addTag.addEventListener('click', async () => {
    const t = newTag.value.trim();
    if (!t) return;
    tags.add(t); await saveTags();
    if (!app.settings.tagSet.includes(t)) { app.settings.tagSet.push(t); await saveSettings(); }
    route();
  });
  kids.push(chipBox, h('div', { class: 'row' }, newTag, addTag));
  kids.push(h('h2', { text: 'How rested? (1–5)' }));
  const seg = h('div', { class: 'seg', role: 'group', 'aria-label': 'Rest rating' });
  for (let i = 1; i <= 5; i++) {
    const b = h('button', { type: 'button', 'aria-pressed': n.rating === i ? 'true' : 'false', text: String(i) });
    b.addEventListener('click', async () => { n.rating = n.rating === i ? null : i; await db.putNight(n); seg.querySelectorAll('button').forEach((x, j) => x.setAttribute('aria-pressed', n.rating === j + 1 ? 'true' : 'false')); });
    seg.append(b);
  }
  kids.push(seg);
  kids.push(h('h2', { text: 'Notes' }));
  const notes = h('textarea', { maxlength: 2000, 'aria-label': 'Notes' });
  notes.value = n.notes || '';
  notes.addEventListener('change', async () => { n.notes = notes.value; await db.putNight(n); toast('Saved'); });
  kids.push(notes);
  kids.push(h('div', { class: 'row' }, h('button', { type: 'button', class: 'danger', onclick: async () => {
    if (!confirm('Delete this night and its clips? This cannot be undone.')) return;
    await db.deleteNight(n.id); location.hash = '#nights';
  } }, 'Delete night')));
  setView(...kids);
}

/** Preview this night at another snore threshold (from its frame log); nothing is saved unless the button is used. */
function thresholdPreview(n, log, chart) {
  const saved = (n.settings && n.settings.threshold) || DEFAULTS.threshold;
  const p100 = (v) => Math.round(v * 100) + '%';
  const range = h('input', { type: 'range', min: 0.2, max: 0.9, step: 0.05, value: saved, 'aria-label': 'Snore threshold for this night' });
  const out = h('p', { class: 'muted', role: 'status' });
  const apply = h('button', { type: 'button', class: 'small', disabled: true }, 'Use this threshold for all nights');
  let frame = 0;
  const show = (draw = true) => {
    const thr = Math.round(Number(range.value) * 100) / 100;
    const same = Math.abs(thr - saved) < 0.001;
    const r = same ? n : rescore(n, log, { threshold: thr });
    if (draw) nightTimeline(chart, r);
    const diff = r.snoreSec - n.snoreSec;
    out.textContent = same ? `Counted at ${p100(saved)}: snoring ${pct(n.snorePct)} (${dur(n.snoreSec)}).`
      : `At ${p100(thr)}: snoring ${pct(r.snorePct)} (${dur(r.snoreSec)}), ` + (diff === 0 ? `the same as at ${p100(saved)}` : `${dur(Math.abs(diff))} ${diff < 0 ? 'less' : 'more'} than at ${p100(saved)}`) + '. Preview only.';
    apply.disabled = same;
  };
  range.addEventListener('input', () => { cancelAnimationFrame(frame); frame = requestAnimationFrame(show); });
  apply.addEventListener('click', async () => { if ((await rescoreAll(Number(range.value))) !== null) route(); });
  show(false); // the chart is drawn once the page is on screen
  return [
    h('h2', { text: 'Snore threshold' }),
    h('p', { class: 'hint', text: 'How sure the sound model must be before a moment counts as snoring. Slide to preview this night at another threshold; nothing changes until you tap the button.' }),
    range, out, apply,
  ];
}

/** Count every re-scorable night again at this threshold, and use it for future nights. Returns how many, or null if cancelled. */
async function rescoreAll(threshold) {
  const thr = Math.round(threshold * 100) / 100;
  const ids = new Set(await db.frameIds());
  const bedside = (await db.allNights()).filter((x) => x.source === 'bedside');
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
async function renderTrends(rangeArg) {
  const all = await db.allNights();
  const days = { '30': 30, '90': 90, '365': 365, all: 0 }[rangeArg || 'all'] ?? 0;
  const nights = inRange(all, days);
  const seg = h('div', { class: 'seg', role: 'group', 'aria-label': 'Time range' });
  for (const [k, label] of [['30', '30 days'], ['90', '90 days'], ['365', '1 year'], ['all', 'All']]) {
    seg.append(h('button', { type: 'button', 'aria-pressed': (rangeArg || 'all') === k ? 'true' : 'false', text: label, onclick: () => { location.hash = '#trends/' + k; } }));
  }
  if (!nights.length) { setView(h('h1', { text: 'Trends' }), seg, h('p', { class: 'muted', text: 'No nights in this range.' })); return; }
  const hd = headline(nights);
  const bySource = {};
  for (const src of ['imported', 'bedside']) {
    const pts = nights.filter((n) => n.source === src && Number.isFinite(n.snorePct)).map((n) => ({ x: n.start, y: n.snorePct }));
    bySource[src] = rolling(pts, 14);
  }
  const trend = h('div');
  const wk = h('div');
  const tagRows = tagComparison(nights).filter((r) => r.nWith >= 1);
  setView(
    h('h1', { text: 'Trends' }),
    seg,
    h('div', { class: 'tiles' }, tile(String(hd.count), 'nights'), tile(pct(hd.avgPct), 'avg snoring'), tile(Number.isFinite(hd.avgHours) ? hd.avgHours.toFixed(1) + ' h' : '–', 'avg recorded')),
    h('h2', { text: 'Snoring per night' }), trend,
    nights.some((n) => n.source === 'imported') && nights.some((n) => n.source === 'bedside')
      ? h('p', { class: 'hint', text: 'Imported nights and bedside nights come from different detectors, so their percentages are not on the same scale. Compare trends within each, not the levels.' }) : null,
    h('h2', { text: 'By weekday (evening the night started)' }), wk,
    h('h2', { text: 'Tags' }),
    tagRows.length ? h('table', {},
      h('thead', {}, h('tr', {}, h('th', { text: 'Tag' }), h('th', { class: 'num', text: 'Nights' }), h('th', { class: 'num', text: 'With' }), h('th', { class: 'num', text: 'Without' }))),
      h('tbody', {}, tagRows.map((r) => h('tr', {}, h('td', { text: r.tag }), h('td', { class: 'num', text: String(r.nWith) }), h('td', { class: 'num', text: pct(r.avgWith) }), h('td', { class: 'num', text: pct(r.avgWithout) })))),
    ) : h('p', { class: 'muted', text: 'Tag nights (alcohol, late meal, congestion…) to compare them here.' }),
    tagRows.length ? h('p', { class: 'hint', text: 'A pattern, not proof: few nights or nights that differ in other ways can mislead.' }) : null,
  );
  requestAnimationFrame(() => { trendChart(trend, nights, bySource); weekdayChart(wk, byWeekday(nights)); });
}

// ---------- Settings ----------
async function renderSettings() {
  const s = app.settings;
  const nights = await db.allNights();
  let est = null;
  try { est = navigator.storage && navigator.storage.estimate ? await navigator.storage.estimate() : null; } catch { est = null; }
  let persisted = null;
  try { persisted = navigator.storage && navigator.storage.persisted ? await navigator.storage.persisted() : null; } catch { persisted = null; }

  const p100 = (v) => Math.round(v * 100) + '%';
  const thr = h('input', { type: 'range', min: 0.2, max: 0.9, step: 0.05, value: s.threshold, 'aria-label': 'Snore threshold' });
  const thrLabel = h('span', { text: p100(s.threshold) });
  thr.addEventListener('input', () => { thrLabel.textContent = p100(Number(thr.value)); });
  thr.addEventListener('change', async () => { s.threshold = Math.round(Number(thr.value) * 100) / 100; await saveSettings(); toast('Saved. Applies from the next night.'); });
  const frameIds = await db.frameIds();
  const rescoreBtn = frameIds.length ? h('button', { type: 'button', class: 'small', onclick: async () => { if ((await rescoreAll(s.threshold)) !== null) route(); } }, 'Re-score saved nights at this threshold') : null;

  const saver = h('input', { type: 'checkbox', id: 'saver' });
  saver.checked = s.batterySaver !== false;
  saver.addEventListener('change', async () => { s.batterySaver = saver.checked; await saveSettings(); });

  const clips = h('input', { type: 'number', min: 0, max: 40, value: s.clipsPerNight, 'aria-label': 'Clips per night' });
  clips.addEventListener('change', async () => { s.clipsPerNight = Math.max(0, Math.min(40, Math.round(Number(clips.value) || 0))); clips.value = s.clipsPerNight; await saveSettings(); });
  const keep = h('input', { type: 'number', min: 1, max: 3650, value: s.clipDays, 'aria-label': 'Keep clips for days' });
  keep.addEventListener('change', async () => { s.clipDays = Math.max(1, Math.min(3650, Math.round(Number(keep.value) || 30))); keep.value = s.clipDays; await saveSettings(); });

  const impFile = h('input', { type: 'file', accept: '.csv,text/csv', 'aria-label': 'Export file from another app' });
  impFile.addEventListener('change', async () => {
    const f = impFile.files && impFile.files[0];
    if (!f) return;
    if (f.size > 20 * 1024 * 1024) { toast('That file is too large to import.'); return; }
    try {
      const { nights: imported, skipped } = parseImport(await f.text());
      const have = new Map((await db.allNights()).map((n) => [n.id, n]));
      await db.putNights(imported.map((n) => mergeImported(have.get(n.id), n)));
      toast(`Imported ${imported.length} nights` + (skipped ? ` (${skipped} rows skipped)` : '') + '.', 6000);
      route();
    } catch (e) { toast(e.message, 8000); }
  });

  const restore = h('input', { type: 'file', accept: '.json,application/json', 'aria-label': 'Backup file' });
  restore.addEventListener('change', async () => {
    const f = restore.files && restore.files[0];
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

  const mb = (b) => (b / 1048576).toFixed(1) + ' MB';
  setView(
    h('h1', { text: 'Settings' }),
    h('div', { class: 'card' },
      h('label', {}, 'Snore threshold: ', thrLabel),
      thr,
      h('p', { class: 'hint', text: 'How sure the sound model must be before a moment counts as snoring. Lower catches more (and more false alarms, like heavy breathing); higher catches less. Default ' + p100(DEFAULTS.threshold) + '.' }),
      rescoreBtn,
      h('label', { class: 'check', for: 'saver' }, saver, 'Battery saver: skip analysis when the room is quiet'),
      h('label', {}, 'Snoring clips kept per night'), clips,
      h('label', {}, 'Delete clips after (days)'), keep,
    ),
    h('h2', { text: 'Your data' }),
    h('div', { class: 'card' },
      h('p', { class: 'muted', text: `${nights.length} nights stored on this device` + (est ? ` · using ${mb(est.usage || 0)}` : '') + (persisted === true ? ' · protected from automatic clearing' : persisted === false ? ' · not yet protected from automatic clearing' : '') }),
      h('label', {}, 'Import snore history from another app (choose the CSV file from its data export)'), impFile,
      h('div', { class: 'row' },
        h('button', { type: 'button', onclick: () => download(`bedside-nights-${stamp()}.csv`, nightsToCsv(nights), 'text/csv') }, 'Export CSV'),
        h('button', { type: 'button', onclick: async () => download(`bedside-backup-${stamp()}.json`, makeBackup(await db.allNights(), app.settings, await db.allFrames()), 'application/json') }, 'Back up (JSON)'),
      ),
      h('label', {}, 'Restore from a backup'), restore,
      h('p', { class: 'hint', text: 'Back up now and then: if you delete the app from your Home Screen, its data may go with it. Backups hold nights, tags and the moment-by-moment scores used for re-scoring, not audio clips.' }),
      h('button', { type: 'button', class: 'danger', onclick: async () => {
        if (!confirm('Delete ALL nights, clips and settings from this device? This cannot be undone.')) return;
        if (!confirm('Really delete everything?')) return;
        await db.clearAll(); await loadSettings(); toast('Everything deleted.'); route();
      } }, 'Delete all data'),
    ),
    h('h2', { text: 'Privacy' }),
    h('div', { class: 'card' },
      h('p', { text: 'Everything stays on this phone. bedside has no account, no server, no analytics and no ads. Its security policy only lets the page load and fetch from its own site, so it has no way to send recordings or results to anyone else.' }),
      h('p', { class: 'hint', text: 'Snore detection uses Google’s open YAMNet sound model, running on the phone. bedside is not a medical device and cannot detect sleep apnea; if you have loud snoring with gasping or pauses, see a doctor.' }),
      h('p', { class: 'hint', text: 'Version ' + VERSION }),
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
  window.addEventListener('hashchange', route);
  const rec = await recoverUnfinishedNight().catch(() => null);
  if (rec) toast('Saved an unfinished night from ' + nightLabel(rec.start) + ' (the app had closed).', 7000);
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
