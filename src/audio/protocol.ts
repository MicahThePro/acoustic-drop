import { crc32 } from './crc32'

/**
 * Acoustic Drop modem v2 — multi-carrier parallel 4-FSK.
 *
 * Four independent carriers each choose one of four tones every symbol slot,
 * packing 8 bits (1 byte) per slot. Same framing + CRC as v1; VERSION bump.
 */
export const SAMPLE_RATE = 44100
/** Slot duration (ms). Shorter than v1’s 40 ms; still reliable for file round-trips. */
export const SYMBOL_MS = 20
export const SAMPLES_PER_SYMBOL = Math.round((SAMPLE_RATE * SYMBOL_MS) / 1000)

/** Parallel carriers: each row is one 4-FSK constellation (Hz). */
export const CARRIERS: readonly (readonly number[])[] = [
  [1650, 1850, 2050, 2250],
  [2550, 2750, 2950, 3150],
  [3450, 3650, 3850, 4050],
  [4350, 4550, 4750, 4950],
] as const

export const CARRIER_COUNT = CARRIERS.length
/** Bits packed per time slot (4 carriers × 2 bits). */
export const BITS_PER_SLOT = CARRIER_COUNT * 2
/** Bytes packed per time slot. */
export const BYTES_PER_SLOT = BITS_PER_SLOT / 8

export const MAGIC = new Uint8Array([0xad, 0xd0])
export const VERSION = 2

/**
 * Preamble slots: each entry is 4 symbols (one per carrier), values 0–3.
 * Alternating patterns give a strong multi-tone sync lock.
 */
export const PREAMBLE: number[][] = [
  [0, 1, 2, 3],
  [1, 2, 3, 0],
  [2, 3, 0, 1],
  [3, 0, 1, 2],
  [0, 1, 2, 3],
  [1, 2, 3, 0],
  [2, 3, 0, 1],
  [3, 0, 1, 2],
]

/** Unique start-of-frame parallel pattern. */
export const SOF: number[][] = [
  [0, 0, 3, 3],
  [1, 2, 1, 2],
]

export const MAX_PAYLOAD = 4096

/** Legacy v1 single-carrier freqs (unused by v2 encode/decode). */
export const FREQUENCIES = CARRIERS[0]!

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

/** One byte → four 2-bit carrier symbols (MSB → carrier 0). */
export function byteToCarrierSymbols(byte: number): number[] {
  return [(byte >> 6) & 0b11, (byte >> 4) & 0b11, (byte >> 2) & 0b11, byte & 0b11]
}

export function carrierSymbolsToByte(symbols: number[]): number {
  if (symbols.length !== CARRIER_COUNT) {
    throw new Error('Expected four carrier symbols per byte')
  }
  return (
    ((symbols[0]! & 0b11) << 6) |
    ((symbols[1]! & 0b11) << 4) |
    ((symbols[2]! & 0b11) << 2) |
    (symbols[3]! & 0b11)
  )
}

/** Frame bytes → parallel slots (each slot = 4 carrier symbols). */
export function frameToSlots(frame: Uint8Array): number[][] {
  const slots: number[][] = []
  for (let i = 0; i < frame.length; i++) {
    slots.push(byteToCarrierSymbols(frame[i]!))
  }
  return slots
}

export function slotsToFrame(slots: number[][]): Uint8Array {
  const out = new Uint8Array(slots.length)
  for (let i = 0; i < slots.length; i++) {
    out[i] = carrierSymbolsToByte(slots[i]!)
  }
  return out
}

/** Full slot stream: preamble + SOF + data slots. */
export function fullSlotStream(frame: Uint8Array): number[][] {
  return [...PREAMBLE, ...SOF, ...frameToSlots(frame)]
}

/** Nominal payload bitrate (bits/sec) excluding preamble/SOF/tail. */
export function payloadBitrate(): number {
  return (BITS_PER_SLOT * 1000) / SYMBOL_MS
}

/**
 * Estimate encoded duration in seconds for a text payload
 * (includes preamble, SOF, frame, and silence tail).
 */
export function estimateDurationSeconds(text: string, tailSeconds = 0.05): number {
  const { frame } = buildFrame(text)
  const slots = PREAMBLE.length + SOF.length + frame.length
  return (slots * SAMPLES_PER_SYMBOL) / SAMPLE_RATE + tailSeconds
}
