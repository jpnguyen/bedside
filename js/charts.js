// charts.js: small SVG charts (no library). Colors follow the dataviz reference palette, dark steps,
// on the dark chart surface #191919: categorical slot 1 blue #338ced, slot 2 orange #e76624, slot 3 aqua #00a888
// (naps); ordinal blue ramp for snore intensity (mild 550, loud 400, epic 200). Sleep-length band colours come
// from bands.js. Text uses text tokens only.

import { TL } from './night.js';
import { rolling } from './stats.js';
import { sleepBand, bandLegend, goalOf, hoursText, BAND_COLORS, BAND_NAMES } from './bands.js';

const NS = 'http://www.w3.org/2000/svg';
const FONT = 13; // in chart units; a chart is 360 units wide, so this is about 12 px on a phone
export const COLORS = {
  mild: '#1b64be', loud: '#338ced', epic: '#9dc8f7', sound: '#6e6e6e', wave: '#5a5a5a',
  bedside: '#338ced', imported: '#e76624', night: '#338ced', nap: '#00a888',
  grid: '#2c2c2c', axis: '#5a5a5a', text: '#efefef', text2: '#9c9c9c', gap: '#383838', avg: '#efefef',
};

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

/** One shared tooltip element per chart container. */
function tooltip(container) {
  const tip = document.createElement('div');
  tip.className = 'tip';
  tip.hidden = true;
  container.appendChild(tip);
  return {
    show(evt, lines) {
      tip.replaceChildren(...lines.map((l, i) => { const d = document.createElement('div'); if (i === 0) d.className = 'tip-h'; d.textContent = l; return d; }));
      tip.hidden = false;
      const r = container.getBoundingClientRect();
      const x = Math.min(Math.max(8, evt.clientX - r.left + 12), r.width - 170);
      tip.style.left = x + 'px';
      tip.style.top = Math.max(0, evt.clientY - r.top - 50) + 'px';
    },
    hide() { tip.hidden = true; },
  };
}

/**
 * Show details where the pointer is. A mouse hovers; a finger taps (or drags), and the details stay up
 * after it lifts, until the next tap, because a touch has no hover.
 */
function onPoint(target, show, hide) {
  target.addEventListener('pointermove', show);
  target.addEventListener('pointerdown', show);
  target.addEventListener('pointerleave', (e) => { if (e.pointerType === 'mouse') hide(); });
}

