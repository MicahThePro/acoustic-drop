/// <reference lib="webworker" />
/**
 * Off-main-thread encode/decode so long audio files don't freeze the UI.
 * WAV PCM parse can happen on either side; this worker does modem + WAV pack.
 */
import { encodeFileBytesToAudio } from '../audio/encodeCore'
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
      audio: ArrayBuffer
      mime: string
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
      const result = await encodeFileBytesToAudio(
        new Uint8Array(msg.bytes),
        msg.name,
        msg.mime,
        (p) => report(p.ratio, p.message),
      )
      const buf = await result.blob.arrayBuffer()
      const out: WorkerOut = {
        type: 'encode-done',
        id: msg.id,
        audio: buf,
        mime: result.blob.type || 'audio/wav',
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
