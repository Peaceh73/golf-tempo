# Golf Tempo

Mobile-first PWA for training **3:1 full-swing** and **2:1 short-game** tempo (30 fps frame math), with a face-on 8-frame sprite swing animation synced to sample-accurate Web Audio cues.

- Presets: full swing `18/6`, `21/7`, `24/8` (default), `27/9`; short game `14/7`, `16/8`, `18/9`; custom frame sliders with optional ratio lock.
- Three cues per swing (start / top / impact) scheduled on `AudioContext.currentTime`; the `requestAnimationFrame` loop reads the same audio clock, so visuals and sound cannot drift. Loop scheduling is driven by audio-clock callbacks (no `setTimeout`/`setInterval`).
- Sound sets: Classic Beeps (440 / 587 / 880 Hz), Woodblock Clicks (synthesized), Voice Cues "Swing – Set – Hit" (Piper TTS, `en_US-joe-medium`, CC0 voice). Voice clips are offset so the stressed syllable lands on the beat.
- Loop: Single, 3s, 5s, 8s, 10s. Screen Wake Lock keeps the phone awake while running.
- Right/left-handed (mirrored view). Settings persist in `localStorage`. Works offline after first load.

## Develop

```sh
npm install
npm run dev      # http://localhost:5173
npm run build    # outputs dist/ (PWA with service worker)
npm run preview
```

`BASE_PATH` sets the deploy sub-path (e.g. `BASE_PATH=/golf-tempo/ npm run build`). Pushes to `main` deploy to GitHub Pages via `.github/workflows/pages.yml` (enable Pages → Source: GitHub Actions).

Note: on iOS, Web Audio respects the silent switch on older versions; the app sets `navigator.audioSession.type = 'playback'` where supported.
