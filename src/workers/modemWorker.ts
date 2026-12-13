/// <reference lib="webworker" />
/**
 * Off-main-thread encode/decode so long MP3s don't freeze the UI.
 * MP3→PCM still uses AudioContext on the main thread (not available in workers);
 * this worker takes PCM (decode) or file bytes (encode) and does the heavy modem work.
 */
import { encodeFileBytesToMp3 } from '../audio/encodeCore'
import { decodePcmToFile } from '../audio/decode'

export type WorkerIn =
  | {
      type: 'decode-pcm'
      id: number
      pcm: Float32Array
    }
  | {
      type: 'encode-bytes'
      id: number
      bytes: ArrayBuffer
      name: string
      mime: string
    }

export type WorkerOut =
  | { type: 'progress'; id: number; ratio: number; message: string }
  | {
      type: 'decode-done'
      id: number
      name: string
      mime: string
      data: ArrayBuffer
    }
  | {
      type: 'encode-done'
      id: number
      mp3: ArrayBuffer
      durationSec: number
      nonceHex: string
    }
  | { type: 'error'; id: number; message: string }

const ctx: DedicatedWorkerGlobalScope = self as unknown as DedicatedWorkerGlobalScope

ctx.onmessage = async (ev: MessageEvent<WorkerIn>) => {
  const msg = ev.data
  const report = (ratio: number, message: string) => {
    const out: WorkerOut = { type: 'progress', id: msg.id, ratio, message }
    ctx.postMessage(out)
  }

  try {
    if (msg.type === 'decode-pcm') {
      const recovered = await decodePcmToFile(msg.pcm, (p) => report(p.ratio, p.message))
      const copy = new Uint8Array(recovered.data).buffer as ArrayBuffer
      const out: WorkerOut = {
        type: 'decode-done',
        id: msg.id,
        name: recovered.name,
        mime: recovered.mime,
        data: copy,
      }
      ctx.postMessage(out, [copy])
      return
    }

    if (msg.type === 'encode-bytes') {
      const result = await encodeFileBytesToMp3(
        new Uint8Array(msg.bytes),
        msg.name,
        msg.mime,
        (p) => report(p.ratio, p.message),
      )
      const buf = await result.blob.arrayBuffer()
      const out: WorkerOut = {
        type: 'encode-done',
        id: msg.id,
        mp3: buf,
        durationSec: result.durationSec,
        nonceHex: result.nonceHex,
      }
      ctx.postMessage(out, [buf])
    }
  } catch (e) {
    const out: WorkerOut = {
      type: 'error',
      id: msg.id,
      message: e instanceof Error ? e.message : 'Worker failed',
    }
    ctx.postMessage(out)
  }
}