function legend(container, items) {
  const lg = document.createElement('div');
  lg.className = 'legend';
  for (const it of items) {
    const s = document.createElement('span');
    const k = document.createElement('i');
    k.className = 'key' + (it.line ? ' key-line' : '') + (it.hatch ? ' key-hatch' : '') + (it.thin ? ' key-thin' : '') + (it.dashed ? ' key-dashed' : '');
    k.style.background = it.hatch ? '' : it.color;
    if (it.line) k.style.borderColor = it.color;
    s.append(k, document.createTextNode(it.label));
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

const hrs = (h) => { const m = Math.round(h * 60); return `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, '0')}m`; };
const dayFmt = (ms) => new Date(ms).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' });

const hhmm = (ms) => { const d = new Date(ms); return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0'); };

/** Per-minute stacked bars (mild / loud / epic seconds), gaps hatched. */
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
  for (const v of [0, 30, 60]) {
    el('line', { x1: L, x2: W - R, y1: y(v), y2: y(v), stroke: COLORS.grid, 'stroke-width': 1 }, svg);
    text(svg, L - 5, y(v) + 4, v + 's', { 'text-anchor': 'end' });
  }
  const tip = tooltip(container);
  const gapW = Math.max(0, bw - (bw > 3 ? 1 : 0));
  rows.forEach((r, i) => {
    const x = L + i * bw;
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
  // time labels: the start, then every hour or two; one that would run off the right edge is skipped
  const start = night.start;
  const step = n > 360 ? 120 : 60;
  for (let m = 0; m <= n; m += step) {
    const x = L + m * bw;
    if (m === 0 || x <= W - R - 18) text(svg, x, H - 8, hhmm(start + m * 60000), { 'text-anchor': m === 0 ? 'start' : 'middle' });
  }
  // hover layer
  const hit = el('rect', { x: L, y: T, width: pw, height: ph, fill: 'transparent' }, svg);
  onPoint(hit, (e) => {
    const box = svg.getBoundingClientRect();
    const i = Math.floor(((e.clientX - box.left) / box.width * W - L) / bw);
    const r = rows[i];
    if (!r) return tip.hide();
    const lines = [hhmm(start + i * 60000), `Snoring ${Math.round(r[TL.snore])} s of ${Math.round(r[TL.mon])} s`];
    if (r[TL.snore] > 0) lines.push(`mild ${Math.round(r[TL.mild])} · loud ${Math.round(r[TL.loud])} · epic ${Math.round(r[TL.epic])} s`);
    if (r[TL.cough]) lines.push(`${r[TL.cough]} cough`);
    if (r[TL.gap] > 0) lines.push(`not recording ${Math.round(r[TL.gap])} s`);
    tip.show(e, lines);
  }, () => tip.hide());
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

/**
 * A recorded night's sound (trace: soundTrace() in night.js): one column per slice of the night, as tall as its
 * loudest moment above the room's background level; grey where nothing counted as snoring, the snoring colour where
 * it did; hatched where the phone wasn't recording. opts.clips: saved clips [{ t }], marked along the top (clips
 * close together share one marker, with a count); opts.onClip(i) plays clip i.
 */
export function soundChart(container, trace, opts = {}) {
  container.replaceChildren();
  container.classList.add('chart');
  const W = 360, H = 180, L = 30, R = 8, T = 26, B = 26, TOP = 40;
  const svg = el('svg', { viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': 'Sound through the night, with snoring in colour' }, container);
  hatchDef(svg);
  const pw = W - L - R, ph = H - T - B;
  const n = trace.cols.length, bw = pw / n, span = trace.end - trace.start;
  const X = (t) => L + ((t - trace.start) / span) * pw;
  const Y = (db) => T + ph - (Math.min(Math.max(db, 0), TOP) / TOP) * ph;
  for (const v of [0, 20, 40]) {
    el('line', { x1: L, x2: W - R, y1: Y(v), y2: Y(v), stroke: COLORS.grid, 'stroke-width': 1 }, svg);
    text(svg, L - 5, Y(v) + 4, v ? `${v}` : '0', { 'text-anchor': 'end' });
  }
  text(svg, L - 5, T - 8, 'dB', { 'text-anchor': 'end' });
  const fill = [COLORS.sound, COLORS.mild, COLORS.loud, COLORS.epic];
  const w = Math.max(0.6, bw - (bw > 2.5 ? 0.8 : 0));
  trace.cols.forEach((c, i) => {
    const x = L + i * bw;
    if (!c.n) { el('rect', { x, y: T, width: Math.max(bw, 0.6), height: ph, fill: 'url(#hatch)' }, svg); return; }
    const y = Y(c.level);
    el('rect', { x, y: Math.min(y, T + ph - 1), width: w, height: Math.max(1, T + ph - y), fill: fill[c.cls] }, svg);
  });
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
  const tip = tooltip(container);
  const hit = el('rect', { x: L, y: T, width: pw, height: ph, fill: 'transparent' }, svg);
  const kinds = ['no snoring counted', 'snoring: mild', 'snoring: loud', 'snoring: epic'];
  onPoint(hit, (e) => {
    const box = svg.getBoundingClientRect();
    const i = Math.floor(((e.clientX - box.left) / box.width * W - L) / bw);
    const c = trace.cols[i];
    if (!c) return tip.hide();
    const t0 = trace.start + (i / n) * span, t1 = trace.start + ((i + 1) / n) * span;
    tip.show(e, c.n ? [`${hhmm(t0)}–${hhmm(t1)}`, `loudest ${Math.round(c.level)} dB above the room`, kinds[c.cls]] : [`${hhmm(t0)}–${hhmm(t1)}`, 'not recording']);
  }, () => tip.hide());
  // clip markers: a run of clips each under 14 units from the next shares one (at its middle), which plays the first;
  // then any two markers still under 18 units apart merge, so neither the markers nor their counts overlap
  const clips = (opts.clips || []).map((c, i) => ({ i, x: X(c.t), t: c.t })).filter((c) => c.x >= L && c.x <= W - R).sort((a, b) => a.x - b.x);
  const mid = (g) => (g[0].x + g[g.length - 1].x) / 2;
  const groups = [];
  for (const c of clips) {
    const g = groups[groups.length - 1];
    if (g && (c.x - g[g.length - 1].x < 14 || c.x - mid(g) < 18)) g.push(c); else groups.push([c]);
  }
  for (const g of groups) {
    const x = mid(g);
    const a = el('g', { class: 'clip-mark', role: 'button', tabindex: 0, 'aria-label': g.length > 1 ? `Play the clips from ${hhmm(g[0].t)} (${g.length})` : `Play the clip from ${hhmm(g[0].t)}` }, svg);
    el('rect', { x: x - 12, y: 0, width: 24, height: T + 2, fill: 'transparent' }, a);
    el('path', { d: `M${x - 5},${T - 11}h10l-5,7z`, fill: COLORS.text }, a);
    if (g.length > 1) text(a, x, T - 14, String(g.length), { 'text-anchor': 'middle', fill: COLORS.text, 'font-size': 10 });
    const play = () => opts.onClip && opts.onClip(g[0].i);
    a.addEventListener('click', play);
    a.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); play(); } });
  }
  legend(container, [
    { label: 'Other sound', color: COLORS.sound }, { label: 'Mild', color: COLORS.mild }, { label: 'Loud', color: COLORS.loud },
    { label: 'Epic', color: COLORS.epic }, { label: 'Not recording', hatch: true },
    ...(groups.length ? [{ label: '▾ saved clip: tap to play', color: 'transparent' }] : []),
  ]);
}

let waveSeq = 0;
/**
 * A clip's sound wave: peaks (0–1, from wavPeaks in dsp.js) as bars mirrored around the middle; the played part in
 * the accent colour. Tap or drag to seek: opts.onSeek(fraction). Returns { progress(fraction) }.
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
  bars(el('g', { 'clip-path': `url(#${id})` }, svg), COLORS.bedside);
  const seek = (e) => {
    const box = svg.getBoundingClientRect();
    if (opts.onSeek && box.width) opts.onSeek(Math.min(1, Math.max(0, (e.clientX - box.left) / box.width)));
  };
  svg.addEventListener('pointerdown', seek);
  return { progress(f) { cut.setAttribute('width', String(Math.max(0, Math.min(1, f || 0)) * W)); } };
}

/** Snore % per night (faint dots) with a 14-day rolling average per source. */
export function trendChart(container, nights, avgBySource) {
  container.replaceChildren();
  container.classList.add('chart');
  const pts = nights.filter((n) => Number.isFinite(n.snorePct));
  if (pts.length < 2) { container.textContent = 'Trends appear after two or more nights.'; return; }
  const W = 360, H = 180, L = 40, R = 8, T = 12, B = 26;
  const svg = el('svg', { viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': 'Snoring percent per night over time' }, container);
  let x0 = Infinity, x1 = -Infinity, ymaxRaw = 5; // a loop, not Math.min(...list): huge lists overflow the call stack
  for (const n of pts) { x0 = Math.min(x0, n.start); x1 = Math.max(x1, n.start); ymaxRaw = Math.max(ymaxRaw, n.snorePct); }
  const ymax = Math.ceil(ymaxRaw / 5) * 5;
  const pw = W - L - R, ph = H - T - B;
  const X = (ms) => L + (x1 === x0 ? pw / 2 : ((ms - x0) / (x1 - x0)) * pw);
  const Y = (v) => T + ph - (v / ymax) * ph;
  const ticks = ymax <= 10 ? [0, 5, 10] : [0, Math.round(ymax / 2), ymax];
  for (const v of ticks) {
    el('line', { x1: L, x2: W - R, y1: Y(v), y2: Y(v), stroke: COLORS.grid }, svg);
    text(svg, L - 5, Y(v) + 4, v + '%', { 'text-anchor': 'end' });
  }
  for (const n of pts) el('circle', { cx: X(n.start), cy: Y(n.snorePct), r: 2.5, fill: COLORS[n.source] || COLORS.bedside, 'fill-opacity': 0.45 }, svg);
  for (const [src, line] of Object.entries(avgBySource)) {
    if (line.length < 2) continue;
    el('path', { d: gapPath(line, X, Y), fill: 'none', stroke: COLORS[src] || COLORS.bedside, 'stroke-width': 2, 'stroke-linejoin': 'round' }, svg);
  }
  const fmt = (ms) => new Date(ms).toLocaleDateString(undefined, { month: 'short', year: 'numeric' });
  text(svg, L, H - 8, fmt(x0));
  text(svg, W - R, H - 8, fmt(x1), { 'text-anchor': 'end' });
  const tip = tooltip(container);
  const sorted = [...pts].sort((a, b) => a.start - b.start);
  const hit = el('rect', { x: L, y: T, width: pw, height: ph, fill: 'transparent' }, svg);
  const cross = el('line', { y1: T, y2: T + ph, stroke: COLORS.axis, 'stroke-width': 1, visibility: 'hidden' }, svg);
  onPoint(hit, (e) => {
    const box = svg.getBoundingClientRect();
    const xs = ((e.clientX - box.left) / box.width) * W;
    let best = sorted[0];
    for (const n of sorted) if (Math.abs(X(n.start) - xs) < Math.abs(X(best.start) - xs)) best = n;
    cross.setAttribute('x1', X(best.start)); cross.setAttribute('x2', X(best.start)); cross.setAttribute('visibility', 'visible');
    const d = new Date(best.start).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' });
    tip.show(e, [d, `Snoring ${best.snorePct}% of the night`, best.source === 'imported' ? 'imported' : 'bedside']);
  }, () => { tip.hide(); cross.setAttribute('visibility', 'hidden'); });
  const items = [];
  const sources = new Set(pts.map((n) => n.source));
  if (sources.has('imported')) items.push({ label: 'Imported', color: COLORS.imported });
  if (sources.has('bedside')) items.push({ label: 'bedside', color: COLORS.bedside });
  items.push({ label: 'line = 14-day average (breaks after a week with no nights)', line: true, color: COLORS.text2 });
  legend(container, items);
}

const PCT = { fmt: (v) => v.toFixed(1) + '%', axis: (v) => v + '%', step: 5, min: 5, aria: 'Average snoring percent by weekday', noun: 'nights', tipHead: (d) => d + ' nights' };

/**
 * Average per weekday as bars. Default: snore % (evening the night started).
 * opts: { fmt(v) for labels, axis(v) for the axis, step (axis rounding), min (smallest top), aria, noun, tipHead(day),
 *         colorOf(avg) for each bar's colour, legend (items) }.
 */
export function weekdayChart(container, rows, opts = {}) {
  const o = { ...PCT, ...opts };
  container.replaceChildren();
  container.classList.add('chart');
  const have = rows.filter((r) => r.avg !== null);
  if (!have.length) { container.textContent = 'No data yet.'; return; }
  const W = 360, H = 150, L = 40, R = 8, T = 18, B = 26;
  const svg = el('svg', { viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': o.aria }, container);
  const ymax = Math.max(o.min, Math.ceil(Math.max(...have.map((r) => r.avg)) / o.step) * o.step);
  const pw = W - L - R, ph = H - T - B;
  const bw = pw / 7;
  const Y = (v) => T + ph - (v / ymax) * ph;
  for (const v of [0, ymax]) {
    el('line', { x1: L, x2: W - R, y1: Y(v), y2: Y(v), stroke: COLORS.grid }, svg);
    text(svg, L - 5, Y(v) + 4, o.axis(v), { 'text-anchor': 'end' });
  }
  const tip = tooltip(container);
  const top = Math.max(...have.map((r) => r.avg));
  rows.forEach((r, i) => {
    const x = L + i * bw + 6;
    const w = bw - 12;
    if (r.avg !== null) {
      const h = Math.max(1, (r.avg / ymax) * ph);
      const yTop = T + ph - h;
      const rad = Math.min(4, w / 2, h);
      // rounded data end at the top, square at the baseline
      el('path', { d: `M${x},${T + ph}V${yTop + rad}Q${x},${yTop} ${x + rad},${yTop}H${x + w - rad}Q${x + w},${yTop} ${x + w},${yTop + rad}V${T + ph}Z`, fill: o.colorOf ? o.colorOf(r.avg) : COLORS.bedside }, svg);
      if (r.avg === top) text(svg, x + w / 2, yTop - 4, o.fmt(r.avg), { 'text-anchor': 'middle', fill: COLORS.text });
    }
    text(svg, x + w / 2, H - 8, r.day, { 'text-anchor': 'middle' });
    const hit = el('rect', { x: L + i * bw, y: T, width: bw, height: ph, fill: 'transparent' }, svg);
    onPoint(hit, (e) => tip.show(e, [o.tipHead(r.day), r.avg === null ? `no ${o.noun}` : `${o.fmt(r.avg)} average`, `${r.n} ${o.noun}`]), () => tip.hide());
  });
  if (o.legend) legend(container, o.legend);
}

/** Weekday chart options for hours of sleep a day. */
export const HOURS = { fmt: hrs, axis: (v) => v + 'h', step: 2, min: 8, aria: 'Average sleep a day by weekday', noun: 'days', tipHead: (d) => d };

/**
 * Sleep per day (night + naps): a dot per day in its band's colour, the goal as a dashed line, and the 14-day average
 * as a line that breaks after a week with no data. days: sleepDays() entries; opts: { goal } in hours.
 */
export function sleepTrendChart(container, days, opts = {}) {
  const goal = goalOf(opts.goal);
  container.replaceChildren();
  container.classList.add('chart');
  if (days.length < 2) { container.textContent = 'This chart appears after two or more days.'; return; }
  const W = 360, H = 180, L = 34, R = 8, T = 12, B = 26;
  const svg = el('svg', { viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': 'Hours of sleep per day over time' }, container);
  let x0 = Infinity, x1 = -Infinity, top = 0;
  for (const d of days) { x0 = Math.min(x0, d.date); x1 = Math.max(x1, d.date); top = Math.max(top, d.totalSec / 3600); }
  const ymax = Math.max(10, Math.ceil(top / 2) * 2);
  const pw = W - L - R, ph = H - T - B;
  const X = (ms) => L + (x1 === x0 ? pw / 2 : ((ms - x0) / (x1 - x0)) * pw);
  const Y = (v) => T + ph - (v / ymax) * ph;
  for (let v = 0; v <= ymax; v += ymax > 12 ? 4 : 2) {
    el('line', { x1: L, x2: W - R, y1: Y(v), y2: Y(v), stroke: COLORS.grid }, svg);
    text(svg, L - 5, Y(v) + 4, v + 'h', { 'text-anchor': 'end' });
  }
  el('line', { x1: L, x2: W - R, y1: Y(goal), y2: Y(goal), stroke: COLORS.text2, 'stroke-width': 1, 'stroke-dasharray': '4 3' }, svg);
  for (const d of days) el('circle', { cx: X(d.date), cy: Y(d.totalSec / 3600), r: 2.5, fill: BAND_COLORS[sleepBand(d.totalSec, goal)], 'fill-opacity': 0.75 }, svg);
  const line = rolling(days.map((d) => ({ x: d.date, y: d.totalSec / 3600 })), 14);
  if (line.length >= 2) el('path', { d: gapPath(line, X, Y), fill: 'none', stroke: COLORS.night, 'stroke-width': 2, 'stroke-linejoin': 'round' }, svg);
  const fmt = (ms) => new Date(ms).toLocaleDateString(undefined, { month: 'short', year: 'numeric' });
  text(svg, L, H - 8, fmt(x0));
  text(svg, W - R, H - 8, fmt(x1), { 'text-anchor': 'end' });
  const tip = tooltip(container);
  const hit = el('rect', { x: L, y: T, width: pw, height: ph, fill: 'transparent' }, svg);
  const cross = el('line', { y1: T, y2: T + ph, stroke: COLORS.axis, 'stroke-width': 1, visibility: 'hidden' }, svg);
  onPoint(hit, (e) => {
    const box = svg.getBoundingClientRect();
    const xs = ((e.clientX - box.left) / box.width) * W;
    let best = days[0];
    for (const d of days) if (Math.abs(X(d.date) - xs) < Math.abs(X(best.date) - xs)) best = d;
    cross.setAttribute('x1', X(best.date)); cross.setAttribute('x2', X(best.date)); cross.setAttribute('visibility', 'visible');
    const lines = [dayFmt(best.date), `${hrs(best.totalSec / 3600)} in all (${BAND_NAMES[sleepBand(best.totalSec, goal)].toLowerCase()})`];
    if (best.hasNight) lines.push(`night ${hrs(best.nightSec / 3600)}`);
    if (best.naps) lines.push(`${best.naps} nap${best.naps === 1 ? '' : 's'} ${hrs(best.napSec / 3600)}`);
    tip.show(e, lines);
  }, () => { tip.hide(); cross.setAttribute('visibility', 'hidden'); });
  legend(container, [
    ...bandLegend(goal).map((b) => ({ label: b.name, color: BAND_COLORS[b.band] })),
    { label: 'dot = one day (night + naps)', color: COLORS.text2 },
    { label: 'line = 14-day average (breaks after a week with no data)', line: true, color: COLORS.night },
    { label: `dashed = your ${hoursText(goal)} goal`, line: true, dashed: true, color: COLORS.text2 },
  ]);
}

/**
 * A sleep diary: one row per day (newest on top), 18:00 the evening before → 18:00, with each night and nap drawn
 * where it happened. Hand-entered times are drawn faint with an outline. rows: diaryRows().
 * opts.bandOf(key): the day's sleep band; when given, each row takes its band's colour and naps are drawn as thinner
 * bars. Without it, nights are blue and naps aqua.
 */
export function diaryChart(container, rows, opts = {}) {
  const bandOf = opts.bandOf || null;
  const totalOf = opts.totalOf || null; // (key) => seconds: each row's total, written at the right
  container.replaceChildren();
  container.classList.add('chart');
  if (!rows.some((r) => r.segs.length)) { container.textContent = 'No sleep in this range yet.'; return; }
  const RH = 9, GAP = 2;
  const W = 360, L = 50, R = totalOf ? 36 : 8, T = 6, B = 24;
  const ph = rows.length * (RH + GAP);
  const H = T + ph + B;
  const svg = el('svg', { viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': 'Sleep diary: nights and naps by time of day, one row per day' }, container);
  const pw = W - L - R;
  const X = (min) => L + (min / 1440) * pw;
  // every 6 hours: 18, 00, 06, 12, 18; midnight a little stronger
  for (let h = 0; h <= 24; h += 6) {
    el('line', { x1: X(h * 60), x2: X(h * 60), y1: T, y2: T + ph, stroke: h === 6 ? COLORS.axis : COLORS.grid }, svg);
    text(svg, X(h * 60), H - 8, String((18 + h) % 24).padStart(2, '0'), { 'text-anchor': h === 0 ? 'start' : h === 24 ? 'end' : 'middle' });
  }
  const tip = tooltip(container);
  const clock = (min, w0) => hhmm(w0 + min * 60000);
  rows.forEach((r, i) => {
    const y = T + i * (RH + GAP);
    const d = new Date(r.date);
    if (i === 0 || d.getDay() === 1) text(svg, L - 5, y + RH - 1, d.toLocaleDateString(undefined, { weekday: 'short', day: 'numeric' }), { 'text-anchor': 'end', 'font-size': 11 });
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
    if (Number.isFinite(tot) && tot > 0) text(svg, W - 2, y + RH - 1, hhmmDur(tot), { 'text-anchor': 'end', 'font-size': 10, fill: COLORS.text });
    const w0 = new Date(d.getFullYear(), d.getMonth(), d.getDate() - 1, 18).getTime();
    const hit = el('rect', { x: L, y: y - GAP / 2, width: pw, height: RH + GAP, fill: 'transparent' }, svg);
    onPoint(hit, (e) => {
      const lines = [dayFmt(r.date)];
      if (!r.segs.length) lines.push('nothing recorded');
      for (const s of r.segs) lines.push(`${s.nap ? 'Nap' : 'Night'} ${clock(s.a, w0)}–${clock(s.b, w0)} (${hrs((s.b - s.a) / 60)})${s.manual ? ', by hand' : ''}`);
      tip.show(e, lines);
    }, () => tip.hide());
  });
  legend(container, bandOf ? [
    ...bandLegend(opts.goal).map((b) => ({ label: b.name, color: BAND_COLORS[b.band] })),
    { label: 'thin bar = nap', color: COLORS.text2, thin: true },
    { label: 'faint = entered by hand', color: 'rgba(239,239,239,0.35)' },
  ] : [
    { label: 'Night', color: COLORS.night }, { label: 'Nap', color: COLORS.nap },
    { label: 'faint = entered by hand', color: 'rgba(51,140,237,0.35)' },
  ]);
}

/** Seconds as h:mm, e.g. 7:08. */
const hhmmDur = (sec) => { const m = Math.round(sec / 60); return `${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')}`; };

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
 * The last days as bars, one per day, in the band colour with h:mm on the bar, the goal as a dashed line and each
 * bar a link to its day. days: [{ key, date, totalSec (null when nothing recorded), today }], oldest first.
 */
export function weekBars(container, days, goal) {
  container.replaceChildren();
  const g = goalOf(goal);
  const W = 320, H = 76, T = 4, B = 16, n = days.length;
  const top = Math.max(10, ...days.map((d) => (d.totalSec || 0) / 3600));
  const ph = H - T - B;
  const Y = (hrsV) => T + ph - (hrsV / top) * ph;
  const svg = el('svg', { viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': `Sleep per day, last ${n} days` }, container);
  const slot = W / n;
  // the goal line goes in first, so the bars cover it and their numbers stay clear
  el('line', { x1: 0, x2: W, y1: Y(g), y2: Y(g), stroke: COLORS.text, 'stroke-width': 1, 'stroke-dasharray': '2 3' }, svg);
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

/** A tiny line chart with no axes (a sparkline), or null with fewer than two values. cls picks the colour. */
export function spark(values, cls) {
  const v = values.filter(Number.isFinite);
  if (v.length < 2) return null;
  const lo = Math.min(...v), hi = Math.max(...v);
  const pts = v.map((y, i) => `${(2 + (i / (v.length - 1)) * 116).toFixed(1)},${(hi === lo ? 14 : 25 - ((y - lo) / (hi - lo)) * 22).toFixed(1)}`).join(' ');
  const svg = el('svg', { class: 'spark ' + cls, viewBox: '0 0 120 28', 'aria-hidden': 'true', preserveAspectRatio: 'none' });
  el('polyline', { points: pts }, svg);
  return svg;
}
