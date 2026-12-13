import {
  CARRIERS,
  CARRIER_COUNT,
  SAMPLE_RATE,
  SAMPLES_PER_SYMBOL,
  PREAMBLE,
  SOF,
  MAGIC,
  VERSION,
  MAX_PAYLOAD,
  parseFrame,
  slotsToFrame,
  carrierSymbolsToByte,
} from './protocol'

function goertzelPower(
  samples: Float32Array,
  offset: number,
  length: number,
  freq: number,
  sampleRate: number,
): number {
  const k = Math.round((length * freq) / sampleRate)
  const w = (2 * Math.PI * k) / length
  const cosine = Math.cos(w)
  const coeff = 2 * cosine
  let s0 = 0
  let s1 = 0
  let s2 = 0
  const end = Math.min(offset + length, samples.length)
  for (let i = offset; i < end; i++) {
    s0 = samples[i]! + coeff * s1 - s2
    s2 = s1
    s1 = s0
  }
  const real = s1 - s2 * cosine
  const imag = s2 * Math.sin(w)
  return real * real + imag * imag
}

function detectCarrierSymbol(
  samples: Float32Array,
  offset: number,
  length: number,
  sampleRate: number,
  carrier: number,
): { symbol: number; score: number } {
  const freqs = CARRIERS[carrier]!
  const powers = freqs.map((f) => goertzelPower(samples, offset, length, f, sampleRate))
  let best = 0
  let second = 0
  for (let i = 1; i < powers.length; i++) {
    if (powers[i]! > powers[best]!) {
      second = best
      best = i
    } else if (powers[i]! > powers[second]!) {
      second = i
    }
  }
  return {
    symbol: best,
    score: powers[best]! / (powers[second]! + 1e-12),
  }
}

function detectSlot(
  samples: Float32Array,
  offset: number,
  length: number,
  sampleRate: number,
): { symbols: number[]; score: number } {
  const symbols: number[] = []
  let score = 0
  for (let c = 0; c < CARRIER_COUNT; c++) {
    const det = detectCarrierSymbol(samples, offset, length, sampleRate, c)
    symbols.push(det.symbol)
    score += det.score
  }
  return { symbols, score }
}

function slotsEqual(a: number[], b: number[]): boolean {
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false
  }
  return true
}

function matchSlotPattern(
  stream: number[][],
  start: number,
  pattern: number[][],
): boolean {
  if (start + pattern.length > stream.length) return false
  for (let i = 0; i < pattern.length; i++) {
    if (!slotsEqual(stream[start + i]!, pattern[i]!)) return false
  }
  return true
}

function resampleLinear(
  input: Float32Array,
  fromRate: number,
  toRate: number,
): Float32Array {
  if (Math.abs(fromRate - toRate) < 1) return input
  const ratio = fromRate / toRate
  const outLen = Math.floor(input.length / ratio)
  const out = new Float32Array(outLen)
  for (let i = 0; i < outLen; i++) {
    const src = i * ratio
    const i0 = Math.floor(src)
    const i1 = Math.min(i0 + 1, input.length - 1)
    const t = src - i0
    out[i] = input[i0]! * (1 - t) + input[i1]! * t
  }
  return out
}

export type DecodeStatus =
  | { phase: 'idle' }
  | { phase: 'syncing'; progress: number }
  | { phase: 'decoding'; progress: number }
  | { phase: 'success'; text: string }
  | { phase: 'failure'; message: string }

export type DecodeResult =
  | { ok: true; text: string; confidence: number }
  | { ok: false; message: string }

/**
 * Decode Acoustic Drop v2 multi-carrier PCM.
 * Accepts any sample rate; resamples to modem rate.
 */
