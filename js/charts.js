// charts.js: small SVG charts (no library). Colors follow the dataviz reference palette, dark steps, on the dark
// chart surface #191919. Snoring: the ordinal blue ramp for its intensity on one night (mild 550, loud 400, epic 200)
// and snoring orange #ff7948 for snoring across nights (the sparkline, snoring per night, by weekday). Sleep length:
// the band colours from bands.js; naps aqua #00a888 where there are no bands. Text uses text tokens only.
// Every chart has a readout line above it: a summary until it is tapped, then the tapped day or moment. A mouse
// gets a tooltip at the pointer instead.

import { TL } from './night.js';
import { rolling } from './stats.js';
import { sleepBand, goalOf, longFrom, BAND_COLORS, BAND_NAMES } from './bands.js';

const NS = 'http://www.w3.org/2000/svg';
const FONT = 12; // in chart units; a chart is 360 units wide, so this is about 11 px on a phone
export const COLORS = {
  mild: '#1b64be', loud: '#338ced', epic: '#9dc8f7', sound: '#6e6e6e', wave: '#6e6e6e', played: '#efefef',
  snore: '#ff7948', night: '#338ced', nap: '#00a888',
  grid: '#2c2c2c', base: '#3a3a3a', axis: '#5a5a5a', text: '#efefef', text2: '#9c9c9c', gap: '#383838', surface: '#191919',
};
const CLASS_COLORS = [COLORS.sound, COLORS.mild, COLORS.loud, COLORS.epic];

function el(tag, attrs = {}, parent = null) {
  const e = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) if (v !== null && v !== undefined) e.setAttribute(k, String(v));
  if (parent) parent.appendChild(e);
  return e;
}

function text(parent, x, y, s, attrs = {}) {
  const t = el('text', { x, y, fill: COLORS.text2, 'font-size': FONT, ...attrs }, parent);
  t.textContent = s;
  return t;
}

const show = (e, on) => e.setAttribute('visibility', on ? 'visible' : 'hidden');

/**
 * The line above a chart that says what is picked: a summary until the chart is tapped, then the tapped day or
 * moment, which stays until the next tap. A mouse gets a tooltip at the pointer instead and the line keeps its
 * summary. In lines, the first is bold; act = { label, aria, onClick } adds a button at the right.
 */
function readout(container, summary, withAct = false) {
  const box = document.createElement('div');
  box.className = 'readout' + (withAct ? ' has-act' : '');
  box.setAttribute('aria-live', 'polite');
  container.prepend(box);
  const tip = document.createElement('div');
  tip.className = 'tip';
  tip.hidden = true;
  container.appendChild(tip);
  const write = (lines, act) => {
    const ls = lines.filter(Boolean);
    const t = document.createElement('span');
    t.className = 'ro-text';
    const b = document.createElement('b');
    b.textContent = ls[0] || '';
    t.append(b, document.createTextNode(ls.slice(1).join(' · ')));
    const kids = [t];
    if (act) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'small';
      btn.textContent = act.label;
      if (act.aria) btn.setAttribute('aria-label', act.aria);
      btn.addEventListener('click', act.onClick);
      kids.push(btn);
    }
    box.replaceChildren(...kids);
  };
  write(summary);
  return {
    show(evt, lines, act) {
      if (evt && evt.pointerType === 'mouse') {
        tip.replaceChildren(...lines.filter(Boolean).map((l, i) => { const d = document.createElement('div'); if (i === 0) d.className = 'tip-h'; d.textContent = l; return d; }));
        tip.hidden = false;
        const r = container.getBoundingClientRect();
        tip.style.left = Math.min(Math.max(8, evt.clientX - r.left + 12), r.width - 170) + 'px';
        tip.style.top = Math.max(0, evt.clientY - r.top - 50) + 'px';
        return;
      }
      write(lines, act);
    },
    hide() { tip.hidden = true; },
    set: write,
  };
}

/**
 * Show details where the pointer is. A mouse hovers; a finger taps (or drags), and the details stay up after it
 * lifts, until the next tap, because a touch has no hover.
 */
function onPoint(target, showAt, hide) {
  target.addEventListener('pointermove', showAt);
  target.addEventListener('pointerdown', showAt);
  target.addEventListener('pointerleave', (e) => { if (e.pointerType === 'mouse') hide(); });
}

/** A selection: a hairline through the plot and the picked dot, enlarged with a white ring. */
function picker(svg, T, ph) {
  const cross = el('line', { y1: T, y2: T + ph, stroke: COLORS.axis, 'stroke-width': 1, visibility: 'hidden', 'pointer-events': 'none' }, svg);
  const dot = el('circle', { r: 5.5, stroke: COLORS.text, 'stroke-width': 1.5, visibility: 'hidden', 'pointer-events': 'none' }, svg);
  return {
    at(x, y, fill) {
      for (const [k, v] of [['x1', x], ['x2', x]]) cross.setAttribute(k, v);
      dot.setAttribute('cx', x); dot.setAttribute('cy', y); dot.setAttribute('fill', fill);
      show(cross, true); show(dot, true);
    },
    off() { show(cross, false); show(dot, false); },
  };
}

/**
 * A legend: one row of keys. An item is { label, color } plus a shape: line, dashed, hatch, thin, dot, hollow, zone,
 * tri or faint (bg, border for its colours); keys: [...] for two keys before one label; none for a label alone.
 */
function legend(container, items) {
  const lg = document.createElement('div');
  lg.className = 'legend';
  const key = (it) => {
    const k = document.createElement('i');
    k.className = ['key', ...['line', 'dashed', 'hatch', 'thin', 'dot', 'hollow', 'zone', 'tri', 'faint'].filter((f) => it[f]).map((f) => 'key-' + f)].join(' ');
    const bg = it.bg || (it.line || it.hollow || it.hatch || it.tri ? null : it.color);
    if (bg) k.style.background = bg; // through the style object, which the security policy allows
    const bc = it.border || (it.line || it.hollow ? it.color : null);
    if (bc) k.style.borderColor = bc;
    return k;
  };
  for (const it of items) {
    const s = document.createElement('span');
    for (const k of it.keys || (it.none ? [] : [it])) s.append(key(k));
    s.append(document.createTextNode(it.label));
    lg.appendChild(s);
  }
  container.appendChild(lg);
}

