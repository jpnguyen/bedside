// recorder.js: the night's audio pipeline.
// microphone -> AudioWorklet (4096-sample chunks) -> resample to 16 kHz -> YAMNet every ~1.9 s
// -> NightAggregator (per-minute timeline) + ClipKeeper (loudest snore moments as short WAV clips).
// Keeps the screen awake, notices gaps (page hidden, mic muted, audio stalled) and saves a checkpoint every minute.

import { Resampler, SampleRing, dbfs, peak, encodeWav, modelBoostDb, applyGain, normalizeGainDb } from './dsp.js';
import { HOP, PATCH, RATE, windowFor } from './detector.js';
import { NightAggregator, ClipKeeper } from './night.js';
import { db } from './db.js';

const FRAMES_PER_CALL = 4;
const CALL = HOP * FRAMES_PER_CALL; // 30720 new samples per model call (1.92 s)
const WINDOW = windowFor(FRAMES_PER_CALL); // 38640 samples
const CLIP_PRE = 6 * RATE;
const CLIP_POST = 4 * RATE;
const STALL_MS = 4000; // no audio for this long = a gap
const ZERO_MS = 2000; // exact digital silence for this long = mic muted
const HEAL_MS = 5000; // how often to retry the wake lock, the audio context or the microphone when one is lost
const REBUILD_MS = 60000; // at most one sound-model rebuild a minute
const MIC = { audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: 1 } };

export function nightIdFor(ms) {
  const d = new Date(ms);
  const p = (n) => String(n).padStart(2, '0');
  return `n-${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}`;
}

export class Recorder extends EventTarget {
  constructor({ detector, settings = {}, testBuffer = null, kind = 'night' }) {
    super();
    this.kind = kind === 'nap' ? 'nap' : 'night';
    this.detector = detector;
    this.settings = settings;
    this.testBuffer = testBuffer; // an AudioBuffer to play instead of the mic (automated tests)
    this.state = 'idle';
    this.live = { level: -120, floor: null, boostDb: 0, top: '', analysedFrames: 0, skippedFrames: 0, gaps: 0, wakeLock: false };
  }

  emit(type, detail) { this.dispatchEvent(new CustomEvent(type, { detail })); }

  /** Must be called from a tap: it asks for the microphone and the Wake Lock. */
  async start() {
    if (this.state !== 'idle') return;
    this.state = 'starting';
    // Create the audio context and ask for the Wake Lock inside the tap, before any await.
    const Ctx = globalThis.AudioContext || globalThis.webkitAudioContext;
    this.ctx = new Ctx({ latencyHint: 'playback' });
    const wl = this.requestWakeLock();
    try {
      if (!this.testBuffer) {
        this.stream = await navigator.mediaDevices.getUserMedia(MIC);
      }
      await this.ctx.audioWorklet.addModule('js/capture-worklet.js');
      await this.ctx.resume();
    } catch (e) {
      this.cleanup();
      this.state = 'idle'; // a wake lock still on its way is released when it arrives (see requestWakeLock)
      throw e;
    }
    await wl;

    this.startWall = Date.now();
    this.id = nightIdFor(this.startWall);
    this.resampler = new Resampler(this.ctx.sampleRate);
    this.ring = new SampleRing(60 * RATE);
    this.anchors = []; // [absSampleEnd, wallMs] per written chunk
    this.segmentStart = 0;
    this.nextEnd = WINDOW;
    this.busy = false;
    this.failures = 0; // model calls that failed in a row
    this.failSince = null; // wall time of the first of them
    this.lastRebuild = 0;
    this.lastHeal = 0;
    this.lastChunkWall = Date.now();
    this.zeroSince = null;
    this.gapOpen = null; // {start, reason}
    this.pendingClips = [];
    this.keeper = new ClipKeeper({ max: this.settings.clipsPerNight ?? 12 });
    this.agg = new NightAggregator({
      id: this.id, start: this.startWall, settings: this.settings, keepLog: true, kind: this.kind,
      onSnorePeak: (p) => this.onSnorePeak(p),
    });

    this.node = new AudioWorkletNode(this.ctx, 'bedside-capture', { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1] });
    this.node.port.onmessage = (e) => this.onChunk(e.data);
    if (this.testBuffer) {
      this.src = this.ctx.createBufferSource();
      this.src.buffer = this.testBuffer;
      this.src.loop = true;
      this.src.connect(this.node);
      this.src.start();
    } else {
      this.attachMic();
    }
    const mute = this.ctx.createGain();
    mute.gain.value = 0;
    this.node.connect(mute).connect(this.ctx.destination);
    this.mute = mute;

