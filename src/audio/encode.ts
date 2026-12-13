import {
  FREQUENCIES,
  SAMPLE_RATE,
  SAMPLES_PER_SYMBOL,
  buildFrame,
  fullSymbolStream,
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

/** Synthesize mono PCM (−1..1) for robust single-carrier 4-FSK. */
export function encodeTextToSamples(text: string): Float32Array {
  const { frame } = buildFrame(text)
  const symbols = fullSymbolStream(frame)
  // Longer ramps reduce clicks and help after speaker→mic / MP3.
  const ramp = Math.min(160, Math.floor(SAMPLES_PER_SYMBOL / 5))
  const total = symbols.length * SAMPLES_PER_SYMBOL
  const samples = new Float32Array(total)
  let phase = 0
  const amp = 0.78

  for (let s = 0; s < symbols.length; s++) {
    const freq = FREQUENCIES[symbols[s]!]!
    const omega = (2 * Math.PI * freq) / SAMPLE_RATE
    const offset = s * SAMPLES_PER_SYMBOL
    for (let i = 0; i < SAMPLES_PER_SYMBOL; i++) {
      const env = raisedCosine(i, SAMPLES_PER_SYMBOL, ramp)
      samples[offset + i] = Math.sin(phase) * env * amp
      phase += omega
      if (phase > Math.PI * 2) phase -= Math.PI * 2
    }
  }

  // Lead-in silence for AGC + short tail so last symbols aren't clipped.
  const lead = Math.floor(SAMPLE_RATE * 0.08)
  const tail = Math.floor(SAMPLE_RATE * 0.12)
  const out = new Float32Array(lead + samples.length + tail)
  out.set(samples, lead)
  return out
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
