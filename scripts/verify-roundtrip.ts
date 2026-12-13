/**
 * Headless PCM encode→decode verification (no browser).
 * Optionally encodes MP3 via lamejs and, if ffmpeg is present, re-decodes it.
 * Prints duration/bitrate vs legacy single-carrier v1.
 */
import { spawnSync } from 'node:child_process'
import { mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { encodeTextToSamples } from '../src/audio/encode'
import { decodeSamples } from '../src/audio/decode'
import {
  SAMPLE_RATE,
  SYMBOL_MS,
  BITS_PER_SLOT,
  CARRIER_COUNT,
  PREAMBLE,
  SOF,
  payloadBitrate,
  estimateDurationSeconds,
  buildFrame,
} from '../src/audio/protocol'

const MESSAGE =
  'Acoustic Drop verify — unicode café 🎵 and punctuation: 42!'

/** Legacy v1 metrics (single-carrier 4-FSK, 40 ms, sequential nibbles). */
function legacyV1DurationSeconds(text: string, tailSeconds = 0.15): number {
  const utf8Len = new TextEncoder().encode(text).length
  const frameBytes = 2 + 1 + 2 + utf8Len + 4
  const preambleSymbols = 20
  const sofSymbols = 8
  const dataSymbols = frameBytes * 4
  const symbolMs = 40
  return ((preambleSymbols + sofSymbols + dataSymbols) * symbolMs) / 1000 + tailSeconds
}

function legacyV1Bitrate(): number {
  return (2 * 1000) / 40 // 50 bps
}

function floatToWav(samples: Float32Array, sampleRate: number): Buffer {
  const dataSize = samples.length * 2
  const buffer = Buffer.alloc(44 + dataSize)
  buffer.write('RIFF', 0)
  buffer.writeUInt32LE(36 + dataSize, 4)
  buffer.write('WAVE', 8)
  buffer.write('fmt ', 12)
  buffer.writeUInt32LE(16, 16)
  buffer.writeUInt16LE(1, 20)
  buffer.writeUInt16LE(1, 22)
  buffer.writeUInt32LE(sampleRate, 24)
  buffer.writeUInt32LE(sampleRate * 2, 28)
  buffer.writeUInt16LE(2, 32)
  buffer.writeUInt16LE(16, 34)
  buffer.write('data', 36)
  buffer.writeUInt32LE(dataSize, 40)
  for (let i = 0; i < samples.length; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]!))
    buffer.writeInt16LE(s < 0 ? s * 0x8000 : s * 0x7fff, 44 + i * 2)
  }
  return buffer
}

function readWavPcm(path: string): { samples: Float32Array; sampleRate: number } {
  const buf = readFileSync(path)
  const sampleRate = buf.readUInt32LE(24)
  const bits = buf.readUInt16LE(34)
  const dataOffset = 44
  if (bits !== 16) throw new Error(`Expected 16-bit WAV, got ${bits}`)
  const count = Math.floor((buf.length - dataOffset) / 2)
  const samples = new Float32Array(count)
  for (let i = 0; i < count; i++) {
    samples[i] = buf.readInt16LE(dataOffset + i * 2) / 0x8000
  }
  return { samples, sampleRate }
}

async function encodeMp3(samples: Float32Array): Promise<Buffer> {
  const { Mp3Encoder } = await import('@breezystack/lamejs')
  const encoder = new Mp3Encoder(1, SAMPLE_RATE, 128)
  const pcm = new Int16Array(samples.length)
  for (let i = 0; i < samples.length; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]!))
    pcm[i] = s < 0 ? s * 0x8000 : s * 0x7fff
  }
  const parts: Buffer[] = []
  const block = 1152
  for (let i = 0; i < pcm.length; i += block) {
    const slice = pcm.subarray(i, Math.min(i + block, pcm.length))
    const chunk = encoder.encodeBuffer(slice)
    if (chunk.length) parts.push(Buffer.from(chunk))
  }
  const end = encoder.flush()
  if (end.length) parts.push(Buffer.from(end))
  return Buffer.concat(parts)
}

function assertRoundTrip(label: string, text: string, samples: Float32Array, rate: number) {
  const result = decodeSamples(samples, rate)
  if (!result.ok || result.text !== text) {
    console.error(`${label} FAILED`, result)
    process.exit(1)
  }
  console.log(`${label} OK:`, JSON.stringify(result.text))
}

