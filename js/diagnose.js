// diagnose.js: the morning check. Looks at a saved bedside night and says when its numbers may not be trustworthy.
// Pure logic (no DOM). Two levels only: 'warn' = worth a look, 'info' = good to know. More levels and people stop reading.

import { TL } from './night.js';
import { inBedSec, isNap, isManual } from './sleep.js';

const SOUND_REL = 15; // dB above the room's quiet level that counts as a clear sound
const LONG_NIGHT_H = 10; // in bed longer than this: probably left running after getting up
const LONG_NAP_H = 3;
const SHORT_NIGHT_H = 3;

const hm = (sec) => { const m = Math.round(sec / 60); return m >= 60 ? `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, '0')} m` : `${m} min`; };

/** Odd lengths, for any record (recorded, imported or entered by hand). action 'times' = offer to fix the times. */
export function lengthCheck(n) {
  if (!n) return [];
  const sec = inBedSec(n);
  const h = sec / 3600;
  if (isNap(n)) {
    if (h > LONG_NAP_H) return [{ level: 'warn', action: 'times', text: `A ${hm(sec)} nap. Was the app left running after you got up? If so, fix the end time.` }];
    return [];
  }
  if (h > LONG_NIGHT_H) return [{ level: 'warn', action: 'times', text: `${hm(sec)} in bed. Was the app left running after you got up? If so, fix the wake time.` }];
  if (sec > 0 && h < SHORT_NIGHT_H) return [{ level: 'info', action: 'times', text: `Only ${hm(sec)} in bed. If this was a nap, mark it as one below; if the app was started late or stopped early, fix the times.` }];
  return [];
}

/** @returns {{level: 'warn'|'info', text: string, action?: 'times'}[]} */
export function diagnose(n) {
  if (!n) return [];
  const out = lengthCheck(n);
  if (n.source !== 'bedside' || isManual(n)) return out;
  const nap = isNap(n);
  const what = nap ? 'nap' : 'night';
  const mon = n.monitoredSec || 0;
  const hours = mon / 3600;
  const min = (s) => Math.round(s / 60);

  // 1. clear sounds through the night, but (almost) no snoring found: the microphone may be too far, covered or too quiet
  const rows = Array.isArray(n.timeline) ? n.timeline : [];
  const floor = n.noiseFloorDb;
  const soundMin = Number.isFinite(floor) ? rows.filter((r) => r[TL.mon] > 0 && r[TL.maxDb] >= floor + SOUND_REL).length : 0;
  if (hours >= 1 && soundMin >= 15 && (n.snoreSec || 0) < 60) {
    out.push({ level: 'warn', text: `In ${soundMin} minutes the room had sounds well above its quiet level, yet bedside counted ${n.snoreSec || 0} s of snoring. If you think you snored, listen to the clips, and tonight check that the phone is close, uncovered, and that the level bar crosses the line when there’s a sound.` });
  }

  // 2. implausibly high: a fan, an air conditioner or someone else may be counted
  if (hours >= 1 && (n.snorePct || 0) >= 60) {
    out.push({ level: 'warn', text: `Snoring for ${n.snorePct}% of the ${what} is unusually high. A fan, air conditioner or another sleeper may be counted; listen to the clips.` });
  }

  // 3. time not recorded: a warning when it's a big share of the night, otherwise just noted
  const gaps = Array.isArray(n.gaps) ? n.gaps : [];
  const gapSec = n.gapSec || 0;
  if (gapSec > 60) {
    const byReason = new Map();
    for (const g of gaps) byReason.set(g.reason, (byReason.get(g.reason) || 0) + (g.end - g.start) / 1000);
    const reasons = [...byReason].sort((a, b) => b[1] - a[1]).map((r) => r[0]).join(', ');
    const big = gapSec >= 600 && gapSec >= 0.1 * (mon + gapSec);
    out.push({ level: big ? 'warn' : 'info', text: `Not recording for ${min(gapSec)} minutes` + (reasons ? ` (${reasons})` : '') + '. Snoring then wasn’t counted, so the percentage covers only the recorded time.' });
  }

  // 4. the sound model failed for a while
  const failSec = gaps.filter((g) => g.reason === 'analysis failed').reduce((a, g) => a + (g.end - g.start) / 1000, 0);
  if (failSec >= 60) out.push({ level: 'warn', text: `The sound model stopped working for ${min(failSec)} minutes. That time isn’t counted.` });

  // 5. the model barely listened (battery saver skipped almost everything): fine in a silent room, odd otherwise
  if (Number.isFinite(n.analysedSec) && hours >= 1 && n.analysedSec < 0.02 * mon) {
    out.push({ level: 'info', text: `The room was quiet almost the whole time, so the sound model checked only ${min(n.analysedSec)} minutes (the battery saver skips quiet stretches).` });
  }

  // 6. a very quiet microphone: still works, but the softest snores can be missed
  if (Number.isFinite(n.modelBoostDb) && n.modelBoostDb >= 30) {
    out.push({ level: 'info', text: `The microphone heard the room very faintly (boosted +${n.modelBoostDb} dB for the model). Soft snoring may be missed; a phone closer to the pillow helps.` });
  }

  // 7. short nights swing more (a nap is short by design)
  if (!nap && mon > 0 && hours < 2) out.push({ level: 'info', text: `Only ${min(mon)} minutes were recorded, so this night’s percentage can swing a lot.` });

  return out;
}
