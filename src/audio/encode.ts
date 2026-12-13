import { MAX_FILE_BYTES, assertFileSize } from './protocol'
import { encodeFileBytesToMp3, type EncodeProgress } from './encodeCore'

export type { EncodeProgress }

/**
 * Encode any file into an Acoustic Drop MP3 (tones only in the file — never played).
 * Prefer {@link encodeFileInWorker} from the UI for long files.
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

  return encodeFileBytesToMp3(
    data,
    file.name || 'file.bin',
    file.type || 'application/octet-stream',
    onProgress,
  )
}
