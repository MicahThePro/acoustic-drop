import {
  CARRIER_COUNT,
  PREAMBLE,
  SAMPLE_RATE,
  SAMPLES_PER_SYMBOL,
  SOF,
  BITS_PER_SLOT,
  bytesToSlots,
  slotsToBytes,
} from './protocol'
import {
  carrierAlphabets,
  deinterleaveSlots,
  interleaveSlots,
} from './scramble'

function raisedCosine(i: number, n: number, ramp: number): number {
  if (i < ramp) return 0.5 - 0.5 * Math.cos((Math.PI * i) / ramp)
  if (i > n - ramp) {
    const j = n - 1 - i
    return 0.5 - 0.5 * Math.cos((Math.PI * j) / ramp)
  }
  return 1
}

function goertzelPower(
  samples: Float32Array,
  offset: number,
  length: number,
  freq: number,
): number {
  const k = Math.round((length * freq) / SAMPLE_RATE)
  const w = (2 * Math.PI * k) / length
  const cosine = Math.cos(w)
  const coeff = 2 * cosine
  let s0 = 0
  let s1 = 0
  let s2 = 0
  const skip = Math.floor(length * 0.12)
  const from = offset + skip
  const to = Math.min(samples.length, offset + length - skip)
  for (let i = from; i < to; i++) {
    s0 = samples[i]! + coeff * s1 - s2
    s2 = s1
    s1 = s0
  }
  const real = s1 - s2 * cosine
  const imag = s2 * Math.sin(w)
  return real * real + imag * imag
}

function detectSlot(
  samples: Float32Array,
  offset: number,
  alphabets: number[][],
): number[] {
  const symbols: number[] = []
  for (let c = 0; c < CARRIER_COUNT; c++) {
    const tones = alphabets[c]!
    const powers = tones.map((f) => goertzelPower(samples, offset, SAMPLES_PER_SYMBOL, f))
    let best = 0
    for (let i = 1; i < powers.length; i++) {
      if (powers[i]! > powers[best]!) best = i
    }
    symbols.push(best)
  }
  return symbols
}

/** Soft preamble score: reward expected tones over runners-up (beats false locks). */
function preambleScore(
  samples: Float32Array,
  offset: number,
  alphabets: number[][],
): number {
  let score = 0
  for (let i = 0; i < PREAMBLE.length; i++) {
    const expected = PREAMBLE[i]!
    const off = offset + i * SAMPLES_PER_SYMBOL
    if (off + SAMPLES_PER_SYMBOL > samples.length) return -Infinity
    for (let c = 0; c < CARRIER_COUNT; c++) {
      const tones = alphabets[c]!
      const powers = tones.map((f) => goertzelPower(samples, off, SAMPLES_PER_SYMBOL, f))
      const want = powers[expected]!
      let other = 0
      for (let s = 0; s < powers.length; s++) {
        if (s === expected) continue
        if (powers[s]! > other) other = powers[s]!
      }
      score += want - other
    }
  }
  return score
}

/** Modulate a full wire byte buffer to mono PCM (includes preamble/SOF). */
export function modulateWireBytes(wire: Uint8Array, nonce: Uint8Array): Float32Array {
  const alphabets = carrierAlphabets(nonce)
  let dataSlots = bytesToSlots(wire)
  dataSlots = interleaveSlots(dataSlots, nonce)
  const control: number[][] = [
    ...PREAMBLE.map((s) => Array.from({ length: CARRIER_COUNT }, () => s)),
    ...SOF.map((s) => Array.from({ length: CARRIER_COUNT }, () => s)),
  ]
  const slots = [...control, ...dataSlots]
  const ramp = Math.min(80, Math.floor(SAMPLES_PER_SYMBOL / 5))
  const amp = 0.58 / Math.sqrt(CARRIER_COUNT)
  const samples = new Float32Array(slots.length * SAMPLES_PER_SYMBOL)
  const phases = new Float64Array(CARRIER_COUNT)

  for (let si = 0; si < slots.length; si++) {
    const slot = slots[si]!
    const offset = si * SAMPLES_PER_SYMBOL
    const omegas = new Float64Array(CARRIER_COUNT)
    for (let c = 0; c < CARRIER_COUNT; c++) {
      omegas[c] = (2 * Math.PI * alphabets[c]![slot[c]!]!) / SAMPLE_RATE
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

  const lead = Math.floor(SAMPLE_RATE * 0.04)
  const tail = Math.floor(SAMPLE_RATE * 0.06)
  const out = new Float32Array(lead + samples.length + tail)
  out.set(samples, lead)
  return out
}

export function demodulateToWireBytes(
  samples: Float32Array,
  nonce: Uint8Array,
  wireByteLength: number,
): Uint8Array {
  const alphabets = carrierAlphabets(nonce)
  const needDataSlots = Math.ceil((wireByteLength * 8) / BITS_PER_SLOT)
  const needSlots = PREAMBLE.length + SOF.length + needDataSlots
  if (samples.length < needSlots * SAMPLES_PER_SYMBOL) {
    throw new Error('Audio too short for declared payload')
  }

  const step = Math.max(2, Math.floor(SAMPLES_PER_SYMBOL / 16))
  const searchEnd = Math.max(0, samples.length - needSlots * SAMPLES_PER_SYMBOL)
  let bestOffset = 0
  let bestScore = -Infinity

  for (let offset = 0; offset <= searchEnd; offset += step) {
    const score = preambleScore(samples, offset, alphabets)
    if (score > bestScore) {
      bestScore = score
      bestOffset = offset
    }
  }
  if (!Number.isFinite(bestScore) || bestScore <= 0) {
    throw new Error('Could not sync to Acoustic Drop signal in this MP3')
  }

  let refined = bestOffset
  let refinedScore = bestScore
  for (
    let offset = Math.max(0, bestOffset - step * 2);
    offset <= bestOffset + step * 2;
    offset++
  ) {
    const score = preambleScore(samples, offset, alphabets)
    if (score > refinedScore) {
      refinedScore = score
      refined = offset
    }
  }

  const stream: number[][] = []
  for (let i = 0; i < needSlots + 2; i++) {
    const off = refined + i * SAMPLES_PER_SYMBOL
    if (off + SAMPLES_PER_SYMBOL > samples.length) break
    stream.push(detectSlot(samples, off, alphabets))
  }

  let sofAt = -1
  for (let i = 0; i <= stream.length - SOF.length; i++) {
    let ok = true
    for (let j = 0; j < SOF.length; j++) {
      const got = stream[i + j]!
      const expected = SOF[j]!
      let hits = 0
      for (const g of got) if (g === expected) hits++
      if (hits < CARRIER_COUNT - 1) {
        ok = false
        break
      }
    }
    if (ok) {
      sofAt = i
      break
    }
  }
  if (sofAt < 0) throw new Error('Missing start-of-frame marker')

  let dataSlots = stream.slice(sofAt + SOF.length, sofAt + SOF.length + needDataSlots)
  if (dataSlots.length < needDataSlots) throw new Error('Incomplete data after sync')
  dataSlots = deinterleaveSlots(dataSlots, nonce)
  return slotsToBytes(dataSlots, wireByteLength)
}
