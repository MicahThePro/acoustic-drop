import { SAMPLE_RATE } from './protocol'

export type ChannelOpts = {
  /** Additive white Gaussian noise relative to RMS (0 = clean). */
  noise?: number
  /** Soft clip drive (>1 adds speaker-like distortion). */
  drive?: number
  /** Mild band-limit (biquad-ish one-pole LPF cutoff Hz). */
  lowpassHz?: number
  /** One-pole HPF to mimic mic rumble filter. */
  highpassHz?: number
  /** Fractional sample clock skew (e.g. 1.002). */
  clockSkew?: number
  /** Extra leading silence (seconds) as if AGC was adjusting. */
  leadSilence?: number
  seed?: number
}

function mulberry32(seed: number) {
  let a = seed >>> 0
  return () => {
    a |= 0
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

function gauss(rand: () => number): number {
  // Box-Muller
  const u = Math.max(1e-9, rand())
  const v = rand()
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v)
}

/**
 * Approximate a quiet-room speaker→mic path for offline testing:
 * band-limit, noise, soft clip, mild clock skew, AGC-ish lead-in.
 */
export function simulateSpeakerMic(
  input: Float32Array,
  opts: ChannelOpts = {},
): Float32Array {
  const {
    noise = 0.04,
    drive = 1.35,
    lowpassHz = 3800,
    highpassHz = 300,
    clockSkew = 1.0015,
    leadSilence = 0.05,
    seed = 42,
  } = opts
  const rand = mulberry32(seed)

  // Clock skew via resample.
  const skewedLen = Math.floor(input.length / clockSkew)
  const skewed = new Float32Array(skewedLen)
  for (let i = 0; i < skewedLen; i++) {
    const src = i * clockSkew
    const i0 = Math.floor(src)
    const i1 = Math.min(i0 + 1, input.length - 1)
    const t = src - i0
    skewed[i] = input[i0]! * (1 - t) + input[i1]! * t
  }

  // One-pole HPF + LPF.
  const hp = Math.exp((-2 * Math.PI * highpassHz) / SAMPLE_RATE)
  const lp = Math.exp((-2 * Math.PI * lowpassHz) / SAMPLE_RATE)
  let hpPrev = 0
  let hpOut = 0
  let lpOut = 0
  const filtered = new Float32Array(skewed.length)
  for (let i = 0; i < skewed.length; i++) {
    const x = skewed[i]!
    hpOut = hp * (hpOut + x - hpPrev)
    hpPrev = x
    lpOut = lpOut + (1 - lp) * (hpOut - lpOut)
    filtered[i] = lpOut
  }

  let rms = 0
  for (let i = 0; i < filtered.length; i++) rms += filtered[i]! * filtered[i]!
  rms = Math.sqrt(rms / Math.max(1, filtered.length)) || 1

  const out = new Float32Array(
    filtered.length + Math.floor(SAMPLE_RATE * leadSilence),
  )
  const offset = Math.floor(SAMPLE_RATE * leadSilence)
  for (let i = 0; i < filtered.length; i++) {
    let v = (filtered[i]! / rms) * 0.35
    // Soft clip (speaker/mic nonlinearity)
    v = Math.tanh(v * drive)
    v += gauss(rand) * noise * 0.35
    out[offset + i] = Math.max(-1, Math.min(1, v))
  }
  return out
}
