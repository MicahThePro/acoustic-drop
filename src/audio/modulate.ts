import {
  CARRIER_COUNT,
  PREAMBLE,
  SAMPLE_RATE,
  SAMPLES_PER_SYMBOL,
  SOF,
  BITS_PER_SLOT,
  TONE_POOL,
  TONES_PER_CARRIER,
  bytesToSlots,
  slotsToBytes,
} from './protocol'
import { carrierAlphabets } from './scramble'

/** Lead-in samples written by the modulator — sync should live near here. */
const LEAD_SAMPLES = Math.floor(SAMPLE_RATE * 0.04)
/** Only search this far past lead for MP3 encoder delay / padding. */
const SYNC_SEARCH_SAMPLES = Math.floor(SAMPLE_RATE * 2.5)
const SKIP_FRAC = 0.12

export type DemodProgress = {
  phase: 'sync' | 'slots' | 'done'
  ratio: number
  message: string
}

function raisedCosine(i: number, n: number, ramp: number): number {
  if (i < ramp) return 0.5 - 0.5 * Math.cos((Math.PI * i) / ramp)
  if (i > n - ramp) {
    const j = n - 1 - i
    return 0.5 - 0.5 * Math.cos((Math.PI * j) / ramp)
  }
  return 1
}

type GoertzelBank = {
  length: number
  skip: number
  coeffs: Float64Array
  cosines: Float64Array
  sines: Float64Array
  freqIndex: Map<number, number>
}

/** Precompute Goertzel coeffs for the fixed 32-tone pool (one window length). */
function buildToneBank(length: number): GoertzelBank {
  const n = TONE_POOL.length
  const coeffs = new Float64Array(n)
  const cosines = new Float64Array(n)
  const sines = new Float64Array(n)
  const freqIndex = new Map<number, number>()
  for (let t = 0; t < n; t++) {
    const freq = TONE_POOL[t]!
    freqIndex.set(freq, t)
    const k = Math.round((length * freq) / SAMPLE_RATE)
    const w = (2 * Math.PI * k) / length
    const cosine = Math.cos(w)
    coeffs[t] = 2 * cosine
    cosines[t] = cosine
    sines[t] = Math.sin(w)
  }
  return {
    length,
    skip: Math.floor(length * SKIP_FRAC),
    coeffs,
    cosines,
    sines,
    freqIndex,
  }
}

/**
 * Single-pass multi-tone Goertzel: one scan of the window → power for every pool tone.
 * Same math as per-tone Goertzel; far better cache behavior.
 */
function bankPowers(
  samples: Float32Array,
  offset: number,
  bank: GoertzelBank,
  out: Float64Array,
  s1: Float64Array,
  s2: Float64Array,
): void {
  const { length, skip, coeffs, cosines, sines } = bank
  const n = coeffs.length
  s1.fill(0)
  s2.fill(0)
  const from = offset + skip
  const to = Math.min(samples.length, offset + length - skip)
  for (let i = from; i < to; i++) {
    const x = samples[i]!
    for (let t = 0; t < n; t++) {
      const s0 = x + coeffs[t]! * s1[t]! - s2[t]!
      s2[t] = s1[t]!
      s1[t] = s0
    }
  }
  for (let t = 0; t < n; t++) {
    const real = s1[t]! - s2[t]! * cosines[t]!
    const imag = s2[t]! * sines[t]!
    out[t] = real * real + imag * imag
  }
}

type AlphabetMaps = {
  alphabets: number[][]
  /** alphabets[c][s] → index into TONE_POOL / bankPowers out */
  toneIdx: number[][]
}

function mapAlphabets(alphabets: number[][], bank: GoertzelBank): AlphabetMaps {
  const toneIdx: number[][] = []
  for (let c = 0; c < CARRIER_COUNT; c++) {
    const row: number[] = []
    for (let s = 0; s < TONES_PER_CARRIER; s++) {
      const idx = bank.freqIndex.get(alphabets[c]![s]!)
      if (idx === undefined) throw new Error('Tone missing from pool')
      row.push(idx)
    }
    toneIdx.push(row)
  }
  return { alphabets, toneIdx }
}

function detectSlotFromPowers(powers: Float64Array, maps: AlphabetMaps): number[] {
  const symbols: number[] = []
  for (let c = 0; c < CARRIER_COUNT; c++) {
    const idx = maps.toneIdx[c]!
    let best = 0
    let bestP = powers[idx[0]!]!
    for (let s = 1; s < TONES_PER_CARRIER; s++) {
      const p = powers[idx[s]!]!
      if (p > bestP) {
        bestP = p
        best = s
      }
    }
    symbols.push(best)
  }
  return symbols
}

