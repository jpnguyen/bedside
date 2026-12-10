// detector.js: runs Google's YAMNet sound model (TensorFlow.js) on 16 kHz audio.
// The model files are served from this site (model/yamnet/); nothing is fetched from elsewhere.

export const RATE = 16000;
export const PATCH = 15600; // samples for one 0.96 s patch (plus STFT edge)
export const HOP = 7680; // 0.48 s between patches
export const FRAME_SEC = HOP / RATE; // 0.48

// AudioSet class indices (checked against model/yamnet/yamnet_class_map.csv)
export const CLS = {
  speech: 0, laughter: 13, breathing: 36, wheeze: 37, snoring: 38, gasp: 39, pant: 40,
  snort: 41, cough: 42, throat: 43, sneeze: 44, sniff: 45, dog: 69, bark: 70,
  music: 132, vehicle: 300, silence: 494, noise: 507, tv: 518,
};

/** Samples needed to get exactly `frames` patches out of one model call. */
export function windowFor(frames) { return PATCH + (frames - 1) * HOP; }

export class Detector {
  constructor(baseUrl = 'model/yamnet/') {
    this.baseUrl = baseUrl;
    this.model = null;
    this.labels = null;
    this.backend = null;
  }

  async load() {
    const tf = globalThis.tf;
    if (!tf) throw new Error('TensorFlow.js did not load');
    await this.loadModel();
    try {
      const res = await fetch(this.baseUrl + 'yamnet_class_map.csv');
      const text = await res.text();
      this.labels = text.trim().split(/\r?\n/).slice(1).map((line) => {
        const m = line.match(/^(\d+),[^,]*,(.*)$/);
        return m ? m[2].replace(/^"|"$/g, '') : line;
      });
    } catch { this.labels = null; }
    return this;
  }

  async loadModel() {
    const tf = globalThis.tf;
    try { await tf.setBackend('webgl'); } catch { /* fall back below */ }
    await tf.ready();
    if (tf.getBackend() !== 'webgl') { await tf.setBackend('cpu'); await tf.ready(); }
    this.backend = tf.getBackend();
    this.model = await tf.loadGraphModel(this.baseUrl + 'model.json');
    await this.classify(new Float32Array(windowFor(1))); // warm-up
  }

  /**
   * Start again after the graphics context was lost (phones do this to pages that were in the background):
   * the old backend and the model weights on it are unusable, so make a fresh backend and load the model again.
   */
  async rebuild() {
    const tf = globalThis.tf;
    this.model = null;
    try {
      if (tf.MathBackendWebGL) {
        tf.removeBackend('webgl');
        tf.registerBackend('webgl', () => new tf.MathBackendWebGL(), 2);
      }
    } catch { /* loadModel falls back to the cpu backend */ }
    await this.loadModel();
  }

  label(i) { return this.labels ? this.labels[i] : String(i); }

  /**
   * Classify a 16 kHz mono waveform. Returns one entry per 0.48 s patch:
   * { snore, cough, speech, sneeze, gasp, breathing, top, topP }
   */
  async classify(wave) {
    const tf = globalThis.tf;
    if (!this.model) throw new Error('The sound model is not loaded');
    const input = tf.tensor1d(wave);
    let outputs;
    try {
      outputs = await this.model.executeAsync(input);
    } finally {
      input.dispose();
    }
    const list = Array.isArray(outputs) ? outputs : [outputs];
    let data, frames;
    try {
      const scoresT = list.find((t) => t.shape.length === 2 && t.shape[1] === 521);
      if (!scoresT) throw new Error('The sound model returned no scores');
      data = await scoresT.data();
      frames = scoresT.shape[0];
    } finally {
      list.forEach((t) => t.dispose()); // always freed, or a failing night would leak GPU memory
    }
    const out = [];
    for (let f = 0; f < frames; f++) {
      const p = data.subarray(f * 521, (f + 1) * 521);
      let top = 0;
      for (let i = 1; i < 521; i++) if (p[i] > p[top]) top = i;
      out.push({
        snore: Math.max(p[CLS.snoring], p[CLS.snort]),
        cough: Math.max(p[CLS.cough], p[CLS.throat]),
        speech: p[CLS.speech],
        sneeze: p[CLS.sneeze],
        gasp: p[CLS.gasp],
        breathing: p[CLS.breathing],
        top,
        topP: p[top],
      });
    }
    return out;
  }
}