    this.ctx.onstatechange = () => {
      if (this.state === 'running' && this.ctx.state !== 'running') this.openGap('audio ' + this.ctx.state);
    };
    this.onVis = () => this.visibilityChanged();
    document.addEventListener('visibilitychange', this.onVis);
    this.timer = setInterval(() => this.tick(), 1000);
    this.checkpointTimer = setInterval(() => this.checkpoint(), 60000);
    this.state = 'running';
    await db.set('live', { id: this.id, start: this.startWall, record: this.agg.toRecord(this.startWall) });
    this.emit('started', { id: this.id });
  }

  attachMic() {
    this.src = this.ctx.createMediaStreamSource(this.stream);
    this.src.connect(this.node);
    const track = this.stream.getAudioTracks()[0];
    track.onmute = () => this.openGap('mic muted');
    track.onended = () => this.openGap('mic stopped');
  }

  /** The microphone track ended (a call, another app, a route change): ask for it again. No prompt once allowed. */
  async restartMic() {
    if (this.restartingMic) return;
    this.restartingMic = true;
    try {
      const stream = await navigator.mediaDevices.getUserMedia(MIC);
      if (this.state !== 'running') { stream.getTracks().forEach((t) => t.stop()); return; }
      try { this.src.disconnect(); } catch { /* already gone */ }
      this.stream.getTracks().forEach((t) => t.stop());
      this.stream = stream;
      this.attachMic();
    } catch { /* still unavailable: tick() tries again */ } finally {
      this.restartingMic = false;
    }
  }

  /** One request at a time, so two callers can't end up holding two locks (only one would be released). */
  requestWakeLock() {
    if (!this.wakeLockP) this.wakeLockP = this.acquireWakeLock().finally(() => { this.wakeLockP = null; });
    return this.wakeLockP;
  }

  async acquireWakeLock() {
    try {
      if (!('wakeLock' in navigator)) return;
      const lock = await navigator.wakeLock.request('screen');
      if (this.state === 'idle') { lock.release().catch(() => {}); return; } // start failed or the night ended meanwhile
      this.wakeLock = lock;
      this.live.wakeLock = true;
      lock.addEventListener('release', () => {
        if (this.wakeLock !== lock) return;
        this.wakeLock = null;
        this.live.wakeLock = false;
        this.emit('wakelock', false);
      });
      this.emit('wakelock', true);
    } catch {
      this.live.wakeLock = false;
    }
  }

  visibilityChanged() {
    if (this.state !== 'running') return;
    if (document.visibilityState === 'hidden') {
      this.openGap('screen hidden');
      this.checkpoint(); // iOS may close a hidden page; save what we have now
    } else {
      this.lastHeal = Date.now();
      this.heal();
    }
  }

  /**
   * Get back whatever the phone took away: the wake lock (released whenever the page is hidden, and at low battery),
   * the audio context (iOS "interrupted" after a call, Siri or an alarm) and the microphone track.
   * None of these needs a tap once the night has started.
   */
  heal() {
    if (!this.live.wakeLock) this.requestWakeLock();
    if (this.ctx.state !== 'running') this.ctx.resume().catch(() => {});
    if (this.micEnded()) this.restartMic();
  }

  micEnded() {
    const track = this.stream && this.stream.getAudioTracks()[0];
    return !!track && track.readyState === 'ended';
  }

  /** Begin analysis again on fresh audio (after a gap or a change of sample rate). */
  restartSegment() {
    this.agg.breakRun(); // a snore stretch never continues across a break
    this.segmentStart = this.ring.total;
    this.nextEnd = this.segmentStart + WINDOW;
  }

  openGap(reason, start = this.lastChunkWall) {
    if (!this.gapOpen) {
      this.gapOpen = { start, reason };
      this.live.gaps++;
      this.emit('gap', { reason });
    }
  }

  closeGap(atWall) {
    if (!this.gapOpen) return;
    if (atWall - this.gapOpen.start >= 1000) this.agg.addGap(this.gapOpen.start, atWall, this.gapOpen.reason);
    else this.live.gaps = Math.max(0, this.live.gaps - 1); // audio never actually stopped (e.g. hidden but still hearing)
    this.gapOpen = null;
    this.restartSegment();
  }

  tick() {
    if (this.state !== 'running') return;
    const now = Date.now();
    const visible = document.visibilityState !== 'hidden';
    if (now - this.lastChunkWall > STALL_MS) this.openGap(visible ? 'audio stalled' : 'screen hidden');
    const lost = (!this.live.wakeLock && 'wakeLock' in navigator) || this.ctx.state !== 'running' || this.micEnded();
    if (visible && lost && now - this.lastHeal >= HEAL_MS) { this.lastHeal = now; this.heal(); }
    this.emit('tick', this.stats());
  }

  onChunk(chunk) {
    if (this.state !== 'running') return;
    const now = Date.now();
    const durMs = (chunk.length / this.ctx.sampleRate) * 1000;
    if (this.testBuffer && this.testMute) chunk = new Float32Array(chunk.length); // automated tests: act like iOS muting the mic
    const isZero = peak(chunk) === 0;
    if (isZero) {
      if (this.zeroSince === null) this.zeroSince = now - durMs;
      if (now - this.zeroSince > ZERO_MS) this.openGap('mic muted', this.zeroSince);
      this.lastChunkWall = now;
      return; // digital silence is not monitored time
    }
    this.zeroSince = null; // a short run of zeros is ignored
    if (this.gapOpen) this.closeGap(now - durMs);
    this.lastChunkWall = now;
    if (this.ctx.sampleRate !== this.resampler.inRate) { // iOS can change the hardware rate mid-night (headphones, a call)
      this.resampler = new Resampler(this.ctx.sampleRate);
      this.restartSegment();
    }

    const x16 = this.resampler.process(chunk);
    if (x16.length) {
      this.ring.write(x16);
      this.anchors.push([this.ring.total, now]);
      if (this.anchors.length > 400) this.anchors.splice(0, this.anchors.length - 400);
      this.live.level = Math.round(dbfs(x16));
    }
    this.pump();
    this.captureClips();
  }

  /** Wall-clock time of an absolute 16 kHz sample index. */
  wallAt(s) {
    const a = this.anchors;
    for (let i = a.length - 1; i >= 0; i--) {
      if (a[i][0] <= s) {
        const next = a[i + 1];
        if (!next) return a[i][1] + ((s - a[i][0]) / RATE) * 1000;
        const f = (s - a[i][0]) / (next[0] - a[i][0]);
        return a[i][1] + f * (next[1] - a[i][1]);
      }
    }
    return a.length ? a[0][1] - ((a[0][0] - s) / RATE) * 1000 : Date.now();
  }

  async pump() {
    if (this.busy) return;
    this.busy = true;
    try {
      while (this.state === 'running' && this.ring.total >= this.nextEnd) {
        const from = this.nextEnd - WINDOW;
        if (from < this.ring.start) { // fell behind: skip ahead
          this.live.skippedFrames += Math.round((this.ring.total - this.nextEnd) / HOP);
          this.nextEnd = this.ring.total;
          continue;
        }
        const seg = this.segmentStart;
        const wave = this.ring.read(from, this.nextEnd);
        const dbs = [];
        for (let k = 0; k < FRAMES_PER_CALL; k++) dbs.push(dbfs(wave, k * HOP, k * HOP + PATCH));
        const floor = this.agg.floor.value();
        this.live.floor = floor === null ? null : Math.round(floor);
        const gate = this.settings.gateDb ?? 3;
        // Only skip once the room's noise floor is known (about a minute of listening).
        const quiet = this.settings.batterySaver !== false && floor !== null && this.agg.frames >= 125 && dbs.every((d) => d < floor + gate);
        let res;
        if (quiet) {
          res = dbs.map(() => ({ snore: 0, cough: 0, speech: 0, sneeze: 0, gasp: 0, breathing: 0, top: 494, topP: 0 }));
          this.live.skippedFrames += FRAMES_PER_CALL;
        } else {
          // boost quiet audio for the model (see dsp.js); until the floor is known, judge by this window's quietest slice
          // ...but never so much that a loud moment clips (distorted audio confuses the model)
          const boost = Math.min(modelBoostDb(floor ?? Math.min(...dbs)), normalizeGainDb(wave, -1, 36));
          this.live.boostDb = Math.round(boost);
          this.agg.modelBoostDb = Math.round(boost);
          try {
            res = await this.detector.classify(applyGain(wave, boost));
          } catch (e) {
            await this.classifyFailed(e, from);
            if (this.segmentStart === seg) this.nextEnd += CALL; // move on: retrying the same audio would stall the night
            continue;
          }
          if (this.segmentStart !== seg) continue; // a gap restarted analysis while the model ran: drop the stale result
          this.live.analysedFrames += FRAMES_PER_CALL;
        }
        if (this.failSince !== null) { // the model works again: what it missed is a gap, not quiet time
          this.agg.addGap(this.failSince, this.wallAt(from), 'analysis failed');
          this.failSince = null;
          this.failures = 0;
          this.emit('error', { message: null }); // recovered: nothing to report any more
        }
        for (let k = 0; k < FRAMES_PER_CALL && k < res.length; k++) {
          const s = from + k * HOP + PATCH / 2;
          this.agg.addFrame({ ...res[k], t: this.wallAt(s), s, db: dbs[k], analysed: !quiet });
        }
        this.live.top = quiet ? 'quiet' : this.detector.label(res[Math.min(res.length, FRAMES_PER_CALL) - 1].top);
        this.nextEnd += CALL;
      }
    } catch (e) {
      this.nextEnd += CALL; // never loop on the same audio
      this.emit('error', { message: String(e && e.message || e) });
    } finally {
      this.busy = false;
    }
  }

  /** A model call failed. After three in a row, rebuild the model once (a lost graphics context is the usual cause). */
  async classifyFailed(e, from) {
    if (this.failSince === null) { this.failSince = this.wallAt(from); this.live.gaps++; }
    this.failures++;
    this.live.skippedFrames += FRAMES_PER_CALL;
    this.emit('error', { message: String(e && e.message || e) });
    if (this.failures >= 3 && Date.now() - this.lastRebuild > REBUILD_MS && this.detector.rebuild) {
      this.lastRebuild = Date.now();
      try { await this.detector.rebuild(); } catch { /* tried again in a minute */ }
    }
  }

  onSnorePeak(p) {
    const r = this.keeper.offer({ t: p.t, db: p.db });
    for (const id of r.evict) {
      this.pendingClips = this.pendingClips.filter((c) => c.id !== id);
      db.deleteClip(`${this.id}-${id}`).catch(() => {});
    }
    if (r.accept) this.pendingClips.push({ id: r.id, s: p.s, t: p.t, db: p.db, rel: p.rel });
  }

  captureClips(force = false) {
    const ready = this.pendingClips.filter((c) => force || this.ring.total >= c.s + CLIP_POST);
    if (!ready.length) return;
    this.pendingClips = this.pendingClips.filter((c) => !ready.includes(c));
    for (const c of ready) {
      const from = Math.max(this.ring.start, Math.round(c.s - CLIP_PRE));
      const to = Math.min(this.ring.total, Math.round(c.s + CLIP_POST));
      const raw = this.ring.read(from, to);
      if (!raw || raw.length < RATE) continue;
      const audio = applyGain(raw, normalizeGainDb(raw)); // a quiet phone mic records snores too faint to hear back
      const blob = new Blob([encodeWav(audio, RATE)], { type: 'audio/wav' });
      db.putClip({ id: `${this.id}-${c.id}`, nightId: this.id, t: Math.round(c.t), db: Math.round(c.db), rel: Math.round(c.rel), audio: blob })
        .catch((e) => this.emit('error', { message: 'clip save failed: ' + e }));
    }
  }

  async checkpoint() {
    if (this.state !== 'running') return;
    try {
      await db.set('live', { id: this.id, start: this.startWall, record: this.agg.toRecord(Date.now()) });
      await db.putFrames(this.agg.log.snapshot(this.id)); // so a recovered night can be re-scored too
    } catch (e) {
      this.emit('error', { message: 'checkpoint failed: ' + e });
    }
  }

  stats() {
    const s = this.agg ? this.agg.summary(Date.now()) : null;
    return { ...this.live, elapsedSec: this.startWall ? Math.round((Date.now() - this.startWall) / 1000) : 0, summary: s, gapOpen: !!this.gapOpen };
  }

  async stop() {
    if (this.state !== 'running') return null;
    this.state = 'stopping';
    const end = Date.now();
    try {
      if (this.gapOpen) this.closeGap(end);
      // let a model call in flight finish, but never wait on a stuck one for more than 5 s
      for (let i = 0; this.busy && i < 100; i++) await new Promise((r) => setTimeout(r, 50));
      if (this.failSince !== null) { this.agg.addGap(this.failSince, end, 'analysis failed'); this.failSince = null; }
      const record = this.agg.finish(end);
      this.captureClips(true);
      await db.putFrames(this.agg.log.snapshot(this.id)).catch(() => {}); // the night still saves if this fails
      await db.putNight(record);
      await db.del('live'); // only once the night is saved: if saving failed, the next launch recovers the checkpoint
      this.emit('stopped', record);
      return record;
    } finally {
      this.cleanup(); // the microphone and the wake lock are let go even when saving fails
      this.state = 'idle';
    }
  }

  cleanup() {
    clearInterval(this.timer);
    clearInterval(this.checkpointTimer);
    if (this.onVis) document.removeEventListener('visibilitychange', this.onVis);
    try { this.src && this.src.disconnect(); } catch { /* already gone */ }
    try { this.src && this.src.stop && this.src.stop(); } catch { /* not started */ }
    try { this.node && this.node.disconnect(); } catch { /* already gone */ }
    if (this.stream) this.stream.getTracks().forEach((t) => t.stop());
    if (this.wakeLock) this.wakeLock.release().catch(() => {});
    this.wakeLock = null;
    if (this.ctx && this.ctx.state !== 'closed') this.ctx.close().catch(() => {});
  }
}

/** If the app was closed mid-night, turn the last checkpoint into a saved night. */
export async function recoverUnfinishedNight() {
  const live = await db.get('live');
  if (!live || !live.record) return null;
  const rec = { ...live.record, notes: (live.record.notes || '') + 'Recovered: the app closed before the night was stopped. Data up to the last checkpoint.' };
  const keep = rec.monitoredSec > 60;
  if (keep) await db.putNight(rec);
  else await db.deleteNight(rec.id || live.id); // under a minute: drop it and any clips it saved
  await db.del('live');
  return keep ? rec : null;
}
