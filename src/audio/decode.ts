import {
  CHUNK_PAYLOAD,
  PUBLIC_TONE_NONCE,
  assertFileSize,
  parseChunk,
  parseHeader,
} from './protocol'
import { descrambleBytes } from './scramble'
import { demodulateAcousticFile, type DemodProgress } from './modulate'
import { isMp3Bytes, isWavBytes, readWavPcm } from './wav'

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

async function bytesFromInput(file: File | ArrayBuffer | Uint8Array): Promise<Uint8Array> {
  if (file instanceof Uint8Array) return file
  if (file instanceof ArrayBuffer) return new Uint8Array(file)
  return new Uint8Array(await file.arrayBuffer())
}

async function decodeMp3ViaWebAudio(bytes: Uint8Array): Promise<Float32Array> {
  let ctx: AudioContext | null = null
  try {
    ctx = new AudioContext({ sampleRate: 44100 })
    const copy = new Uint8Array(bytes).buffer as ArrayBuffer
    const audio = await ctx.decodeAudioData(copy)
    if (audio.numberOfChannels === 1) {
      return new Float32Array(audio.getChannelData(0))
    }
    const mixed = new Float32Array(audio.length)
    for (let c = 0; c < audio.numberOfChannels; c++) {
      const ch = audio.getChannelData(c)
      for (let i = 0; i < mixed.length; i++) mixed[i]! += ch[i]! / audio.numberOfChannels
    }
    return mixed
  } finally {
    if (ctx) await ctx.close().catch(() => undefined)
  }
}

async function decodeAudioToPcm(
  file: File | ArrayBuffer | Uint8Array,
  onProgress?: (p: DecodeProgress) => void,
): Promise<Float32Array> {
  onProgress?.({ phase: 'audio', ratio: 0.02, message: 'Reading audio container…' })
  const bytes = await bytesFromInput(file)

  if (isWavBytes(bytes)) {
    onProgress?.({ phase: 'audio', ratio: 0.08, message: 'Parsing WAV PCM…' })
    try {
      const pcm = readWavPcm(bytes)
      onProgress?.({
        phase: 'audio',
        ratio: 0.14,
        message: `PCM ready (${(pcm.length / 44100 / 60).toFixed(1)} min)…`,
      })
      return pcm
    } catch (e) {
      const msg = e instanceof Error ? e.message : 'unknown error'
      throw new Error(`Could not parse Acoustic Drop WAV (${msg})`)
    }
  }

  if (isMp3Bytes(bytes)) {
    onProgress?.({
      phase: 'audio',
      ratio: 0.06,
      message: 'Legacy MP3 detected — trying browser decoder…',
    })
    try {
      const pcm = await decodeMp3ViaWebAudio(bytes)
      onProgress?.({
        phase: 'audio',
        ratio: 0.14,
        message: `PCM ready (${(pcm.length / 44100 / 60).toFixed(1)} min)…`,
      })
      return pcm
    } catch (e) {
      const msg = e instanceof Error ? e.message : 'unknown error'
      throw new Error(
        `Could not decode this MP3 (${msg}). Re-encode with the current Acoustic Drop build to get a WAV that always round-trips.`,
      )
    }
  }

  throw new Error(
    'Unrecognized audio file. Import an Acoustic Drop WAV (.acoustic-drop.wav), or a legacy MP3 if the browser can decode it.',
  )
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

/** Recover original file from Acoustic Drop WAV (or legacy MP3). */
export async function decodeAudioToFile(
  audio: File | ArrayBuffer | Uint8Array,
  onProgress?: (p: DecodeProgress) => void,
): Promise<DecodedFile> {
  const pcm = await decodeAudioToPcm(audio, onProgress)
  return decodePcmToFile(pcm, onProgress)
}

/** @deprecated alias */
export const decodeMp3ToFile = decodeAudioToFile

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
