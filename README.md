# bedside

Snore tracking that stays on your phone. A small web app: add it to your Home Screen, leave it open by the bed, and in the morning see how much you snored, when, and how loud, with short clips of the loudest moments.

**Privacy is the point.** No account, no server, no analytics, no ads. Everything is stored on the device (IndexedDB). The page's Content Security Policy only lets it load and fetch from its own site, so the app has no way to send recordings or results to anyone else. (A policy set in the page can't block everything a browser can do, such as following a link, but nothing in bedside sends data, and outside scripts can't be loaded into it.)

## How it works

- The microphone feeds an AudioWorklet; audio is resampled to 16 kHz in the page.
- Every ~1.9 s, Google's open [YAMNet](https://github.com/tensorflow/models/tree/master/research/audioset/yamnet) sound model (run with TensorFlow.js, served from this repo) labels each 0.48 s slice. Slices scoring high for *Snoring* or *Snort*, for about a second or more, count as snoring.
- Phone microphones (with their own processing off) record a quiet bedroom very quietly, around -85 dBFS, and YAMNet hears almost nothing below about -55 dBFS. So the model gets a copy of the audio boosted until the room's noise floor sits near -60 dBFS (at most +36 dB, and never so much that loud moments clip). Loudness itself is measured on the raw audio. Saved clips are raised to a listenable level.
- Loudness is measured against the room's own noise floor (10th percentile over ~5 minutes) and split into mild / loud / epic. These bands are relative, not calibrated decibels.
- A battery saver skips the model when the room is quiet.
- The loudest moments (up to 12 a night, 30 s apart) are kept as 10-second WAV clips. On the night's page each clip shows its sound wave (tap it to play from there).
- A recorded night's page draws the night's sound from those 0.48 s moments (below): each slice as tall as its loudest moment above the room's noise floor, grey for other sounds, blue for snoring, with markers for the saved clips (tap one to play it).
- The night is checkpointed every minute; if the app closes mid-night, the next launch saves what was recorded.
- Every 0.48 s moment's snore score and sound level are kept (2 bytes, about 120 KB a night), so a night can be counted again at another threshold: preview it on the night's page, or re-score every night from Settings. Nights recorded before version 0.1.2 can't be re-scored.
- Each night's page says when its numbers may not be trustworthy: clear sounds but almost no snoring found, implausibly high snoring, long gaps, or a model failure.
- Tap the black night screen for a level bar: the line marks how loud a sound must be for the model to hear it well.

## Sleep length and naps

- Time in bed (bed → up) is the headline number. Bed and wake times can be fixed afterwards when the app was started late or left running; the recording itself is kept as it was. A night over 10 hours (or a nap over 3) is flagged as possibly left running.
- Naps: record one with **Start nap**, or log one after the fact in one tap (20 min, 45 min, 1 h, 1 h 30, or other times). Naps stay out of the snoring averages.
- Missed nights and naps can be added by hand (times only, marked as entered by hand).
- Sleep per day = the night that ended that morning + that day's naps; time two records share (two apps recording the same night) counts once.
- Tonight is a small dashboard: last night's sleep on a ring that fills toward the goal (naps in a lighter shade), the last 7 days as bars against the goal, snoring and bedtime over the week with small trend lines, and today's naps with the one-tap log.
- Nights opens on a calendar (sleep, night only, or snoring per day), one card per month with its average, days on target, shortest day and each week's average. Trends adds sleep per day over time, a 24-hour sleep diary (one row per day, 18:00 to 18:00, with average bedtime, wake time and how much wake time varies), and sleep by weekday, under summary cards (average a day, days on target, usual hours, naps); the diary writes each day's total at the right. Trend lines break after a week with no data instead of joining across it.
- A sleep goal (Settings; default 7 h, 6 to 9 h) colours each day: under 6 h short (orange), 6 h up to the goal a bit short (yellow), the goal to 9 h on target (green), over 9 h long (yellow). The colours show in the calendar, the Tonight and day cards, the sleep charts and the diary, and Trends counts the days in each band. The snoring calendar shades each night from dark (under 5%) to light (30% or more). Every coloured cell keeps its number and every view has a legend, so colour is never the only cue; the colours were checked for colour-blind and normal vision.
- Tags (Settings holds the list; tap them on Tonight's last-night card or on a night's page) are compared in Trends: average sleep a day and average snoring with each tag and without it. A tagged night or nap tags its whole day; snoring counts recorded nights only.

## Using it on an iPhone

1. Open the site in Safari → Share → **Add to Home Screen**, then open bedside from the Home Screen.
2. At bedtime: phone plugged in, by the bed; Sleep Focus on; tap **Start night**. The screen goes black but stays on (Screen Wake Lock, iOS 16.4+ in Safari and iOS 18.4+ for Home Screen apps).
3. **Don't lock the phone.** iOS mutes a web page's microphone when the page is hidden. bedside marks any such gap and doesn't count it.
4. In the morning, tap the screen and **hold "Hold to stop"** for 2 seconds.
5. Your nights live only on the phone, and deleting bedside from the Home Screen can delete them. Now and then, Settings → **Back up now** opens the share menu: save the file somewhere off the phone (Files → a cloud drive, AirDrop to a Mac…). Tonight and Settings show the date of the last backup, how many days ago it was and how many nights have been added since. Restore a backup in Settings on any device to see your nights there.

## Limits

- Not a medical device. It cannot detect sleep apnea or breathing pauses. Loud snoring with gasping, pauses or daytime sleepiness is a reason to see a doctor.
- Heavy breathing is the most common false alarm.
- Accuracy on real bedrooms is unknown until compared night-by-night with another tracker.

## Development

No build step. Serve the folder over HTTP (`python -m http.server`) and open `index.html`; `index.html?test=1` adds a "simulate with sample sounds" button that plays local test clips (not included in the repo) instead of the microphone. `tests/index.html` runs the unit tests; `tests/index.html?bench=1` also benchmarks the detector on local ESC-50 clips.

`tools/check_release.py` runs before every commit that is published: it refuses personal data, audio or data files, outside addresses in the app, and a missing or loosened security policy.

**Hosting note.** Browsers treat every GitHub Pages site under one account (`<user>.github.io/...`) as a single site: they share storage, service workers and the microphone permission. Host bedside on an account or custom domain that serves nothing else, or any other page there could read its data.

Third-party code and model: see [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
