import {
  CARRIERS,
  CARRIER_COUNT,
  SAMPLE_RATE,
  SAMPLES_PER_SYMBOL,
  buildFrame,
  fullSlotStream,
} from './protocol'

function raisedCosine(i: number, n: number, ramp: number): number {
  if (i < ramp) {
    return 0.5 - 0.5 * Math.cos((Math.PI * i) / ramp)
  }
  if (i > n - ramp) {
    const j = n - 1 - i
    return 0.5 - 0.5 * Math.cos((Math.PI * j) / ramp)
  }
  return 1
}

/** Synthesize mono PCM (−1..1) with parallel multi-carrier tones. */
export function encodeTextToSamples(text: string): Float32Array {
  const { frame } = buildFrame(text)
  const slots = fullSlotStream(frame)
  const ramp = Math.min(48, Math.floor(SAMPLES_PER_SYMBOL / 6))
  const total = slots.length * SAMPLES_PER_SYMBOL
  const samples = new Float32Array(total)
  // Equal power across carriers; leave headroom for constructive peaks.
  const amp = 0.55 / Math.sqrt(CARRIER_COUNT)
  const phases = new Float64Array(CARRIER_COUNT)

  for (let s = 0; s < slots.length; s++) {
    const slot = slots[s]!
    const offset = s * SAMPLES_PER_SYMBOL
    const omegas = new Float64Array(CARRIER_COUNT)
    for (let c = 0; c < CARRIER_COUNT; c++) {
      const freq = CARRIERS[c]![slot[c]!]!
      omegas[c] = (2 * Math.PI * freq) / SAMPLE_RATE
    }
    for (let i = 0; i < SAMPLES_PER_SYMBOL; i++) {
      const env = raisedCosine(i, SAMPLES_PER_SYMBOL, ramp)
      let sum = 0
      for (let c = 0; c < CARRIER_COUNT; c++) {
        sum += Math.sin(phases[c]!) * amp * env
        phases[c]! += omegas[c]!
        if (phases[c]! > Math.PI * 2) phases[c]! -= Math.PI * 2
      }
      samples[offset + i] = sum
    }
  }

  // Short silence so decoders settle / players don't clip the last slot.
  const tail = new Float32Array(samples.length + Math.floor(SAMPLE_RATE * 0.05))
  tail.set(samples, 0)
  return tail
}

export function samplesToAudioBuffer(
  samples: Float32Array,
  ctx: AudioContext | OfflineAudioContext = new OfflineAudioContext(
    1,
    samples.length,
    SAMPLE_RATE,
  ),
): AudioBuffer {
  const buffer = ctx.createBuffer(1, samples.length, SAMPLE_RATE)
  buffer.copyToChannel(new Float32Array(samples), 0)
  return buffer
}

export async function encodeTextToAudioBuffer(text: string): Promise<AudioBuffer> {
  const samples = encodeTextToSamples(text)
  const offline = new OfflineAudioContext(1, samples.length, SAMPLE_RATE)
  return samplesToAudioBuffer(samples, offline)
}
