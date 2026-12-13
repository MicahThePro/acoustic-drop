import type { DecodeProgress, DecodedFile } from './decode'
import type { EncodeProgress } from './encodeCore'
import { decodeAudioToFile } from './decode'
import { encodeFileToAudio } from './encode'
import { isWavBytes, readWavPcm } from './wav'

type WorkerOut =
  | { type: 'progress'; id: number; ratio: number; message: string }
  | { type: 'decode-done'; id: number; name: string; mime: string; data: ArrayBuffer }
  | {
      type: 'encode-done'
      id: number
      audio: ArrayBuffer
      mime: string
      durationSec: number
      nonceHex: string
    }
  | { type: 'error'; id: number; message: string }

let worker: Worker | null = null
let nextId = 1

function getWorker(): Worker | null {
  if (typeof Worker === 'undefined') return null
  if (worker) return worker
  try {
    worker = new Worker(new URL('../workers/modemWorker.ts', import.meta.url), {
      type: 'module',
    })
    return worker
  } catch {
    return null
  }
}

function runWorkerTask<T>(
  post: (w: Worker, id: number) => void,
  onProgress: ((ratio: number, message: string) => void) | undefined,
  resolveMsg: (msg: WorkerOut) => T | undefined,
): Promise<T> {
  const w = getWorker()
  if (!w) return Promise.reject(new Error('no-worker'))
  const id = nextId++
  return new Promise<T>((resolve, reject) => {
    const onMessage = (ev: MessageEvent<WorkerOut>) => {
      const msg = ev.data
      if (msg.id !== id) return
      if (msg.type === 'progress') {
        onProgress?.(msg.ratio, msg.message)
        return
      }
      w.removeEventListener('message', onMessage)
      w.removeEventListener('error', onError)
      if (msg.type === 'error') {
        reject(new Error(msg.message))
        return
      }
      const result = resolveMsg(msg)
      if (result === undefined) reject(new Error('Unexpected worker response'))
      else resolve(result)
    }
    const onError = (e: ErrorEvent) => {
      w.removeEventListener('message', onMessage)
      w.removeEventListener('error', onError)
      reject(e.error instanceof Error ? e.error : new Error(e.message || 'Worker crashed'))
    }
    w.addEventListener('message', onMessage)
    w.addEventListener('error', onError)
    post(w, id)
  })
}

/**
 * Decode audio file: WAV→PCM on any thread (manual parse); modem work in Worker.
 * Legacy MP3 falls back to full main-thread path (Web Audio).
 */
export async function decodeAudioInWorker(
  file: File,
  onProgress?: (p: DecodeProgress) => void,
): Promise<DecodedFile> {
  const w = getWorker()
  const bytes = new Uint8Array(await file.arrayBuffer())

  if (!w || !isWavBytes(bytes)) {
    return decodeAudioToFile(bytes, onProgress)
  }

  onProgress?.({ phase: 'audio', ratio: 0.05, message: 'Parsing WAV PCM…' })
  let pcm: Float32Array
  try {
    pcm = readWavPcm(bytes)
  } catch {
    return decodeAudioToFile(bytes, onProgress)
  }
  onProgress?.({
    phase: 'audio',
    ratio: 0.12,
    message: `Handing ${(pcm.length / 44100 / 60).toFixed(1)} min PCM to worker…`,
  })

  try {
    return await runWorkerTask<DecodedFile>(
      (worker, id) => {
        worker.postMessage({ type: 'decode-pcm', id, pcm }, [pcm.buffer])
      },
      (ratio, message) => {
        onProgress?.({
          phase: ratio >= 0.95 ? 'done' : ratio >= 0.75 ? 'assemble' : 'demod',
          ratio,
          message,
        })
      },
      (msg) => {
        if (msg.type !== 'decode-done') return undefined
        return {
          name: msg.name,
          mime: msg.mime,
          data: new Uint8Array(msg.data),
        }
      },
    )
  } catch {
    return decodeAudioToFile(file, onProgress)
  }
}

/** @deprecated alias */
export const decodeMp3InWorker = decodeAudioInWorker

/** Encode file → WAV in a Worker when available. */
export async function encodeFileInWorker(
  file: File,
  onProgress?: (p: EncodeProgress) => void,
): Promise<{ blob: Blob; durationSec: number; nonceHex: string }> {
  const w = getWorker()
  if (!w) {
    return encodeFileToAudio(file, onProgress)
  }

  onProgress?.({ phase: 'read', ratio: 0.02, message: 'Reading file into memory…' })
  let bytes: ArrayBuffer
  try {
    bytes = await file.arrayBuffer()
  } catch {
    throw new Error(
      'Could not load this file into memory. Try a smaller file — browsers often cannot hold multi‑hundred‑MB buffers.',
    )
  }

  try {
    return await runWorkerTask(
      (worker, id) => {
        worker.postMessage(
          {
            type: 'encode-bytes',
            id,
            bytes,
            name: file.name || 'file.bin',
            mime: file.type || 'application/octet-stream',
          },
          [bytes],
        )
      },
      (ratio, message) => {
        const phase: EncodeProgress['phase'] =
          ratio >= 1 ? 'done' : ratio >= 0.65 ? 'pack' : ratio >= 0.28 ? 'modulate' : 'read'
        onProgress?.({ phase, ratio, message })
      },
      (msg) => {
        if (msg.type !== 'encode-done') return undefined
        return {
          blob: new Blob([msg.audio], { type: msg.mime || 'audio/wav' }),
          durationSec: msg.durationSec,
          nonceHex: msg.nonceHex,
        }
      },
    )
  } catch {
    return encodeFileToAudio(file, onProgress)
  }
}