function preambleScoreAt(
  samples: Float32Array,
  offset: number,
  bank: GoertzelBank,
  maps: AlphabetMaps,
  powers: Float64Array,
  s1: Float64Array,
  s2: Float64Array,
  symbolCount: number,
): number {
  let score = 0
  const n = Math.min(symbolCount, PREAMBLE.length)
  for (let i = 0; i < n; i++) {
    const expected = PREAMBLE[i]!
    const off = offset + i * SAMPLES_PER_SYMBOL
    if (off + SAMPLES_PER_SYMBOL > samples.length) return -Infinity
    bankPowers(samples, off, bank, powers, s1, s2)
    for (let c = 0; c < CARRIER_COUNT; c++) {
      const idx = maps.toneIdx[c]!
      const want = powers[idx[expected]!]!
      let other = 0
      for (let s = 0; s < TONES_PER_CARRIER; s++) {
        if (s === expected) continue
        const p = powers[idx[s]!]!
        if (p > other) other = p
      }
      score += want - other
    }
  }
  return score
}

/**
 * Bounded + hierarchical sync: coarse step on a short window, then sample-level refine.
 * Avoids O(audio_length) full-file preamble scans (critical for long MP3s).
 */
function findSyncOffset(
  samples: Float32Array,
  bank: GoertzelBank,
  maps: AlphabetMaps,
  needSlots: number,
  onProgress?: (p: DemodProgress) => void,
): number {
  const powers = new Float64Array(TONE_POOL.length)
  const s1 = new Float64Array(TONE_POOL.length)
  const s2 = new Float64Array(TONE_POOL.length)
  const minAudio = needSlots * SAMPLES_PER_SYMBOL
  const searchEnd = Math.min(
    Math.max(0, samples.length - minAudio),
    LEAD_SAMPLES + SYNC_SEARCH_SAMPLES,
  )

  // Coarse: large step, score only first 8 preamble symbols.
  const coarseStep = Math.max(8, Math.floor(SAMPLES_PER_SYMBOL / 4))
  let bestOffset = LEAD_SAMPLES
  let bestScore = -Infinity
  const coarseEnd = searchEnd
  const coarseSpan = Math.max(1, coarseEnd)
  for (let offset = 0; offset <= coarseEnd; offset += coarseStep) {
    const score = preambleScoreAt(samples, offset, bank, maps, powers, s1, s2, 8)
    if (score > bestScore) {
      bestScore = score
      bestOffset = offset
    }
    if (offset % (coarseStep * 32) === 0) {
      onProgress?.({
        phase: 'sync',
        ratio: 0.05 + 0.15 * (offset / coarseSpan),
        message: 'Syncing to tone preamble…',
      })
    }
  }

  // Medium: around coarse best, step = sps/16, full preamble.
  const medStep = Math.max(2, Math.floor(SAMPLES_PER_SYMBOL / 16))
  const medFrom = Math.max(0, bestOffset - coarseStep * 2)
  const medTo = Math.min(searchEnd, bestOffset + coarseStep * 2)
  for (let offset = medFrom; offset <= medTo; offset += medStep) {
    const score = preambleScoreAt(
      samples,
      offset,
      bank,
      maps,
      powers,
      s1,
      s2,
      PREAMBLE.length,
    )
    if (score > bestScore) {
      bestScore = score
      bestOffset = offset
    }
  }

  // Fine: sample-level around medium best.
  const fineFrom = Math.max(0, bestOffset - medStep * 2)
  const fineTo = Math.min(searchEnd, bestOffset + medStep * 2)
  for (let offset = fineFrom; offset <= fineTo; offset++) {
    const score = preambleScoreAt(
      samples,
      offset,
      bank,
      maps,
      powers,
      s1,
      s2,
      PREAMBLE.length,
    )
    if (score > bestScore) {
      bestScore = score
      bestOffset = offset
    }
  }

  if (!Number.isFinite(bestScore) || bestScore <= 0) {
    throw new Error('Could not sync to Acoustic Drop signal in this WAV')
  }
  // Prefer locks near the known lead-in when scores are close (avoids false early locks).
  const nearLead = LEAD_SAMPLES
  if (Math.abs(bestOffset - nearLead) > SAMPLES_PER_SYMBOL) {
    let leadBest = nearLead
    let leadBestScore = -Infinity
    for (
      let offset = Math.max(0, nearLead - medStep * 2);
      offset <= Math.min(searchEnd, nearLead + medStep * 2);
      offset++
    ) {
      const score = preambleScoreAt(
        samples,
        offset,
        bank,
        maps,
        powers,
        s1,
        s2,
        PREAMBLE.length,
      )
      if (score > leadBestScore) {
        leadBestScore = score
        leadBest = offset
      }
    }
    if (leadBestScore > 0 && leadBestScore >= bestScore * 0.85) {
      bestOffset = leadBest
      bestScore = leadBestScore
    }
  }
  onProgress?.({ phase: 'sync', ratio: 0.22, message: 'Preamble locked' })
  return bestOffset
}

