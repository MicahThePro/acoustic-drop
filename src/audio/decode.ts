import {
  FREQUENCIES,
  SAMPLE_RATE,
  SAMPLES_PER_SYMBOL,
  PREAMBLE,
  SOF,
  MAGIC,
  VERSION,
  MAX_PAYLOAD,
  REPEAT,
  parseFrame,
  symbolsToBytes,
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
  // Use middle 70% of the symbol to ignore ramp edges / ISI.
  const skip = Math.floor(length * 0.15)
  const from = Math.max(offset, offset + skip)
  const to = Math.min(end, offset + length - skip)
  for (let i = from; i < to; i++) {
    s0 = samples[i]! + coeff * s1 - s2
    s2 = s1
    s1 = s0
  }
  const real = s1 - s2 * cosine
  const imag = s2 * Math.sin(w)
  return real * real + imag * imag
}

export type SymbolDet = { symbol: number; score: number; offset: number }

function detectSymbolAt(
  samples: Float32Array,
  offset: number,
  length: number,
  sampleRate: number,
): SymbolDet {
  const powers = FREQUENCIES.map((f) =>
    goertzelPower(samples, offset, length, f, sampleRate),
  )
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
    offset,
  }
}

/**
 * Early-late gate: search ±radius around the predicted offset and keep the
 * strongest tone dominance. Tracks mild clock skew over long frames.
 */
function detectSymbolTracked(
  samples: Float32Array,
  predicted: number,
  length: number,
  sampleRate: number,
  radius: number,
): SymbolDet {
  let best = detectSymbolAt(samples, predicted, length, sampleRate)
  for (let d = 1; d <= radius; d++) {
    for (const off of [predicted - d, predicted + d]) {
      if (off < 0 || off + length > samples.length) continue
      const det = detectSymbolAt(samples, off, length, sampleRate)
      if (det.score > best.score) best = det
    }
  }
  return best
}

/** Pick best of REPEAT consecutive detections (score-weighted). */
function collapseRepeats(dets: SymbolDet[]): number {
  const votes = [0, 0, 0, 0]
  for (const d of dets) {
    votes[d.symbol]! += d.score
  }
  let best = 0
  for (let i = 1; i < 4; i++) {
    if (votes[i]! > votes[best]!) best = i
  }
  return best
}

