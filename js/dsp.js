// dsp.js: small audio helpers. Pure functions and classes, no DOM, no network.

export const TARGET_RATE = 16000;

/**
 * Streaming resampler from any input rate to 16 kHz (or another output rate).
 * Low-pass FIR (windowed sinc, Blackman) at the input rate, then linear interpolation.
 * State carries across calls, so blocks can be any length.
 */
export class Resampler {
  constructor(inRate, outRate = TARGET_RATE, taps = 63) {
    this.inRate = inRate;
    this.outRate = outRate;
    this.ratio = inRate / outRate;
    this.passthrough = inRate === outRate;
    if (this.passthrough) return;
    if (taps % 2 === 0) taps += 1;
    const fc = (0.45 * outRate) / inRate; // cutoff, cycles per input sample
    const M = taps - 1;
    const h = new Float32Array(taps);
    let sum = 0;
    for (let n = 0; n < taps; n++) {
      const x = n - M / 2;
      const sinc = x === 0 ? 2 * fc : Math.sin(2 * Math.PI * fc * x) / (Math.PI * x);
      const w = 0.42 - 0.5 * Math.cos((2 * Math.PI * n) / M) + 0.08 * Math.cos((4 * Math.PI * n) / M);
      h[n] = sinc * w;
      sum += h[n];
    }
    for (let n = 0; n < taps; n++) h[n] /= sum; // unity gain at DC
    this.h = h;
    this.hist = new Float32Array(M);
    this.base = 0; // global index of the first filtered sample of the current block
    this.t = 0; // next output position, in filtered-sample units (global)
    this.last = 0; // last filtered sample of the previous block
  }

  process(x) {
    if (this.passthrough) return Float32Array.from(x);
    const h = this.h;
    const taps = h.length;
    const M = taps - 1;
    const n = x.length;
    const buf = new Float32Array(M + n);
    buf.set(this.hist, 0);
    buf.set(x, M);
    const y = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      let acc = 0;
      for (let k = 0; k < taps; k++) acc += h[k] * buf[i + k];
      y[i] = acc;
    }
    this.hist = buf.slice(buf.length - M);
    const out = [];
    const end = this.base + n;
    while (true) {
      const g = this.t;
      const i0 = Math.floor(g);
      if (i0 + 1 >= end) break; // need the next block
      const frac = g - i0;
      const a = i0 < this.base ? this.last : y[i0 - this.base];
      const b = y[i0 + 1 - this.base];
      out.push(a + (b - a) * frac);
      this.t += this.ratio;
    }
    this.last = y[n - 1];
    this.base = end;
    return Float32Array.from(out);
  }
}

/** Root-mean-square level in dBFS (full scale = 0 dB). Silence returns -120. */
export function dbfs(x, start = 0, end = x.length) {
  let s = 0;
  const len = end - start;
  if (len <= 0) return -120;
  for (let i = start; i < end; i++) s += x[i] * x[i];
  const rms = Math.sqrt(s / len);
  return rms > 1e-6 ? 20 * Math.log10(rms) : -120;
}

/** Peak absolute sample value. */
export function peak(x) {
  let p = 0;
  for (let i = 0; i < x.length; i++) {
    const a = Math.abs(x[i]);
    if (a > p) p = a;
  }
  return p;
}

// ---------- input boost for the sound model ----------
// YAMNet barely hears anything quieter than about -55 dBFS, and an iPhone microphone with its own processing
// switched off records a quiet bedroom near -85 dBFS, so quiet snoring reached the model as "Silence"
// (first iPhone night, 2026-12-10). The model therefore gets a copy of the audio boosted so the room's noise
// floor sits near MODEL_FLOOR_DB. Loudness bands and the noise floor are still measured on the raw audio.
export const MODEL_FLOOR_DB = -60;
export const MAX_BOOST_DB = 36;

/** How many dB to boost the model's input, given the room's noise floor (dBFS). Never negative. */
export function modelBoostDb(floorDb) {
  if (!Number.isFinite(floorDb)) return 0;
  return Math.max(0, Math.min(MAX_BOOST_DB, MODEL_FLOOR_DB - floorDb));
}

/** A copy of `x` scaled by `gainDb`, clipped to -1..1 (returns `x` itself for no gain). */
export function applyGain(x, gainDb) {
  if (!gainDb) return x;
  const g = 10 ** (gainDb / 20);
  const y = new Float32Array(x.length);
  for (let i = 0; i < x.length; i++) { const v = x[i] * g; y[i] = v > 1 ? 1 : v < -1 ? -1 : v; }
  return y;
}

