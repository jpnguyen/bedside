// tests.js: unit tests for the pure modules, plus (when local test clips are present) a detector benchmark
// on ESC-50 clips and a simulated night through the same windowing the recorder uses.
// Open tests/index.html (add ?bench=1 to run the benchmark). Results also go to window.__results.

import { Resampler, dbfs, encodeWav, SampleRing, RollingPercentile, modelBoostDb, applyGain, normalizeGainDb, peak, wavPeaks } from '../js/dsp.js';
import { NightAggregator, ClipKeeper, TL, DEFAULTS, rescore, NOT_ANALYSED, soundTrace, FRAME_MS } from '../js/night.js';
import { diagnose } from '../js/diagnose.js';
import { parseCsv, parseImport, upgradeNight, mergeImported, nightsToCsv, readBackup, makeBackup, sanitizeSettings, sanitizeNight, sanitizeFrames, toB64, backupAge } from '../js/io.js';
import { rolling, byWeekday, tagComparison, nightOf, headline } from '../js/stats.js';
import { Detector, HOP, PATCH, windowFor, FRAME_SEC } from '../js/detector.js';
import {
  bedTimes, inBedSec, timesEdited, dayKeyOf, sleepDays, unionSec, diaryRows, regularity, clockFrom6pm, byWeekdaySleep, weekendSplit,
  manualId, manualRecord, checkTimes, isSnoreNight, parseKey, tagSleep,
} from '../js/sleep.js';
import { sleepBand, goalOf, longFrom, bandRanges, bandLegend, bandCounts, snoreStep, hoursText, BAND_COLORS } from '../js/bands.js';
import { ring, weekBars, spark, diaryChart } from '../js/charts.js';
import { viewportStuck, nudgeBlocked } from '../js/viewport.js';

const out = document.getElementById('out');
const results = { pass: 0, fail: 0, failures: [], bench: null };
window.__results = results;
const log = (s) => { out.textContent += s + '\n'; };

function test(name, fn) {
  return Promise.resolve().then(fn).then(() => { results.pass++; log('PASS ' + name); })
    .catch((e) => { results.fail++; results.failures.push(name + ': ' + (e && e.message || e)); log('FAIL ' + name + ' :: ' + (e && e.message || e)); });
}
function ok(c, msg) { if (!c) throw new Error(msg || 'assertion failed'); }
function near(a, b, tol, msg) { if (!(Math.abs(a - b) <= tol)) throw new Error(`${msg || ''} expected ${b} ±${tol}, got ${a}`); }

const sine = (rate, hz, sec, amp = 1) => Float32Array.from({ length: Math.round(rate * sec) }, (_, i) => amp * Math.sin((2 * Math.PI * hz * i) / rate));
const zeroCross = (x) => { let n = 0; for (let i = 1; i < x.length; i++) if ((x[i - 1] < 0) !== (x[i] < 0)) n++; return n; };

