import {
  CHUNK_PAYLOAD,
  PUBLIC_TONE_NONCE,
  assertFileSize,
  parseChunk,
  parseHeader,
} from './protocol'
import { descrambleBytes } from './scramble'
import { demodulateAcousticFile, type DemodProgress } from './modulate'

export type DecodeProgress = {
  phase: 'audio' | 'demod' | 'assemble' | 'done'
  ratio: number
  message: string
}

export type DecodedFile = {
  name: string
  mime: string
  data: Uint8Array
}

async function decodeMp3ToPcm(
  file: File | ArrayBuffer | Uint8Array,
  onProgress?: (p: DecodeProgress) => void,
): Promise<Float32Array> {
  let ctx: AudioContext | null = null
  try {
    onProgress?.({ phase: 'audio', ratio: 0.02, message: 'Decoding MP3 to PCM…' })
    const buf =
      file instanceof File
        ? await file.arrayBuffer()
        : file instanceof Uint8Array
          ? file.buffer.slice(file.byteOffset, file.byteOffset + file.byteLength)
          : file

    ctx = new AudioContext({ sampleRate: 44100 })
    const audio = await ctx.decodeAudioData((buf as ArrayBuffer).slice(0))
    onProgress?.({
      phase: 'audio',
      ratio: 0.12,
      message: `PCM ready (${(audio.duration / 60).toFixed(1)} min)…`,
    })

    if (audio.numberOfChannels === 1) {
      return new Float32Array(audio.getChannelData(0))
    }
    const mixed = new Float32Array(audio.length)
    for (let c = 0; c < audio.numberOfChannels; c++) {
      const ch = audio.getChannelData(c)
      for (let i = 0; i < mixed.length; i++) mixed[i]! += ch[i]! / audio.numberOfChannels
    }
    return mixed
  } catch (e) {
    const msg = e instanceof Error ? e.message : 'unknown error'
    throw new Error(
      `Could not decode MP3 in this browser (${msg}). Large files may exceed memory — try a smaller encode.`,
    )
  } finally {
    if (ctx) await ctx.close().catch(() => undefined)
  }
}

function mapDemodProgress(p: DemodProgress): DecodeProgress {
  return {
    phase: 'demod',
    ratio: Math.min(0.72, p.ratio),
    message: p.message,
  }
}

function assembleFile(
  fullWire: Uint8Array,
  onProgress?: (p: DecodeProgress) => void,
): DecodedFile {
  const { meta, headerLen } = parseHeader(fullWire)
  assertFileSize(meta.size)
  const expectedChunks = meta.size === 0 ? 1 : Math.ceil(meta.size / CHUNK_PAYLOAD)

  onProgress?.({ phase: 'assemble', ratio: 0.78, message: 'Assembling and descrambling file…' })

  const out = new Uint8Array(meta.size)
  let offset = headerLen
  let wrote = 0
  for (let i = 0; i < expectedChunks; i++) {
    const { index, data, next } = parseChunk(fullWire, offset)
    if (index !== i) throw new Error(`Unexpected chunk index ${index} (expected ${i})`)
    const plain = descrambleBytes(data, meta.nonce, i * CHUNK_PAYLOAD)
    if (meta.size === 0) break
    out.set(plain, wrote)
    wrote += plain.length
    offset = next
    onProgress?.({
      phase: 'assemble',
      ratio: 0.78 + 0.2 * ((i + 1) / expectedChunks),
      message: `Chunk ${i + 1}/${expectedChunks}…`,
    })
  }
  if (meta.size > 0 && wrote !== meta.size) {
    throw new Error(`Size mismatch (got ${wrote}, expected ${meta.size})`)
  }

  onProgress?.({ phase: 'done', ratio: 1, message: 'File recovered' })
  return { name: meta.name, mime: meta.mime, data: out }
}

function resolveWireLength(probe: Uint8Array): number {
  const { meta, headerLen } = parseHeader(probe)
  assertFileSize(meta.size)
  const expectedChunks = meta.size === 0 ? 1 : Math.ceil(meta.size / CHUNK_PAYLOAD)
  return headerLen + expectedChunks * (4 + 2 + 4) + meta.size
}

/**
 * Recover the original file bytes from an Acoustic Drop MP3.
 * Sync is bounded to the first ~2.5s; slots demodulate once (no full-file O(n) re-scan).
 */
export async function decodeMp3ToFile(
  mp3: File | ArrayBuffer | Uint8Array,
  onProgress?: (p: DecodeProgress) => void,
): Promise<DecodedFile> {
  const pcm = await decodeMp3ToPcm(mp3, onProgress)
  return decodePcmToFile(pcm, onProgress)
}

/** Demodulate PCM already in memory (used by workers). */
export async function decodePcmToFile(
  pcm: Float32Array,
  onProgress?: (p: DecodeProgress) => void,
): Promise<DecodedFile> {
  onProgress?.({ phase: 'demod', ratio: 0.15, message: 'Syncing tone preamble…' })
  const fullWire = demodulateAcousticFile(pcm, PUBLIC_TONE_NONCE, resolveWireLength, (p) => {
    onProgress?.(mapDemodProgress(p))
  })
  return assembleFile(fullWire, onProgress)
}
