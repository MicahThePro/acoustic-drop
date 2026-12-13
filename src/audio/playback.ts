import { SAMPLE_RATE } from './protocol'
import { samplesToAudioBuffer } from './encode'

let sharedCtx: AudioContext | null = null

export function getAudioContext(): AudioContext {
  if (!sharedCtx || sharedCtx.state === 'closed') {
    sharedCtx = new AudioContext({ sampleRate: SAMPLE_RATE })
  }
  return sharedCtx
}

export async function playSamples(
  samples: Float32Array,
  onEnded?: () => void,
): Promise<{ stop: () => void }> {
  const ctx = getAudioContext()
  if (ctx.state === 'suspended') await ctx.resume()
  const buffer = samplesToAudioBuffer(samples, ctx)
  const source = ctx.createBufferSource()
  source.buffer = buffer
  const gain = ctx.createGain()
  gain.gain.value = 1
  source.connect(gain)
  gain.connect(ctx.destination)
  source.onended = () => onEnded?.()
  source.start()
  return {
    stop: () => {
      try {
        source.stop()
      } catch {
        /* already stopped */
      }
    },
  }
}