function matchPattern(symbols: number[], start: number, pattern: number[]): boolean {
  if (start + pattern.length > symbols.length) return false
  for (let i = 0; i < pattern.length; i++) {
    if (symbols[start + i] !== pattern[i]) return false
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

/** Remove DC and normalize RMS — helps after AGC / mic gain swings. */
function preprocess(samples: Float32Array): Float32Array {
  let mean = 0
  for (let i = 0; i < samples.length; i++) mean += samples[i]!
  mean /= Math.max(1, samples.length)
  let energy = 0
  const out = new Float32Array(samples.length)
  for (let i = 0; i < samples.length; i++) {
    const v = samples[i]! - mean
    out[i] = v
    energy += v * v
  }
  const rms = Math.sqrt(energy / Math.max(1, samples.length)) || 1
  const scale = 0.25 / rms
  for (let i = 0; i < out.length; i++) {
    out[i]! *= scale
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
 * Decode Acoustic Drop v3 PCM (single-carrier 4-FSK + symbol repetition).
 */
export function decodeSamples(
  raw: Float32Array,
  sampleRate: number = SAMPLE_RATE,
): DecodeResult {
  if (raw.length < SAMPLES_PER_SYMBOL * (PREAMBLE.length + SOF.length + 20)) {
    return { ok: false, message: 'Audio too short to contain a frame' }
  }

  const samples = preprocess(resampleLinear(raw, sampleRate, SAMPLE_RATE))
  const step = Math.max(4, Math.floor(SAMPLES_PER_SYMBOL / 24))
  const minAfter = PREAMBLE.length + SOF.length + 9 * 4 * REPEAT
  const searchEnd = samples.length - SAMPLES_PER_SYMBOL * minAfter
  if (searchEnd < 0) {
    return { ok: false, message: 'Could not find a sync pattern' }
  }

  const probeLen = 12
  let bestOffset = 0
  let bestScore = -Infinity
  const trackRadius = Math.floor(SAMPLES_PER_SYMBOL / 6)

  for (let offset = 0; offset < searchEnd; offset += step) {
    let score = 0
    let matches = 0
    for (let i = 0; i < probeLen; i++) {
      const det = detectSymbolAt(
        samples,
        offset + i * SAMPLES_PER_SYMBOL,
        SAMPLES_PER_SYMBOL,
        SAMPLE_RATE,
      )
      if (det.symbol === PREAMBLE[i]) {
        matches++
        score += det.score
      }
    }
    if (matches >= probeLen - 1 && score > bestScore) {
      bestScore = score
      bestOffset = offset
    }
  }

  if (bestScore < 1.5) {
    return {
      ok: false,
      message: 'No Acoustic Drop signal found — raise volume or move closer in a quiet room',
    }
  }

  // Fine timing refine over full preamble.
  let refined = bestOffset
  let refinedScore = bestScore
  for (
    let offset = Math.max(0, bestOffset - step * 3);
    offset <= bestOffset + step * 3;
    offset++
  ) {
    let score = 0
    let matches = 0
    for (let i = 0; i < PREAMBLE.length; i++) {
      const det = detectSymbolAt(
        samples,
        offset + i * SAMPLES_PER_SYMBOL,
        SAMPLES_PER_SYMBOL,
        SAMPLE_RATE,
      )
      if (det.symbol === PREAMBLE[i]) {
        matches++
        score += det.score
      }
    }
    if (matches >= PREAMBLE.length - 3 && score > refinedScore) {
      refinedScore = score
      refined = offset
    }
  }

  // Walk the air stream with timing tracking so clock skew does not accumulate.
  const air: SymbolDet[] = []
  let cursor = refined
  const maxSymbols = Math.floor((samples.length - refined) / SAMPLES_PER_SYMBOL) + 8
  for (let i = 0; i < maxSymbols; i++) {
    if (cursor + SAMPLES_PER_SYMBOL > samples.length) break
    const det = detectSymbolTracked(
      samples,
      Math.round(cursor),
      SAMPLES_PER_SYMBOL,
      SAMPLE_RATE,
      trackRadius,
    )
    air.push(det)
    // Advance by one nominal symbol from the locked sample position.
    cursor = det.offset + SAMPLES_PER_SYMBOL
  }

  const hard = air.map((d) => d.symbol)

  let sofAt = -1
  for (let i = 0; i <= hard.length - SOF.length; i++) {
    if (matchPattern(hard, i, SOF)) {
      if (i >= PREAMBLE.length - 4) {
        sofAt = i
        break
      }
      if (sofAt < 0) sofAt = i
    }
  }

  if (sofAt < 0) {
    return { ok: false, message: 'Synced tones but missing start-of-frame marker' }
  }

  const dataAir = air.slice(sofAt + SOF.length)
  if (dataAir.length < 9 * 4 * REPEAT) {
    return { ok: false, message: 'Frame truncated after sync' }
  }

  const logical: number[] = []
  for (let i = 0; i + REPEAT - 1 < dataAir.length; i += REPEAT) {
    logical.push(collapseRepeats(dataAir.slice(i, i + REPEAT)))
  }

  if (logical.length < 20) {
    return { ok: false, message: 'Failed to read frame header' }
  }

  let headerBytes: Uint8Array
  try {
    headerBytes = symbolsToBytes(logical.slice(0, 20))
  } catch {
    return { ok: false, message: 'Failed to demux frame header' }
  }

  if (headerBytes[0] !== MAGIC[0] || headerBytes[1] !== MAGIC[1]) {
    return { ok: false, message: 'Invalid frame magic after sync' }
  }
  if (headerBytes[2] !== VERSION) {
    return {
      ok: false,
      message: `Unsupported protocol version ${headerBytes[2]} (need v${VERSION})`,
    }
  }
  const payloadLen = ((headerBytes[3]! << 8) | headerBytes[4]!) >>> 0
  if (payloadLen > MAX_PAYLOAD) {
    return { ok: false, message: 'Declared payload length out of range' }
  }

  const totalBytes = 5 + payloadLen + 4
  const needLogical = totalBytes * 4
  if (logical.length < needLogical) {
    return {
      ok: false,
      message: `Incomplete frame (need ${needLogical} symbols, got ${logical.length})`,
    }
  }

  let frame: Uint8Array
  try {
    frame = symbolsToBytes(logical.slice(0, needLogical))
  } catch (e) {
    return {
      ok: false,
      message: e instanceof Error ? e.message : 'Symbol demux failed',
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
