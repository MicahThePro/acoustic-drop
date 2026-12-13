import type { DecodeProgress, DecodedFile } from './decode'
import type { EncodeProgress } from './encodeCore'
import { decodeMp3ToFile } from './decode'
import { encodeFileToMp3 } from './encode'

type WorkerOut =
  | { type: 'progress'; id: number; ratio: number; message: string }
  | { type: 'decode-done'; id: number; name: string; mime: string; data: ArrayBuffer }
  | {
      type: 'encode-done'
      id: number
      mp3: ArrayBuffer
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

/** Decode MP3: PCM on main thread (Web Audio), modem work in a Worker when available. */
export async function decodeMp3InWorker(
  file: File,
  onProgress?: (p: DecodeProgress) => void,
): Promise<DecodedFile> {
  const w = getWorker()
  if (!w) {
    return decodeMp3ToFile(file, onProgress)
  }

  onProgress?.({ phase: 'audio', ratio: 0.02, message: 'Decoding MP3 to PCM…' })
  let pcm: Float32Array
  try {
    const ctx = new AudioContext({ sampleRate: 44100 })
    try {
      const buf = await file.arrayBuffer()
      const audio = await ctx.decodeAudioData(buf.slice(0))
      onProgress?.({
        phase: 'audio',
        ratio: 0.12,
        message: `Handing ${(audio.duration / 60).toFixed(1)} min PCM to worker…`,
      })
      if (audio.numberOfChannels === 1) {
        pcm = new Float32Array(audio.getChannelData(0))
      } else {
        pcm = new Float32Array(audio.length)
        for (let c = 0; c < audio.numberOfChannels; c++) {
          const ch = audio.getChannelData(c)
          for (let i = 0; i < pcm.length; i++) pcm[i]! += ch[i]! / audio.numberOfChannels
        }
      }
    } finally {
      await ctx.close().catch(() => undefined)
    }
  } catch (e) {
    // Fallback: full decode on main thread.
    return decodeMp3ToFile(file, onProgress)
  }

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
    // Worker failed after PCM transfer — re-decode from file on main thread.
    return decodeMp3ToFile(file, onProgress)
  }
}

/** Encode file bytes in a Worker when available. */
export async function encodeFileInWorker(
  file: File,
  onProgress?: (p: EncodeProgress) => void,
): Promise<{ blob: Blob; durationSec: number; nonceHex: string }> {
  const w = getWorker()
  if (!w) {
    return encodeFileToMp3(file, onProgress)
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
          ratio >= 1 ? 'done' : ratio >= 0.65 ? 'mp3' : ratio >= 0.28 ? 'modulate' : 'read'
        onProgress?.({ phase, ratio, message })
      },
      (msg) => {
        if (msg.type !== 'encode-done') return undefined
        return {
          blob: new Blob([msg.mp3], { type: 'audio/mpeg' }),
          durationSec: msg.durationSec,
          nonceHex: msg.nonceHex,
        }
      },
    )
  } catch {
    // Bytes were transferred — must re-read file for fallback.
    return encodeFileToMp3(file, onProgress)
  }
}
