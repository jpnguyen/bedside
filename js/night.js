// night.js: turns a stream of 0.48 s classified frames into a night record. Pure logic (no DOM, no audio).

import { FRAME_SEC } from './detector.js';
import { RollingPercentile } from './dsp.js';

export const DEFAULTS = {
  threshold: 0.5, // snore probability needed for a frame to count
  minRun: 2, // consecutive frames needed (2 = about a second)
  mildBelow: 15, // dB above the room's noise floor: below = mild
  epicFrom: 25, // at or above = epic; between = loud
  coughThreshold: 0.5,
  speechThreshold: 0.6,
};

const round1 = (x) => Math.round(x * 10) / 10;
export const FRAME_MS = FRAME_SEC * 1000;
export const NOT_ANALYSED = 255; // frame-log score byte for a moment the model never heard (skipped as quiet)
// Scores are kept in 1/200 steps, rounded down: then "score >= threshold" gives exactly the same answer on the
// logged score as on the real one for any threshold in 0.005 steps (the slider's 5% steps included).
const SOUND_REL = 15; // dB above the room's floor that counts as "a clear sound" (for the morning check)
const FLOOR_FRAMES = 625; // the room's noise floor: 10th percentile of about the last 5 minutes
const FLOOR_PCT = 0.1;

/**
 * What the model heard, moment by moment (one 0.48 s frame = 2 bytes), so a night can be counted again later
 * with other settings. Times are kept as marks: [frame index, ms from the night's start, 1 if a snore run
 * had to break there]; frames between marks are FRAME_MS apart.
 */
export class FrameLog {
  constructor() {
    this.n = 0;
    this.sc = new Uint8Array(8192); // snore score 0..200 (= 0..1), or NOT_ANALYSED
    this.db = new Uint8Array(8192); // level in -0.5 dB steps: 0 = 0 dBFS, 254 = -127 dBFS or quieter
    this.marks = [];
    this.pendingBreak = false;
  }
  push(offMs, db, score) {
    if (this.n === this.sc.length) {
      const grow = (a) => { const b = new Uint8Array(a.length * 2); b.set(a); return b; };
      this.sc = grow(this.sc);
      this.db = grow(this.db);
    }
    const m = this.marks[this.marks.length - 1];
    const expected = m ? m[1] + (this.n - m[0]) * FRAME_MS : 0;
    if (!m || this.pendingBreak || Math.abs(offMs - expected) > FRAME_MS / 2) this.marks.push([this.n, Math.round(offMs), this.pendingBreak ? 1 : 0]);
    this.pendingBreak = false;
    this.sc[this.n] = score === null ? NOT_ANALYSED : Math.max(0, Math.min(200, Math.floor((Number(score) || 0) * 200)));
    this.db[this.n] = Number.isFinite(db) ? Math.max(0, Math.min(254, Math.round(-db * 2))) : 254;
    this.n++;
  }
  /** A snore run can't continue across this point (a gap, a restart). */
  breakRun() { this.pendingBreak = true; }
  /** A copy for storage. */
  snapshot(id) {
    return { id, v: 1, n: this.n, sc: this.sc.slice(0, this.n), db: this.db.slice(0, this.n), marks: this.marks.map((m) => [...m]) };
  }
}

export class NightAggregator {
  /**
   * @param {object} o
   * @param {string} o.id
   * @param {number} o.start wall-clock ms
   * @param {object} [o.settings]
   * @param {(c:{t:number, db:number, rel:number}) => void} [o.onSnorePeak] called once per committed snore run
   * @param {boolean} [o.keepLog] keep a FrameLog (recording); off when re-scoring
   * @param {'night'|'nap'} [o.kind] a nap is saved with kind 'nap'
   * @param {(t:number, cls:number) => void} [o.onCommit] called for each frame counted as snoring (1 mild, 2 loud, 3 epic)
   */
  constructor({ id, start, settings = {}, onSnorePeak = null, keepLog = false, kind = 'night', onCommit = null }) {
    this.id = id;
    this.onCommit = onCommit; // (t, cls 1 mild · 2 loud · 3 epic) for each frame counted as snoring
    this.kind = kind;
    this.start = start;
    this.s = { ...DEFAULTS, ...settings };
    this.onSnorePeak = onSnorePeak;
    this.floor = new RollingPercentile(FLOOR_FRAMES, FLOOR_PCT);
    this.floorSamples = [];
    this.run = []; // frames currently above threshold, not yet committed
    this.committing = false; // inside a confirmed snore run
    this.segPeak = null;
    this.segCount = 0;
    this.frames = 0;
    this.analysedFrames = 0; // frames the model actually heard (not skipped as quiet)
    this.soundFrames = 0; // frames at least SOUND_REL dB above the room's floor
    this.log = keepLog ? new FrameLog() : null;
    this.lastT = start;
    this.bins = []; // per-minute
    this.gaps = [];
    this.coughEvents = 0;
    this.inCough = false;
    this.speechSec = 0;
    this.sneezes = 0;
    this.inSneeze = false;
  }

