import { Mp3Encoder } from '@breezystack/lamejs'
import { SAMPLE_RATE } from './protocol'

function floatTo16BitPCM(samples: Float32Array): Int16Array {
  const out = new Int16Array(samples.length)
  for (let i = 0; i < samples.length; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]!))
    out[i] = s < 0 ? s * 0x8000 : s * 0x7fff
  }
  return out
}

export type Mp3StreamEncoder = {
  push: (samples: Float32Array) => void
  finish: () => Blob
}

/** Incremental MP3 encoder for chunked PCM → Blob. */
export function createMp3Encoder(kbps = 128): Mp3StreamEncoder {
  const encoder = new Mp3Encoder(1, SAMPLE_RATE, kbps)
  const parts: BlobPart[] = []
  const block = 1152
  let pending = new Int16Array(0)

  const flushPcm = (pcm: Int16Array, final = false) => {
    let offset = 0
    const merged = new Int16Array(pending.length + pcm.length)
    merged.set(pending, 0)
    merged.set(pcm, pending.length)
    pending = new Int16Array(0)
    while (offset + block <= merged.length) {
      const slice = merged.subarray(offset, offset + block)
      const buf = encoder.encodeBuffer(slice)
      if (buf.length) parts.push(Uint8Array.from(buf))
      offset += block
    }
    if (final) {
      if (offset < merged.length) {
        const tail = merged.subarray(offset)
        const padded = new Int16Array(block)
        padded.set(tail)
        const buf = encoder.encodeBuffer(padded)
        if (buf.length) parts.push(Uint8Array.from(buf))
      }
      const end = encoder.flush()
      if (end.length) parts.push(Uint8Array.from(end))
    } else {
      pending = merged.subarray(offset)
    }
  }

  return {
    push: (samples) => flushPcm(floatTo16BitPCM(samples), false),
    finish: () => {
      flushPcm(new Int16Array(0), true)
      return new Blob(parts, { type: 'audio/mpeg' })
    },
  }
}

export async function samplesToMp3Blob(samples: Float32Array): Promise<Blob> {
  const enc = createMp3Encoder()
  enc.push(samples)
  return enc.finish()
}

export function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  a.click()
  URL.revokeObjectURL(url)
}
