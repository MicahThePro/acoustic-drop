# Acoustic Drop

Offline-first web app that transfers **text through sound** — not speech. Type or paste a message, encode it into multi-tone FSK audio, play it through speakers or download an MP3, then decode the exact original text from a recording, upload, or live microphone capture. All encode/decode work runs locally in the browser.

## How encoding works

Acoustic Drop **v3** frames UTF-8 text as `magic | version | length | payload | CRC-32`, then modulates with **single-carrier 4-FSK** in the mid band (1700 / 2100 / 2500 / 2900 Hz, 55 ms/symbol). A long preamble settles AGC and locks sync; each data symbol is sent **twice** and score-voted before CRC verification. This favors quiet-room speaker→mic reliability over maximum bitrate (machine audio, not TTS).

## Features

- Encode typed/pasted text → play through speakers or download MP3 (`@breezystack/lamejs`)
- Decode from uploaded audio (MP3/WAV/etc.), drag-and-drop, or microphone listen
- Framing + CRC-32 + 2× symbol repetition
- Service worker / PWA caching for offline use after first load
- No server round-trips for encode/decode; processing stays on-device

## Run locally

```bash
npm install
npm run dev
```

Production build and preview:

```bash
npm run build
npm run preview
```

## Verify round-trip

```bash
npx --yes tsx scripts/verify-roundtrip.ts
```

Checks clean PCM, MP3 (via ffmpeg), and simulated speaker→mic channels (noise, band-limit, soft-clip, clock skew).

## GitHub Pages

Project Pages URL: `https://micahthepro.github.io/acoustic-drop/`

Vite `base` is `/acoustic-drop/`. Deploy workflow: `.github/workflows/deploy-pages.yml`.

## Stack

Vite · React · TypeScript · Web Audio · @breezystack/lamejs · vite-plugin-pwa