async function main() {
  const outDir = join(process.cwd(), 'tmp-verify')
  mkdirSync(outDir, { recursive: true })

  const { frame } = buildFrame(MESSAGE)
  const v2Duration = estimateDurationSeconds(MESSAGE)
  const v1Duration = legacyV1DurationSeconds(MESSAGE)
  const v2Rate = payloadBitrate()
  const v1Rate = legacyV1Bitrate()

  console.log('--- Protocol metrics ---')
  console.log(
    `v2: ${CARRIER_COUNT} parallel carriers, ${BITS_PER_SLOT} bits/slot, ${SYMBOL_MS} ms/slot → ${v2Rate} bps payload`,
  )
  console.log(`v1: 1 carrier, 2 bits/slot, 40 ms/slot → ${v1Rate} bps payload`)
  console.log(
    `bitrate speedup: ${(v2Rate / v1Rate).toFixed(2)}× (${v1Rate} → ${v2Rate} bps)`,
  )
  console.log(
    `sample message duration: v1 ${v1Duration.toFixed(3)}s → v2 ${v2Duration.toFixed(3)}s (${(v1Duration / v2Duration).toFixed(2)}× shorter)`,
  )
  console.log(
    `frame ${frame.length} B; preamble ${PREAMBLE.length} + SOF ${SOF.length} slots`,
  )

  console.log('Encoding PCM…')
  const samples = encodeTextToSamples(MESSAGE)
  const actualSec = samples.length / SAMPLE_RATE
  console.log(`actual PCM duration: ${actualSec.toFixed(3)}s (${samples.length} samples)`)
  const wavPath = join(outDir, 'roundtrip.wav')
  writeFileSync(wavPath, floatToWav(samples, SAMPLE_RATE))

  console.log('Decoding PCM…')
  assertRoundTrip('PCM round-trip', MESSAGE, samples, SAMPLE_RATE)

  const extras = [
    '',
    'x',
    'Hello from Acoustic Drop — text as sound.',
    'A'.repeat(200),
    '日本語テスト / café / emoji 🚀📡',
  ]
  for (const text of extras) {
    const s = encodeTextToSamples(text)
    assertRoundTrip(`PCM extra (${text.length} chars)`, text, s, SAMPLE_RATE)
  }

  console.log('Encoding MP3…')
  const mp3 = await encodeMp3(samples)
  const mp3Path = join(outDir, 'roundtrip.mp3')
  writeFileSync(mp3Path, mp3)
  console.log(`Wrote ${mp3Path} (${mp3.length} bytes)`)

  const ffmpeg = spawnSync('ffmpeg', ['-version'], { encoding: 'utf8' })
  if (ffmpeg.status !== 0) {
    console.log('ffmpeg not found — skipped MP3→PCM decode check (PCM path verified).')
    return
  }

  const decodedWav = join(outDir, 'from-mp3.wav')
  const conv = spawnSync(
    'ffmpeg',
    ['-y', '-i', mp3Path, '-ac', '1', '-ar', String(SAMPLE_RATE), decodedWav],
    { encoding: 'utf8' },
  )
  if (conv.status !== 0 || !existsSync(decodedWav)) {
    console.error('ffmpeg MP3 decode failed', conv.stderr)
    process.exit(1)
  }

  const { samples: fromMp3, sampleRate } = readWavPcm(decodedWav)
  assertRoundTrip('MP3 round-trip', MESSAGE, fromMp3, sampleRate)

  for (const text of extras) {
    const s = encodeTextToSamples(text)
    const blob = await encodeMp3(s)
    const p = join(outDir, 'extra.mp3')
    writeFileSync(p, blob)
    const out = join(outDir, 'extra-from-mp3.wav')
    const r = spawnSync(
      'ffmpeg',
      ['-y', '-i', p, '-ac', '1', '-ar', String(SAMPLE_RATE), out],
      { encoding: 'utf8' },
    )
    if (r.status !== 0) {
      console.error('ffmpeg extra failed', r.stderr)
      process.exit(1)
    }
    const wav = readWavPcm(out)
    assertRoundTrip(`MP3 extra (${text.length} chars)`, text, wav.samples, wav.sampleRate)
  }
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
