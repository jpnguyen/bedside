// charts.js: small SVG charts (no library). Colors follow the dataviz reference palette, dark steps,
// on the dark chart surface #191919: categorical slot 1 blue #338ced, slot 2 orange #e76624;
// ordinal blue ramp for snore intensity (mild 550, loud 400, epic 200). Text uses text tokens only.

import { TL } from './night.js';

const NS = 'http://www.w3.org/2000/svg';
const FONT = 13; // in chart units; a chart is 360 units wide, so this is about 12 px on a phone
export const COLORS = {
  mild: '#1b64be', loud: '#338ced', epic: '#9dc8f7',
  bedside: '#338ced', imported: '#e76624',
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
    k.className = 'key' + (it.line ? ' key-line' : '') + (it.hatch ? ' key-hatch' : '');
    k.style.background = it.hatch ? '' : it.color;
    if (it.line) k.style.borderColor = it.color;
    s.append(k, document.createTextNode(it.label));
    lg.appendChild(s);
  }
  container.appendChild(lg);
}

const hhmm = (ms) => { const d = new Date(ms); return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0'); };

/** Per-minute stacked bars (mild / loud / epic seconds), gaps hatched. */
export function nightTimeline(container, night) {
  container.replaceChildren();
  container.classList.add('chart');
  const rows = night.timeline || [];
  if (!rows.length) { container.textContent = 'No timeline for this night.'; return; }
  const W = 360, H = 160, L = 34, R = 8, T = 12, B = 26;
  const svg = el('svg', { viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': 'Snoring by minute across the night' }, container);
  const defs = el('defs', {}, svg);
  const pat = el('pattern', { id: 'hatch', width: 4, height: 4, patternUnits: 'userSpaceOnUse', patternTransform: 'rotate(45)' }, defs);
  el('rect', { width: 4, height: 4, fill: COLORS.gap }, pat);
  el('line', { x1: 0, y1: 0, x2: 0, y2: 4, stroke: '#555', 'stroke-width': 1.5 }, pat);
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
    const d = line.map((p, i) => `${i ? 'L' : 'M'}${X(p.x).toFixed(1)},${Y(p.y).toFixed(1)}`).join('');
    el('path', { d, fill: 'none', stroke: COLORS[src] || COLORS.bedside, 'stroke-width': 2, 'stroke-linejoin': 'round' }, svg);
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
  items.push({ label: 'line = 14-day average', line: true, color: COLORS.text2 });
  legend(container, items);
}

/** Average snore % by weekday (evening the night started). */
export function weekdayChart(container, rows) {
  container.replaceChildren();
  container.classList.add('chart');
  const have = rows.filter((r) => r.avg !== null);
  if (!have.length) { container.textContent = 'No data yet.'; return; }
  const W = 360, H = 150, L = 40, R = 8, T = 18, B = 26;
  const svg = el('svg', { viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': 'Average snoring percent by weekday' }, container);
  const ymax = Math.max(5, Math.ceil(Math.max(...have.map((r) => r.avg)) / 5) * 5);
  const pw = W - L - R, ph = H - T - B;
  const bw = pw / 7;
  const Y = (v) => T + ph - (v / ymax) * ph;
  for (const v of [0, ymax]) {
    el('line', { x1: L, x2: W - R, y1: Y(v), y2: Y(v), stroke: COLORS.grid }, svg);
    text(svg, L - 5, Y(v) + 4, v + '%', { 'text-anchor': 'end' });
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
      el('path', { d: `M${x},${T + ph}V${yTop + rad}Q${x},${yTop} ${x + rad},${yTop}H${x + w - rad}Q${x + w},${yTop} ${x + w},${yTop + rad}V${T + ph}Z`, fill: COLORS.bedside }, svg);
      if (r.avg === top) text(svg, x + w / 2, yTop - 4, r.avg.toFixed(1) + '%', { 'text-anchor': 'middle', fill: COLORS.text });
    }
    text(svg, x + w / 2, H - 8, r.day, { 'text-anchor': 'middle' });
    const hit = el('rect', { x: L + i * bw, y: T, width: bw, height: ph, fill: 'transparent' }, svg);
    onPoint(hit, (e) => tip.show(e, [r.day + ' nights', r.avg === null ? 'no nights' : `${r.avg.toFixed(1)}% average`, `${r.n} nights`]), () => tip.hide());
  });
}
