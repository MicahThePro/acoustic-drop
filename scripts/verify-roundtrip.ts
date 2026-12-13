/**
 * Binary file → wire → PCM → (MP3) → PCM → file round-trip for Acoustic Drop v6.
 */
import { spawnSync } from 'node:child_process'
import { mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import {
  CHUNK_PAYLOAD,
  PUBLIC_TONE_NONCE,
  SAMPLE_RATE,
  buildChunk,
  buildHeader,
  parseChunk,
  parseHeader,
  payloadBitrate,
  randomNonce,
} from '../src/audio/protocol'
import { scrambleBytes, descrambleBytes } from '../src/audio/scramble'
import { modulateWireBytes, demodulateToWireBytes } from '../src/audio/modulate'
import { Mp3Encoder } from '@breezystack/lamejs'

function buildWire(data: Uint8Array, name: string, mime: string, nonce: Uint8Array): Uint8Array {
  const header = buildHeader({ name, mime, size: data.length, nonce })
  const chunks: Uint8Array[] = [header]
  if (data.length === 0) {
    chunks.push(buildChunk(0, scrambleBytes(new Uint8Array(0), nonce, 0)))
  } else {
    let index = 0
    for (let off = 0; off < data.length; off += CHUNK_PAYLOAD) {
      const slice = data.subarray(off, Math.min(off + CHUNK_PAYLOAD, data.length))
      chunks.push(buildChunk(index++, scrambleBytes(slice, nonce, off)))
    }
  }
  let len = 0
  for (const c of chunks) len += c.length
  const wire = new Uint8Array(len)
  let o = 0
  for (const c of chunks) {
    wire.set(c, o)
    o += c.length
  }
  return wire
}

function recoverFromWire(wire: Uint8Array): { name: string; data: Uint8Array } {
  const { meta, headerLen } = parseHeader(wire)
  const expectedChunks = meta.size === 0 ? 1 : Math.ceil(meta.size / CHUNK_PAYLOAD)
  const out = new Uint8Array(meta.size)
  let offset = headerLen
  let wrote = 0
  for (let i = 0; i < expectedChunks; i++) {
    const { index, data, next } = parseChunk(wire, offset)
    if (index !== i) throw new Error(`chunk index ${index}`)
    const plain = descrambleBytes(data, meta.nonce, i * CHUNK_PAYLOAD)
    if (meta.size === 0) break
    out.set(plain, wrote)
    wrote += plain.length
    offset = next
  }
  if (wrote !== meta.size) throw new Error('size mismatch')
  return { name: meta.name, data: out }
}

function floatToWav(samples: Float32Array): Buffer {
  const dataSize = samples.length * 2
  const buffer = Buffer.alloc(44 + dataSize)
  buffer.write('RIFF', 0)
  buffer.writeUInt32LE(36 + dataSize, 4)
  buffer.write('WAVE', 8)
  buffer.write('fmt ', 12)
  buffer.writeUInt32LE(16, 16)
  buffer.writeUInt16LE(1, 20)
  buffer.writeUInt16LE(1, 22)
  buffer.writeUInt32LE(SAMPLE_RATE, 24)
  buffer.writeUInt32LE(SAMPLE_RATE * 2, 28)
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

function readWavPcm(path: string): Float32Array {
  const buf = readFileSync(path)
  const count = Math.floor((buf.length - 44) / 2)
  const samples = new Float32Array(count)
  for (let i = 0; i < count; i++) samples[i] = buf.readInt16LE(44 + i * 2) / 0x8000
  return samples
}

function encodeMp3(samples: Float32Array): Buffer {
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

function assertEqual(a: Uint8Array, b: Uint8Array, label: string) {
  if (a.length !== b.length) {
    console.error(label, 'length', a.length, b.length)
    process.exit(1)
  }
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) {
      console.error(label, 'byte mismatch at', i)
      process.exit(1)
    }
  }
  console.log(label, 'OK', a.length, 'bytes')
}

async function main() {
  const outDir = join(process.cwd(), 'tmp-verify')
  mkdirSync(outDir, { recursive: true })
  console.log('bitrate', payloadBitrate(), 'bps')

  const cases: { name: string; data: Uint8Array }[] = [
    { name: 'empty.bin', data: new Uint8Array(0) },
    { name: 'hello.txt', data: new TextEncoder().encode('Acoustic Drop file modem ✓') },
    {
      name: 'binary.dat',
      data: Uint8Array.from({ length: 1500 }, (_, i) => (i * 37 + 11) & 0xff),
    },
  ]

  for (const c of cases) {
    const nonce = randomNonce()
    const wire = buildWire(c.data, c.name, 'application/octet-stream', nonce)
    const recoveredWire = recoverFromWire(wire)
    assertEqual(c.data, recoveredWire.data, `wire ${c.name}`)

    const pcm = modulateWireBytes(wire, PUBLIC_TONE_NONCE)
    const demod = demodulateToWireBytes(pcm, PUBLIC_TONE_NONCE, wire.length)
    const recoveredPcm = recoverFromWire(demod)
    assertEqual(c.data, recoveredPcm.data, `pcm ${c.name}`)

    writeFileSync(join(outDir, `${c.name}.wav`), floatToWav(pcm))
    const mp3 = encodeMp3(pcm)
    writeFileSync(join(outDir, `${c.name}.mp3`), mp3)

    const ffmpeg = spawnSync('ffmpeg', ['-version'], { encoding: 'utf8' })
    if (ffmpeg.status === 0) {
      const wavOut = join(outDir, `${c.name}.from-mp3.wav`)
      const r = spawnSync(
        'ffmpeg',
        ['-y', '-i', join(outDir, `${c.name}.mp3`), '-ac', '1', '-ar', String(SAMPLE_RATE), wavOut],
        { encoding: 'utf8' },
      )
      if (r.status !== 0 || !existsSync(wavOut)) {
        console.error('ffmpeg failed', r.stderr)
        process.exit(1)
      }
      const fromMp3 = readWavPcm(wavOut)
      const demodMp3 = demodulateToWireBytes(fromMp3, PUBLIC_TONE_NONCE, wire.length)
      const recoveredMp3 = recoverFromWire(demodMp3)
      assertEqual(c.data, recoveredMp3.data, `mp3 ${c.name}`)
    } else {
      console.log('ffmpeg missing — skipped MP3 path for', c.name)
    }
  }

  console.log('All verification passed.')
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})
