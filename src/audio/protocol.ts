import { crc32 } from './crc32'

/**
 * Acoustic Drop modem v3 — robust single-carrier 4-FSK for speaker→mic.
 *
 * Prefer correctness over speed: mid-band tones, longer symbols, strong preamble,
 * and 2× symbol repetition (majority/best-score) before CRC.
 */
export const SAMPLE_RATE = 44100
/** Symbol duration (ms). Longer = better SNR for quiet-room speaker→mic. */
export const SYMBOL_MS = 55
export const SAMPLES_PER_SYMBOL = Math.round((SAMPLE_RATE * SYMBOL_MS) / 1000)

/**
 * Single 4-FSK constellation in the phone-speaker/mic sweet spot.
 * 400 Hz spacing keeps Goertzel bins separable after mild band-limiting.
 */
export const FREQUENCIES = [1700, 2100, 2500, 2900] as const

/** v3 is single-carrier; keep CARRIERS shape for any shared helpers. */
export const CARRIERS: readonly (readonly number[])[] = [FREQUENCIES]
export const CARRIER_COUNT = 1
/** Raw bits per air symbol before repetition. */
export const BITS_PER_SYMBOL = 2
/** Each data symbol is sent this many times. */
export const REPEAT = 2
/** Effective payload bitrate (bits/sec) after repetition. */
export const BITS_PER_SLOT = BITS_PER_SYMBOL / REPEAT

export const MAGIC = new Uint8Array([0xad, 0xd0])
export const VERSION = 3

/**
 * Long alternating preamble for AGC settle + sync lock
 * (single-carrier symbol values 0–3).
 */
export const PREAMBLE: number[] = [
  0, 1, 2, 3, 0, 1, 2, 3, 0, 1, 2, 3, 0, 1, 2, 3, 3, 2, 1, 0, 3, 2, 1, 0, 3, 2, 1, 0, 0, 3, 1, 2,
]

/** Unique start-of-frame marker (not repeated). */
export const SOF: number[] = [0, 0, 3, 3, 1, 2, 1, 2, 2, 1, 3, 0]

export const MAX_PAYLOAD = 4096

export type FrameBuildResult = {
  frame: Uint8Array
  payloadBytes: number
}

export function textToUtf8(text: string): Uint8Array {
  return new TextEncoder().encode(text)
}

export function utf8ToText(bytes: Uint8Array): string {
  return new TextDecoder('utf-8', { fatal: true }).decode(bytes)
}

/** Build wire frame: magic | version | len(u16 BE) | payload | crc32(u32 BE). */
export function buildFrame(text: string): FrameBuildResult {
  const payload = textToUtf8(text)
  if (payload.length > MAX_PAYLOAD) {
    throw new Error(`Text too long (max ${MAX_PAYLOAD} bytes UTF-8)`)
  }
  const header = new Uint8Array(2 + 1 + 2 + payload.length)
  header[0] = MAGIC[0]!
  header[1] = MAGIC[1]!
  header[2] = VERSION
  header[3] = (payload.length >> 8) & 0xff
  header[4] = payload.length & 0xff
  header.set(payload, 5)
  const sum = crc32(header)
  const frame = new Uint8Array(header.length + 4)
  frame.set(header, 0)
  frame[header.length] = (sum >>> 24) & 0xff
  frame[header.length + 1] = (sum >>> 16) & 0xff
  frame[header.length + 2] = (sum >>> 8) & 0xff
  frame[header.length + 3] = sum & 0xff
  return { frame, payloadBytes: payload.length }
}

export function parseFrame(frame: Uint8Array): string {
  if (frame.length < 2 + 1 + 2 + 4) {
    throw new Error('Frame too short')
  }
  if (frame[0] !== MAGIC[0] || frame[1] !== MAGIC[1]) {
    throw new Error('Bad magic')
  }
  if (frame[2] !== VERSION) {
    throw new Error(`Unsupported version ${frame[2]}`)
  }
  const len = ((frame[3]! << 8) | frame[4]!) >>> 0
  if (len > MAX_PAYLOAD) {
    throw new Error('Declared length too large')
  }
  const expected = 5 + len + 4
  if (frame.length < expected) {
    throw new Error('Incomplete frame')
  }
  const header = frame.subarray(0, 5 + len)
  const got =
    ((frame[5 + len]! << 24) |
      (frame[5 + len + 1]! << 16) |
      (frame[5 + len + 2]! << 8) |
      frame[5 + len + 3]!) >>>
    0
  const expect = crc32(header)
  if (got !== expect) {
    throw new Error('CRC mismatch')
  }
  return utf8ToText(frame.subarray(5, 5 + len))
}

/** Bytes → 2-bit symbols (MSB first). */
export function bytesToSymbols(bytes: Uint8Array): number[] {
  const symbols: number[] = []
  for (let i = 0; i < bytes.length; i++) {
    const b = bytes[i]!
    symbols.push((b >> 6) & 0b11, (b >> 4) & 0b11, (b >> 2) & 0b11, b & 0b11)
  }
  return symbols
}

export function symbolsToBytes(symbols: number[]): Uint8Array {
  if (symbols.length % 4 !== 0) {
    throw new Error('Symbol stream length not multiple of 4')
  }
  const out = new Uint8Array(symbols.length / 4)
  for (let i = 0; i < out.length; i++) {
    const o = i * 4
    out[i] =
      ((symbols[o]! & 0b11) << 6) |
      ((symbols[o + 1]! & 0b11) << 4) |
      ((symbols[o + 2]! & 0b11) << 2) |
      (symbols[o + 3]! & 0b11)
  }
  return out
}

/** Expand each data symbol by REPEAT (preamble/SOF stay unrepeated). */
export function withRepetition(symbols: number[]): number[] {
  const out: number[] = []
  for (const s of symbols) {
    for (let r = 0; r < REPEAT; r++) out.push(s)
  }
  return out
}

/** Full air stream: preamble + SOF + repeated data symbols. */
export function fullSymbolStream(frame: Uint8Array): number[] {
  return [...PREAMBLE, ...SOF, ...withRepetition(bytesToSymbols(frame))]
}

/** Nominal payload bitrate after repetition. */
export function payloadBitrate(): number {
  return (BITS_PER_SYMBOL * 1000) / (SYMBOL_MS * REPEAT)
}

export function estimateDurationSeconds(text: string, tailSeconds = 0.12): number {
  const { frame } = buildFrame(text)
  const dataSyms = frame.length * 4 * REPEAT
  const total = PREAMBLE.length + SOF.length + dataSyms
  return (total * SAMPLES_PER_SYMBOL) / SAMPLE_RATE + tailSeconds
}
