/**
 * File round-trip + simulated speaker→mic channel tests for Acoustic Drop v3.
 */
import { spawnSync } from 'node:child_process'
import { mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { encodeTextToSamples } from '../src/audio/encode'
import { decodeSamples } from '../src/audio/decode'
import { simulateSpeakerMic } from '../src/audio/channel'
import {
  SAMPLE_RATE,
  SYMBOL_MS,
  REPEAT,
  PREAMBLE,
  SOF,
  payloadBitrate,
  estimateDurationSeconds,
  buildFrame,
  FREQUENCIES,
} from '../src/audio/protocol'

const MESSAGE =
  'Acoustic Drop verify — unicode café 🎵 and punctuation: 42!'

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

function assertRoundTrip(
  label: string,
  text: string,
  samples: Float32Array,
  rate: number,
) {
  const result = decodeSamples(samples, rate)
  if (!result.ok || result.text !== text) {
    console.error(`${label} FAILED`, result)
    process.exit(1)
  }
  console.log(`${label} OK`)
}

async function main() {
  const outDir = join(process.cwd(), 'tmp-verify')
  mkdirSync(outDir, { recursive: true })

  const { frame } = buildFrame(MESSAGE)
  console.log('--- Protocol v3 metrics ---')
  console.log(
    `single-carrier 4-FSK ${FREQUENCIES.join('/')} Hz, ${SYMBOL_MS} ms/symbol, repeat×${REPEAT}`,
  )
  console.log(`payload bitrate: ${payloadBitrate().toFixed(1)} bps`)
  console.log(
    `sample duration ~${estimateDurationSeconds(MESSAGE).toFixed(2)}s (frame ${frame.length} B; preamble ${PREAMBLE.length} + SOF ${SOF.length})`,
  )

  console.log('Encoding PCM…')
  const samples = encodeTextToSamples(MESSAGE)
  console.log(`PCM ${ (samples.length / SAMPLE_RATE).toFixed(3)}s`)
  writeFileSync(join(outDir, 'roundtrip.wav'), floatToWav(samples, SAMPLE_RATE))

  assertRoundTrip('PCM clean', MESSAGE, samples, SAMPLE_RATE)

  const extras = [
    '',
    'x',
    'Hello from Acoustic Drop — text as sound.',
    'A'.repeat(120),
    '日本語テスト / café / emoji 🚀📡',
  ]
  for (const text of extras) {
    assertRoundTrip(`PCM extra (${text.length}c)`, text, encodeTextToSamples(text), SAMPLE_RATE)
  }

  // Simulated speaker→mic paths
  const channelCases: { name: string; opts: Parameters<typeof simulateSpeakerMic>[1] }[] = [
    { name: 'quiet-room', opts: { noise: 0.03, drive: 1.2, seed: 1 } },
    { name: 'noisier', opts: { noise: 0.07, drive: 1.5, clockSkew: 1.003, seed: 2 } },
    { name: 'band-limited', opts: { noise: 0.04, lowpassHz: 3200, highpassHz: 400, seed: 3 } },
    { name: 'agc-lead', opts: { noise: 0.05, leadSilence: 0.12, drive: 1.6, seed: 4 } },
  ]
  for (const c of channelCases) {
    const degraded = simulateSpeakerMic(samples, c.opts)
    writeFileSync(join(outDir, `channel-${c.name}.wav`), floatToWav(degraded, SAMPLE_RATE))
    assertRoundTrip(`Channel ${c.name}`, MESSAGE, degraded, SAMPLE_RATE)
  }

  for (const text of ['hi', 'speaker mic test 123', MESSAGE]) {
    const s = encodeTextToSamples(text)
    const deg = simulateSpeakerMic(s, { noise: 0.05, drive: 1.4, seed: 9 })
    assertRoundTrip(`Channel extra (${text.length}c)`, text, deg, SAMPLE_RATE)
  }

  console.log('Encoding MP3…')
  const mp3 = await encodeMp3(samples)
  const mp3Path = join(outDir, 'roundtrip.mp3')
  writeFileSync(mp3Path, mp3)
  console.log(`MP3 ${mp3.length} bytes`)

  const ffmpeg = spawnSync('ffmpeg', ['-version'], { encoding: 'utf8' })
  if (ffmpeg.status !== 0) {
    console.log('ffmpeg missing — skipped MP3 decode (PCM+channel OK)')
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
  assertRoundTrip('MP3 clean', MESSAGE, fromMp3, sampleRate)

  const mp3Channel = simulateSpeakerMic(fromMp3, {
    noise: 0.045,
    drive: 1.35,
    seed: 7,
  })
  assertRoundTrip('MP3 + channel', MESSAGE, mp3Channel, SAMPLE_RATE)

  console.log('All verification passed.')
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