/** An SVG path through points, lifted where two neighbours are more than maxGapMs apart (missed weeks stay empty). */
export function gapPath(points, X, Y, maxGapMs = 7 * 86400000) {
  let d = '';
  points.forEach((p, i) => {
    const jump = i === 0 || p.x - points[i - 1].x > maxGapMs;
    d += `${jump ? 'M' : 'L'}${X(p.x).toFixed(1)},${Y(p.y).toFixed(1)}`;
  });
  return d;
}

/** An average line over dots: drawn twice, a dark casing and then the line, so it stays clear where it crosses them. */
function avgLine(svg, d, color, dashed = false) {
  const common = { d, fill: 'none', 'stroke-linejoin': 'round', 'stroke-linecap': 'round', 'pointer-events': 'none' };
  el('path', { ...common, stroke: COLORS.surface, 'stroke-width': 5 }, svg);
  el('path', { ...common, stroke: color, 'stroke-width': 2, 'stroke-dasharray': dashed ? '5 4' : null }, svg);
}

/** Dates along the bottom: the first, the last and two between ("Nov 7"; "Nov 2025" over a long range). */
function dateTicks(svg, X, x0, x1, yBase, H) {
  const long = x1 - x0 > 300 * 86400000;
  const fmt = (ms) => new Date(ms).toLocaleDateString(undefined, long ? { month: 'short', year: 'numeric' } : { month: 'short', day: 'numeric' });
  const ks = x1 - x0 >= 6 * 86400000 ? [0, 1, 2, 3] : x1 > x0 ? [0, 3] : [];
  if (!ks.length) { text(svg, X(x0), H - 8, fmt(x0), { 'text-anchor': 'middle' }); return; }
  for (const k of ks) {
    const x = X(x0 + (k / 3) * (x1 - x0));
    el('line', { x1: x, x2: x, y1: yBase, y2: yBase + 3, stroke: COLORS.axis }, svg);
    text(svg, x, H - 8, fmt(x0 + (k / 3) * (x1 - x0)), { 'text-anchor': k === 0 ? 'start' : k === 3 ? 'end' : 'middle' });
  }
}