  bin(t) {
    const m = Math.max(0, Math.floor((t - this.start) / 60000));
    while (this.bins.length <= m) {
      this.bins.push({ mon: 0, snore: 0, mild: 0, loud: 0, epic: 0, maxDb: -120, cough: 0, speech: 0, gap: 0 });
    }
    return this.bins[m];
  }

  /** frame: { t (ms), db, snore, cough, speech, sneeze, analysed (false = skipped as quiet), floor (re-scoring only: precomputed) } */
  addFrame(f) {
    this.frames++;
    this.lastT = Math.max(this.lastT, f.t);
    let floor = f.floor;
    if (!Number.isFinite(floor)) {
      this.floor.push(f.db);
      floor = this.floor.value();
    }
    if (this.frames % 125 === 0) this.floorSamples.push(floor);
    const rel = f.db - floor;
    const analysed = f.analysed !== false;
    if (analysed) this.analysedFrames++;
    if (rel >= SOUND_REL) this.soundFrames++;
    if (this.log) this.log.push(f.t - this.start, f.db, analysed ? f.snore : null);
    const b = this.bin(f.t);
    b.mon += FRAME_SEC;
    if (f.db > b.maxDb) b.maxDb = f.db;

    // coughs and sneezes are counted as events (runs), speech as seconds
    const isCough = f.cough >= this.s.coughThreshold;
    if (isCough && !this.inCough) { this.coughEvents++; b.cough++; }
    this.inCough = isCough;
    const isSneeze = f.sneeze >= this.s.coughThreshold;
    if (isSneeze && !this.inSneeze) this.sneezes++;
    this.inSneeze = isSneeze;
    if (f.speech >= this.s.speechThreshold) { this.speechSec += FRAME_SEC; b.speech += FRAME_SEC; }

    const fr = { t: f.t, s: f.s, db: f.db, rel };
    if (f.snore >= this.s.threshold) {
      if (this.committing) {
        this.commit(fr);
      } else {
        this.run.push(fr);
        if (this.run.length >= this.s.minRun) {
          this.committing = true;
          for (const x of this.run) this.commit(x);
          this.run = [];
        }
      }
    } else {
      this.flushRun();
    }
  }

  // A frame confirmed as snoring: count it, and track the loudest moment of each ~10 s stretch.
  commit(fr) {
    const b = this.bin(fr.t);
    b.snore += FRAME_SEC;
    let cls;
    if (fr.rel < this.s.mildBelow) { b.mild += FRAME_SEC; cls = 1; }
    else if (fr.rel < this.s.epicFrom) { b.loud += FRAME_SEC; cls = 2; }
    else { b.epic += FRAME_SEC; cls = 3; }
    if (this.onCommit) this.onCommit(fr.t, cls);
    if (!this.segPeak || fr.db > this.segPeak.db) this.segPeak = fr;
    this.segCount++;
    if (this.segCount >= 20) this.emitPeak();
  }

  emitPeak() {
    const p = this.segPeak;
    this.segPeak = null; // cleared first, so a failing listener can't leave the stretch open
    this.segCount = 0;
    if (p && this.onSnorePeak) this.onSnorePeak({ ...p });
  }

  /** End of night, a gap, or a non-snore frame: close the open snore stretch. */
  flushRun() {
    this.run = [];
    this.committing = false;
    this.emitPeak();
  }

  /** The audio broke (a gap, a restart): close the stretch, and note it in the frame log so re-scoring does the same. */
  breakRun() {
    this.flushRun();
    if (this.log) this.log.breakRun();
  }

  addGap(startMs, endMs, reason) {
    if (endMs - startMs < 1000) return;
    this.gaps.push({ start: Math.round(startMs), end: Math.round(endMs), reason });
    // share the gap out minute by minute: each step runs to the end of that minute
    for (let t = Math.max(startMs, this.start); t < endMs;) {
      const b = this.bin(t);
      const segEnd = Math.min(endMs, this.start + (Math.floor((t - this.start) / 60000) + 1) * 60000);
      b.gap += (segEnd - t) / 1000;
      t = segEnd;
    }
  }