export function decodeSamples(
  raw: Float32Array,
  sampleRate: number = SAMPLE_RATE,
): DecodeResult {
  const minSlots = PREAMBLE.length + SOF.length + 9
  if (raw.length < SAMPLES_PER_SYMBOL * minSlots) {
    return { ok: false, message: 'Audio too short to contain a frame' }
  }

  const samples = resampleLinear(raw, sampleRate, SAMPLE_RATE)
  const step = Math.max(4, Math.floor(SAMPLES_PER_SYMBOL / 20))
  // Need room for preamble + SOF + minimum frame (9 bytes) after the sync offset.
  const minAfterSync = PREAMBLE.length + SOF.length + 9
  const searchEnd = samples.length - SAMPLES_PER_SYMBOL * minAfterSync
  if (searchEnd < 0) {
    return { ok: false, message: 'Could not find a sync pattern' }
  }

  // Coarse search: match first 4 preamble slots exactly.
  const probeLen = 4
  let bestOffset = 0
  let bestScore = -Infinity

  for (let offset = 0; offset < searchEnd; offset += step) {
    let score = 0
    let ok = true
    for (let i = 0; i < probeLen; i++) {
      const det = detectSlot(
        samples,
        offset + i * SAMPLES_PER_SYMBOL,
        SAMPLES_PER_SYMBOL,
        SAMPLE_RATE,
      )
      if (!slotsEqual(det.symbols, PREAMBLE[i]!)) {
        ok = false
        break
      }
      score += det.score
    }
    if (ok && score > bestScore) {
      bestScore = score
      bestOffset = offset
    }
  }

  if (bestScore < 0) {
    for (let offset = 0; offset < searchEnd; offset += step) {
      let score = 0
      let matches = 0
      for (let i = 0; i < probeLen; i++) {
        const det = detectSlot(
          samples,
          offset + i * SAMPLES_PER_SYMBOL,
          SAMPLES_PER_SYMBOL,
          SAMPLE_RATE,
        )
        let carrierHits = 0
        for (let c = 0; c < CARRIER_COUNT; c++) {
          if (det.symbols[c] === PREAMBLE[i]![c]) carrierHits++
        }
        if (carrierHits === CARRIER_COUNT) {
          matches++
          score += det.score
        } else if (carrierHits >= CARRIER_COUNT - 1) {
          score += det.score * 0.5
        }
      }
      if (matches >= probeLen - 1 && score > bestScore) {
        bestScore = score
        bestOffset = offset
      }
    }
  }

  if (bestScore < 2) {
    return {
      ok: false,
      message: 'No Acoustic Drop signal found — try a quieter room or higher volume',
    }
  }

  // Refine timing around the coarse lock.
  let refined = bestOffset
  let refinedScore = bestScore
  const refineFrom = Math.max(0, bestOffset - step * 2)
  const refineTo = bestOffset + step * 2
  for (let offset = refineFrom; offset <= refineTo; offset++) {
    let score = 0
    let matches = 0
    for (let i = 0; i < PREAMBLE.length; i++) {
      const det = detectSlot(
        samples,
        offset + i * SAMPLES_PER_SYMBOL,
        SAMPLES_PER_SYMBOL,
        SAMPLE_RATE,
      )
      if (slotsEqual(det.symbols, PREAMBLE[i]!)) {
        matches++
        score += det.score
      }
    }
    if (matches >= PREAMBLE.length - 1 && score > refinedScore) {
      refinedScore = score
      refined = offset
    }
  }

  const stream: number[][] = []
  const maxSlots = Math.floor((samples.length - refined) / SAMPLES_PER_SYMBOL)
  for (let i = 0; i < maxSlots; i++) {
    const off = refined + i * SAMPLES_PER_SYMBOL
    if (off + SAMPLES_PER_SYMBOL > samples.length) break
    stream.push(detectSlot(samples, off, SAMPLES_PER_SYMBOL, SAMPLE_RATE).symbols)
  }

  let sofAt = -1
  for (let i = 0; i <= stream.length - SOF.length; i++) {
    if (matchSlotPattern(stream, i, SOF)) {
      if (i >= PREAMBLE.length - 2) {
        sofAt = i
        break
      }
      if (sofAt < 0) sofAt = i
    }
  }

  if (sofAt < 0) {
    return { ok: false, message: 'Synced tones but missing start-of-frame marker' }
  }

  const dataSlots = stream.slice(sofAt + SOF.length)
  if (dataSlots.length < 9) {
    return { ok: false, message: 'Frame truncated after sync' }
  }

  // Header is 5 bytes = 5 slots.
  let headerBytes: Uint8Array
  try {
    headerBytes = slotsToFrame(dataSlots.slice(0, 5))
  } catch {
    return { ok: false, message: 'Failed to read frame header' }
  }

  if (headerBytes[0] !== MAGIC[0] || headerBytes[1] !== MAGIC[1]) {
    return { ok: false, message: 'Invalid frame magic after sync' }
  }
  if (headerBytes[2] !== VERSION) {
    return { ok: false, message: `Unsupported protocol version ${headerBytes[2]}` }
  }
  const payloadLen = ((headerBytes[3]! << 8) | headerBytes[4]!) >>> 0
  if (payloadLen > MAX_PAYLOAD) {
    return { ok: false, message: 'Declared payload length out of range' }
  }

  const totalBytes = 5 + payloadLen + 4
  if (dataSlots.length < totalBytes) {
    return {
      ok: false,
      message: `Incomplete frame (need ${totalBytes} slots, got ${dataSlots.length})`,
    }
  }

  let frame: Uint8Array
  try {
    // Re-check each slot maps cleanly (throws on bad length).
    for (let i = 0; i < totalBytes; i++) {
      carrierSymbolsToByte(dataSlots[i]!)
    }
    frame = slotsToFrame(dataSlots.slice(0, totalBytes))
  } catch (e) {
    return {
      ok: false,
      message: e instanceof Error ? e.message : 'Slot demux failed',
    }
  }

  try {
    const text = parseFrame(frame)
    return { ok: true, text, confidence: refinedScore }
  } catch (e) {
    return {
      ok: false,
      message: e instanceof Error ? e.message : 'CRC or UTF-8 check failed',
    }
  }
}

export async function decodeAudioBuffer(buffer: AudioBuffer): Promise<DecodeResult> {
  const channel = buffer.getChannelData(0)
  if (buffer.numberOfChannels > 1) {
    const mixed = new Float32Array(channel.length)
    for (let c = 0; c < buffer.numberOfChannels; c++) {
      const data = buffer.getChannelData(c)
      for (let i = 0; i < mixed.length; i++) {
        mixed[i]! += data[i]! / buffer.numberOfChannels
      }
    }
    return decodeSamples(mixed, buffer.sampleRate)
  }
  return decodeSamples(channel, buffer.sampleRate)
}

export async function decodeArrayBuffer(
  data: ArrayBuffer,
  audioCtx?: AudioContext,
): Promise<DecodeResult> {
  const ctx = audioCtx ?? new AudioContext()
  try {
    const copy = data.slice(0)
    const buffer = await ctx.decodeAudioData(copy)
    return decodeAudioBuffer(buffer)
  } finally {
    if (!audioCtx) await ctx.close().catch(() => undefined)
  }
}