const hrs = (h) => { const m = Math.round(h * 60); return `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, '0')}m`; };
const mins = (sec) => { const m = Math.round(sec / 60); return m < 60 ? `${m}m` : `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, '0')}m`; };
const dayFmt = (ms) => {
  const d = new Date(ms);
  return d.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric', ...(d.getFullYear() !== new Date().getFullYear() ? { year: 'numeric' } : {}) });
};
const hhmm = (ms) => { const d = new Date(ms); return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0'); };
/** Seconds as h:mm, e.g. 7:08. */
const hhmmDur = (sec) => { const m = Math.round(sec / 60); return `${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')}`; };

/** Play and pause shapes for a button (text characters sit off-centre on iPhone). */
export function icon(name) {
  const svg = el('svg', { viewBox: '0 0 24 24', 'aria-hidden': 'true', focusable: 'false' });
  el('path', { d: name === 'pause' ? 'M7 5h3.5v14H7zM13.5 5H17v14h-3.5z' : 'M8 5.5v13l10.5-6.5z' }, svg);
  return svg;
}

/** Per-minute stacked bars (mild / loud / epic seconds), gaps hatched: for nights recorded before 0.1.2. */
export function nightTimeline(container, night) {
  container.replaceChildren();
  container.classList.add('chart');
  const rows = night.timeline || [];
  if (!rows.length) { container.textContent = 'No timeline for this night.'; return; }
  const W = 360, H = 160, L = 34, R = 8, T = 12, B = 26;
  const svg = el('svg', { viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': 'Snoring by minute across the night' }, container);
  hatchDef(svg);
  const pw = W - L - R, ph = H - T - B;
  const n = rows.length;
  const bw = pw / n;
  const y = (sec) => T + ph - (sec / 60) * ph;
  for (const v of [30, 60]) {
    el('line', { x1: L, x2: W - R, y1: y(v), y2: y(v), stroke: COLORS.grid, 'stroke-width': 1 }, svg);
    text(svg, L - 5, y(v) + 4, v + 's', { 'text-anchor': 'end' });
  }
  const gapW = Math.max(0, bw - (bw > 3 ? 1 : 0));
  let total = 0;
  rows.forEach((r, i) => {
    const x = L + i * bw;
    total += r[TL.snore] || 0;
    if (r[TL.gap] > 30) el('rect', { x, y: T, width: Math.max(bw, 0.5), height: ph, fill: 'url(#hatch)' }, svg);
    let base = 0;
    for (const [k, col] of [[TL.mild, COLORS.mild], [TL.loud, COLORS.loud], [TL.epic, COLORS.epic]]) {
      const v = r[k];
      if (v > 0) {
        el('rect', { x, y: y(base + v), width: Math.max(gapW, 0.6), height: Math.max(0.5, (v / 60) * ph), fill: col }, svg);
        base += v;
      }
    }
  });
  el('line', { x1: L, x2: W - R, y1: y(0), y2: y(0), stroke: COLORS.base }, svg);
  text(svg, L - 5, y(0) + 4, '0', { 'text-anchor': 'end' });
  // time labels: the start, then every hour or two; one that would run off the right edge is skipped
  const start = night.start;
  const step = n > 360 ? 120 : 60;
  for (let m = 0; m <= n; m += step) {
    const x = L + m * bw;
    if (m === 0 || x <= W - R - 18) text(svg, x, H - 8, hhmm(start + m * 60000), { 'text-anchor': m === 0 ? 'start' : 'middle' });
  }
  const ro = readout(container, [`Snoring ${mins(total)}`, 'tap a minute for its detail']);
  const sel = el('line', { y1: T, y2: T + ph, stroke: COLORS.text2, visibility: 'hidden', 'pointer-events': 'none' }, svg);
  const hit = el('rect', { x: L, y: T, width: pw, height: ph, fill: 'transparent' }, svg);
  onPoint(hit, (e) => {
    const box = svg.getBoundingClientRect();
    const i = Math.floor(((e.clientX - box.left) / box.width * W - L) / bw);
    const r = rows[i];
    if (!r) return;
    const x = L + (i + 0.5) * bw;
    sel.setAttribute('x1', x); sel.setAttribute('x2', x); show(sel, true);
    const lines = [hhmm(start + i * 60000), `snoring ${Math.round(r[TL.snore])} s of ${Math.round(r[TL.mon])} s`];
    if (r[TL.snore] > 0) lines.push(`mild ${Math.round(r[TL.mild])} · loud ${Math.round(r[TL.loud])} · epic ${Math.round(r[TL.epic])} s`);
    if (r[TL.cough]) lines.push(`${r[TL.cough]} cough`);
    if (r[TL.gap] > 0) lines.push(`not recording ${Math.round(r[TL.gap])} s`);
    ro.show(e, lines);
  }, () => { ro.hide(); show(sel, false); });
  legend(container, [
    { label: 'Mild', color: COLORS.mild }, { label: 'Loud', color: COLORS.loud }, { label: 'Epic', color: COLORS.epic },
    { label: 'Not recording', hatch: true },
  ]);
}

const hatchDef = (svg) => {
  const pat = el('pattern', { id: 'hatch', width: 4, height: 4, patternUnits: 'userSpaceOnUse', patternTransform: 'rotate(45)' }, el('defs', {}, svg));
  el('rect', { width: 4, height: 4, fill: COLORS.gap }, pat);
  el('line', { x1: 0, y1: 0, x2: 0, y2: 4, stroke: '#555', 'stroke-width': 1.5 }, pat);
};

/** The kind of snoring (0 none, 1 mild, 2 loud, 3 epic) the sound picture shows at time t, or null where it has none. */
export function classAt(trace, t) {
  if (!trace || !(trace.end > trace.start)) return null;
  const c = trace.cols[Math.floor(((t - trace.start) / (trace.end - trace.start)) * trace.cols.length)];
  return c && c.n ? c.cls : null;
}

/**
 * A recorded night's sound (trace: soundTrace() in night.js): one column per slice of the night, as tall as its
 * loudest moment above the room's background level; grey where nothing counted as snoring, the snoring colour where
 * it did; hatched where the phone wasn't recording. opts.clips: saved clips [{ t, rel }], marked along the top
 * (clips close together share one marker, with a count); opts.onClip(i) plays or pauses clip i; opts.counts: the
 * night's { mildSec, loudSec, epicSec, gapSec } for the legend. Returns { playing(i, on) }: the clip player calls it
 * when a clip starts or stops, and the chart marks that clip.
 */
export function soundChart(container, trace, opts = {}) {
  container.replaceChildren();
  container.classList.add('chart');
  const W = 360, H = 180, L = 36, R = 8, T = 26, B = 26, TOP = 40;
  const svg = el('svg', { viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': 'Sound through the night, with snoring in colour' }, container);
  hatchDef(svg);
  const pw = W - L - R, ph = H - T - B;
  const n = trace.cols.length, bw = pw / n, span = trace.end - trace.start;
  const X = (t) => L + ((t - trace.start) / span) * pw;
  const Y = (db) => T + ph - (Math.min(Math.max(db, 0), TOP) / TOP) * ph;
  for (const v of [20, 40]) {
    el('line', { x1: L, x2: W - R, y1: Y(v), y2: Y(v), stroke: COLORS.grid, 'stroke-width': 1 }, svg);
    text(svg, L - 5, Y(v) + 4, String(v), { 'text-anchor': 'end' });
  }
  text(svg, L - 5, Y(0) + 4, 'room', { 'text-anchor': 'end' });
  text(svg, L - 5, T - 8, 'dB', { 'text-anchor': 'end' });
  const w = Math.max(0.6, bw - (bw > 2.5 ? 0.8 : 0));
  let loudest = -1;
  trace.cols.forEach((c, i) => {
    const x = L + i * bw;
    if (!c.n) { el('rect', { x, y: T, width: Math.max(bw, 0.6), height: ph, fill: 'url(#hatch)' }, svg); return; }
    if (loudest < 0 || c.level > trace.cols[loudest].level) loudest = i;
    const y = Y(c.level);
    el('rect', { x, y: Math.min(y, T + ph - 1), width: w, height: Math.max(1, T + ph - y), fill: CLASS_COLORS[c.cls] }, svg);
  });
  el('line', { x1: L, x2: W - R, y1: Y(0), y2: Y(0), stroke: COLORS.base }, svg);
  // whole hours along the bottom (every 2 h for a long night), none crowding the edges
  const stepH = span > 9 * 3600000 ? 2 : 1;
  const first = new Date(trace.start); first.setMinutes(0, 0, 0); first.setHours(first.getHours() + 1);
  for (let t = first.getTime(); t < trace.end; t += 3600000) {
    if (new Date(t).getHours() % stepH) continue;
    const x = X(t);
    if (x < L + 14 || x > W - R - 14) continue;
    el('line', { x1: x, x2: x, y1: T + ph, y2: T + ph + 4, stroke: COLORS.axis }, svg);
    text(svg, x, H - 8, hhmm(t), { 'text-anchor': 'middle' });
  }
  const tAt = (i) => trace.start + (i / n) * span;
  const clips = opts.clips || [];
  const ro = readout(container, loudest >= 0 && trace.cols[loudest].level > 0
    ? [`Loudest ${hhmm(tAt(loudest))}`, `${Math.round(trace.cols[loudest].level)} dB above the room`, 'tap for any moment']
    : ['Tap the picture', 'for any moment'], clips.length > 0);
  const sel = el('line', { y1: T, y2: T + ph, stroke: COLORS.text2, visibility: 'hidden', 'pointer-events': 'none' }, svg);
  const hit = el('rect', { x: L, y: T, width: pw, height: ph, fill: 'transparent' }, svg);

  // clip markers: a run of clips each under 14 units from the next shares one (at its middle), which plays the first;
  // then any two markers still under 18 units apart merge, so neither the markers nor their counts overlap
  const pts = clips.map((c, i) => ({ i, x: X(c.t), t: c.t })).filter((c) => c.x >= L && c.x <= W - R).sort((a, b) => a.x - b.x);
  const mid = (g) => (g[0].x + g[g.length - 1].x) / 2;
  const groups = [];
  for (const c of pts) {
    const g = groups[groups.length - 1];
    if (g && (c.x - g[g.length - 1].x < 14 || c.x - mid(g) < 18)) g.push(c); else groups.push([c]);
  }
  let playingIdx = null, shownIdx = null;
  const marks = groups.map((g) => {
    const x = mid(g);
    const band = el('rect', { x: x - 3, y: T, width: 6, height: ph, fill: COLORS.text, 'fill-opacity': 0.14, visibility: 'hidden', 'pointer-events': 'none' }, svg);
    const a = el('g', { class: 'clip-mark', role: 'button', tabindex: 0, 'aria-label': g.length > 1 ? `Play the clips from ${hhmm(g[0].t)} (${g.length})` : `Play the clip from ${hhmm(g[0].t)}` }, svg);
    el('rect', { x: x - 12, y: 0, width: 24, height: T + 2, fill: 'transparent' }, a);
    const tri = el('path', { d: `M${x - 5},${T - 11}h10l-5,7z`, fill: COLORS.text }, a);
    const dot = el('g', { visibility: 'hidden' }, a);
    el('circle', { cx: x, cy: T - 8, r: 6, fill: COLORS.text }, dot);
    el('path', { d: `M${x - 1.8},${T - 11.2}v6.4l5,-3.2z`, fill: COLORS.surface }, dot);
    if (g.length > 1) text(a, x, T - 16, String(g.length), { 'text-anchor': 'middle', fill: COLORS.text, 'font-size': 10 });
    const play = () => opts.onClip && opts.onClip(g[0].i);
    a.addEventListener('click', play);
    a.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); play(); } });
    return { g, x, band, tri, dot };
  });
  const markOf = (i) => marks.find((m) => m.g.some((c) => c.i === i));
  const clipLines = (i) => {
    const m = markOf(i);
    const pos = m ? m.g.findIndex((c) => c.i === i) + 1 : 1;
    return [hhmm(clips[i].t), m && m.g.length > 1 ? `clip ${pos} of ${m.g.length} here` : 'saved clip', Number.isFinite(clips[i].rel) ? `+${clips[i].rel} dB` : null];
  };
  const clipAct = (i, label) => ({
    label: playingIdx === i ? 'Pause' : label,
    aria: `${playingIdx === i ? 'Pause' : 'Play'} the clip from ${hhmm(clips[i].t)}`,
    onClick: () => opts.onClip && opts.onClip(i),
  });

  onPoint(hit, (e) => {
    const box = svg.getBoundingClientRect();
    const xs = ((e.clientX - box.left) / box.width) * W;
    const i = Math.floor((xs - L) / bw);
    const c = trace.cols[i];
    if (!c) return;
    const x = L + (i + 0.5) * bw;
    sel.setAttribute('x1', x); sel.setAttribute('x2', x); show(sel, true);
    const near = marks.filter((m) => Math.abs(m.x - xs) <= 10).sort((a, b) => Math.abs(a.x - xs) - Math.abs(b.x - xs))[0];
    const kinds = ['no snoring counted', 'snoring: mild', 'snoring: loud', 'snoring: epic'];
    shownIdx = null;
    ro.show(e, c.n ? [`${hhmm(tAt(i))}–${hhmm(tAt(i + 1))}`, `${Math.round(c.level)} dB above the room`, kinds[c.cls]] : [`${hhmm(tAt(i))}–${hhmm(tAt(i + 1))}`, 'not recording'],
      near ? clipAct(near.g[0].i, `Play ${hhmm(clips[near.g[0].i].t)}`) : null);
  }, () => { ro.hide(); show(sel, false); });

  const k = opts.counts;
  const m = (key) => (k && Number.isFinite(k[key]) ? ' ' + mins(k[key]) : '');
  legend(container, [
    { label: 'Other sound', color: COLORS.sound }, { label: 'Mild' + m('mildSec'), color: COLORS.mild },
    { label: 'Loud' + m('loudSec'), color: COLORS.loud }, { label: 'Epic' + m('epicSec'), color: COLORS.epic },
    ...(trace.cols.some((c) => !c.n) || (k && k.gapSec > 0) ? [{ label: 'Not recording' + m('gapSec'), hatch: true }] : []),
    ...(marks.length ? [{ label: 'Saved clip', tri: true }] : []),
  ]);

  return {
    playing(i, on) {
      if (on) playingIdx = i; else if (playingIdx === i) playingIdx = null;
      for (const mk of marks) {
        const lit = playingIdx !== null && mk.g.some((c) => c.i === playingIdx);
        show(mk.tri, !lit); show(mk.dot, lit); show(mk.band, lit);
      }
      if (clips[i] && (on || shownIdx === i)) { shownIdx = i; ro.set(clipLines(i), clipAct(i, 'Play')); }
    },
  };
}

let waveSeq = 0;
/**
 * A clip's sound wave: peaks (0–1, from wavPeaks in dsp.js) as bars mirrored around the middle; the played part
 * white, with a line at the play position. Tap or drag to seek: opts.onSeek(fraction). Returns { progress(fraction) }.
 */
export function clipWave(container, peaks, opts = {}) {
  container.replaceChildren();
  const W = 240, H = 40, n = peaks.length, bw = W / n, id = 'wv' + ++waveSeq;
  const svg = el('svg', { viewBox: `0 0 ${W} ${H}`, preserveAspectRatio: 'none', 'aria-hidden': 'true' }, container);
  const cut = el('rect', { x: 0, y: 0, width: 0, height: H }, el('clipPath', { id }, el('defs', {}, svg)));
  const bars = (parent, color) => {
    for (let i = 0; i < n; i++) {
      const hgt = Math.max(1.5, peaks[i] * (H - 4));
      el('rect', { x: i * bw + 0.4, y: (H - hgt) / 2, width: Math.max(0.8, bw - 0.9), height: hgt, rx: 0.8, fill: color }, parent);
    }
  };
  bars(svg, COLORS.wave);
  bars(el('g', { 'clip-path': `url(#${id})` }, svg), COLORS.played);
  const pos = el('rect', { x: 0, y: 0, width: 1.5, height: H, fill: COLORS.played, visibility: 'hidden' }, svg);
  const seek = (e) => {
    const box = svg.getBoundingClientRect();
    if (opts.onSeek && box.width) opts.onSeek(Math.min(1, Math.max(0, (e.clientX - box.left) / box.width)));
  };
  svg.addEventListener('pointerdown', seek);
  return {
    progress(f) {
      const x = Math.max(0, Math.min(1, f || 0)) * W;
      cut.setAttribute('width', String(x));
      pos.setAttribute('x', String(Math.min(W - 1.5, x)));
      show(pos, x > 0);
    },
  };
}

/**
 * Snore % per night, all in snoring orange: bedside nights as filled dots with a solid 14-day average, imported nights
 * as hollow dots with a dashed one (different detectors, so two lines, never one).
 */
export function trendChart(container, nights, avgBySource) {
  container.replaceChildren();
  container.classList.add('chart');
  const pts = nights.filter((n) => Number.isFinite(n.snorePct));
  if (pts.length < 2) { container.textContent = 'Trends appear after two or more nights.'; return; }
  const W = 360, H = 180, L = 40, R = 8, T = 12, B = 26;
  const svg = el('svg', { viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': 'Snoring percent per night over time' }, container);
  let x0 = Infinity, x1 = -Infinity, ymaxRaw = 5; // a loop, not Math.min(...list): huge lists overflow the call stack
  for (const n of pts) { x0 = Math.min(x0, n.start); x1 = Math.max(x1, n.start); ymaxRaw = Math.max(ymaxRaw, n.snorePct); }
  const ymax = ymaxRaw <= 10 ? 10 : Math.ceil(ymaxRaw / 10) * 10; // so the middle gridline is a round number too
  const pw = W - L - R, ph = H - T - B;
  const X = (ms) => L + (x1 === x0 ? pw / 2 : ((ms - x0) / (x1 - x0)) * pw);
  const Y = (v) => T + ph - (v / ymax) * ph;
  for (const v of [ymax / 2, ymax]) {
    el('line', { x1: L, x2: W - R, y1: Y(v), y2: Y(v), stroke: COLORS.grid }, svg);
    text(svg, L - 5, Y(v) + 4, v + '%', { 'text-anchor': 'end' });
  }
  el('line', { x1: L, x2: W - R, y1: Y(0), y2: Y(0), stroke: COLORS.base }, svg);
  text(svg, L - 5, Y(0) + 4, '0%', { 'text-anchor': 'end' });
  const sorted = [...pts].sort((a, b) => a.start - b.start);
  for (const n of sorted) {
    if (n.source === 'imported') el('circle', { cx: X(n.start), cy: Y(n.snorePct), r: 2.8, fill: COLORS.surface, stroke: COLORS.snore, 'stroke-width': 1.2 }, svg);
  }
  for (const n of sorted) {
    if (n.source !== 'imported') el('circle', { cx: X(n.start), cy: Y(n.snorePct), r: 3.2, fill: COLORS.snore, stroke: COLORS.surface, 'stroke-width': 1 }, svg);
  }
  const srcs = ['bedside', 'imported'].filter((s) => pts.some((n) => (n.source === 'imported') === (s === 'imported')));
  for (const s of srcs) {
    const line = avgBySource[s] || [];
    if (line.length >= 2) avgLine(svg, gapPath(line, X, Y), COLORS.snore, s === 'imported');
  }
  dateTicks(svg, X, x0, x1, T + ph, H);
  const pick = picker(svg, T, ph);
  const latest = (s) => { const l = avgBySource[s]; return l && l.length ? l[l.length - 1].y : null; };
  const have = srcs.filter((s) => latest(s) !== null);
  const ro = readout(container, [`${pts.length} nights`, ...(have.length > 1
    ? [`latest 14-day average: ${have[0]} ${latest(have[0]).toFixed(1)}%`, `${have[1]} ${latest(have[1]).toFixed(1)}%`]
    : have.map((s) => `latest 14-day average ${latest(s).toFixed(1)}%`))]);
  const hit = el('rect', { x: L, y: T, width: pw, height: ph, fill: 'transparent' }, svg);
  onPoint(hit, (e) => {
    const box = svg.getBoundingClientRect();
    const xs = ((e.clientX - box.left) / box.width) * W;
    let best = sorted[0];
    for (const n of sorted) if (Math.abs(X(n.start) - xs) < Math.abs(X(best.start) - xs)) best = n;
    pick.at(X(best.start), Y(best.snorePct), COLORS.snore);
    ro.show(e, [dayFmt(best.start), `snoring ${best.snorePct}% of the night`, best.source === 'imported' ? 'imported' : 'bedside']);
  }, () => { ro.hide(); pick.off(); });
  legend(container, [
    ...(srcs.includes('bedside') ? [{ label: 'bedside', keys: [{ dot: true, color: COLORS.snore }, { line: true, color: COLORS.snore }] }] : []),
    ...(srcs.includes('imported') ? [{ label: 'imported', keys: [{ hollow: true, color: COLORS.snore }, { line: true, dashed: true, color: COLORS.snore }] }] : []),
    { label: 'lines: 14-day average', none: true },
  ]);
}

const PCT = {
  fmt: (v) => v.toFixed(1) + '%', short: (v) => v.toFixed(1) + '%', axis: (v) => v + '%', step: 10, min: 10,
  aria: 'Average snoring percent by weekday', noun: 'nights', tipHead: (d) => d + ' nights', color: COLORS.snore,
};

/**
 * Average per weekday as bars, each with its value. Default: snore % (evening the night started), in snoring orange.
 * opts: { fmt(v) for the readout, short(v) on the bar, axis(v) for the axis, step (axis rounding), min (smallest
 *         top), aria, noun, tipHead(day), color, colorOf(avg) for each bar's colour, goal (a dashed line), legend }.
 */
export function weekdayChart(container, rows, opts = {}) {
  const o = { ...PCT, ...opts };
  container.replaceChildren();
  container.classList.add('chart');
  const have = rows.filter((r) => r.avg !== null);
  if (!have.length) { container.textContent = 'No data yet.'; return; }
  const goal = Number.isFinite(o.goal) ? o.goal : null;
  const W = 360, H = 160, L = 40, R = goal !== null ? 30 : 8, T = 20, B = 26;
  const svg = el('svg', { viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': o.aria }, container);
  let top = have[0], low = have[0];
  for (const r of have) { if (r.avg > top.avg) top = r; if (r.avg < low.avg) low = r; }
  const ymax = Math.max(o.min, Math.ceil(Math.max(top.avg, goal !== null ? goal + 0.5 : 0) / o.step) * o.step);
  const pw = W - L - R, ph = H - T - B;
  const slot = pw / 7, bw = Math.min(22, slot - 8);
  const Y = (v) => T + ph - (v / ymax) * ph;
  for (const v of Number.isInteger(ymax / 2) ? [ymax / 2, ymax] : [ymax]) {
    el('line', { x1: L, x2: W - R, y1: Y(v), y2: Y(v), stroke: COLORS.grid }, svg);
    text(svg, L - 5, Y(v) + 4, o.axis(v), { 'text-anchor': 'end' });
  }
  text(svg, L - 5, Y(0) + 4, o.axis(0), { 'text-anchor': 'end' });
  const hl = el('rect', { y: T - 14, width: slot, height: ph + 14, rx: 4, fill: COLORS.text, 'fill-opacity': 0.06, visibility: 'hidden', 'pointer-events': 'none' }, svg);
  const labels = [];
  rows.forEach((r, i) => {
    const cx = L + (i + 0.5) * slot, x = cx - bw / 2;
    if (r.avg !== null) {
      const h = Math.max(1, (r.avg / ymax) * ph);
      const yTop = T + ph - h;
      const rad = Math.min(4, bw / 2, h);
      // rounded data end at the top, square at the baseline
      el('path', { d: `M${x},${T + ph}V${yTop + rad}Q${x},${yTop} ${x + rad},${yTop}H${x + bw - rad}Q${x + bw},${yTop} ${x + bw},${yTop + rad}V${T + ph}Z`, fill: o.colorOf ? o.colorOf(r.avg) : o.color }, svg);
      labels.push([cx, yTop - 4, o.short(r.avg), r === top]);
    } else {
      text(svg, cx, T + ph - 3, '–', { 'text-anchor': 'middle' });
    }
    text(svg, cx, H - 8, r.day, { 'text-anchor': 'middle' });
  });
  el('line', { x1: L, x2: W - R, y1: Y(0), y2: Y(0), stroke: COLORS.base }, svg);
  if (goal !== null) {
    el('line', { x1: L, x2: W - R, y1: Y(goal), y2: Y(goal), stroke: COLORS.text2, 'stroke-dasharray': '4 3' }, svg);
    text(svg, W - R + 4, Y(goal) + 3.5, 'goal', { 'font-size': 10 });
  }
  // the values go on last, with a dark edge, so the goal line never runs through them
  for (const [cx, y, s, isTop] of labels) {
    text(svg, cx, y, s, { 'text-anchor': 'middle', 'font-size': 11, fill: isTop ? COLORS.text : COLORS.text2, stroke: COLORS.surface, 'stroke-width': 3, 'paint-order': 'stroke' });
  }
  const ro = readout(container, have.length > 1 ? [`Most: ${top.day} ${o.fmt(top.avg)}`, `least: ${low.day} ${o.fmt(low.avg)}`] : [`${top.day} ${o.fmt(top.avg)}`, 'one weekday so far']);
  rows.forEach((r, i) => {
    const hit = el('rect', { x: L + i * slot, y: T - 14, width: slot, height: ph + 14, fill: 'transparent' }, svg);
    onPoint(hit, (e) => {
      hl.setAttribute('x', L + i * slot); show(hl, true);
      ro.show(e, [o.tipHead(r.day), r.avg === null ? `no ${o.noun}` : `${o.fmt(r.avg)} average`, `${r.n} ${o.noun}`]);
    }, () => { ro.hide(); show(hl, false); });
  });
  if (o.legend) legend(container, o.legend);
}

/** Weekday chart options for hours of sleep a day. */
export const HOURS = { fmt: hrs, short: (v) => hhmmDur(v * 3600), axis: (v) => v + 'h', step: 2, min: 8, aria: 'Average sleep a day by weekday', noun: 'days', tipHead: (d) => d };

/**
 * Sleep per day (night + naps): a dot per day in its band's colour over a faint "on target" zone, the goal as a dashed
 * line named at its right end, and the 14-day average as a white line that breaks after a week with no data. The axis
 * starts at 4 h (dots, not bars, so a cut axis doesn't mislead), or at 0 when a day is under 4 h.
 * days: sleepDays() entries; opts: { goal } in hours.
 */
export function sleepTrendChart(container, days, opts = {}) {
  const goal = goalOf(opts.goal), lf = longFrom(goal);
  container.replaceChildren();
  container.classList.add('chart');
  if (days.length < 2) { container.textContent = 'This chart appears after two or more days.'; return; }
  const W = 360, H = 180, L = 34, R = 30, T = 12, B = 26;
  const svg = el('svg', { viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': 'Hours of sleep per day over time' }, container);
  let x0 = Infinity, x1 = -Infinity, top = 0, low = Infinity, sum = 0;
  for (const d of days) {
    const v = d.totalSec / 3600;
    x0 = Math.min(x0, d.date); x1 = Math.max(x1, d.date); top = Math.max(top, v); low = Math.min(low, v); sum += v;
  }
  const y0 = low >= 4 ? 4 : 0;
  const ymax = Math.max(10, Math.ceil(Math.max(top, lf) / 2) * 2);
  const pw = W - L - R, ph = H - T - B;
  const X = (ms) => L + (x1 === x0 ? pw / 2 : ((ms - x0) / (x1 - x0)) * pw);
  const Y = (v) => T + ph - ((v - y0) / (ymax - y0)) * ph;
  el('rect', { x: L, y: Y(lf), width: pw, height: Y(goal) - Y(lf), fill: BAND_COLORS.ok, 'fill-opacity': 0.09 }, svg);
  const step = [2, 4, 6].find((s) => (ymax - y0) / s <= 4) || 8;
  for (let v = y0; v <= ymax; v += step) {
    el('line', { x1: L, x2: W - R, y1: Y(v), y2: Y(v), stroke: v === y0 ? COLORS.base : COLORS.grid }, svg);
    text(svg, L - 5, Y(v) + 4, v + 'h', { 'text-anchor': 'end' });
  }
  el('line', { x1: L, x2: W - R, y1: Y(goal), y2: Y(goal), stroke: COLORS.text2, 'stroke-dasharray': '4 3' }, svg);
  text(svg, W - R + 4, Y(goal) + 3.5, 'goal', { 'font-size': 10 });
  const color = (d) => BAND_COLORS[sleepBand(d.totalSec, goal)];
  for (const d of days) el('circle', { cx: X(d.date), cy: Y(d.totalSec / 3600), r: 3.2, fill: color(d), stroke: COLORS.surface, 'stroke-width': 1 }, svg);
  const line = rolling(days.map((d) => ({ x: d.date, y: d.totalSec / 3600 })), 14);
  if (line.length >= 2) avgLine(svg, gapPath(line, X, Y), COLORS.text);
  dateTicks(svg, X, x0, x1, Y(y0), H);
  const pick = picker(svg, T, ph);
  const ro = readout(container, [`${days.length} days`, `average ${hrs(sum / days.length)}`, line.length ? `latest 14-day average ${hrs(line[line.length - 1].y)}` : null]);
  const hit = el('rect', { x: L, y: T, width: pw, height: ph, fill: 'transparent' }, svg);
  onPoint(hit, (e) => {
    const box = svg.getBoundingClientRect();
    const xs = ((e.clientX - box.left) / box.width) * W;
    let best = days[0];
    for (const d of days) if (Math.abs(X(d.date) - xs) < Math.abs(X(best.date) - xs)) best = d;
    pick.at(X(best.date), Y(best.totalSec / 3600), color(best));
    const lines = [dayFmt(best.date), `${hrs(best.totalSec / 3600)} in all (${BAND_NAMES[sleepBand(best.totalSec, goal)].toLowerCase()})`];
    if (best.hasNight && best.naps) lines.push(`night ${hrs(best.nightSec / 3600)}`);
    if (best.naps) lines.push(`${best.naps} nap${best.naps === 1 ? '' : 's'} ${hrs(best.napSec / 3600)}`);
    ro.show(e, lines);
  }, () => { ro.hide(); pick.off(); });
  legend(container, [
    { label: 'on target', zone: true, bg: 'rgba(47,196,138,0.3)' },
    { label: '14-day average', line: true, color: COLORS.text },
  ]);
}

/**
 * A sleep diary: one row per day (newest on top), 18:00 the evening before → 18:00, with each night and nap drawn
 * where it happened. Hand-entered times are drawn faint with an outline. Empty days before the first one with sleep
 * are left off. rows: diaryRows().
 * opts.bandOf(key): the day's sleep band; when given, each row takes its band's colour and naps are drawn as thinner
 * bars. Without it, nights are blue and naps aqua. opts.totalOf(key): each row's total in seconds, at the right.
 */
export function diaryChart(container, rowsIn, opts = {}) {
  const bandOf = opts.bandOf || null;
  const totalOf = opts.totalOf || null;
  container.replaceChildren();
  container.classList.add('chart');
  if (!rowsIn.some((r) => r.segs.length)) { container.textContent = 'No sleep in this range yet.'; return; }
  let last = rowsIn.length - 1;
  while (last > 0 && !rowsIn[last].segs.length) last--;
  const rows = rowsIn.slice(0, last + 1);
  const RH = 8, PITCH = 13;
  const W = 360, L = 50, R = totalOf ? 36 : 8, T = 20, B = 20;
  const ph = rows.length * PITCH;
  const H = T + ph + B;
  const svg = el('svg', { viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': 'Sleep diary: nights and naps by time of day, one row per day' }, container);
  const pw = W - L - R;
  const X = (min) => L + (min / 1440) * pw;
  const hl = el('rect', { x: 0, width: W, height: PITCH, rx: 3, fill: COLORS.text, 'fill-opacity': 0.06, visibility: 'hidden', 'pointer-events': 'none' }, svg);
  // every 6 hours, labelled top and bottom; midnight a little stronger
  for (let h = 0; h <= 24; h += 6) {
    el('line', { x1: X(h * 60), x2: X(h * 60), y1: T, y2: T + ph, stroke: h === 6 ? COLORS.axis : COLORS.grid }, svg);
    const s = String((18 + h) % 24).padStart(2, '0') + ':00';
    const anchor = { 'text-anchor': h === 0 ? 'start' : h === 24 ? 'end' : 'middle', 'font-size': 11 };
    text(svg, X(h * 60), T - 7, s, anchor);
    text(svg, X(h * 60), H - 6, s, anchor);
  }
  const ro = readout(container, ['Tap a day', 'for its nights and naps']);
  const clock = (min, w0) => hhmm(w0 + min * 60000);
  rows.forEach((r, i) => {
    const top = T + i * PITCH, y = top + (PITCH - RH) / 2;
    const d = new Date(r.date);
    if (i === 0 || d.getDay() === 1) text(svg, L - 5, y + RH - 0.5, d.toLocaleDateString(undefined, { weekday: 'short', day: 'numeric' }), { 'text-anchor': 'end', 'font-size': 11 });
    // a hairline under each Monday: the line between one week and the one before
    if (d.getDay() === 1 && i < rows.length - 1) el('line', { x1: 4, x2: W - 2, y1: top + PITCH, y2: top + PITCH, stroke: COLORS.base, 'stroke-width': 0.75 }, svg);
    const band = bandOf ? bandOf(r.key) : null;
    for (const s of r.segs) {
      const col = band ? BAND_COLORS[band] : s.nap ? COLORS.nap : COLORS.night;
      const thin = bandOf && s.nap; // naps: a thinner bar in the row's colour
      el('rect', {
        x: X(s.a), y: thin ? y + 2 : y, width: Math.max(1.5, X(s.b) - X(s.a)), height: thin ? RH - 4 : RH, rx: 2, fill: col,
        'fill-opacity': s.manual ? 0.35 : 1, stroke: s.manual ? col : null, 'stroke-width': s.manual ? 1 : null,
      }, svg);
    }
    const tot = totalOf ? totalOf(r.key) : null;
    if (Number.isFinite(tot) && tot > 0) text(svg, W - 2, y + RH - 0.5, hhmmDur(tot), { 'text-anchor': 'end', 'font-size': 10 });
    const w0 = new Date(d.getFullYear(), d.getMonth(), d.getDate() - 1, 18).getTime();
    const hit = el('rect', { x: L, y: top, width: pw, height: PITCH, fill: 'transparent' }, svg);
    onPoint(hit, (e) => {
      hl.setAttribute('y', top); show(hl, true);
      const lines = [dayFmt(r.date)];
      if (!r.segs.length) lines.push('nothing recorded');
      for (const s of r.segs) lines.push(`${s.nap ? 'nap' : 'night'} ${clock(s.a, w0)}–${clock(s.b, w0)} (${hrs((s.b - s.a) / 60)})${s.manual ? ', by hand' : ''}`);
      ro.show(e, lines);
    }, () => { ro.hide(); show(hl, false); });
  });
  const faint = { faint: true, bg: 'rgba(239,239,239,0.3)', border: COLORS.text2 };
  legend(container, bandOf ? [
    { label: 'Nap', thin: true, color: COLORS.text2 },
    { label: 'By hand', ...faint },
  ] : [
    { label: 'Night', color: COLORS.night }, { label: 'Nap', color: COLORS.nap },
    { label: 'By hand', ...faint },
  ]);
}

/**
 * A ring filling toward the goal (the goal is a full turn, marked by a tick at the top): the night in its band's
 * colour, then the naps in a lighter shade of it. Returns the SVG element.
 * o: { nightSec, napSec, goal (hours), band, center (text), sub (text), label (for screen readers), size }.
 */
export function ring(o) {
  const g = goalOf(o.goal) * 3600, R = 52.5, C = 2 * Math.PI * R, SW = 11;
  const svg = el('svg', { class: 'ring', viewBox: '0 0 120 120', width: o.size || 118, height: o.size || 118, role: 'img', 'aria-label': o.label || '' });
  el('circle', { cx: 60, cy: 60, r: R, fill: 'none', stroke: '#262626', 'stroke-width': SW }, svg);
  const col = BAND_COLORS[o.band] || COLORS.text2;
  const night = Math.min(1, Math.max(0, o.nightSec || 0) / g) * C;
  const nap = Math.min(1, Math.max(0, (o.nightSec || 0) + (o.napSec || 0)) / g) * C - night;
  const gap = nap > 2 && night > 2 ? 1.5 : 0; // a sliver of track between the night and the naps
  if (night > 0) el('circle', { cx: 60, cy: 60, r: R, fill: 'none', stroke: col, 'stroke-width': SW, 'stroke-dasharray': `${night - gap} ${C}`, transform: 'rotate(-90 60 60)' }, svg);
  if (nap > 0.5) el('circle', { cx: 60, cy: 60, r: R, fill: 'none', stroke: col, 'stroke-opacity': 0.45, 'stroke-width': SW, 'stroke-dasharray': `${nap} ${C}`, transform: `rotate(${-90 + (night / C) * 360} 60 60)` }, svg);
  el('line', { x1: 60, y1: 1, x2: 60, y2: 14, stroke: COLORS.text, 'stroke-width': 2 }, svg);
  text(svg, 60, 63, o.center || '', { 'text-anchor': 'middle', 'font-size': 20, 'font-weight': 700, fill: COLORS.text });
  if (o.sub) text(svg, 60, 78, o.sub, { 'text-anchor': 'middle', 'font-size': 10 });
  return svg;
}

/**
 * The last days as bars, one per day, in the band colour with h:mm on the bar, the goal as a dashed line named at its
 * right end, and each bar a link to its day. days: [{ key, date, totalSec (null when nothing recorded), today }],
 * oldest first.
 */
export function weekBars(container, days, goal) {
  container.replaceChildren();
  const g = goalOf(goal);
  const W = 320, H = 76, T = 4, B = 16, GR = 26, n = days.length;
  const top = Math.max(10, ...days.map((d) => (d.totalSec || 0) / 3600));
  const ph = H - T - B;
  const Y = (hrsV) => T + ph - (hrsV / top) * ph;
  const svg = el('svg', { viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': `Sleep per day, last ${n} days` }, container);
  const slot = (W - GR) / n;
  // the goal line goes in first, so the bars cover it and their numbers stay clear
  el('line', { x1: 0, x2: W - GR + 2, y1: Y(g), y2: Y(g), stroke: COLORS.text, 'stroke-width': 1, 'stroke-dasharray': '2 3' }, svg);
  text(svg, W, Y(g) + 3.5, 'goal', { 'text-anchor': 'end', 'font-size': 10 });
  days.forEach((d, i) => {
    const x = i * slot + 3, w = slot - 6, cx = x + w / 2;
    const wd = new Date(d.date).toLocaleDateString(undefined, { weekday: 'narrow' });
    text(svg, cx, H - 3, wd, { 'text-anchor': 'middle', 'font-size': 11, fill: d.today ? COLORS.text : COLORS.text2, 'font-weight': d.today ? 700 : 400 });
    if (!(d.totalSec > 0)) { text(svg, cx, T + ph - 2, '–', { 'text-anchor': 'middle', 'font-size': 11 }); return; }
    const band = sleepBand(d.totalSec, g);
    const a = el('a', { href: '#day/' + d.key, 'aria-label': `${dayFmt(d.date)}: ${hrs(d.totalSec / 3600)}, ${BAND_NAMES[band].toLowerCase()}` }, svg);
    const yTop = Y(d.totalSec / 3600);
    const hgt = T + ph - yTop;
    el('rect', { x, y: yTop, width: w, height: hgt, rx: 3, fill: BAND_COLORS[band] }, a);
    if (hgt >= 18) text(a, cx, yTop + 13, hhmmDur(d.totalSec), { 'text-anchor': 'middle', 'font-size': 10, 'font-weight': 700, fill: '#0b0b0b' });
    else text(a, cx, yTop - 3, hhmmDur(d.totalSec), { 'text-anchor': 'middle', 'font-size': 10, 'font-weight': 700, fill: COLORS.text });
  });
}

/** A tiny line chart with no axes (a sparkline) and a dot on the latest value, or null with fewer than two values. cls picks the colour. */
export function spark(values, cls) {
  const v = values.filter(Number.isFinite);
  if (v.length < 2) return null;
  const lo = Math.min(...v), hi = Math.max(...v);
  const xy = v.map((y, i) => [(2 + (i / (v.length - 1)) * 116).toFixed(1), (hi === lo ? 14 : 25 - ((y - lo) / (hi - lo)) * 22).toFixed(1)]);
  const svg = el('svg', { class: 'spark ' + cls, viewBox: '0 0 120 28', 'aria-hidden': 'true', preserveAspectRatio: 'none' });
  el('polyline', { points: xy.map((p) => p.join(',')).join(' ') }, svg);
  // a zero-length line with round ends: a dot that stays round although the sparkline is stretched to fit
  const [ex, ey] = xy[xy.length - 1];
  el('path', { class: 'end', d: `M${ex},${ey}h0` }, svg);
  return svg;
}
