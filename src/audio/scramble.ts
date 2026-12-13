import { CARRIER_COUNT, TONE_POOL, TONES_PER_CARRIER } from './protocol'

export function mulberry32(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a |= 0
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

export function seedFromNonce(nonce: Uint8Array): number {
  let s = 0x811c9dc5
  for (let i = 0; i < nonce.length; i++) {
    s ^= nonce[i]!
    s = Math.imul(s, 0x01000193)
  }
  return s >>> 0
}

/**
 * Build 8×4-FSK alphabets from a nonce-permuted tone pool.
 *
 * - Each carrier gets 4 stride-picked tones (~1600 Hz apart).
 * - Per-carrier stride rotation so identical symbol indices never land on
 *   adjacent pool tones at the same time (kills preamble crosstalk).
 * - Carrier + symbol label permutations obfuscate the mapping.
 */
export function carrierAlphabets(nonce: Uint8Array): number[][] {
  const rand = mulberry32(seedFromNonce(nonce) ^ 0xa5a5a5a5)
  const ordered = [...TONE_POOL].sort((a, b) => a - b)

  const carrierOrder = Array.from({ length: CARRIER_COUNT }, (_, i) => i)
  for (let i = carrierOrder.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1))
    const t = carrierOrder[i]!
    carrierOrder[i] = carrierOrder[j]!
    carrierOrder[j] = t
  }

  const alphabets: number[][] = Array.from({ length: CARRIER_COUNT }, () => [])
  for (let c = 0; c < CARRIER_COUNT; c++) {
    const phys = carrierOrder[c]!
    const rot = Math.floor(rand() * TONES_PER_CARRIER)
    const labelPerm = [0, 1, 2, 3]
    for (let i = labelPerm.length - 1; i > 0; i--) {
      const j = Math.floor(rand() * (i + 1))
      const t = labelPerm[i]!
      labelPerm[i] = labelPerm[j]!
      labelPerm[j] = t
    }
    const row: number[] = [0, 0, 0, 0]
    for (let s = 0; s < TONES_PER_CARRIER; s++) {
      const stride = (s + rot) % TONES_PER_CARRIER
      const label = labelPerm[s]!
      row[label] = ordered[phys + stride * CARRIER_COUNT]!
    }
    alphabets[c] = row
  }
  return alphabets
}

/** XOR obfuscation keystream (concealment for casual inspection — not strong crypto). */
export function scrambleBytes(data: Uint8Array, nonce: Uint8Array, counterStart = 0): Uint8Array {
  const out = new Uint8Array(data.length)
  const rand = mulberry32(seedFromNonce(nonce) ^ (counterStart * 0x9e3779b9))
  for (let i = 0; i < data.length; i++) {
    const k = (Math.floor(rand() * 256) ^ ((counterStart + i) & 0xff)) & 0xff
    out[i] = data[i]! ^ k
  }
  return out
}

export function descrambleBytes(
  data: Uint8Array,
  nonce: Uint8Array,
  counterStart = 0,
): Uint8Array {
  return scrambleBytes(data, nonce, counterStart)
}

export function interleaveSlots(slots: number[][], nonce: Uint8Array): number[][] {
  if (slots.length <= 1) return slots
  const order = slots.map((_, i) => i)
  const rand = mulberry32(seedFromNonce(nonce) ^ 0xc0ffee)
  for (let i = order.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1))
    const t = order[i]!
    order[i] = order[j]!
    order[j] = t
  }
  return order.map((i) => slots[i]!)
}

export function deinterleaveSlots(slots: number[][], nonce: Uint8Array): number[][] {
  if (slots.length <= 1) return slots
  const order = slots.map((_, i) => i)
  const rand = mulberry32(seedFromNonce(nonce) ^ 0xc0ffee)
  for (let i = order.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1))
    const t = order[i]!
    order[i] = order[j]!
    order[j] = t
  }
  const out: number[][] = new Array(slots.length)
  for (let i = 0; i < order.length; i++) out[order[i]!] = slots[i]!
  return out
}