  summary(endMs = this.lastT) {
    let snore = 0, mild = 0, loud = 0, epic = 0;
    for (const b of this.bins) { snore += b.snore; mild += b.mild; loud += b.loud; epic += b.epic; }
    const monitoredSec = this.frames * FRAME_SEC;
    const gapSec = this.gaps.reduce((a, g) => a + (g.end - g.start) / 1000, 0);
    const hours = monitoredSec / 3600;
    const fl = this.floorSamples.length ? [...this.floorSamples].sort((a, b) => a - b) : [this.floor.value() ?? -120];
    return {
      start: this.start,
      end: Math.round(endMs),
      monitoredSec: Math.round(monitoredSec),
      snoreSec: Math.round(snore),
      snorePct: monitoredSec > 0 ? round1((snore / monitoredSec) * 100) : 0,
      mildSec: Math.round(mild),
      loudSec: Math.round(loud),
      epicSec: Math.round(epic),
      index: hours > 0 ? round1((mild + 2 * loud + 3 * epic) / 60 / hours) : 0,
      coughEvents: this.coughEvents,
      sneezes: this.sneezes,
      speechSec: Math.round(this.speechSec),
      analysedSec: Math.round(this.analysedFrames * FRAME_SEC),
      soundSec: Math.round(this.soundFrames * FRAME_SEC),
      gapSec: Math.round(gapSec),
      noiseFloorDb: round1(fl[Math.floor(fl.length / 2)]),
    };
  }

  /** End of night: close open stretches and return the record. */
  finish(endMs) {
    this.flushRun();
    return this.toRecord(endMs);
  }

  /** A plain object for storage (no side effects, safe for mid-night checkpoints). */
  toRecord(endMs) {
    return {
      id: this.id,
      source: 'bedside',
      ...(this.kind === 'nap' ? { kind: 'nap' } : {}),
      version: 1,
      settings: { threshold: this.s.threshold, minRun: this.s.minRun, mildBelow: this.s.mildBelow, epicFrom: this.s.epicFrom },
      ...this.summary(endMs),
      modelBoostDb: Number.isFinite(this.modelBoostDb) ? this.modelBoostDb : null, // input boost the model last used (dB)
      gaps: this.gaps,
      timeline: this.bins.map((b) => [round1(b.mon), round1(b.snore), round1(b.mild), round1(b.loud), round1(b.epic), round1(b.maxDb), b.cough, round1(b.speech), round1(b.gap)]),
      tags: [],
      rating: null,
      notes: '',
    };
  }
}

/** Column order of `timeline` rows. */
export const TL = { mon: 0, snore: 1, mild: 2, loud: 3, epic: 4, maxDb: 5, cough: 6, speech: 7, gap: 8 };

// The room's floor doesn't depend on the snore settings, so it is worked out once per log (a slider re-scores many times).
const FLOORS = new WeakMap();
function floorsFor(log) {
  let fl = FLOORS.get(log);
  if (!fl) {
    const rp = new RollingPercentile(FLOOR_FRAMES, FLOOR_PCT);
    fl = new Float32Array(log.n);
    for (let i = 0; i < log.n; i++) { rp.push(-log.db[i] / 2); fl[i] = rp.value(); }
    FLOORS.set(log, fl);
  }
  return fl;
}

/**
 * Count a saved night's snoring again with other settings (threshold, minRun, mildBelow, epicFrom), by replaying
 * its frame log through the same NightAggregator the recorder used. Returns a new record; coughs, speech, gaps,
 * tags and notes are kept as they were. Replaying with the night's own settings gives back its own numbers
 * (snoring exactly; the loudness bands within the log's 0.5 dB steps).
 */
