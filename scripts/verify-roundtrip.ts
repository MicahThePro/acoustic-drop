/**
 * Binary file → wire → PCM → WAV → PCM → file round-trip (browser-equivalent path).
 * Includes a multi-minute WAV encode→decode check without Web Audio / lamejs.
 */
import { mkdirSync, writeFileSync, readFileSync } from 'node:fs'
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
  estimateDurationSeconds,
} from '../src/audio/protocol'
import { scrambleBytes, descrambleBytes } from '../src/audio/scramble'
import {
  modulateWireBytes,
  demodulateToWireBytes,
  demodulateAcousticFile,
} from '../src/audio/modulate'
import { samplesToWavBlob, readWavPcm, isWavBytes } from '../src/audio/wav'
import { encodeFileBytesToAudio } from '../src/audio/encodeCore'
import { decodeAudioToFile } from '../src/audio/decode'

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

async function blobToUint8(blob: Blob): Promise<Uint8Array> {
  const ab = await blob.arrayBuffer()
  return new Uint8Array(ab)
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
    assertEqual(c.data, recoverFromWire(wire).data, `wire ${c.name}`)

    const pcm = modulateWireBytes(wire, PUBLIC_TONE_NONCE)
    const demod = demodulateToWireBytes(pcm, PUBLIC_TONE_NONCE, wire.length)
    assertEqual(c.data, recoverFromWire(demod).data, `pcm ${c.name}`)

    // Browser path: WAV pack → manual parse → demod (no Web Audio).
    const wavBlob = samplesToWavBlob(pcm)
    const wavBytes = await blobToUint8(wavBlob)
    if (!isWavBytes(wavBytes)) throw new Error('WAV magic missing')
    writeFileSync(join(outDir, `${c.name}.acoustic-drop.wav`), wavBytes)
    const fromWav = readWavPcm(wavBytes)
    const demodWav = demodulateAcousticFile(fromWav, PUBLIC_TONE_NONCE, (probe) => {
      const { meta, headerLen } = parseHeader(probe)
      const ec = meta.size === 0 ? 1 : Math.ceil(meta.size / CHUNK_PAYLOAD)
      return headerLen + ec * (4 + 2 + 4) + meta.size
    })
    assertEqual(c.data, recoverFromWire(demodWav).data, `wav ${c.name}`)

    // High-level encodeCore → decodeAudioToFile (same as app, without Worker).
    const encoded = await encodeFileBytesToAudio(c.data, c.name, 'application/octet-stream')
    const high = await decodeAudioToFile(await blobToUint8(encoded.blob))
    assertEqual(c.data, high.data, `app-path ${c.name}`)
  }

  // Multi-minute payload (~2+ min of tone audio) through WAV browser path.
  const minutes = 2.2
  const payloadBytes = Math.ceil(minutes * 60 * (payloadBitrate() / 8))
  const longData = Uint8Array.from({ length: payloadBytes }, (_, i) => (i * 13 + 7) & 0xff)
  console.log(
    'long case',
    payloadBytes,
    'bytes → ~',
    estimateDurationSeconds(payloadBytes, 'long.bin').toFixed(1),
    's audio',
  )
  const t0 = performance.now()
  const longEnc = await encodeFileBytesToAudio(longData, 'long.bin', 'application/octet-stream')
  const longBytes = await blobToUint8(longEnc.blob)
  writeFileSync(join(outDir, 'long.acoustic-drop.wav'), longBytes)
  console.log(
    'long wav',
    (longBytes.length / (1024 * 1024)).toFixed(2),
    'MiB encode',
    (performance.now() - t0).toFixed(0),
    'ms',
  )
  const t1 = performance.now()
  const longDec = await decodeAudioToFile(longBytes)
  console.log('long decode', (performance.now() - t1).toFixed(0), 'ms')
  assertEqual(longData, longDec.data, 'wav multi-minute')

  // Sanity: sample count ≈ duration
  const pcmCheck = readWavPcm(longBytes)
  const sec = pcmCheck.length / SAMPLE_RATE
  if (sec < 120) {
    console.error('expected multi-minute audio, got', sec, 's')
    process.exit(1)
  }
  console.log('long audio duration', sec.toFixed(1), 's')

  console.log('All verification passed.')
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})
