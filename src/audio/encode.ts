import { MAX_FILE_BYTES, assertFileSize } from './protocol'
import { encodeFileBytesToAudio, type EncodeProgress } from './encodeCore'

export type { EncodeProgress }

/**
 * Encode any file into an Acoustic Drop WAV (PCM tones — never played).
 * Prefer {@link encodeFileInWorker} from the UI for long files.
 */
export async function encodeFileToAudio(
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

  return encodeFileBytesToAudio(
    data,
    file.name || 'file.bin',
    file.type || 'application/octet-stream',
    onProgress,
  )
}

/** @deprecated alias kept for older imports */
export const encodeFileToMp3 = encodeFileToAudio
