# Acoustic Drop

Offline web app that hides **any file** inside an **MP3 of machine tones** (not speech). Import a file → download an obfuscated multi-carrier MP3. Import that MP3 → download the exact original file. No speaker playback, no microphone — download/import only.

## How it works

Protocol **v6** builds a framed wire buffer (`magic | version | nonce | filename | mime | size | CRC`, then chunked scrambled payload with per-chunk CRC). Bytes are packed into **8 parallel 4-FSK carriers** (16 bits / 12 ms slot, nonce-shuffled tone map + slot interleave + XOR scramble). PCM is compressed to MP3. The browser never plays the tones.

Casual inspection hears opaque multi-tone hash; recovery requires this demodulator and descrambler. Round-trip is exact for our decoder.

**Limit:** 1 GB max input. Large files need a lot of memory and produce long MP3s (~1.3 KB/s payload). The app streams MP3 encode where possible and fails with a clear message if the browser runs out of memory.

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

## GitHub Pages

`https://micahthepro.github.io/acoustic-drop/`

## Stack

Vite · React · TypeScript · Web Audio (decode only) · @breezystack/lamejs · vite-plugin-pwa
