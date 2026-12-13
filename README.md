# Acoustic Drop

Offline web app that hides **any file** inside a **WAV of machine tones** (not speech). Import a file → download an obfuscated multi-carrier WAV. Import that WAV → download the exact original file. No speaker playback, no microphone — download/import only.

## How it works

Protocol **v6** builds a framed wire buffer (`magic | version | nonce | filename | mime | size | CRC`, then chunked scrambled payload with per-chunk CRC). Bytes are packed into **8 parallel 4-FSK carriers** (16 bits / 20 ms slot, nonce-shuffled tone map + slot interleave + XOR scramble). PCM is packed into a standard **16-bit mono WAV** so decode never depends on browser `decodeAudioData` / lamejs (which broke on multi-minute MP3s).

Casual inspection hears opaque multi-tone hash; recovery requires this demodulator and descrambler. Round-trip is exact for our decoder.

**Performance:** Sync searches only the first ~2.5 s of audio. Slot demod uses a single-pass 32-tone Goertzel bank. Encode/decode modem work runs in a Web Worker with live progress.

**Limit:** 1 GB max input. Large files need memory and produce long WAVs (~176 KB/s of audio). The app fails with a clear message if the browser runs out of memory.

Legacy MP3 imports are still attempted via Web Audio when possible; new encodes are always WAV.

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

Includes a multi-minute WAV encode→decode path matching the browser (manual WAV parse, no Web Audio).

## GitHub Pages

`https://micahthepro.github.io/acoustic-drop/`

## Stack

Vite · React · TypeScript · Web Workers · vite-plugin-pwa