function detectSlots(
  samples: Float32Array,
  startOffset: number,
  count: number,
  bank: GoertzelBank,
  maps: AlphabetMaps,
  onProgress?: (p: DemodProgress) => void,
  progressFrom = 0.25,
  progressTo = 0.9,
): number[][] {
  const powers = new Float64Array(TONE_POOL.length)
  const s1 = new Float64Array(TONE_POOL.length)
  const s2 = new Float64Array(TONE_POOL.length)
  const out: number[][] = []
  const reportEvery = Math.max(64, Math.floor(count / 100))
  for (let i = 0; i < count; i++) {
    const off = startOffset + i * SAMPLES_PER_SYMBOL
    if (off + SAMPLES_PER_SYMBOL > samples.length) break
    bankPowers(samples, off, bank, powers, s1, s2)
    out.push(detectSlotFromPowers(powers, maps))
    if (onProgress && i % reportEvery === 0) {
      const t = count <= 1 ? 1 : i / (count - 1)
      onProgress({
        phase: 'slots',
        ratio: progressFrom + (progressTo - progressFrom) * t,
        message: `Demodulating symbols ${i + 1}/${count}…`,
      })
    }
  }
  return out
}

function findSof(stream: number[][]): number {
  for (let i = 0; i <= stream.length - SOF.length; i++) {
    let ok = true
    for (let j = 0; j < SOF.length; j++) {
      const got = stream[i + j]!
      const expected = SOF[j]!
      // Require unanimous carrier agreement — SOF is short and must not false-trigger in data.
      for (const g of got) {
        if (g !== expected) {
          ok = false
          break
        }
      }
      if (!ok) break
    }
    if (ok) return i
  }
  return -1
}

/** Modulate a full wire byte buffer to mono PCM (includes preamble/SOF). */
export function modulateWireBytes(
  wire: Uint8Array,
  nonce: Uint8Array,
  onProgress?: (ratio: number, message: string) => void,
): Float32Array {
  const alphabets = carrierAlphabets(nonce)
  // v7: no slot interleave — header stays at the start of the data stream so
  // decode can read length progressively (critical for multi-minute WAVs).
  const dataSlots = bytesToSlots(wire)
  const control: number[][] = [
    ...PREAMBLE.map((s) => Array.from({ length: CARRIER_COUNT }, () => s)),
    ...SOF.map((s) => Array.from({ length: CARRIER_COUNT }, () => s)),
  ]
  const slots = [...control, ...dataSlots]
  const ramp = Math.min(80, Math.floor(SAMPLES_PER_SYMBOL / 5))
  // Hard headroom: N coherent sines must stay inside ±1 before int16 WAV pack.
  const amp = 0.92 / CARRIER_COUNT
  const samples = new Float32Array(slots.length * SAMPLES_PER_SYMBOL)
  const phases = new Float64Array(CARRIER_COUNT)

  // Precompute raised-cosine envelope once.
  const env = new Float32Array(SAMPLES_PER_SYMBOL)
  for (let i = 0; i < SAMPLES_PER_SYMBOL; i++) {
    env[i] = raisedCosine(i, SAMPLES_PER_SYMBOL, ramp)
  }

  const reportEvery = Math.max(32, Math.floor(slots.length / 50))
  for (let si = 0; si < slots.length; si++) {
    const slot = slots[si]!
    const offset = si * SAMPLES_PER_SYMBOL
    const omegas = new Float64Array(CARRIER_COUNT)
    for (let c = 0; c < CARRIER_COUNT; c++) {
      omegas[c] = (2 * Math.PI * alphabets[c]![slot[c]!]!) / SAMPLE_RATE
    }
    for (let i = 0; i < SAMPLES_PER_SYMBOL; i++) {
      const e = env[i]!
      let sum = 0
      for (let c = 0; c < CARRIER_COUNT; c++) {
        sum += Math.sin(phases[c]!) * amp * e
        phases[c]! += omegas[c]!
        if (phases[c]! > Math.PI * 2) phases[c]! -= Math.PI * 2
      }
      samples[offset + i] = sum
    }
    if (onProgress && si % reportEvery === 0) {
      onProgress(si / Math.max(1, slots.length), `Modulating slot ${si + 1}/${slots.length}…`)
    }
  }

  const lead = LEAD_SAMPLES
  const tail = Math.floor(SAMPLE_RATE * 0.06)
  const out = new Float32Array(lead + samples.length + tail)
  out.set(samples, lead)
  onProgress?.(1, 'Modulation complete')
  return out
}

