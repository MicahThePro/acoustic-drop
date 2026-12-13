export type MicSession = {
  stream: MediaStream
  context: AudioContext
  sampleRate: number
  stop: () => void
  getSamples: () => Float32Array
  clear: () => void
}

/**
 * Capture raw PCM from the microphone for live Acoustic Drop decoding.
 * echoCancellation/noiseSuppression off so modem tones survive.
 */
export async function startMicCapture(): Promise<MicSession> {
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: {
      echoCancellation: false,
      noiseSuppression: false,
      autoGainControl: false,
      channelCount: 1,
    },
  })

  const context = new AudioContext()
  if (context.state === 'suspended') await context.resume()

  const source = context.createMediaStreamSource(stream)
  const chunks: Float32Array[] = []
  let total = 0
  const MAX_SAMPLES = context.sampleRate * 90 // ~90s ring

  // ScriptProcessor remains the most portable PCM tap without a worklet file.
  const processor = context.createScriptProcessor(4096, 1, 1)
  processor.onaudioprocess = (ev) => {
    const input = ev.inputBuffer.getChannelData(0)
    const copy = new Float32Array(input.length)
    copy.set(input)
    chunks.push(copy)
    total += copy.length
    while (total > MAX_SAMPLES && chunks.length > 1) {
      const dropped = chunks.shift()
      if (dropped) total -= dropped.length
    }
  }

  const silent = context.createGain()
  silent.gain.value = 0
  source.connect(processor)
  processor.connect(silent)
  silent.connect(context.destination)

  return {
    stream,
    context,
    sampleRate: context.sampleRate,
    getSamples: () => {
      const out = new Float32Array(total)
      let o = 0
      for (const c of chunks) {
        out.set(c, o)
        o += c.length
      }
      return out
    },
    clear: () => {
      chunks.length = 0
      total = 0
    },
    stop: () => {
      processor.onaudioprocess = null
      try {
        processor.disconnect()
        source.disconnect()
        silent.disconnect()
      } catch {
        /* ignore */
      }
      stream.getTracks().forEach((t) => t.stop())
      void context.close()
    },
  }
}
