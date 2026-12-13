import {
  CHUNK_PAYLOAD,
  MAX_FILE_BYTES,
  assertFileSize,
  buildChunk,
  buildHeader,
  estimateDurationSeconds,
  randomNonce,
  PUBLIC_TONE_NONCE,
} from './protocol'
import { scrambleBytes } from './scramble'
import { modulateWireBytes } from './modulate'
import { createMp3Encoder } from './mp3'

export type EncodeProgress = {
  phase: 'read' | 'modulate' | 'mp3' | 'done'
  ratio: number
  message: string
}

/** Encode raw file bytes → Acoustic Drop MP3 (usable on main thread or in a worker). */
export async function encodeFileBytesToMp3(
  data: Uint8Array,
  name: string,
  mime: string,
  onProgress?: (p: EncodeProgress) => void,
): Promise<{ blob: Blob; durationSec: number; nonceHex: string }> {
  assertFileSize(data.length)
  if (data.length > MAX_FILE_BYTES) {
    throw new Error('File exceeds the 1 GB limit')
  }

  onProgress?.({
    phase: 'read',
    ratio: 0.05,
    message: 'Framing and scrambling payload…',
  })

  const nonce = randomNonce()
  const meta = {
    name: name || 'file.bin',
    mime: mime || 'application/octet-stream',
    size: data.length,
    nonce,
  }
  const header = buildHeader(meta)

  const chunks: Uint8Array[] = [header]
  if (data.length === 0) {
    chunks.push(buildChunk(0, scrambleBytes(new Uint8Array(0), nonce, 0)))
  } else {
    let index = 0
    for (let off = 0; off < data.length; off += CHUNK_PAYLOAD) {
      const slice = data.subarray(off, Math.min(off + CHUNK_PAYLOAD, data.length))
      const scrambled = scrambleBytes(slice, nonce, off)
      chunks.push(buildChunk(index++, scrambled))
      onProgress?.({
        phase: 'read',
        ratio: 0.05 + 0.2 * (off / Math.max(1, data.length)),
        message: `Scrambling chunk ${index}…`,
      })
    }
  }

  let wireLen = 0
  for (const c of chunks) wireLen += c.length
  let wire: Uint8Array
  try {
    wire = new Uint8Array(wireLen)
  } catch {
    throw new Error('Out of memory while assembling the encode buffer. Use a smaller file.')
  }
  let o = 0
  for (const c of chunks) {
    wire.set(c, o)
    o += c.length
  }

  onProgress?.({
    phase: 'modulate',
    ratio: 0.28,
    message: 'Modulating obfuscated multi-carrier tones…',
  })

  let pcm: Float32Array
  try {
    pcm = modulateWireBytes(wire, PUBLIC_TONE_NONCE, (r, message) => {
      onProgress?.({
        phase: 'modulate',
        ratio: 0.28 + 0.35 * r,
        message,
      })
    })
  } catch (e) {
    throw new Error(
      e instanceof Error
        ? `Modulation failed: ${e.message}`
        : 'Modulation failed (possibly out of memory)',
    )
  }

  onProgress?.({
    phase: 'mp3',
    ratio: 0.65,
    message: 'Compressing to MP3 (download only — not played)…',
  })

  try {
    const enc = createMp3Encoder(128)
    const slice = 44100 * 2
    for (let i = 0; i < pcm.length; i += slice) {
      enc.push(pcm.subarray(i, Math.min(i + slice, pcm.length)))
      onProgress?.({
        phase: 'mp3',
        ratio: 0.65 + 0.3 * (i / Math.max(1, pcm.length)),
        message: 'Compressing to MP3…',
      })
      // Yield so progress can flush (main thread or worker event loop).
      await new Promise((r) => setTimeout(r, 0))
    }
    const blob = enc.finish()
    onProgress?.({ phase: 'done', ratio: 1, message: 'MP3 ready' })
    return {
      blob,
      durationSec: estimateDurationSeconds(data.length, name),
      nonceHex: [...nonce].map((b) => b.toString(16).padStart(2, '0')).join(''),
    }
  } catch {
    throw new Error('MP3 encode failed — file may be too large for this browser session.')
  }
}