/**
 * Demodulate a known wire length (sync once inside the bounded search window).
 * Prefer {@link demodulateAcousticFile} for full recoveries — it avoids double sync.
 */
export function demodulateToWireBytes(
  samples: Float32Array,
  nonce: Uint8Array,
  wireByteLength: number,
  onProgress?: (p: DemodProgress) => void,
): Uint8Array {
  const alphabets = carrierAlphabets(nonce)
  const bank = buildToneBank(SAMPLES_PER_SYMBOL)
  const maps = mapAlphabets(alphabets, bank)
  const needDataSlots = Math.ceil((wireByteLength * 8) / BITS_PER_SLOT)
  const needSlots = PREAMBLE.length + SOF.length + needDataSlots
  if (samples.length < needSlots * SAMPLES_PER_SYMBOL) {
    throw new Error('Audio too short for declared payload')
  }

  const refined = findSyncOffset(samples, bank, maps, needSlots, onProgress)
  const stream = detectSlots(
    samples,
    refined,
    needSlots + 2,
    bank,
    maps,
    onProgress,
    0.25,
    0.95,
  )

  const sofAt = findSof(stream)
  if (sofAt < 0) throw new Error('Missing start-of-frame marker')

  const dataSlots = stream.slice(sofAt + SOF.length, sofAt + SOF.length + needDataSlots)
  if (dataSlots.length < needDataSlots) throw new Error('Incomplete data after sync')
  onProgress?.({ phase: 'done', ratio: 1, message: 'Demodulation complete' })
  return slotsToBytes(dataSlots, wireByteLength)
}

/**
 * Sync once, read the header from the start of the (non-interleaved) data stream,
 * then demodulate exactly the declared wire length — no slot-count guessing.
 */
export function demodulateAcousticFile(
  samples: Float32Array,
  nonce: Uint8Array,
  resolveWireLength: (headerProbe: Uint8Array) => number,
  onProgress?: (p: DemodProgress) => void,
): Uint8Array {
  const alphabets = carrierAlphabets(nonce)
  const bank = buildToneBank(SAMPLES_PER_SYMBOL)
  const maps = mapAlphabets(alphabets, bank)

  const refined = findSyncOffset(samples, bank, maps, PREAMBLE.length + SOF.length + 8, onProgress)

  let stream = detectSlots(
    samples,
    refined,
    PREAMBLE.length + SOF.length + 8,
    bank,
    maps,
    onProgress,
    0.24,
    0.3,
  )
  const sofAt = findSof(stream)
  if (sofAt < 0) throw new Error('Missing start-of-frame marker in WAV')
  const dataStart = sofAt + SOF.length

  /** Grow the symbol stream up to `count` data slots (or until PCM ends). */
  const growDataSlots = (count: number): number => {
    const needTotal = dataStart + count
    if (stream.length >= needTotal) return count
    const missing = needTotal - stream.length
    const more = detectSlots(
      samples,
      refined + stream.length * SAMPLES_PER_SYMBOL,
      missing,
      bank,
      maps,
      onProgress,
      0.3,
      0.92,
    )
    stream = stream.concat(more)
    return Math.max(0, stream.length - dataStart)
  }

  let wireLen = -1
  let lastErr: Error | null = null
  for (const probeBytes of [64, 128, 256, 512, 1024, 2048]) {
    const need = Math.ceil((probeBytes * 8) / BITS_PER_SLOT)
    try {
      const have = growDataSlots(need)
      if (have < 1) throw new Error('No data symbols after sync')
      const use = Math.min(need, have)
      const byteLen = Math.min(probeBytes, Math.floor((use * BITS_PER_SLOT) / 8))
      if (byteLen < 36) throw new Error('Header probe too short')
      const probe = slotsToBytes(stream.slice(dataStart, dataStart + use), byteLen)
      wireLen = resolveWireLength(probe)
      break
    } catch (e) {
      lastErr = e instanceof Error ? e : new Error('Header probe failed')
    }
  }
  if (wireLen < 0) {
    throw lastErr ?? new Error('Could not read Acoustic Drop header from this WAV')
  }

  const needData = Math.ceil((wireLen * 8) / BITS_PER_SLOT)
  const have = growDataSlots(needData)
  if (have < needData) {
    throw new Error(
      `WAV too short for declared file (have ${have} symbols, need ${needData}). File may be truncated.`,
    )
  }
  const dataSlots = stream.slice(dataStart, dataStart + needData)
  onProgress?.({ phase: 'done', ratio: 0.95, message: 'Symbols recovered' })
  return slotsToBytes(dataSlots, wireLen)
}
