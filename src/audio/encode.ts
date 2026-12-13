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

/**
 * Encode any file into an Acoustic Drop MP3 (tones only in the file — never played).
 * Builds the wire buffer in memory; throws a clear error if the browser runs out.
 */
export async function encodeFileToMp3(
  file: File,
  onProgress?: (p: EncodeProgress) => void,
): Promise<{ blob: Blob; durationSec: number; nonceHex: string }> {
  assertFileSize(file.size)
  if (file.size > MAX_FILE_BYTES) {
    throw new Error('File exceeds the 1 GB limit')
  }

  onProgress?.({
    phase: 'read',
    ratio: 0.02,
    message: 'Reading file into memory…',
  })

  let data: Uint8Array
  try {
    data = new Uint8Array(await file.arrayBuffer())
  } catch {
    throw new Error(
      'Could not load this file into memory. Try a smaller file — browsers often cannot hold multi‑hundred‑MB buffers.',
    )
  }

  const nonce = randomNonce()
  const meta = {
    name: file.name || 'file.bin',
    mime: file.type || 'application/octet-stream',
    size: data.length,
    nonce,
  }
  const header = buildHeader(meta)

  onProgress?.({
    phase: 'read',
    ratio: 0.1,
    message: 'Framing and scrambling payload…',
  })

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
        ratio: 0.1 + 0.2 * (off / Math.max(1, data.length)),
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
    ratio: 0.35,
    message: 'Modulating obfuscated multi-carrier tones…',
  })

  let pcm: Float32Array
  try {
    pcm = modulateWireBytes(wire, PUBLIC_TONE_NONCE)
  } catch (e) {
    throw new Error(
      e instanceof Error
        ? `Modulation failed: ${e.message}`
        : 'Modulation failed (possibly out of memory)',
    )
  }

  onProgress?.({
    phase: 'mp3',
    ratio: 0.7,
    message: 'Compressing to MP3 (download only — not played)…',
  })

  try {
    const enc = createMp3Encoder(128)
    // Push in slices to keep peak memory lower during encode.
    const slice = 44100 * 2
    for (let i = 0; i < pcm.length; i += slice) {
      enc.push(pcm.subarray(i, Math.min(i + slice, pcm.length)))
      onProgress?.({
        phase: 'mp3',
        ratio: 0.7 + 0.25 * (i / Math.max(1, pcm.length)),
        message: 'Compressing to MP3…',
      })
      // Yield to UI
      await new Promise((r) => setTimeout(r, 0))
    }
    const blob = enc.finish()
    onProgress?.({ phase: 'done', ratio: 1, message: 'MP3 ready' })
    return {
      blob,
      durationSec: estimateDurationSeconds(file.size, file.name),
      nonceHex: [...nonce].map((b) => b.toString(16).padStart(2, '0')).join(''),
    }
  } catch {
    throw new Error('MP3 encode failed — file may be too large for this browser session.')
  }
}
