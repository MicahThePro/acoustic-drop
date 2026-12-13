import {
  FREQUENCIES,
  SAMPLE_RATE,
  DEFAULT_MODE,
  type TransferMode,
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

/** Synthesize mono PCM (−1..1). Defaults to robust mode for real rooms. */
export function encodeTextToSamples(
  text: string,
  modeId: TransferMode = DEFAULT_MODE,
): Float32Array {
  const { frame, mode } = buildFrame(text, modeId)
  const symbols = fullSymbolStream(frame, mode)
  const sps = mode.samplesPerSymbol
  const ramp = Math.min(220, Math.floor(sps / 4))
  const samples = new Float32Array(symbols.length * sps)
  let phase = 0
  const amp = 0.82

  for (let s = 0; s < symbols.length; s++) {
    const freq = FREQUENCIES[symbols[s]!]!
    const omega = (2 * Math.PI * freq) / SAMPLE_RATE
    const offset = s * sps
    for (let i = 0; i < sps; i++) {
      const env = raisedCosine(i, sps, ramp)
      samples[offset + i] = Math.sin(phase) * env * amp
      phase += omega
      if (phase > Math.PI * 2) phase -= Math.PI * 2
    }
  }

  // Longer lead-in so phone AGC / noise gates settle before the preamble.
  const lead = Math.floor(SAMPLE_RATE * 0.15)
  const tail = Math.floor(SAMPLE_RATE * 0.15)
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

export async function encodeTextToAudioBuffer(
  text: string,
  modeId: TransferMode = DEFAULT_MODE,
): Promise<AudioBuffer> {
  const samples = encodeTextToSamples(text, modeId)
  const offline = new OfflineAudioContext(1, samples.length, SAMPLE_RATE)
  return samplesToAudioBuffer(samples, offline)
}
