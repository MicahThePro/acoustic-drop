# Acoustic Drop

Offline-first web app that transfers **text through sound** — not speech. Type or paste a message, encode it into multi-tone FSK audio, play it through speakers or download an MP3, then decode the exact original text from a recording, upload, or live microphone capture. All encode/decode work runs locally in the browser.

## How encoding works

Acoustic Drop frames UTF-8 text as `magic | version | length | payload | CRC-32`, then modulates the frame with **parallel multi-carrier 4-FSK** (v2): four independent carriers each pick one of four tones every 20 ms slot, packing **8 bits per slot** (~400 bps payload — about 8× the v1 single-carrier rate). A multi-tone preamble and start-of-frame pattern lock the decoder; per-carrier Goertzel detection recovers each slot, then CRC verifies the exact UTF-8 text. This is machine-readable audio (ggwave-style), not text-to-speech.

## Features

- Encode typed/pasted text → play through speakers or download MP3 (`@breezystack/lamejs`)
- Decode from uploaded audio (MP3/WAV/etc.), drag-and-drop, or microphone listen
- Framing + CRC-32 error detection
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

## Verify round-trip (PCM)

```bash
npx --yes tsx scripts/verify-roundtrip.ts
```

## Stack

Vite · React · TypeScript · Web Audio · @breezystack/lamejs · vite-plugin-pwa

## Live site

GitHub Pages: https://micahthepro.github.io/acoustic-drop/

Repo: https://github.com/MicahThePro/acoustic-drop