async function unit() {
  await test('resampler 48k→16k keeps a 1 kHz tone', () => {
    const r = new Resampler(48000);
    const y = r.process(sine(48000, 1000, 1));
    near(y.length, 16000, 30, 'length');
    const body = y.subarray(200, y.length - 200);
    near(zeroCross(body) / (body.length / 16000), 2000, 20, 'zero crossings/s');
    near(dbfs(body), -3.01, 0.3, 'level');
  });
  await test('resampler suppresses a 12 kHz tone (no aliasing)', () => {
    const r = new Resampler(48000);
    const y = r.process(sine(48000, 12000, 1));
    ok(dbfs(y.subarray(200)) < -40, 'aliased level ' + dbfs(y.subarray(200)).toFixed(1));
  });
  await test('resampler 44.1k→16k length', () => {
    const y = new Resampler(44100).process(sine(44100, 440, 2));
    near(y.length, 32000, 30, 'length');
  });
  await test('resampler: blockwise equals one-shot', () => {
    const x = sine(48000, 700, 0.5);
    const one = new Resampler(48000).process(x);
    const r = new Resampler(48000);
    const parts = [];
    for (let i = 0; i < x.length;) { const n = 37 + ((i * 7) % 900); parts.push(r.process(x.subarray(i, i + n))); i += n; }
    const joined = Float32Array.from(parts.flatMap((p) => Array.from(p)));
    near(joined.length, one.length, 1, 'length');
    let maxd = 0;
    for (let i = 0; i < Math.min(joined.length, one.length); i++) maxd = Math.max(maxd, Math.abs(joined[i] - one[i]));
    ok(maxd < 1e-4, 'max diff ' + maxd);
  });
  await test('resampler passthrough at 16k', () => { const x = sine(16000, 300, 0.1); const y = new Resampler(16000).process(x); ok(y.length === x.length && y[5] === x[5]); });
  await test('dbfs: silence and full-scale sine', () => { ok(dbfs(new Float32Array(100)) === -120); near(dbfs(sine(16000, 500, 1)), -3.01, 0.05); });
  await test('encodeWav header', () => {
    const b = encodeWav(new Float32Array([0, 1, -1, 0.5]), 16000);
    const v = new DataView(b);
    ok(b.byteLength === 44 + 8, 'size');
    ok(String.fromCharCode(v.getUint8(0), v.getUint8(1), v.getUint8(2), v.getUint8(3)) === 'RIFF');
    ok(v.getUint32(24, true) === 16000 && v.getUint16(34, true) === 16, 'rate/bits');
    ok(v.getInt16(46, true) === 32767 && v.getInt16(48, true) === -32768, 'samples');
  });
  await test('SampleRing keeps the newest samples', () => {
    const r = new SampleRing(10);
    r.write(Float32Array.from({ length: 25 }, (_, i) => i));
    ok(r.start === 15 && r.total === 25);
    ok(r.read(14, 16) === null, 'too old');
    ok(r.read(20, 23).join() === '20,21,22');
    ok(r.read(24, 26) === null, 'future');
  });
  await test('model input boost: quiet rooms get up to +36 dB, never a cut, never clipping', () => {
    ok(modelBoostDb(-84) === 24 && modelBoostDb(-50) === 0 && modelBoostDb(-120) === 36 && modelBoostDb(null) === 0, 'boost from the floor');
    const x = new Float32Array([0.001, -0.002, 0.5]);
    const y = applyGain(x, 40);
    ok(y !== x && Math.abs(y[0] - 0.1) < 1e-6 && y[2] === 1, 'scaled and clipped');
    ok(applyGain(x, 0) === x, 'no gain returns the input');
    const q = new Float32Array(100).fill(0.001); // -60 dBFS peak
    ok(Math.abs(normalizeGainDb(q, -3, 40) - 40) < 1e-9 && Math.abs(normalizeGainDb(q, -1, 36) - 36) < 1e-9, 'capped');
    ok(Math.abs(20 * Math.log10(peak(applyGain(q, normalizeGainDb(q, -3, 80)))) + 3) < 1e-6, 'peak lands on the target');
  });
  await test('RollingPercentile', () => {
    const p = new RollingPercentile(100, 0.1);
    for (let i = 0; i < 100; i++) p.push(i);
    near(p.value(), 10, 1);
    for (let i = 0; i < 100; i++) p.push(50);
    near(p.value(), 50, 0.01);
  });

  const mkFrames = (agg, t0, n, f) => { for (let i = 0; i < n; i++) agg.addFrame({ t: t0 + i * FRAME_SEC * 1000, s: i, ...f(i) }); };
  await test('aggregator counts a minute of loud snoring', () => {
    const peaks = [];
    const a = new NightAggregator({ id: 'x', start: 0, onSnorePeak: (p) => peaks.push(p) });
    mkFrames(a, 0, 1250, () => ({ db: -60, snore: 0.01, cough: 0, speech: 0, sneeze: 0 })); // 10 quiet min
    mkFrames(a, 600000, 125, () => ({ db: -40, snore: 0.9, cough: 0, speech: 0, sneeze: 0 })); // 1 snoring min, 20 dB over the floor
    const r = a.finish(660000);
    near(r.snoreSec, 60, 1, 'snore seconds');
    near(r.loudSec, 60, 1, 'loud band');
    near(r.snorePct, 9.1, 0.2, 'percent');
    ok(peaks.length >= 6 && peaks.length <= 8, 'one peak per ~10 s stretch, got ' + peaks.length);
    ok(r.timeline.length === 11, 'minutes ' + r.timeline.length);
    near(r.timeline[10][TL.snore], 60, 1);
  });
  await test('aggregator ignores single-frame blips (minRun)', () => {
    const a = new NightAggregator({ id: 'x', start: 0 });
    mkFrames(a, 0, 600, (i) => ({ db: -50, snore: i % 3 === 0 ? 0.9 : 0.1, cough: 0, speech: 0, sneeze: 0 }));
    ok(a.finish(300000).snoreSec === 0);
  });
  await test('aggregator bands follow loudness above the floor', () => {
    const a = new NightAggregator({ id: 'x', start: 0 });
    mkFrames(a, 0, 1000, () => ({ db: -60, snore: 0, cough: 0, speech: 0, sneeze: 0 }));
    mkFrames(a, 480000, 50, () => ({ db: -55, snore: 0.9, cough: 0, speech: 0, sneeze: 0 })); // +5 dB mild
    mkFrames(a, 504000, 50, () => ({ db: -30, snore: 0.9, cough: 0, speech: 0, sneeze: 0 })); // +30 dB epic
    const r = a.finish(530000);
    near(r.mildSec, 24, 1, 'mild'); near(r.epicSec, 24, 1, 'epic'); ok(r.loudSec === 0, 'loud');
  });
  await test('aggregator gap accounting and coughs', () => {
    const a = new NightAggregator({ id: 'x', start: 0 });
    mkFrames(a, 0, 125, (i) => ({ db: -50, snore: 0, cough: i === 10 || i === 11 || i === 50 ? 0.8 : 0, speech: 0, sneeze: 0 }));
    a.addGap(60000, 150000, 'screen hidden');
    const r = a.finish(150000);
    ok(r.coughEvents === 2, 'coughs ' + r.coughEvents);
    ok(r.gapSec === 90, 'gap ' + r.gapSec);
    ok(r.gaps[0].reason === 'screen hidden');
    near(r.timeline[1][TL.gap] + r.timeline[2][TL.gap], 90, 0.5, 'gap per minute');
  });
  await test('a gap that starts mid-minute is shared out over every minute it covers', () => {
    const a = new NightAggregator({ id: 'x', start: 0 });
    a.addGap(45000, 250000, 'screen hidden'); // 0:45 to 4:10
    const r = a.finish(250000);
    const perMin = r.timeline.map((row) => row[TL.gap]);
    ok(JSON.stringify(perMin) === JSON.stringify([15, 60, 60, 60, 10]), 'per minute ' + JSON.stringify(perMin));
    ok(r.gapSec === 205, 'total ' + r.gapSec);
  });
  await test('zero clips per night: no clips, and the night still counts', () => {
    const k = new ClipKeeper({ max: 0 });
    const o = k.offer({ t: 0, db: -30 });
    ok(!o.accept && o.evict.length === 0, 'nothing kept');
    let calls = 0;
    const a = new NightAggregator({ id: 'x', start: 0, onSnorePeak: () => { calls++; throw new Error('listener failed'); } });
    mkFrames(a, 0, 10, () => ({ db: -40, snore: 0.9, cough: 0, speech: 0, sneeze: 0 }));
    let threw = 0;
    try { mkFrames(a, 4800, 1, () => ({ db: -60, snore: 0, cough: 0, speech: 0, sneeze: 0 })); } catch { threw++; }
    mkFrames(a, 5280, 5, () => ({ db: -60, snore: 0, cough: 0, speech: 0, sneeze: 0 }));
    ok(threw === 1 && calls === 1, 'a failing listener is called once per stretch, not again on every later frame');
  });
  await test('toRecord has no side effects mid-night', () => {
    const a = new NightAggregator({ id: 'x', start: 0 });
    mkFrames(a, 0, 20, () => ({ db: -40, snore: 0.9, cough: 0, speech: 0, sneeze: 0 }));
    const before = a.toRecord(10000).snoreSec;
    mkFrames(a, 9600, 10, () => ({ db: -40, snore: 0.9, cough: 0, speech: 0, sneeze: 0 }));
    ok(a.finish(20000).snoreSec > before, 'run continued after checkpoint');
  });
  await test('ClipKeeper keeps the loudest, spaced apart', () => {
    const k = new ClipKeeper({ max: 2, spacingMs: 30000 });
    const a = k.offer({ t: 0, db: -40 }); ok(a.accept);
    ok(!k.offer({ t: 10000, db: -45 }).accept, 'quieter nearby rejected');
    const b = k.offer({ t: 20000, db: -30 }); ok(b.accept && b.evict.includes(a.id), 'louder nearby replaces');
    const c = k.offer({ t: 100000, db: -50 }); ok(c.accept, 'room for a second');
    const d = k.offer({ t: 200000, db: -20 }); ok(d.accept && d.evict.includes(c.id), 'evicts weakest when full');
    ok(!k.offer({ t: 300000, db: -60 }).accept, 'too quiet when full');
  });

  // a synthetic export in the layout bedside imports (made-up rows, no real data)
  const IMP = 'Data Export\n01-Jan-2026\niPhone\n\n' +
    'Start Date,Start Time,End Time,Time monitoring,Time Snoring,Snoring Percentage,Snore Score,Average volume,Remedies,Factors,Weight,Notes,mildPercent,loudPercent,epicPercent,BREATHFLOW PERCENTAGE EXPORT,BreathFlow,BREATHING DISTURBANCE AVERAGE EXPORT,BREATHING RATE AVERAGE EXPORT\n' +
    '03-Jan-2026,22:10,05:40,07:20,00:30,6.82%,12.5,0.0,"None","None",,,0.05,0.01,0.00,,,,0.00\n' +
    '04-Jan-2026,01:15,06:00,04:40,00:05,1.79%,2.1,0.0,"Mouthguard","Alcohol; Late meal",,"woke, then slept",0.02,0.00,0.00,92.5,Stable,4.2,15.8\n' +
    'garbage,row\n';
  await test('import parses dates, midnight and tags', () => {
    const { nights, skipped } = parseImport(IMP);
    ok(nights.length === 2, 'nights ' + nights.length);
    ok(skipped === 1, 'skipped ' + skipped);
    const [a, b] = nights;
    ok(a.id === 'im-20260103-2210' && a.source === 'imported', a.id);
    ok(new Date(a.end).getDate() === 4 && new Date(a.end).getHours() === 5, 'end crosses midnight');
    ok(a.monitoredSec === 440 * 60 && a.snoreSec === 1800 && a.snorePct === 6.82 && a.appScore === 12.5);
    ok(a.tags.length === 0, 'None means no tags');
    ok(b.tags.join('|') === 'Mouthguard|Alcohol|Late meal', 'tags ' + b.tags.join('|'));
    ok(b.notes === 'woke, then slept');
    ok(b.breathLabel === 'Stable' && b.breathPct === 92.5 && b.bdi === 4.2 && b.breathRate === 15.8);
    ok(new Date(b.end).getDate() === 4, 'early-morning start stays on its own day');
    ok(nightOf(b.start).getDate() === 3, 'counts as the night of the 3rd');
  });
  await test('import caps long notes and tags', () => {
    const csv = 'Start Date,Start Time,End Time,Time monitoring,Notes,Factors\n15-Jul-2024,22:41,06:35,07:54,' + 'n'.repeat(5000) + ',' + 't'.repeat(200) + '\n';
    const { nights } = parseImport(csv);
    ok(nights.length === 1 && nights[0].notes.length === 2000 && nights[0].tags[0].length === 40, 'capped');
  });
  await test('import rejects other files', () => {
    let threw = false;
    try { parseImport('a,b,c\n1,2,3'); } catch { threw = true; }
    ok(threw);
  });
  await test('CSV parser: quotes, commas, CRLF', () => {
    const r = parseCsv('a,"b,c","d ""q"""\r\n1,2,3\r\n');
    ok(r[0][1] === 'b,c' && r[0][2] === 'd "q"' && r[1][2] === '3');
  });
  await test('CSV export escapes formulas and quotes', () => {
    const csv = nightsToCsv([{ id: 'n1', source: 'bedside', start: 0, end: 3600000, monitoredSec: 3600, snoreSec: 60, snorePct: 1.7, notes: '=HYPERLINK("x")', tags: ['a,b'] }]);
    const row = parseCsv(csv)[1];
    ok(row[row.length - 1] === "'=HYPERLINK(\"x\")", 'formula neutralised: ' + row[row.length - 1]);
    ok(row[row.length - 2] === 'a,b', 'tags quoted');
  });
  await test('re-importing keeps the user\'s rating, notes and tags', () => {
    const inc = { id: 'im-1', snorePct: 5, tags: ['Alcohol'], notes: '', rating: null };
    ok(mergeImported(undefined, inc) === inc);
    const m = mergeImported({ id: 'im-1', snorePct: 4, tags: ['Congested'], notes: 'mine', rating: 4 }, inc);
    ok(m.snorePct === 5 && m.rating === 4 && m.notes === 'mine', 'kept rating and notes, took new numbers');
    ok(m.tags.includes('Alcohol') && m.tags.includes('Congested') && m.tags.length === 2, 'tags merged');
  });

  await test('CSV export escapes formulas that start with a minus sign', () => {
    const csv = nightsToCsv([{ id: 'n1', source: 'bedside', start: 0, end: 0, notes: "-2+3+cmd|' /C calc'!A0", tags: ['@SUM(A1)', '\tx'], noiseFloorDb: -70.5 }]);
    ok(csv.includes("'-2+3+cmd"), 'note escaped');
    ok(csv.includes("'@SUM(A1)"), 'tag escaped');
    ok(csv.includes(',-70.5,'), 'a real negative number is left alone');
  });

  await test('backup restore checks every field and every setting', () => {
    const D = { ...DEFAULTS, batterySaver: true, gateDb: 3, clipsPerNight: 12, clipDays: 30, tagSet: ['A'] };
    const s = sanitizeSettings({ threshold: null, clipDays: -1, minRun: 2.5, gateDb: '9', batterySaver: 'no', tagSet: 5, evil: 1, mildBelow: 30, epicFrom: 20 }, D);
    ok(s.threshold === D.threshold && s.clipDays === 30 && s.minRun === D.minRun && s.gateDb === 3 && s.batterySaver === true, 'bad values fall back to defaults');
    ok(!('evil' in s) && Array.isArray(s.tagSet) && s.tagSet[0] === 'A', 'unknown keys dropped, tags kept');
    ok(s.mildBelow === D.mildBelow && s.epicFrom === D.epicFrom, 'bands must be in order');
    ok(sanitizeSettings({ threshold: 0.6, clipDays: 7, tagSet: [' x ', 3, 'x'] }, D).threshold === 0.6, 'good values kept');
    ok(sanitizeSettings({ tagSet: [' x ', 3, 'x'] }, D).tagSet.join() === 'x', 'tags trimmed, de-duplicated, strings only');
    ok(sanitizeNight({ id: 'n', start: 1e300 }) === null && sanitizeNight({ id: 5, start: 1 }) === null, 'impossible dates and ids rejected');
    const n = sanitizeNight({ id: 'n', start: 1000, end: 500, tags: 5, rating: 9, notes: 7, snorePct: '3', timeline: [[1, 'x'], 'bad'], gaps: [{ start: 1, end: 2, reason: 3 }], extra: 'y' });
    ok(n.end === 1000 && n.tags.length === 0 && n.rating === null && n.notes === '' && n.snorePct === null && !('extra' in n), 'fields rebuilt');
    ok(n.timeline.length === 1 && n.timeline[0][1] === 0 && n.gaps[0].reason === 'gap', 'timeline and gaps cleaned');
  });

  await test('imported nights saved by older versions are converted, in storage and in backups', () => {
    const old = { id: 'xx-20250714-2241', source: 'oldname', start: 1000, end: 5000, snorePct: 3.1, breathFlow: 'Stable', breathFlowPct: 90, oldScore: 7, tags: ['A'], rating: 4, notes: 'mine' };
    const u = upgradeNight(old);
    ok(u.id === 'im-20250714-2241' && u.source === 'imported', u.id + ' ' + u.source);
    ok(u.snorePct === 3.1 && u.breathLabel === 'Stable' && u.breathPct === 90 && !('oldScore' in u) && !('breathFlow' in u), 'fields carried over');
    ok(u.tags[0] === 'A' && u.rating === 4 && u.notes === 'mine', 'the user\'s tags, rating and notes kept');
    ok(upgradeNight(u) === null && upgradeNight({ id: 'n-20250714-2300', source: 'bedside', start: 1 }) === null && upgradeNight({ id: 'x', start: 1 }) === null, 'current nights left alone');
    const back = readBackup(makeBackup([old, { id: 'n-20250715-2300', source: 'bedside', start: 2000 }], null)).nights;
    ok(back[0].id === 'im-20250714-2241' && back[0].source === 'imported' && back[1].id === 'n-20250715-2300' && back[1].source === 'bedside', 'a backup converts the same way');
    ok(sanitizeNight({ id: 'im-1', source: 'imported', start: 1 }).id === 'im-1' && sanitizeNight({ id: 'ab-1', source: 'x', start: 1 }).id === 'ab-1', 'other ids untouched');
  });

  // a made-up night through the recorder's own path: quiet room, snoring at mixed confidence, a break, a quiet-skipped stretch, a time jump
  const SCORES = [0.1, 0.32, 0.55, 0.62, 0.68, 0.75, 0.85, 0.95];
  const feedNight = (a) => {
    let seed = 7;
    const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
    let t = a.start;
    const step = (db, snore, analysed = true) => { a.addFrame({ t, s: 0, db, snore, cough: 0, speech: 0, sneeze: 0, analysed }); t += FRAME_SEC * 1000; };
    for (let i = 0; i < 1250; i++) step(-84 + rnd() * 2, 0.02);
    for (let i = 0; i < 2500; i++) { const snoring = (i % 9) < 5; step(snoring ? -70 + rnd() * 30 : -83, snoring ? SCORES[Math.floor(rnd() * SCORES.length)] : 0.05); if (i === 1200) a.breakRun(); }
    for (let i = 0; i < 600; i++) step(-84, 0, false); // battery saver: skipped as quiet
    t += 125000; a.breakRun(); // a 2-minute gap
    for (let i = 0; i < 1000; i++) step(-60 + rnd() * 20, (i % 7) < 4 ? 0.9 : 0.1);
    return t;
  };
  await test('frame log: re-scoring at the night\'s own settings gives back its numbers', () => {
    const a = new NightAggregator({ id: 'n', start: 1000, keepLog: true });
    const end = feedNight(a);
    const rec = a.finish(end);
    const log = a.log.snapshot('n');
    ok(log.n === 5350, 'frames logged ' + log.n);
    ok(log.marks.length === 3 && log.marks[0][0] === 0 && log.marks.filter((m) => m[2] === 1).length === 2, 'marks ' + JSON.stringify(log.marks));
    ok(log.sc.slice(3750, 4350).every((v) => v === NOT_ANALYSED), 'quiet-skipped frames marked');
    const r = rescore(rec, log);
    ok(r.snoreSec === rec.snoreSec, `snore ${r.snoreSec} vs ${rec.snoreSec}`);
    // loudness bands: levels are logged in 0.5 dB steps, so frames right at a band's edge can flip (this test puts many there)
    for (const k of ['mildSec', 'loudSec', 'epicSec']) near(r[k], rec[k], Math.max(5, rec[k] * 0.05), k);
    ok(r.timeline.every((row, m) => row[TL.snore] === rec.timeline[m][TL.snore]), 'timeline snore column');
    ok(rec.analysedSec === Math.round(4750 * FRAME_SEC) && rec.soundSec > 0, 'analysed and sound seconds');
  });
  await test('frame log: re-scoring at a new threshold matches recording at it', () => {
    for (const thr of [0.6, 0.7, 0.8, 0.3]) {
      const a = new NightAggregator({ id: 'n', start: 1000, keepLog: true });
      const b = new NightAggregator({ id: 'n', start: 1000, settings: { threshold: thr } });
      const ra = a.finish(feedNight(a));
      const rb = b.finish(feedNight(b));
      const r = rescore(ra, a.log.snapshot('n'), { threshold: thr });
      ok(r.snoreSec === rb.snoreSec && r.snorePct === rb.snorePct, `at ${thr}: ${r.snoreSec} vs ${rb.snoreSec}`);
      ok(r.settings.threshold === thr && ra.settings.threshold === 0.5, 'settings follow the re-score, the original is untouched');
      ok(r.coughEvents === ra.coughEvents && r.gapSec === ra.gapSec && r.tags === ra.tags, 'other fields kept');
    }
    // any score at all (not just the made-up ones above), at every slider step: the same answer as recording at that step
    let seed = 11;
    const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
    const frames = Array.from({ length: 20000 }, (_, i) => ({ t: 1000 + i * 480, s: 0, db: -84 + rnd() * 25, snore: rnd(), cough: 0, speech: 0, sneeze: 0 }));
    const a = new NightAggregator({ id: 'r', start: 1000, keepLog: true });
    frames.forEach((f) => a.addFrame(f));
    const ra = a.finish(frames[frames.length - 1].t);
    const lg = a.log.snapshot('r');
    for (let k = 4; k <= 18; k++) {
      const thr = k / 20;
      const b = new NightAggregator({ id: 'r', start: 1000, settings: { threshold: thr } });
      frames.forEach((f) => b.addFrame(f));
      const rb = b.finish(frames[frames.length - 1].t);
      ok(rescore(ra, lg, { threshold: thr }).snoreSec === rb.snoreSec, `random scores at ${thr}`);
    }
    const empty = { id: 'e', start: 0, snoreSec: 5 };
    ok(rescore(empty, { n: 0, marks: [] }, { threshold: 0.9 }) === empty, 'no log: unchanged');
  });
  await test('sound picture: loudness per column, snoring coloured, gaps empty', () => {
    const start = Date.UTC(2026, 0, 1, 22), end = start + 3600000, min = 60000; // one hour, one column a minute
    const a = new NightAggregator({ id: 'n', start, keepLog: true });
    let i = 0, gapped = false;
    for (let t = start; t < end; t += FRAME_MS, i++) {
      if (t >= start + 30 * min && t < start + 40 * min) { // minutes 30–39 not recorded
        if (!gapped) { a.addGap(start + 30 * min, start + 40 * min, 'paused'); a.breakRun(); gapped = true; }
        continue;
      }
      const snoring = t >= start + 10 * min && t < start + 15 * min && i % 8 < 3; // minutes 10–14: 20 dB over the room
      a.addFrame({ t, db: snoring ? -40 : -60, snore: snoring ? 0.8 : 0.05, cough: 0, speech: 0, sneeze: 0 });
    }
    a.flushRun();
    const rec = a.toRecord(end), log = a.log.snapshot('n');
    const tr = soundTrace(rec, log, 60);
    ok(tr && tr.cols.length === 60, 'columns');
    for (let m = 10; m < 15; m++) { ok(tr.cols[m].cls === 2, `minute ${m} loud, got ${tr.cols[m].cls}`); near(tr.cols[m].level, 20, 1.5, `minute ${m} level`); }
    for (const m of [0, 9, 15, 29, 45, 59]) ok(tr.cols[m].cls === 0 && tr.cols[m].level < 1 && tr.cols[m].n > 0, `minute ${m} quiet`);
    for (let m = 30; m < 40; m++) ok(tr.cols[m].n === 0, `minute ${m} not recorded`);
    ok(tr.cols.every((c, m) => (c.cls > 0) === (rec.timeline[m][TL.snore] > 0)), 'coloured exactly where the night counted snoring');
    ok(soundTrace(rec, log, 60, { threshold: 0.9 }).cols.every((c) => c.cls === 0), 'a stricter threshold counts none');
    ok(soundTrace(rec, null) === null && soundTrace(rec, { n: 0, marks: [] }) === null, 'no log: null');
  });
  await test('clip sound wave: a WAV outlined, loudest where the burst is', () => {
    const rate = 16000, x = new Float32Array(rate * 10);
    for (let k = 0; k < x.length; k++) x[k] = (k >= 6 * rate && k < 6.2 * rate ? 0.8 : 0.01) * Math.sin(k / 3);
    const p = wavPeaks(encodeWav(x, rate), 100);
    ok(p && p.peaks.length === 100, 'bars');
    near(p.sec, 10, 0.001, 'length in seconds');
    const top = p.peaks.indexOf(Math.max(...p.peaks));
    ok(top === 60 || top === 61, 'loudest bar at 6 s, got ' + top);
    near(Math.max(...p.peaks), 1, 1e-6, 'scaled so the loudest is 1');
    ok(p.peaks[10] < 0.05, 'quiet part stays low');
    ok(wavPeaks(new ArrayBuffer(10)) === null, 'too short: null');
    ok(wavPeaks(new TextEncoder().encode('RIFF\0\0\0\0WAVEjunk'.padEnd(60, ' ')).buffer) === null, 'no data chunk: null');
  });
  await test('backup carries frame logs and rejects broken ones', () => {
    const a = new NightAggregator({ id: 'n1', start: 1000, keepLog: true });
    const rec = a.finish(feedNight(a));
    const log = a.log.snapshot('n1');
    const b = readBackup(makeBackup([rec], {}, [log, { ...log, id: 'nobody' }]));
    ok(b.frames.length === 1 && b.frames[0].id === 'n1', 'only logs of restored bedside nights');
    ok(b.frames[0].n === log.n && b.frames[0].sc.every((v, i) => v === log.sc[i]) && b.frames[0].db.every((v, i) => v === log.db[i]), 'bytes survive');
    ok(rescore(b.nights[0], b.frames[0], { threshold: 0.7 }).snoreSec === rescore(rec, log, { threshold: 0.7 }).snoreSec, 'restored night re-scores the same');
    const enc = { id: 'x', v: 1, n: 3, sc: toB64(new Uint8Array([1, 2, 3])), db: toB64(new Uint8Array([1, 2, 3])), marks: [[0, 0, 0]] };
    ok(sanitizeFrames(enc), 'a good one passes');
    const bad = [{ ...enc, n: 4 }, { ...enc, marks: [[1, 0, 0]] }, { ...enc, marks: [[0, 0, 0], [0, 5, 0]] }, { ...enc, marks: [[0, 0, 2]] },
      { ...enc, sc: '!!!' }, { ...enc, sc: 5 }, { ...enc, marks: [] }, { ...enc, id: '' }, { ...enc, n: 1e9 }, { ...enc, marks: [[0, 1e12, 0]] }, { ...enc, sc: toB64(new Uint8Array([1, 230, 3])) }, null];
    ok(bad.every((x) => sanitizeFrames(x) === null), 'every broken one is rejected: ' + bad.map((x) => !!sanitizeFrames(x)).join(','));
  });
  await test('morning check flags a night like night 1, and stays quiet on a normal one', () => {
    const rows = (n, f) => Array.from({ length: n }, (_, m) => f(m));
    const row = (mon, snore, maxDb) => [mon, snore, snore, 0, 0, maxDb, 0, 0, 0];
    const base = { source: 'bedside', monitoredSec: 6 * 3600, gapSec: 0, gaps: [], noiseFloorDb: -84, modelBoostDb: 24, analysedSec: 3 * 3600 };
    const night1 = { ...base, snoreSec: 3, snorePct: 0, timeline: rows(360, (m) => row(60, 0, m % 15 === 0 ? -68 : -82)) };
    const d1 = diagnose(night1);
    ok(d1.length === 1 && d1[0].level === 'warn' && /24 minutes/.test(d1[0].text), JSON.stringify(d1));
    const normal = { ...base, snoreSec: 1800, snorePct: 8.3, timeline: rows(360, (m) => row(60, m % 12 === 0 ? 50 : 0, m % 12 === 0 ? -65 : -82)) };
    ok(diagnose(normal).length === 0, JSON.stringify(diagnose(normal)));
    ok(diagnose({ ...normal, snorePct: 72 }).some((d) => d.level === 'warn' && /72%/.test(d.text)), 'implausibly high');
    const gap = (sec, reason) => ({ start: 0, end: sec * 1000, reason });
    ok(diagnose({ ...normal, gapSec: 3000, gaps: [gap(3000, 'screen hidden')] }).some((d) => d.level === 'warn' && /50 minutes \(screen hidden\)/.test(d.text)), 'big gap');
    ok(diagnose({ ...normal, gapSec: 120, gaps: [gap(120, 'mic muted')] }).every((d) => d.level === 'info'), 'small gap is only noted');
    ok(diagnose({ ...normal, gapSec: 120, gaps: [gap(120, 'analysis failed')] }).some((d) => d.level === 'warn' && /model stopped/.test(d.text)), 'model failure');
    ok(diagnose({ ...normal, monitoredSec: 3000 }).some((d) => d.level === 'info' && /50 minutes/.test(d.text)), 'short night');
    ok(diagnose({ ...normal, modelBoostDb: 34 }).some((d) => /\+34 dB/.test(d.text)), 'very quiet microphone');
    ok(diagnose({ ...normal, source: 'imported' }).length === 0 && diagnose(null).length === 0, 'imported nights and nothing: no check');
  });
  await test('backup round trip and validation', () => {
    const txt = makeBackup([{ id: 'n1', start: 1, snorePct: 2 }, { id: 5, start: 2 }], { threshold: 0.4 });
    const b = readBackup(txt);
    ok(b.nights.length === 1 && b.skipped === 1 && b.settings.threshold === 0.4);
    let threw = 0;
    for (const bad of ['{}', 'not json', '{"kind":"other","nights":[]}']) { try { readBackup(bad); } catch { threw++; } }
    ok(threw === 3);
  });
  await test('stats: rolling, weekday, tags', () => {
    const day = 86400000;
    const pts = [0, 1, 2, 20].map((d) => ({ x: d * day, y: d }));
    const r = rolling(pts, 14);
    near(r[2].y, 1, 1e-9); near(r[3].y, 20, 1e-9);
    const t0 = new Date(2026, 0, 2, 23, 0).getTime(); // a Friday evening
    const wk = byWeekday([{ start: t0, snorePct: 10 }, { start: t0 + 7 * day, snorePct: 20 }]);
    ok(wk[5].n === 2 && wk[5].avg === 15, 'Friday ' + JSON.stringify(wk[5]));
    const tc = tagComparison([{ snorePct: 10, tags: ['A'] }, { snorePct: 2, tags: [] }, { snorePct: 4, tags: [] }]);
    ok(tc[0].tag === 'A' && tc[0].avgWith === 10 && tc[0].avgWithout === 3);
  });
  await test('stats: a night with no recorded length is not counted as 0 hours', () => {
    const hd = headline([{ snorePct: 10, monitoredSec: 7200 }, { snorePct: 20, monitoredSec: null }]);
    ok(hd.count === 2 && hd.avgHours === 2 && hd.avgPct === 15, JSON.stringify(hd));
  });
  // ---------- sleep length and naps (0.1.5) ----------
  const T = (y, mo, d, hh, mi = 0) => new Date(y, mo - 1, d, hh, mi).getTime();
  const rec = (o) => ({ id: o.id || 'x' + Math.random(), source: 'bedside', tags: [], rating: null, notes: '', ...o });

  await test('sleep: a night counts toward the morning it ends, a nap toward its own date', () => {
    ok(dayKeyOf(rec({ start: T(2026, 12, 9, 22, 10), end: T(2026, 12, 10, 5, 40) })) === '2026-12-10', 'evening start');
    ok(dayKeyOf(rec({ start: T(2026, 12, 10, 0, 40), end: T(2026, 12, 10, 6) })) === '2026-12-10', 'after-midnight start');
    ok(dayKeyOf(rec({ kind: 'nap', start: T(2026, 12, 10, 13, 30), end: T(2026, 12, 10, 14) })) === '2026-12-10', 'afternoon nap');
    ok(dayKeyOf(rec({ kind: 'nap', start: T(2026, 12, 10, 7), end: T(2026, 12, 10, 8) })) === '2026-12-10', 'back to sleep after waking');
    ok(dayKeyOf(rec({ kind: 'nap', start: T(2026, 12, 10, 20), end: T(2026, 12, 10, 20, 30) })) === '2026-12-10', 'evening doze');
    ok(dayKeyOf(rec({ start: T(2026, 12, 10, 21), end: T(2026, 12, 11, 5), bedStart: T(2026, 12, 10, 20, 30) })) === '2026-12-11', 'uses the fixed bed time');
    ok(parseKey('2026-02-30') === null && parseKey('x') === null && parseKey('2026-02-28').getDate() === 28, 'parseKey');
  });

  await test('sleep: night + naps per day, overlapping records counted once', () => {
    const recs = [
      rec({ id: 'b', start: T(2026, 12, 9, 22), end: T(2026, 12, 10, 6) }), // bedside
      rec({ id: 'i', source: 'imported', start: T(2026, 12, 9, 22, 30), end: T(2026, 12, 10, 6, 30) }), // the other app, same night
      rec({ id: 'p', kind: 'nap', manual: true, start: T(2026, 12, 10, 14), end: T(2026, 12, 10, 14, 45) }),
      rec({ id: 'q', kind: 'nap', start: T(2026, 12, 10, 6, 15), end: T(2026, 12, 10, 7) }), // overlaps the imported night by 15 min
      rec({ id: 'n2', start: T(2026, 12, 10, 21), end: T(2026, 12, 11, 4) }),
      rec({ id: 'z', start: T(2026, 12, 12, 22), end: T(2026, 12, 12, 22) }), // zero length: ignored
    ];
    const days = sleepDays(recs);
    ok(days.length === 2, 'two days, got ' + days.length);
    const d = days[0];
    ok(d.key === '2026-12-10' && d.records.length === 4, 'first day');
    near(d.nightSec, 8.5 * 3600, 0.5, 'night = 22:00 → 06:30 (union)');
    near(d.totalSec, (8.5 + 0.5 + 0.75) * 3600, 0.5, 'total: night + nap time outside the night');
    near(d.napSec, 1.25 * 3600, 0.5, 'naps');
    ok(d.naps === 2 && d.hasNight && d.byHand, 'flags');
    near(days[1].totalSec, 7 * 3600, 0.5, 'second day');
    near(unionSec([{ start: 0, end: 10000 }, { start: 5000, end: 20000 }, { start: 30000, end: 31000 }]), 21, 1e-9, 'unionSec');
  });

  await test('sleep: fixed bed and wake times change the length, not the recording', () => {
    const n = rec({ start: T(2026, 12, 9, 22), end: T(2026, 12, 10, 9, 30), bedEnd: T(2026, 12, 10, 6) });
    ok(bedTimes(n).end === T(2026, 12, 10, 6) && bedTimes(n).start === n.start, 'bedTimes');
    near(inBedSec(n), 8 * 3600, 0.5, 'inBedSec');
    ok(timesEdited(n) && !timesEdited(rec({ start: 1, end: 2 })), 'timesEdited');
    ok(inBedSec(rec({ start: 5000, end: 1000 })) === 0, 'never negative');
  });

  await test('sleep: hand entries, naps and fixed times survive a backup, and bad values are dropped', () => {
    const good = sanitizeNight({ id: 'm-20261210-1400', source: 'bedside', kind: 'nap', manual: true, start: T(2026, 12, 10, 14), end: T(2026, 12, 10, 14, 45) });
    ok(good.kind === 'nap' && good.manual === true && good.snorePct === null, 'kept');
    const fixed = sanitizeNight({ id: 'n-1', source: 'bedside', start: T(2026, 12, 9, 22), end: T(2026, 12, 10, 9), bedStart: T(2026, 12, 9, 22, 30), bedEnd: T(2026, 12, 10, 6) });
    ok(fixed.bedStart === T(2026, 12, 9, 22, 30) && fixed.bedEnd === T(2026, 12, 10, 6) && fixed.kind === undefined, 'fixed times kept');
    const bad = sanitizeNight({ id: 'n-2', source: 'bedside', kind: 'siesta', manual: 'yes', start: T(2026, 12, 9, 22), end: T(2026, 12, 10, 6), bedEnd: T(2026, 12, 9, 21) });
    ok(bad.kind === undefined && bad.manual === undefined && bad.bedEnd === undefined, 'bad kind, manual and an end before the start dropped');
    const huge = sanitizeNight({ id: 'n-3', source: 'bedside', start: T(2026, 12, 9, 22), end: T(2026, 12, 10, 6), bedEnd: T(2026, 12, 13, 6) });
    ok(huge.bedEnd === undefined, 'over 48 hours dropped');
    ok(sanitizeNight({ id: 'im-20261209-2200', source: 'imported', manual: true, start: 1000, end: 2000 }).manual === undefined, 'an imported night is never a hand entry');
    const merged = mergeImported({ id: 'im-1', kind: 'nap', bedEnd: 5000, tags: [], notes: '' }, { id: 'im-1', source: 'imported', start: 1000, end: 9000, tags: [] });
    ok(merged.kind === 'nap' && merged.bedEnd === 5000, 're-import keeps the nap mark and fixed times');
  });

  await test('sleep: CSV has kind, by hand and bed times, tags and notes still last', () => {
    const csv = nightsToCsv([
      rec({ id: 'm-1', kind: 'nap', manual: true, start: T(2026, 12, 10, 14), end: T(2026, 12, 10, 14, 45), tags: ['a'], notes: 'n' }),
      rec({ id: 'n-1', start: T(2026, 12, 9, 22), end: T(2026, 12, 10, 9), bedEnd: T(2026, 12, 10, 6), monitoredSec: 39600 }),
    ]);
    const rows = parseCsv(csv).filter((r) => r.length > 1);
    const head = rows[0];
    const col = (k) => head.indexOf(k);
    ok(['kind', 'by_hand', 'bed_start', 'bed_end', 'hours_in_bed'].every((k) => col(k) > 0), 'columns');
    ok(head[head.length - 1] === 'notes' && head[head.length - 2] === 'tags', 'tags and notes last');
    const nap = rows.find((r) => r[0] === 'm-1'), night = rows.find((r) => r[0] === 'n-1');
    ok(nap[col('kind')] === 'nap' && nap[col('by_hand')] === 'yes' && nap[col('hours_in_bed')] === '0.75', 'nap row');
    ok(night[col('kind')] === 'night' && night[col('by_hand')] === '' && night[col('bed_end')] === '2026-12-10 06:00' && night[col('hours_in_bed')] === '8', 'night row');
  });

  await test('morning check: long nights and naps flagged with a fix, short nights noted, naps not called short', () => {
    const long = diagnose(rec({ start: T(2026, 12, 9, 22), end: T(2026, 12, 10, 8, 40), monitoredSec: 38400, snoreSec: 600, snorePct: 1.6, timeline: [] }));
    ok(long.some((d) => d.level === 'warn' && d.action === 'times' && /left running/.test(d.text)), 'over 10 h');
    const fixed = diagnose(rec({ start: T(2026, 12, 9, 22), end: T(2026, 12, 10, 8, 40), bedEnd: T(2026, 12, 10, 6), monitoredSec: 38400, timeline: [] }));
    ok(!fixed.some((d) => /left running/.test(d.text)), 'quiet once the wake time is fixed');
    ok(diagnose(rec({ kind: 'nap', start: T(2026, 12, 10, 13), end: T(2026, 12, 10, 17, 10), monitoredSec: 15000 })).some((d) => d.level === 'warn' && /nap/.test(d.text)), 'nap over 3 h');
    const nap = diagnose(rec({ kind: 'nap', start: T(2026, 12, 10, 13), end: T(2026, 12, 10, 13, 40), monitoredSec: 2400, snoreSec: 0, snorePct: 0 }));
    ok(!nap.some((d) => /swing/.test(d.text)), 'a nap is short by design');
    ok(diagnose(rec({ start: T(2026, 12, 10, 1), end: T(2026, 12, 10, 3), monitoredSec: 7200 })).some((d) => d.level === 'info' && d.action === 'times'), 'under 3 h noted');
    const hand = diagnose(rec({ manual: true, start: T(2026, 12, 9, 21), end: T(2026, 12, 10, 8) }));
    ok(hand.length === 1 && hand[0].action === 'times', 'a hand entry gets only the length check');
    ok(diagnose(rec({ source: 'imported', start: T(2026, 12, 9, 21), end: T(2026, 12, 10, 8), monitoredSec: 39600 })).length === 1, 'imported: length only');
  });

  await test('naps: the recorder\'s aggregator saves kind, and re-scoring keeps it and the fixed times', () => {
    const agg = new NightAggregator({ id: 'n-x', start: 0, kind: 'nap' });
    ok(agg.toRecord(60000).kind === 'nap', 'nap');
    ok(new NightAggregator({ id: 'n-y', start: 0 }).toRecord(60000).kind === undefined, 'a night has no kind field');
    const r = { ...agg.toRecord(60000), bedEnd: 50000, settings: { ...DEFAULTS } };
    const log = { n: 3, sc: new Uint8Array([0, 0, 0]), db: new Uint8Array([120, 120, 120]), marks: [[0, 0, 0]] };
    const out = rescore(r, log, { threshold: 0.5 });
    ok(out.kind === 'nap' && out.bedEnd === 50000, 'kept');
    ok(!isSnoreNight(r) && !isSnoreNight({ manual: true }) && isSnoreNight({ source: 'imported' }), 'naps and hand entries stay out of snoring numbers');
  });

  await test('diary: rows run 18:00 to 18:00, newest first, each record drawn where it happened', () => {
    const recs = [
      rec({ id: 'a', start: T(2026, 12, 9, 22), end: T(2026, 12, 10, 6) }),
      rec({ id: 'b', kind: 'nap', manual: true, start: T(2026, 12, 10, 14), end: T(2026, 12, 10, 14, 30) }),
      rec({ id: 'c', start: T(2026, 12, 10, 17), end: T(2026, 12, 11, 1) }), // crosses the 18:00 row edge
    ];
    const rows = diaryRows(recs, T(2026, 12, 11, 0), 3);
    ok(rows.map((r) => r.key).join() === '2026-12-11,2026-12-10,2026-12-09', 'order');
    const d10 = rows[1];
    ok(d10.segs.length === 3, '10 Dec has 3 pieces, got ' + d10.segs.length);
    const night = d10.segs.find((x) => x.id === 'a');
    ok(night.a === 240 && night.b === 720 && !night.nap, 'night 22:00 → 06:00 = minutes 240–720');
    const nap = d10.segs.find((x) => x.id === 'b');
    ok(nap.a === 1200 && nap.b === 1230 && nap.nap && nap.manual, 'nap 14:00 → 14:30');
    ok(d10.segs.find((x) => x.id === 'c').b === 1440 && rows[0].segs[0].a === 0 && rows[0].segs[0].b === 420, 'split at 18:00');
    ok(rows[2].segs.length === 0, 'empty day');
  });

  await test('regularity, weekday sleep and weekend split', () => {
    const recs = [];
    // Mon 7 Dec → Sun 13 Dec 2026 wake days: in bed 22:00 (Sun–Thu nights) or 23:00 (Fri, Sat nights), up 06:00 / 07:30
    for (let d = 6; d <= 12; d++) {
      const weekendNight = new Date(2026, 11, d).getDay() >= 5; // Fri or Sat evening
      recs.push(rec({ start: T(2026, 12, d, weekendNight ? 23 : 22), end: T(2026, 12, d + 1, weekendNight ? 7 : 6, weekendNight ? 30 : 0) }));
    }
    const days = sleepDays(recs);
    const r = regularity(days);
    ok(r.n === 7, 'n');
    ok(clockFrom6pm(r.bedMin) === '22:17' && clockFrom6pm(r.wakeMin) === '06:26', `average times ${clockFrom6pm(r.bedMin)} ${clockFrom6pm(r.wakeMin)}`);
    near(r.wakeSd, 43.92, 0.01, 'wake spread (sample SD)');
    const wd = byWeekdaySleep(days);
    near(wd[6].avg, 8.5, 1e-9, 'Saturday (after Friday night)');
    near(wd[1].avg, 8, 1e-9, 'Monday');
    const sp = weekendSplit(days);
    ok(sp.weekend.n === 2 && sp.weekdays.n === 5, 'counts');
    near(sp.weekend.avg, 8.5, 1e-9, 'weekend avg');
    ok(clockFrom6pm(-30) === '17:30' && clockFrom6pm(NaN) === '–', 'clock wraps');
  });

  await test('stuck viewport (iOS 26): spotted when offset or short, held back while typing or zoomed', () => {
    const vv = (offsetTop, height, scale = 1) => ({ offsetTop, height, scale });
    ok(!viewportStuck(vv(0, 800), 800), 'normal');
    ok(!viewportStuck(vv(0.3, 799.5), 800), 'rounding is not the fault');
    ok(viewportStuck(vv(240, 800), 800), 'offset');
    ok(viewportStuck(vv(0, 560), 800), 'short (keyboard gone, viewport not back)');
    ok(!viewportStuck(null, 800), 'no visualViewport');
    ok(!nudgeBlocked(vv(240, 800), { tagName: 'BUTTON' }) && !nudgeBlocked(vv(240, 800), null), 'a button or nothing focused');
    ok(nudgeBlocked(vv(240, 800), { tagName: 'TEXTAREA' }) && nudgeBlocked(vv(240, 800), { tagName: 'INPUT' }), 'a text field has the keyboard');
    ok(nudgeBlocked(vv(240, 800), { tagName: 'DIV', isContentEditable: true }), 'editable');
    ok(nudgeBlocked(vv(120, 400, 2), null), 'pinch-zoomed on purpose');
  });

  await test('import: an end time equal to the start falls back to the monitoring time, not 24 hours', () => {
    const csv = 'Data Export\nPhone\nStart Date,Start Time,End Time,Time monitoring,Time Snoring,Snoring Percentage\n'
      + '13-Jan-2026,22:06,22:06,06:22,00:10,2.6\n14-Jan-2026,22:00,05:30,07:20,00:10,2.3\n';
    const { nights } = parseImport(csv);
    ok(nights.length === 2, 'two nights');
    near((nights[0].end - nights[0].start) / 60000, 382, 0.01, 'equal times -> 6 h 22 m monitored');
    near((nights[1].end - nights[1].start) / 60000, 450, 0.01, 'a normal night keeps its end time');
  });

  await test('hand entries: ids never collide, times are checked', () => {
    const s = T(2026, 12, 10, 14, 5);
    ok(manualId(s, new Set()) === 'm-20261210-1405', 'id');
    ok(manualId(s, new Set(['m-20261210-1405', 'm-20261210-1405-2'])) === 'm-20261210-1405-3', 'collision');
    const m = manualRecord({ kind: 'nap', start: s, end: s + 1800000, id: 'm-1' });
    ok(m.manual === true && m.kind === 'nap' && m.source === 'bedside' && m.snorePct === null, 'record');
    ok(manualRecord({ kind: 'night', start: 1, end: 2, id: 'm-2' }).kind === undefined, 'a night has no kind field');
    const now = T(2026, 12, 10, 15);
    ok(checkTimes(s, s + 60000, 'nap', now) === null, 'fine');
    ok(/after/.test(checkTimes(s, s, 'nap', now)), 'end before start');
    ok(/future/.test(checkTimes(s, now + 3600000, 'nap', now)), 'future');
    ok(/night instead/.test(checkTimes(s - 7 * 3600000, s, 'nap', now)), 'long nap');
    ok(/20 hours/.test(checkTimes(s - 21 * 3600000, s, 'night', now)), 'long night');
    ok(/both/.test(checkTimes(NaN, s, 'night', now)), 'missing');
  });

  await test('bands: sleep judged against the goal to the minute, as shown', () => {
    const H = 3600;
    ok(sleepBand(5 * H + 59 * 60, 7) === 'short', '5:59 short');
    ok(sleepBand(6 * H, 7) === 'low', '6:00 a bit short');
    ok(sleepBand(6 * H + 59 * 60 + 31, 7) === 'ok', '6:59:31 shows as 7:00, so on target');
    ok(sleepBand(9 * H, 7) === 'ok' && sleepBand(9 * H + 60, 7) === 'long', '9:00 on target, 9:01 long');
    ok(sleepBand(NaN, 7) === null && sleepBand(null, 7) === null, 'no number, no band');
    ok(goalOf(undefined) === 7 && goalOf(12) === 9 && goalOf(3) === 6 && goalOf('8') === 7, 'goal kept to 6–9');
    ok(longFrom(7) === 9 && longFrom(8.5) === 9.5, 'long starts at 9 h or an hour past the goal');
    ok(sleepBand(9.25 * H, 8.5) === 'ok' && sleepBand(8.25 * H, 8.5) === 'low', 'a later goal moves the bands');
    ok(bandRanges(7.5).low === '6 h – 7 h 30' && bandRanges(7).ok === '7 h – 9 h', 'ranges as text');
    ok(bandLegend(6).map((b) => b.band).join() === 'short,ok,long', 'a 6 h goal leaves no room for a bit short');
    ok(hoursText(6.5) === '6 h 30' && hoursText(9) === '9 h', 'hours text');
    const c = bandCounts([{ totalSec: 5 * H }, { totalSec: 7.5 * H }, { totalSec: 8 * H }, { totalSec: 10 * H }], 7);
    ok(c.short === 1 && c.ok === 2 && c.long === 1 && c.low === 0 && c.n === 4, 'counts');
  });
  await test('bands: snoring steps, and the goal setting checked like the others', () => {
    ok(snoreStep(0) === 1 && snoreStep(4.94) === 1, 'under 5%');
    ok(snoreStep(4.96) === 2, '4.96 shows as 5.0%, so step 2');
    ok(snoreStep(19.9) === 3 && snoreStep(20) === 4 && snoreStep(30) === 5 && snoreStep(95) === 5, 'steps');
    ok(snoreStep(NaN) === null && snoreStep(undefined) === null, 'none');
    const D = { ...DEFAULTS, sleepGoal: 7, tagSet: ['a'] };
    ok(sanitizeSettings({ sleepGoal: 7.5 }, D).sleepGoal === 7.5, 'kept');
    ok(sanitizeSettings({ sleepGoal: 12 }, D).sleepGoal === 7 && sanitizeSettings({ sleepGoal: '8' }, D).sleepGoal === 7, 'out of range or a string falls back');
  });

  await test('tags: sleep a day with and without each tag', () => {
    const at = (d, hh, mm = 0) => new Date(2026, 10, d, hh, mm).getTime();
    const recs = [
      { id: 'a', source: 'bedside', start: at(1, 23), end: at(2, 5), tags: ['Late meal'] }, // 6 h, counts toward Nov 2
      { id: 'b', source: 'bedside', start: at(2, 22), end: at(3, 6), tags: [] }, // 8 h, Nov 3
      { id: 'c', source: 'bedside', kind: 'nap', manual: true, start: at(3, 13), end: at(3, 14), tags: ['Late meal'] }, // + 1 h nap on Nov 3, tagged
      { id: 'd', source: 'bedside', start: at(3, 22), end: at(4, 7), tags: ['Exercise'] }, // 9 h, Nov 4
    ];
    const rows = tagSleep(sleepDays(recs));
    const late = rows.find((r) => r.tag === 'Late meal'), ex = rows.find((r) => r.tag === 'Exercise');
    ok(rows[0].tag === 'Late meal', 'most-used first');
    ok(late.nWith === 2 && late.nWithout === 1, 'a tagged nap tags its day');
    near(late.avgWith, (6 + 9) / 2, 1e-9, 'with: Nov 2 (6 h) and Nov 3 (8 h + 1 h nap)');
    near(late.avgWithout, 9, 1e-9, 'without: Nov 4');
    ok(ex.nWith === 1 && ex.avgWith === 9, 'one day');
    ok(tagSleep(sleepDays(recs.map((r) => ({ ...r, tags: [] })))).length === 0, 'no tags, no rows');
  });

  await test('last backup: counted in calendar days', () => {
    const now = new Date(2026, 11, 10, 9, 0).getTime();
    ok(backupAge(undefined, now) === null && backupAge(NaN, now) === null, 'none');
    ok(backupAge(new Date(2026, 11, 10, 0, 5).getTime(), now).ago === 'today', 'today');
    ok(backupAge(new Date(2026, 11, 9, 23, 50).getTime(), now).ago === 'yesterday', '10 minutes before midnight is yesterday');
    const old = backupAge(new Date(2026, 3, 1, 12, 0).getTime(), now);
    ok(old.days === 253 && old.ago === '253 days ago', 'months ago, across the clock change: ' + old.days);
    ok(backupAge(now + 3600000, now).days === 0, 'a clock set back never shows a negative age');
  });

  await test('dashboard charts: ring, 7-day bars, sparkline, diary totals', () => {
    const arcs = (svg) => [...svg.querySelectorAll('circle')].slice(1); // the first circle is the track
    let r = ring({ nightSec: 3.5 * 3600, napSec: 0, goal: 7, band: 'short', center: '3:30' });
    ok(arcs(r).length === 1, 'night only: one arc');
    const C = 2 * Math.PI * 52.5;
    near(parseFloat(arcs(r)[0].getAttribute('stroke-dasharray')), C / 2, 0.01, 'half the goal = half a turn');
    ok(arcs(r)[0].getAttribute('stroke') === BAND_COLORS.short, 'band colour');
    r = ring({ nightSec: 6 * 3600, napSec: 3600, goal: 7, band: 'ok' });
    ok(arcs(r).length === 2 && arcs(r)[1].getAttribute('stroke-opacity') === '0.45', 'a nap arc in a lighter shade');
    r = ring({ nightSec: 12 * 3600, napSec: 3600, goal: 7, band: 'long' });
    near(parseFloat(arcs(r)[0].getAttribute('stroke-dasharray')), C, 0.01, 'never more than a full turn');
    ok(arcs(r).length === 1, 'no nap arc past a full turn');
    const box = document.createElement('div');
    const base = new Date(2026, 11, 4).getTime();
    weekBars(box, [0, 1, 2, 3, 4, 5, 6].map((i) => ({ key: `2026-12-${String(4 + i).padStart(2, '0')}`, date: base + i * 86400000, totalSec: i === 2 ? null : (5 + i) * 3600, today: i === 6 })), 7);
    const links = box.querySelectorAll('a');
    ok(links.length === 6, 'one link per day with sleep, none for an empty day');
    ok(links[0].getAttribute('href') === '#day/2026-12-04', 'bars open their day');
    ok(links[0].querySelector('rect').getAttribute('fill') === BAND_COLORS.short && links[5].querySelector('rect').getAttribute('fill') === BAND_COLORS.long, 'bars in band colours');
    ok([...box.querySelectorAll('text')].some((t) => t.textContent === '–'), 'an empty day shows a dash');
    ok(spark([1], 'sleep') === null && spark([1, NaN], 'sleep') === null, 'a sparkline needs two values');
    ok(spark([1, 2, 3], 'sleep').querySelector('polyline').getAttribute('points').split(' ').length === 3, 'one point per value');
    const diary = document.createElement('div');
    diaryChart(diary, [{ key: 'k1', date: base, segs: [{ a: 240, b: 660, nap: false, manual: false, id: 'x' }] }], { totalOf: (k) => (k === 'k1' ? 7 * 3600 + 5 * 60 : 0) });
    ok([...diary.querySelectorAll('text')].some((t) => t.textContent === '7:05'), 'the row total in h:mm');
  });

  await test('app page carries a strict Content Security Policy', async () => {
    const html = await (await fetch('../index.html')).text();
    const m = html.match(/Content-Security-Policy" content="([^"]+)"/);
    ok(m, 'CSP meta present');
    // every directive and every source must be on this list (same list as tools/check_release.py)
    const ALLOWED = { 'default-src': ["'none'"], 'script-src': ["'self'"], 'style-src': ["'self'"], 'img-src': ["'self'"], 'media-src': ["'self'", 'blob:'],
      'connect-src': ["'self'"], 'worker-src': ["'self'"], 'manifest-src': ["'self'"], 'base-uri': ["'none'"], 'form-action': ["'none'"], 'object-src': ["'none'"] };
    const seen = {};
    for (const part of m[1].split(';').map((s) => s.trim()).filter(Boolean)) {
      const [name, ...srcs] = part.split(/\s+/);
      ok(ALLOWED[name], 'unexpected directive ' + name);
      for (const s of srcs) ok(ALLOWED[name].includes(s), `unexpected source ${s} in ${name}`);
      seen[name] = true;
    }
    for (const d of ['default-src', 'script-src', 'connect-src', 'base-uri', 'form-action', 'object-src']) ok(seen[d], 'missing ' + d);
    ok(html.indexOf('Content-Security-Policy') < Math.min(...['<script', '<link'].map((s) => (html.indexOf(s) < 0 ? Infinity : html.indexOf(s)))), 'CSP comes before any script or stylesheet');
  });
  await test('no source file references an outside address', async () => {
    const files = ['../index.html', '../sw.js', '../manifest.webmanifest', ...['app', 'detector', 'recorder', 'capture-worklet', 'night', 'dsp', 'db', 'io', 'stats', 'charts', 'pre-tf', 'sleep', 'bands', 'diagnose'].map((f) => `../js/${f}.js`)];
    for (const f of files) {
      const t = await (await fetch(f)).text();
      const hits = (t.match(/https?:\/\/[^\s'"`)]+/g) || []).filter((u) => u !== 'http://www.w3.org/2000/svg');
      ok(hits.length === 0, f + ' has ' + hits.join(' '));
    }
  });
  await test('service worker caches every app file that exists', async () => {
    const sw = await (await fetch('../sw.js')).text();
    const list = JSON.parse('[' + sw.match(/const FILES = \[([\s\S]*?)\];/)[1].replace(/'/g, '"').replace(/,\s*$/, '') + ']');
    for (const f of list) { const r = await fetch('../' + (f === './' ? '' : f), { method: 'HEAD' }); ok(r.ok, 'missing ' + f); }
    for (const js of ['app', 'diagnose', 'detector', 'recorder', 'capture-worklet', 'night', 'dsp', 'db', 'io', 'stats', 'charts', 'pre-tf', 'sleep', 'bands']) ok(list.includes(`js/${js}.js`), 'not cached: ' + js);
  });
}

// ---------- detector benchmark on ESC-50 clips (local only) ----------
async function decode(url) {
  const ctx = new OfflineAudioContext(1, 1, 44100);
  const ab = await ctx.decodeAudioData(await (await fetch(url)).arrayBuffer());
  return { data: ab.getChannelData(0), rate: ab.sampleRate };
}

function hasRun(frames, thr, minRun, beatBreathing = false) {
  let run = 0;
  for (const f of frames) { run = f.snore >= thr && (!beatBreathing || f.snore > f.breathing) ? run + 1 : 0; if (run >= minRun) return true; }
  return false;
}
// share of frames that would be counted as snoring (runs of >= minRun frames at >= thr)
function frameShare(clips, thr, minRun, beatBreathing = false) {
  let hit = 0, total = 0;
  for (const c of clips) {
    let run = [];
    const flush = () => { if (run.length >= minRun) hit += run.length; run = []; };
    for (const f of c.frames) { total++; if (f.snore >= thr && (!beatBreathing || f.snore > f.breathing)) run.push(f); else flush(); }
    flush();
  }
  return total ? hit / total : 0;
}

async function bench() {
  const base = '../.private/testdata/';
  let manifest;
  try { const r = await fetch(base + 'manifest.csv'); if (!r.ok) throw new Error(); manifest = await r.text(); } catch { log('SKIP benchmark: no local test clips'); return; }
  const rows = manifest.trim().split('\n').slice(1).map((l) => l.split(','));
  const det = await new Detector('../model/yamnet/').load();
  log(`benchmark: ${rows.length} clips, backend ${det.backend}`);
  const clips = [];
  for (const [file, cat] of rows) {
    const { data, rate } = await decode(base + file);
    const wave = new Resampler(rate).process(data);
    clips.push({ file, cat, frames: await det.classify(wave), wave });
  }
  const pos = clips.filter((c) => c.cat === 'snoring'), neg = clips.filter((c) => c.cat !== 'snoring');
  const table = [];
  for (const bb of [false, true]) {
    for (const minRun of [1, 2, 3]) {
      for (let thr = 0.2; thr <= 0.851; thr += 0.05) {
        const tp = pos.filter((c) => hasRun(c.frames, thr, minRun, bb)).length;
        const fp = neg.filter((c) => hasRun(c.frames, thr, minRun, bb));
        table.push({ bb, minRun, thr: +thr.toFixed(2), tpr: tp / pos.length, fpr: fp.length / neg.length, fpCats: fp.map((c) => c.cat),
          posShare: frameShare(pos, thr, minRun, bb), negShare: frameShare(neg, thr, minRun, bb) });
      }
    }
  }
  log('rule        minRun thr   clipTPR clipFPR  snoreFrames% otherFrames%  false positives');
  for (const r of table) log(`${r.bb ? 'beatBreath' : 'plain     '}  ${r.minRun}   ${r.thr.toFixed(2)}  ${(r.tpr * 100).toFixed(0).padStart(5)}%  ${(r.fpr * 100).toFixed(0).padStart(5)}%   ${(r.posShare * 100).toFixed(1).padStart(6)}%   ${(r.negShare * 100).toFixed(2).padStart(6)}%   ${[...new Set(r.fpCats)].join(' ')}`);
  const best = [...table].sort((a, b) => (b.tpr - b.fpr) - (a.tpr - a.fpr) || b.thr - a.thr)[0];
  log(`best (Youden J): ${best.bb ? 'beatBreath' : 'plain'} minRun ${best.minRun}, threshold ${best.thr}: TPR ${(best.tpr * 100).toFixed(0)}%, FPR ${(best.fpr * 100).toFixed(0)}%`);
  const cur = table.find((r) => r.bb === !!DEFAULTS.beatBreathing && r.minRun === DEFAULTS.minRun && Math.abs(r.thr - DEFAULTS.threshold) < 1e-6);
  if (cur) log(`current default (minRun ${DEFAULTS.minRun}, threshold ${DEFAULTS.threshold}): TPR ${(cur.tpr * 100).toFixed(0)}%, FPR ${(cur.fpr * 100).toFixed(0)}%`);

  // simulated night: clips back to back with quiet between, run through the recorder's windowing
  const order = clips.slice().sort((a, b) => a.file.localeCompare(b.file));
  const gap = new Float32Array(16000 * 3).map(() => (Math.random() - 0.5) * 0.001);
  const parts = [], truth = [];
  let len = 0;
  for (const c of order) { truth.push({ from: len, to: len + c.wave.length, snore: c.cat === 'snoring' }); parts.push(c.wave, gap); len += c.wave.length + gap.length; }
  const stream = new Float32Array(len);
  let o = 0;
  for (const p of parts) { stream.set(p, o); o += p.length; }
  const agg = new NightAggregator({ id: 'sim', start: 0 });
  const W = windowFor(4), CALL = HOP * 4;
  const perFrame = [];
  for (let end = W; end <= stream.length; end += CALL) {
    const from = end - W;
    const wave = stream.subarray(from, end);
    const res = await det.classify(wave);
    for (let k = 0; k < res.length; k++) {
      const s = from + k * HOP + PATCH / 2;
      const d = dbfs(wave, k * HOP, k * HOP + PATCH);
      agg.addFrame({ ...res[k], t: (s / 16000) * 1000, s, db: d });
      perFrame.push({ s, snore: res[k].snore });
    }
  }
  const rec = agg.finish((stream.length / 16000) * 1000);
  const snoreTruthSec = truth.filter((t) => t.snore).reduce((a, t) => a + (t.to - t.from) / 16000, 0);
  log(`simulated night: ${(stream.length / 16000 / 60).toFixed(1)} min, true snoring audio ${(snoreTruthSec / 60).toFixed(1)} min, detected ${(rec.snoreSec / 60).toFixed(1)} min (${rec.snorePct}%)`);
  results.bench = { best, current: cur, sim: { minutes: stream.length / 16000 / 60, truthMin: snoreTruthSec / 60, detectedMin: rec.snoreSec / 60 }, table };

  // quiet phone: the iPhone mic (processing off) put a quiet bedroom near -84 dBFS on the first real night.
  // Each clip's loud part is set to -65 dBFS over -84 dBFS noise, then classified raw and with the app's boost.
  let seed = 7;
  const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
  const gauss = () => { let u = 0; while (!u) u = rnd(); return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * rnd()); };
  const quiet = { raw: [0, 0], boosted: [0, 0] }; // [snoring clips caught, other clips flagged]
  for (const c of clips) {
    const lv = []; for (let s = 0; s + HOP <= c.wave.length; s += HOP) lv.push(dbfs(c.wave, s, s + HOP));
    lv.sort((a, b) => a - b);
    const g = 10 ** ((-65 - lv[Math.floor(lv.length * 0.9)]) / 20), n = 10 ** (-84 / 20);
    const x = new Float32Array(c.wave.length);
    for (let i = 0; i < x.length; i++) x[i] = c.wave[i] * g + n * gauss();
    const boost = Math.min(modelBoostDb(-84), normalizeGainDb(x, -1, 36));
    for (const [k, w] of [['raw', x], ['boosted', applyGain(x, boost)]]) {
      if (hasRun(await det.classify(w), DEFAULTS.threshold, DEFAULTS.minRun)) quiet[k][c.cat === 'snoring' ? 0 : 1]++;
    }
  }
  log(`quiet phone (-65 dBFS snores, -84 dBFS room): raw ${quiet.raw[0]}/${pos.length} caught, ${quiet.raw[1]}/${neg.length} false · boosted ${quiet.boosted[0]}/${pos.length} caught, ${quiet.boosted[1]}/${neg.length} false`);
  results.bench.quietPhone = quiet;
}

(async () => {
  await unit();
  if (new URLSearchParams(location.search).has('bench')) await bench().catch((e) => log('benchmark error: ' + (e && e.stack || e)));
  const s = document.getElementById('summary');
  s.textContent = `${results.pass} passed, ${results.fail} failed`;
  s.className = results.fail ? 'fail' : 'pass';
  results.done = true;
})();
