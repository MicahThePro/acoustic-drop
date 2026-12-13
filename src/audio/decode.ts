import {
  CHUNK_PAYLOAD,
  PUBLIC_TONE_NONCE,
  assertFileSize,
  parseChunk,
  parseHeader,
} from './protocol'
import { descrambleBytes } from './scramble'
import { demodulateToWireBytes } from './modulate'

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

async function decodeMp3ToPcm(file: File): Promise<Float32Array> {
  let ctx: AudioContext | null = null
  try {
    ctx = new AudioContext()
    const buf = await file.arrayBuffer()
    const audio = await ctx.decodeAudioData(buf.slice(0))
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

/** Recover the original file bytes from an Acoustic Drop MP3. */
export async function decodeMp3ToFile(
  mp3: File,
  onProgress?: (p: DecodeProgress) => void,
): Promise<DecodedFile> {
  onProgress?.({ phase: 'audio', ratio: 0.05, message: 'Decoding MP3 to PCM…' })
  const pcm = await decodeMp3ToPcm(mp3)

  onProgress?.({ phase: 'demod', ratio: 0.25, message: 'Syncing and reading header…' })

  let wire: Uint8Array | null = null
  let lastErr: Error | null = null
  for (const probe of [1024, 4096, 16384, 65536]) {
    try {
      wire = demodulateToWireBytes(pcm, PUBLIC_TONE_NONCE, probe)
      break
    } catch (e) {
      lastErr = e instanceof Error ? e : new Error('Demod failed')
    }
  }
  if (!wire) throw lastErr ?? new Error('Could not read header from MP3')

  const { meta, headerLen } = parseHeader(wire)
  assertFileSize(meta.size)

  const expectedChunks = meta.size === 0 ? 1 : Math.ceil(meta.size / CHUNK_PAYLOAD)
  const wireLen = headerLen + expectedChunks * (4 + 2 + 4) + meta.size

  onProgress?.({
    phase: 'demod',
    ratio: 0.45,
    message: `Demodulating ${meta.size.toLocaleString()} byte payload…`,
  })

  const fullWire = demodulateToWireBytes(pcm, PUBLIC_TONE_NONCE, wireLen)
  parseHeader(fullWire)

  onProgress?.({ phase: 'assemble', ratio: 0.75, message: 'Assembling and descrambling file…' })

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
      ratio: 0.75 + 0.2 * ((i + 1) / expectedChunks),
      message: `Chunk ${i + 1}/${expectedChunks}…`,
    })
  }
  if (meta.size > 0 && wrote !== meta.size) {
    throw new Error(`Size mismatch (got ${wrote}, expected ${meta.size})`)
  }

  onProgress?.({ phase: 'done', ratio: 1, message: 'File recovered' })
  return { name: meta.name, mime: meta.mime, data: out }
}
