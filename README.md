# Acoustic Drop

Offline-first web app that transfers **text through sound** — not speech. Type or paste a message, encode it into multi-tone FSK audio, play it through speakers or download an MP3, then decode the exact original text from a recording, upload, or live microphone capture. All encode/decode work runs locally in the browser.

## How encoding works

Acoustic Drop **v4/v5** frames UTF-8 as `magic | version | length | payload | CRC-32`, then modulates with **single-carrier 4-FSK** in the mid band (1500 / 2000 / 2500 / 3000 Hz).

| Mode | Version | Symbol | Repeat | Use when |
|------|---------|--------|--------|----------|
| **Robust** (default) | 5 | 110 ms | ×5 | TV, talk, fan, real rooms |
| Standard | 4 | 80 ms | ×3 | Quieter rooms / shorter audio |

A long preamble settles AGC and locks sync. The decoder band-limits to the tone region, uses percentile AGC, estimates a noise floor per symbol, **rejects weak sync** instead of CRC-spamming, tracks timing (early-late), and score-votes repeated symbols. Machine audio (ggwave-style), not TTS.

## Features

- Encode → play or download MP3 (`@breezystack/lamejs`)
- Decode from upload, drag-and-drop, or microphone
- Robust / Standard transfer modes
- Framing + CRC-32 + multi-repeat FEC
- PWA offline after first load

## Run locally

```bash
npm install
npm run dev
```

```bash
npm run build
npm run preview
```

## Verify

```bash
npx --yes tsx scripts/verify-roundtrip.ts
```

Includes clean PCM/MP3 plus hard channel sims (TV babble, fan hum, talk+fan).

## GitHub Pages

`https://micahthepro.github.io/acoustic-drop/`

## Stack

Vite · React · TypeScript · Web Audio · @breezystack/lamejs · vite-plugin-pwa
