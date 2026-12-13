/**
 * File round-trip + hard noisy-room channel tests for Acoustic Drop v4/v5.
 */
import { spawnSync } from 'node:child_process'
import { mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { encodeTextToSamples } from '../src/audio/encode'
import { decodeSamples } from '../src/audio/decode'
import { simulateSpeakerMic } from '../src/audio/channel'
import {
  SAMPLE_RATE,
  DEFAULT_MODE,
  MODES,
  type TransferMode,
  payloadBitrate,
  estimateDurationSeconds,
  buildFrame,
  FREQUENCIES,
  PREAMBLE,
  SOF,
} from '../src/audio/protocol'

/** Short payload so robust-mode noisy sims finish in reasonable time. */
const MESSAGE = 'café 42'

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
  preferred: TransferMode = DEFAULT_MODE,
) {
  const result = decodeSamples(samples, rate, preferred)
  if (!result.ok || result.text !== text) {
    console.error(`${label} FAILED`, result)
    process.exit(1)
  }
  console.log(`${label} OK (mode=${result.mode})`)
}

async function main() {
  const outDir = join(process.cwd(), 'tmp-verify')
  mkdirSync(outDir, { recursive: true })
  const modeId: TransferMode = 'robust'
  const mode = MODES[modeId]
  const { frame } = buildFrame(MESSAGE, modeId)

  console.log('--- Protocol v4/v5 metrics ---')
  console.log(`freqs ${FREQUENCIES.join('/')} Hz`)
  console.log(
    `robust: ${mode.symbolMs} ms ×${mode.repeat} → ${payloadBitrate(mode).toFixed(1)} bps`,
  )
  console.log(
    `standard: ${MODES.standard.symbolMs} ms ×${MODES.standard.repeat} → ${payloadBitrate(MODES.standard).toFixed(1)} bps`,
  )
  console.log(
    `sample duration ~${estimateDurationSeconds(MESSAGE, modeId).toFixed(2)}s (frame ${frame.length} B; pre ${PREAMBLE.length} sof ${SOF.length})`,
  )

  console.log('Encoding PCM (robust)…')
  const samples = encodeTextToSamples(MESSAGE, modeId)
  console.log(`PCM ${(samples.length / SAMPLE_RATE).toFixed(3)}s`)
  writeFileSync(join(outDir, 'roundtrip.wav'), floatToWav(samples, SAMPLE_RATE))
  assertRoundTrip('PCM clean', MESSAGE, samples, SAMPLE_RATE, modeId)

  for (const text of ['', 'x', 'hi there', '日本語 / café']) {
    assertRoundTrip(
      `PCM extra (${text.length}c)`,
      text,
      encodeTextToSamples(text, modeId),
      SAMPLE_RATE,
      modeId,
    )
  }

  // Harder than quiet-room.
  // Harder than quiet-room, but still a fair speaker→mic simulation.
  const hardChannels = [
    {
      name: 'tv-babble',
      opts: { noise: 0.06, babble: 0.5, drive: 1.35, clockSkew: 1.0015, seed: 11 },
    },
    {
      name: 'fan-hum',
      opts: { noise: 0.06, fanHz: 120, fanLevel: 0.14, drive: 1.3, seed: 12 },
    },
    {
      name: 'talk-fan',
      opts: {
        noise: 0.07,
        babble: 0.4,
        fanHz: 180,
        fanLevel: 0.11,
        drive: 1.4,
        clockSkew: 1.002,
        lowpassHz: 3400,
        seed: 13,
      },
    },
    {
      name: 'harsh',
      opts: {
        noise: 0.09,
        babble: 0.55,
        fanHz: 90,
        fanLevel: 0.13,
        drive: 1.5,
        clockSkew: 1.0025,
        leadSilence: 0.1,
        seed: 14,
      },
    },
  ] as const

  for (const c of hardChannels) {
    const degraded = simulateSpeakerMic(samples, c.opts)
    writeFileSync(join(outDir, `channel-${c.name}.wav`), floatToWav(degraded, SAMPLE_RATE))
    assertRoundTrip(`Channel ${c.name}`, MESSAGE, degraded, SAMPLE_RATE, modeId)
  }

  // Standard mode still works clean + moderate noise.
  const stdMsg = 'standard mode ok'
  const std = encodeTextToSamples(stdMsg, 'standard')
  assertRoundTrip('PCM standard', stdMsg, std, SAMPLE_RATE, 'standard')
  assertRoundTrip(
    'Channel standard moderate',
    stdMsg,
    simulateSpeakerMic(std, { noise: 0.05, babble: 0.25, seed: 21 }),
    SAMPLE_RATE,
    'standard',
  )

  console.log('Encoding MP3…')
  const mp3 = await encodeMp3(samples)
  writeFileSync(join(outDir, 'roundtrip.mp3'), mp3)

  const ffmpeg = spawnSync('ffmpeg', ['-version'], { encoding: 'utf8' })
  if (ffmpeg.status !== 0) {
    console.log('ffmpeg missing — skipped MP3 decode')
    console.log('All non-MP3 verification passed.')
    return
  }

  const decodedWav = join(outDir, 'from-mp3.wav')
  const conv = spawnSync(
    'ffmpeg',
    ['-y', '-i', join(outDir, 'roundtrip.mp3'), '-ac', '1', '-ar', String(SAMPLE_RATE), decodedWav],
    { encoding: 'utf8' },
  )
  if (conv.status !== 0 || !existsSync(decodedWav)) {
    console.error('ffmpeg failed', conv.stderr)
    process.exit(1)
  }
  const { samples: fromMp3, sampleRate } = readWavPcm(decodedWav)
  assertRoundTrip('MP3 clean', MESSAGE, fromMp3, sampleRate, modeId)
  assertRoundTrip(
    'MP3 + talk-fan',
    MESSAGE,
    simulateSpeakerMic(fromMp3, {
      noise: 0.08,
      babble: 0.4,
      fanHz: 150,
      fanLevel: 0.1,
      seed: 31,
    }),
    sampleRate,
    modeId,
  )

  console.log('All verification passed.')
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