/** Gain (dB) that brings the loudest sample to `targetDb`, at most `maxDb`: makes quiet clips audible. */
export function normalizeGainDb(x, targetDb = -3, maxDb = 40) {
  const p = peak(x);
  if (!(p > 0)) return 0;
  return Math.max(0, Math.min(maxDb, targetDb - 20 * Math.log10(p)));
}

/** Encode mono float samples (-1..1) as a 16-bit PCM WAV file. Returns an ArrayBuffer. */
export function encodeWav(samples, rate = TARGET_RATE) {
  const n = samples.length;
  const buf = new ArrayBuffer(44 + n * 2);
  const v = new DataView(buf);
  const str = (o, s) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
  str(0, 'RIFF'); v.setUint32(4, 36 + n * 2, true); str(8, 'WAVE');
  str(12, 'fmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, rate, true); v.setUint32(28, rate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
  str(36, 'data'); v.setUint32(40, n * 2, true);
  let o = 44;
  for (let i = 0; i < n; i++, o += 2) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    v.setInt16(o, s < 0 ? s * 0x8000 : s * 0x7fff, true);
  }
  return buf;
}

/**
 * The outline of a 16-bit mono WAV (as encodeWav writes): the peak level in each of `bars` equal slices, scaled so the
 * loudest slice is 1. Returns { peaks: Float32Array, sec } or null when the file isn't a WAV it can read.
 */
export function wavPeaks(buf, bars = 100) {
  if (!buf || buf.byteLength < 44) return null;
  const v = new DataView(buf);
  const tag = (o) => String.fromCharCode(v.getUint8(o), v.getUint8(o + 1), v.getUint8(o + 2), v.getUint8(o + 3));
  if (tag(0) !== 'RIFF' || tag(8) !== 'WAVE') return null;
  let rate = 0, bits = 0, chans = 0, data = -1, len = 0;
  for (let o = 12; o + 8 <= buf.byteLength;) {
    const id = tag(o), size = v.getUint32(o + 4, true);
    if (id === 'fmt ') { chans = v.getUint16(o + 10, true); rate = v.getUint32(o + 12, true); bits = v.getUint16(o + 22, true); }
    if (id === 'data') { data = o + 8; len = Math.min(size, buf.byteLength - data); break; }
    o += 8 + size + (size % 2);
  }
  if (data < 0 || bits !== 16 || chans !== 1 || !rate) return null;
  const n = Math.floor(len / 2);
  const peaks = new Float32Array(bars);
  for (let i = 0; i < n; i++) {
    const b = Math.min(bars - 1, Math.floor((i / n) * bars));
    const a = Math.abs(v.getInt16(data + i * 2, true)) / 32768;
    if (a > peaks[b]) peaks[b] = a;
  }
  let top = 0;
  for (const p of peaks) if (p > top) top = p;
  if (top > 0) for (let i = 0; i < bars; i++) peaks[i] /= top;
  return { peaks, sec: n / rate };
}

/**
 * Ring buffer of samples addressed by absolute sample index (count since start).
 * Keeps the most recent `capacity` samples.
 */
export class SampleRing {
  constructor(capacity) {
    this.cap = capacity;
    this.buf = new Float32Array(capacity);
    this.total = 0; // samples written so far
  }
  write(x) {
    for (let i = 0; i < x.length; i++) this.buf[(this.total + i) % this.cap] = x[i];
    this.total += x.length;
  }
  /** Oldest absolute index still held. */
  get start() { return Math.max(0, this.total - this.cap); }
  /** Copy samples [from, to) by absolute index; returns null if not fully held. */
  read(from, to) {
    if (from < this.start || to > this.total || to < from) return null;
    const out = new Float32Array(to - from);
    for (let i = from; i < to; i++) out[i - from] = this.buf[i % this.cap];
    return out;
  }
}

/** Running percentile over the last `size` values (used for the room's noise floor). */
export class RollingPercentile {
  constructor(size = 625, pct = 0.1) {
    this.size = size; this.pct = pct;
    this.vals = new Float32Array(size); this.n = 0; this.i = 0;
    this.cached = null; this.since = 0;
  }
  push(v) {
    this.vals[this.i] = v; this.i = (this.i + 1) % this.size;
    if (this.n < this.size) this.n++;
    this.since++;
    if (this.since >= 25) this.cached = null;
  }
  value() {
    if (this.n === 0) return null;
    if (this.cached !== null) return this.cached;
    const a = this.vals.slice(0, this.n).sort(); // a typed array sorts by value, and several times faster than an Array
    this.cached = a[Math.min(a.length - 1, Math.floor(this.pct * a.length))];
    this.since = 0;
    return this.cached;
  }
}
