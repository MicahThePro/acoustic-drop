import { SAMPLE_RATE } from './protocol'

/** Mono 16-bit PCM WAV — browser-safe container (no lamejs / decodeAudioData). */

export function floatTo16BitPCM(samples: Float32Array): Int16Array {
  const out = new Int16Array(samples.length)
  for (let i = 0; i < samples.length; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]!))
    out[i] = s < 0 ? s * 0x8000 : s * 0x7fff
  }
  return out
}

export function pcm16ToFloat(pcm: Int16Array): Float32Array {
  const out = new Float32Array(pcm.length)
  for (let i = 0; i < pcm.length; i++) {
    const v = pcm[i]!
    out[i] = v < 0 ? v / 0x8000 : v / 0x7fff
  }
  return out
}

function writeAscii(view: DataView, offset: number, text: string): void {
  for (let i = 0; i < text.length; i++) view.setUint8(offset + i, text.charCodeAt(i))
}

/** Build a standard RIFF/WAVE blob from float PCM (chunked Blob parts to limit peak copies). */
export function samplesToWavBlob(
  samples: Float32Array,
  onProgress?: (ratio: number, message: string) => void,
): Blob {
  const numSamples = samples.length
  const dataBytes = numSamples * 2
  const header = new ArrayBuffer(44)
  const view = new DataView(header)
  writeAscii(view, 0, 'RIFF')
  view.setUint32(4, 36 + dataBytes, true)
  writeAscii(view, 8, 'WAVE')
  writeAscii(view, 12, 'fmt ')
  view.setUint32(16, 16, true) // PCM chunk size
  view.setUint16(20, 1, true) // PCM
  view.setUint16(22, 1, true) // mono
  view.setUint32(24, SAMPLE_RATE, true)
  view.setUint32(28, SAMPLE_RATE * 2, true) // byte rate
  view.setUint16(32, 2, true) // block align
  view.setUint16(34, 16, true) // bits
  writeAscii(view, 36, 'data')
  view.setUint32(40, dataBytes, true)

  const parts: BlobPart[] = [header]
  const slice = SAMPLE_RATE * 2 // 2s of samples per chunk
  for (let i = 0; i < numSamples; i += slice) {
    const end = Math.min(i + slice, numSamples)
    const count = end - i
    const raw = new ArrayBuffer(count * 2)
    const dv = new DataView(raw)
    for (let j = 0; j < count; j++) {
      const s = Math.max(-1, Math.min(1, samples[i + j]!))
      const v = s < 0 ? s * 0x8000 : s * 0x7fff
      dv.setInt16(j * 2, v, true)
    }
    parts.push(raw)
    onProgress?.(i / Math.max(1, numSamples), `Packing WAV ${Math.round((100 * i) / numSamples)}%…`)
  }
  onProgress?.(1, 'WAV ready')
  return new Blob(parts, { type: 'audio/wav' })
}

export function isWavBytes(bytes: Uint8Array): boolean {
  if (bytes.length < 12) return false
  return (
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x41 &&
    bytes[10] === 0x56 &&
    bytes[11] === 0x45
  )
}

export function isMp3Bytes(bytes: Uint8Array): boolean {
  if (bytes.length < 3) return false
  // ID3 tag or MPEG frame sync
  if (bytes[0] === 0x49 && bytes[1] === 0x44 && bytes[2] === 0x33) return true
  if (bytes[0] === 0xff && (bytes[1]! & 0xe0) === 0xe0) return true
  return false
}

/**
 * Manual WAV → mono float PCM. Handles standard PCM fmt chunks; mixes down multi-channel.
 * Does not use Web Audio — works for large files browsers refuse to decodeAudioData.
 */
export function readWavPcm(bytes: Uint8Array): Float32Array {
  if (!isWavBytes(bytes)) throw new Error('Not a WAV file')
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)

  let offset = 12
  let audioFormat = 1
  let channels = 1
  let sampleRate = SAMPLE_RATE
  let bitsPerSample = 16
  let dataOffset = -1
  let dataSize = 0

  while (offset + 8 <= bytes.length) {
    const id =
      String.fromCharCode(bytes[offset]!) +
      String.fromCharCode(bytes[offset + 1]!) +
      String.fromCharCode(bytes[offset + 2]!) +
      String.fromCharCode(bytes[offset + 3]!)
    const size = view.getUint32(offset + 4, true)
    const body = offset + 8
    if (id === 'fmt ') {
      audioFormat = view.getUint16(body, true)
      channels = view.getUint16(body + 2, true)
      sampleRate = view.getUint32(body + 4, true)
      bitsPerSample = view.getUint16(body + 14, true)
    } else if (id === 'data') {
      dataOffset = body
      dataSize = size
      break
    }
    offset = body + size + (size % 2) // word-align
  }

  if (dataOffset < 0) throw new Error('WAV missing data chunk')
  if (audioFormat !== 1) {
    throw new Error(`Unsupported WAV format ${audioFormat} (need PCM). Re-encode with Acoustic Drop.`)
  }
  if (bitsPerSample !== 16 && bitsPerSample !== 8) {
    throw new Error(`Unsupported WAV bit depth ${bitsPerSample}`)
  }
  if (sampleRate !== SAMPLE_RATE) {
    // Still accept — modem tolerates slight rate error poorly, so warn via throw for big mismatch
    if (Math.abs(sampleRate - SAMPLE_RATE) > 100) {
      throw new Error(`WAV sample rate ${sampleRate} Hz unsupported (need ${SAMPLE_RATE})`)
    }
  }

  const frameBytes = channels * (bitsPerSample / 8)
  const frames = Math.floor(dataSize / frameBytes)
  const out = new Float32Array(frames)

  if (bitsPerSample === 16) {
    for (let i = 0; i < frames; i++) {
      let sum = 0
      for (let c = 0; c < channels; c++) {
        const v = view.getInt16(dataOffset + (i * channels + c) * 2, true)
        sum += v < 0 ? v / 0x8000 : v / 0x7fff
      }
      out[i] = sum / channels
    }
  } else {
    for (let i = 0; i < frames; i++) {
      let sum = 0
      for (let c = 0; c < channels; c++) {
        const v = bytes[dataOffset + i * channels + c]!
        sum += (v - 128) / 128
      }
      out[i] = sum / channels
    }
  }
  return out
}

export function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  a.click()
  URL.revokeObjectURL(url)
}
