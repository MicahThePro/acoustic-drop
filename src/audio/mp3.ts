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

/** Encode mono float PCM to an MP3 Blob (128 kbps). */
export async function samplesToMp3Blob(samples: Float32Array): Promise<Blob> {
  const encoder = new Mp3Encoder(1, SAMPLE_RATE, 128)
  const pcm = floatTo16BitPCM(samples)
  const block = 1152
  const parts: BlobPart[] = []

  for (let i = 0; i < pcm.length; i += block) {
    const slice = pcm.subarray(i, Math.min(i + block, pcm.length))
    const buf = encoder.encodeBuffer(slice)
    if (buf.length > 0) parts.push(Uint8Array.from(buf))
  }
  const end = encoder.flush()
  if (end.length > 0) parts.push(Uint8Array.from(end))

  return new Blob(parts, { type: 'audio/mpeg' })
}

export function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  a.click()
  URL.revokeObjectURL(url)
}
