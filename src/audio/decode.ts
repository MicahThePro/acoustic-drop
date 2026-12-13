import {
  FREQUENCIES,
  SAMPLE_RATE,
  PREAMBLE,
  SOF,
  MAGIC,
  MAX_PAYLOAD,
  PROBE_LEN,
  MODES,
  type ModeConfig,
  type TransferMode,
  modeByVersion,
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
  const skip = Math.floor(length * 0.18)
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

export type SymbolDet = {
  symbol: number
  score: number
  margin: number
  offset: number
  weak: boolean
}

function detectSymbolAt(
  samples: Float32Array,
  offset: number,
  length: number,
  sampleRate: number,
  minToneMargin: number,
): SymbolDet {
  const powers = FREQUENCIES.map((f) =>
    goertzelPower(samples, offset, length, f, sampleRate),
  )
  // Important: second must not start equal to best, or score collapses to 1
  // whenever tone 0 wins (classic argmax bug).
  let best = 0
  let second = 1
  if (powers[1]! > powers[0]!) {
    best = 1
    second = 0
  }
  for (let i = 2; i < powers.length; i++) {
    if (powers[i]! > powers[best]!) {
      second = best
      best = i
    } else if (powers[i]! > powers[second]!) {
      second = i
    }
  }
  // Noise floor ≈ median of the four bins (robust vs one loud interferer).
  const sorted = [...powers].sort((a, b) => a - b)
  const floor = (sorted[1]! + sorted[2]!) / 2 + 1e-12
  const margin = powers[best]! / floor
  const score = powers[best]! / (powers[second]! + 1e-12)
  return {
    symbol: best,
    score,
    margin,
    offset,
    weak: margin < minToneMargin || score < 1.25,
  }
}

function detectSymbolTracked(
  samples: Float32Array,
  predicted: number,
  length: number,
  sampleRate: number,
  radius: number,
  minToneMargin: number,
): SymbolDet {
  let best = detectSymbolAt(samples, predicted, length, sampleRate, minToneMargin)
  // Sparse early/late taps — dense ±radius search is too slow on long frames.
  const taps = [
    Math.max(1, Math.floor(radius / 3)),
    Math.max(2, Math.floor((2 * radius) / 3)),
    radius,
  ]
  for (const d of taps) {
    for (const off of [predicted - d, predicted + d]) {
      if (off < 0 || off + length > samples.length) continue
      const det = detectSymbolAt(samples, off, length, sampleRate, minToneMargin)
      if (det.score * det.margin > best.score * best.margin) best = det
    }
  }
  return best
}

function collapseRepeats(dets: SymbolDet[]): { symbol: number; weak: boolean } {
  const votes = [0, 0, 0, 0]
  let weakCount = 0
  for (const d of dets) {
    const w = d.weak ? 0.35 : 1
    votes[d.symbol]! += d.score * d.margin * w
    if (d.weak) weakCount++
  }
  let best = 0
  for (let i = 1; i < 4; i++) {
    if (votes[i]! > votes[best]!) best = i
  }
  return { symbol: best, weak: weakCount > dets.length / 2 }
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

/** Band-limit to the FSK region, remove DC, normalize. */
function preprocess(samples: Float32Array): Float32Array {
  // Cascaded one-pole HPF (~400 Hz) + LPF (~3400 Hz).
  const hpR = Math.exp((-2 * Math.PI * 400) / SAMPLE_RATE)
  const lpR = Math.exp((-2 * Math.PI * 3400) / SAMPLE_RATE)
  let hpPrev = 0
  let hpOut = 0
  let lpOut = 0
  const filtered = new Float32Array(samples.length)
  for (let i = 0; i < samples.length; i++) {
    const x = samples[i]!
    hpOut = hpR * (hpOut + x - hpPrev)
    hpPrev = x
    lpOut += (1 - lpR) * (hpOut - lpOut)
    filtered[i] = lpOut
  }

  let mean = 0
  for (let i = 0; i < filtered.length; i++) mean += filtered[i]!
  mean /= Math.max(1, filtered.length)

  // Use a high percentile of |x| for AGC so steady fan noise doesn't set the gain alone.
  const abs = new Float32Array(filtered.length)
  for (let i = 0; i < filtered.length; i++) {
    abs[i] = Math.abs(filtered[i]! - mean)
  }
  const sorted = Float32Array.from(abs).sort()
  const p90 = sorted[Math.floor(sorted.length * 0.9)]! || 1
  const scale = 0.22 / p90
  const out = new Float32Array(filtered.length)
  for (let i = 0; i < filtered.length; i++) {
    out[i] = (filtered[i]! - mean) * scale
  }
  return out
}

export type DecodeResult =
  | { ok: true; text: string; confidence: number; mode: TransferMode }
  | { ok: false; message: string }

function decodeWithMode(
  samples: Float32Array,
  mode: ModeConfig,
): DecodeResult {
  const sps = mode.samplesPerSymbol
  const minAfter = PREAMBLE.length + SOF.length + 9 * 4 * mode.repeat
  if (samples.length < sps * minAfter) {
    return { ok: false, message: 'Audio too short for this transfer mode' }
  }

  // Coarse step ~symbol/12; refine uses probe only (not full preamble) at ~8-sample stride.
  const step = Math.max(8, Math.floor(sps / 12))
  const refineStride = Math.max(4, Math.floor(sps / 80))
  const searchEnd = samples.length - sps * minAfter
  if (searchEnd < 0) {
    return { ok: false, message: 'Could not find a sync pattern' }
  }

  type Cand = { offset: number; matches: number; score: number }
  const candidates: Cand[] = []
  // Early-late radius: a few percent of a symbol is enough with long symbols.
  const trackRadius = Math.max(8, Math.floor(sps / 25))

  for (let offset = 0; offset < searchEnd; offset += step) {
    let score = 0
    let matches = 0
    for (let i = 0; i < PROBE_LEN; i++) {
      const det = detectSymbolAt(
        samples,
        offset + i * sps,
        sps,
        SAMPLE_RATE,
        mode.minToneMargin,
      )
      if (det.symbol === PREAMBLE[i]) {
        matches++
        score += det.weak ? det.score * 0.5 : det.score
      }
    }
    if (matches < mode.minProbeMatches - 3) continue
    candidates.push({ offset, matches, score })
  }

  candidates.sort((a, b) => b.matches - a.matches || b.score - a.score)
  const top = candidates.slice(0, 3)
  if (top.length === 0) {
    return {
      ok: false,
      message:
        'Signal too weak or room too noisy for a reliable sync — try Robust mode, raise volume, or move closer',
    }
  }

  let refined = top[0]!.offset
  let refinedScore = top[0]!.score
  let refinedMatches = top[0]!.matches
  for (const cand of top) {
    const from = Math.max(0, cand.offset - step * 2)
    const to = cand.offset + step * 2
    for (let offset = from; offset <= to; offset += refineStride) {
      let score = 0
      let matches = 0
      for (let i = 0; i < PROBE_LEN; i++) {
        const det = detectSymbolAt(
          samples,
          offset + i * sps,
          sps,
          SAMPLE_RATE,
          mode.minToneMargin,
        )
        if (det.symbol === PREAMBLE[i]) {
          matches++
          score += det.weak ? det.score * 0.5 : det.score
        }
      }
      if (
        matches > refinedMatches ||
        (matches === refinedMatches && score > refinedScore)
      ) {
        refinedMatches = matches
        refinedScore = score
        refined = offset
      }
    }
  }

  const avgProbe = refinedScore / PROBE_LEN
  if (
    refinedMatches < mode.minProbeMatches ||
    avgProbe < mode.minProbeScore
  ) {
    return {
      ok: false,
      message:
        'Signal too weak or room too noisy for a reliable sync — try Robust mode, raise volume, or move closer',
    }
  }

  const air: SymbolDet[] = []
  let cursor = refined
  const maxSymbols = Math.floor((samples.length - refined) / sps) + 8
  for (let i = 0; i < maxSymbols; i++) {
    if (cursor + sps > samples.length) break
    const det = detectSymbolTracked(
      samples,
      Math.round(cursor),
      sps,
      SAMPLE_RATE,
      trackRadius,
      mode.minToneMargin,
    )
    air.push(det)
    cursor = det.offset + sps
  }

  const hard = air.map((d) => d.symbol)
  let sofAt = -1
  for (let i = 0; i <= hard.length - SOF.length; i++) {
    if (matchPattern(hard, i, SOF)) {
      if (i >= PREAMBLE.length - 6) {
        sofAt = i
        break
      }
      if (sofAt < 0) sofAt = i
    }
  }
  if (sofAt < 0) {
    return {
      ok: false,
      message: 'Heard tones but could not lock start-of-frame — reduce background noise',
    }
  }

  const dataAir = air.slice(sofAt + SOF.length)
  if (dataAir.length < 9 * 4 * mode.repeat) {
    return { ok: false, message: 'Frame truncated after sync' }
  }

  const logical: number[] = []
  let weakSymbols = 0
  for (let i = 0; i + mode.repeat - 1 < dataAir.length; i += mode.repeat) {
    const c = collapseRepeats(dataAir.slice(i, i + mode.repeat))
    logical.push(c.symbol)
    if (c.weak) weakSymbols++
  }

  // Abort early if the payload looks too corrupted to bother CRC-spamming.
  if (logical.length >= 20 && weakSymbols > logical.length * 0.45) {
    return {
      ok: false,
      message:
        'Too much interference after sync — enable Robust mode or wait for a quieter moment',
    }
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
    return {
      ok: false,
      message: 'Sync looked OK but header was corrupted by noise — retry in Robust mode',
    }
  }
  if (headerBytes[2] !== mode.version) {
    return { ok: false, message: `Mode/version mismatch (got ${headerBytes[2]})` }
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
    const text = parseFrame(frame, mode.version)
    return { ok: true, text, confidence: refinedScore, mode: mode.id }
  } catch {
    // Don't dump raw "CRC mismatch" — guide the user.
    return {
      ok: false,
      message:
        'Could not verify the message in this noise — try Robust mode, higher volume, or a shorter message',
    }
  }
}

/**
 * Decode v4/v5 PCM. Tries preferred mode first, then the other.
 */
export function decodeSamples(
  raw: Float32Array,
  sampleRate: number = SAMPLE_RATE,
  preferred: TransferMode = 'robust',
): DecodeResult {
  const samples = preprocess(resampleLinear(raw, sampleRate, SAMPLE_RATE))
  const order: TransferMode[] =
    preferred === 'robust' ? ['robust', 'standard'] : ['standard', 'robust']

  let lastFail: DecodeResult = {
    ok: false,
    message: 'No Acoustic Drop signal found',
  }
  for (const id of order) {
    const mode = MODES[id]
    const result = decodeWithMode(samples, mode)
    if (result.ok) return result
    // Prefer actionable post-sync errors over "no sync" when one mode locked.
    const postSync =
      result.message.includes('verify') ||
      result.message.includes('corrupted') ||
      result.message.includes('interference') ||
      result.message.includes('start-of-frame') ||
      result.message.includes('Incomplete') ||
      result.message.includes('truncated')
    if (postSync || lastFail.message.includes('weak') || lastFail.message.includes('No Acoustic')) {
      lastFail = result
    }
  }
  return lastFail
}

export async function decodeAudioBuffer(
  buffer: AudioBuffer,
  preferred: TransferMode = 'robust',
): Promise<DecodeResult> {
  const channel = buffer.getChannelData(0)
  if (buffer.numberOfChannels > 1) {
    const mixed = new Float32Array(channel.length)
    for (let c = 0; c < buffer.numberOfChannels; c++) {
      const data = buffer.getChannelData(c)
      for (let i = 0; i < mixed.length; i++) {
        mixed[i]! += data[i]! / buffer.numberOfChannels
      }
    }
    return decodeSamples(mixed, buffer.sampleRate, preferred)
  }
  return decodeSamples(channel, buffer.sampleRate, preferred)
}

export async function decodeArrayBuffer(
  data: ArrayBuffer,
  audioCtx?: AudioContext,
  preferred: TransferMode = 'robust',
): Promise<DecodeResult> {
  const ctx = audioCtx ?? new AudioContext()
  try {
    const copy = data.slice(0)
    const buffer = await ctx.decodeAudioData(copy)
    return decodeAudioBuffer(buffer, preferred)
  } finally {
    if (!audioCtx) await ctx.close().catch(() => undefined)
  }
}

export { modeByVersion }
