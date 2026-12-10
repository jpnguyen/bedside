import { Detector } from '../js/detector.js';
import { Resampler } from '../js/dsp.js';

const out = document.getElementById('out');
const log = (s) => { out.textContent += '\n' + s; console.log(s); };

async function decode(url) {
  const buf = await (await fetch(url)).arrayBuffer();
  const ctx = new OfflineAudioContext(1, 1, 44100);
  const ab = await ctx.decodeAudioData(buf);
  return { data: ab.getChannelData(0), rate: ab.sampleRate };
}

(async () => {
  try {
    const t0 = performance.now();
    const det = await new Detector('../model/yamnet/').load();
    log(`model loaded in ${(performance.now() - t0).toFixed(0)} ms, backend=${det.backend}`);
    const files = ['1-27165-A-28.wav', '1-100032-A-0.wav'];
    const manifest = await (await fetch('../.private/testdata/manifest.csv')).text();
    const rows = manifest.trim().split('\n').slice(1).map((l) => l.split(','));
    const snore = rows.find((r) => r[1] === 'snoring')[0];
    const other = rows.find((r) => r[1] === 'breathing')[0];
    for (const f of [snore, other]) {
      const { data, rate } = await decode('../.private/testdata/' + f);
      const r = new Resampler(rate);
      const wave = r.process(data);
      const t1 = performance.now();
      const frames = await det.classify(wave);
      const ms = performance.now() - t1;
      log(`${f}: rate ${rate} -> ${wave.length} samples, ${frames.length} frames in ${ms.toFixed(0)} ms`);
      log('  snore: ' + frames.map((x) => x.snore.toFixed(2)).join(' '));
      log('  top:   ' + frames.map((x) => det.label(x.top)).join(' | '));
    }
    log('SMOKE OK');
  } catch (e) {
    log('SMOKE FAIL: ' + (e && e.stack || e));
  }
})();