export function rescore(record, log, overrides = {}) {
  if (!log || !log.n || !log.marks.length || log.marks[0][0] !== 0) return record; // nothing to replay
  const settings = { ...DEFAULTS, ...(record.settings || {}), ...overrides };
  const agg = new NightAggregator({ id: record.id, start: record.start, settings });
  const floors = floorsFor(log);
  let k = -1;
  for (let i = 0; i < log.n; i++) {
    if (k + 1 < log.marks.length && log.marks[k + 1][0] === i) {
      k++;
      if (log.marks[k][2]) agg.flushRun();
    }
    const m = log.marks[k];
    const v = log.sc[i];
    agg.addFrame({ t: record.start + m[1] + (i - m[0]) * FRAME_MS, db: -log.db[i] / 2, floor: floors[i], snore: v === NOT_ANALYSED ? 0 : v / 200, analysed: v !== NOT_ANALYSED });
  }
  agg.flushRun();
  const s = agg.summary(record.end);
  const timeline = (record.timeline || []).map((row, m) => {
    const b = agg.bins[m];
    const r = row.slice();
    r[TL.snore] = b ? round1(b.snore) : 0;
    r[TL.mild] = b ? round1(b.mild) : 0;
    r[TL.loud] = b ? round1(b.loud) : 0;
    r[TL.epic] = b ? round1(b.epic) : 0;
    return r;
  });
  return {
    ...record,
    settings: { ...(record.settings || {}), threshold: settings.threshold, minRun: settings.minRun, mildBelow: settings.mildBelow, epicFrom: settings.epicFrom },
    snoreSec: s.snoreSec, snorePct: s.snorePct, mildSec: s.mildSec, loudSec: s.loudSec, epicSec: s.epicSec, index: s.index,
    timeline,
  };
}

/**
 * A saved night's sound, drawn as `cols` columns from its start to its end: for each column, the loudest moment in dB
 * above the room's background level, and the loudest kind of snoring counted there (0 none, 1 mild, 2 loud, 3 epic),
 * found by replaying the frame log exactly as rescore() does. A column with no frames is time not recorded (n = 0).
 * overrides: other settings to count with (the per-night threshold preview). Null when there's no log to replay.
 */
export function soundTrace(record, log, cols = 170, overrides = {}) {
  if (!log || !log.n || !log.marks.length || log.marks[0][0] !== 0 || !(record.end > record.start)) return null;
  const settings = { ...DEFAULTS, ...(record.settings || {}), ...overrides };
  const span = record.end - record.start;
  const out = Array.from({ length: cols }, () => ({ level: 0, cls: 0, n: 0 }));
  const col = (t) => Math.min(cols - 1, Math.max(0, Math.floor(((t - record.start) / span) * cols)));
  const agg = new NightAggregator({
    id: record.id, start: record.start, settings,
    onCommit: (t, cls) => { const c = out[col(t)]; if (cls > c.cls) c.cls = cls; },
  });
  const floors = floorsFor(log);
  let k = -1;
  for (let i = 0; i < log.n; i++) {
    if (k + 1 < log.marks.length && log.marks[k + 1][0] === i) {
      k++;
      if (log.marks[k][2]) agg.flushRun();
    }
    const m = log.marks[k];
    const v = log.sc[i];
    const t = record.start + m[1] + (i - m[0]) * FRAME_MS;
    const db = -log.db[i] / 2;
    const c = out[col(t)];
    c.n++;
    if (db - floors[i] > c.level) c.level = db - floors[i];
    agg.addFrame({ t, db, floor: floors[i], snore: v === NOT_ANALYSED ? 0 : v / 200, analysed: v !== NOT_ANALYSED });
  }
  agg.flushRun();
  for (const c of out) c.level = round1(c.level);
  return { start: record.start, end: record.end, cols: out };
}

/**
 * Chooses which snore moments to keep as audio clips: the loudest `max`, at least `spacingMs` apart.
 * offer() says whether to capture a new moment and which kept ones to drop.
 */
export class ClipKeeper {
  constructor({ max = 12, spacingMs = 30000 } = {}) {
    this.max = max;
    this.spacingMs = spacingMs;
    this.kept = []; // {id, t, db}
    this.seq = 0;
  }
  offer({ t, db }) {
    if (this.max <= 0) return { accept: false, evict: [] }; // "0 clips per night": keep no audio
    const near = this.kept.filter((k) => Math.abs(k.t - t) < this.spacingMs);
    if (near.some((k) => k.db >= db)) return { accept: false, evict: [] };
    const evict = near.map((k) => k.id);
    let rest = this.kept.filter((k) => !evict.includes(k.id));
    if (rest.length >= this.max) {
      const weakest = rest.reduce((a, b) => (b.db < a.db ? b : a));
      if (weakest.db >= db) return { accept: false, evict: [] };
      evict.push(weakest.id);
      rest = rest.filter((k) => k !== weakest);
    }
    const id = `c${++this.seq}`;
    rest.push({ id, t, db });
    this.kept = rest;
    return { accept: true, id, evict };
  }
}
