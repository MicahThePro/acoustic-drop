import { crc32 } from './crc32'

/**
 * Acoustic Drop modem v4 — noise-hardened single-carrier 4-FSK.
 *
 * Default "standard" mode is already slow/redundant for real rooms.
 * "Robust" mode further lengthens symbols and repeats for TV/talk/fan noise.
 */
export const SAMPLE_RATE = 44100

/** Mid-band tones with 500 Hz spacing (better noise immunity than tight packs). */
export const FREQUENCIES = [1500, 2000, 2500, 3000] as const

export const MAGIC = new Uint8Array([0xad, 0xd0])
export const MAX_PAYLOAD = 4096

export type TransferMode = 'standard' | 'robust'

export type ModeConfig = {
  version: number
  id: TransferMode
  symbolMs: number
  samplesPerSymbol: number
  repeat: number
  /** Min preamble probe matches (of probeLen). */
  minProbeMatches: number
  /** Min average tone-dominance score over the probe. */
  minProbeScore: number
  /** Min best/noise-floor ratio for a symbol to count as a tone. */
  minToneMargin: number
  label: string
}

function samplesFor(ms: number): number {
  return Math.round((SAMPLE_RATE * ms) / 1000)
}

export const MODES: Record<TransferMode, ModeConfig> = {
  /** Real-room default — slower than v3, more FEC. */
  standard: {
    version: 4,
    id: 'standard',
    symbolMs: 80,
    samplesPerSymbol: samplesFor(80),
    repeat: 3,
    minProbeMatches: 11,
    minProbeScore: 1.8,
    minToneMargin: 1.5,
    label: 'Standard (noisy rooms)',
  },
  /** Ultra-conservative for TV / talk / fan. */
  robust: {
    version: 5,
    id: 'robust',
    symbolMs: 110,
    samplesPerSymbol: samplesFor(110),
    repeat: 5,
    minProbeMatches: 12,
    minProbeScore: 2.0,
    minToneMargin: 1.6,
    label: 'Robust (TV / talk / fan)',
  },
}

export const DEFAULT_MODE: TransferMode = 'robust'

/** Long preamble for AGC settle + sync (shared pattern; timing is mode-specific). */
export const PREAMBLE: number[] = [
  0, 1, 2, 3, 0, 1, 2, 3, 0, 1, 2, 3, 0, 1, 2, 3, 0, 1, 2, 3, 3, 2, 1, 0, 3, 2, 1, 0, 3, 2, 1, 0,
  0, 3, 1, 2, 0, 3, 1, 2,
]

export const SOF: number[] = [0, 0, 3, 3, 1, 2, 1, 2, 2, 1, 3, 0]

export const PROBE_LEN = 16

export function modeByVersion(version: number): ModeConfig | null {
  for (const m of Object.values(MODES)) {
    if (m.version === version) return m
  }
  return null
}

export function getMode(id: TransferMode = DEFAULT_MODE): ModeConfig {
  return MODES[id]
}

export type FrameBuildResult = {
  frame: Uint8Array
  payloadBytes: number
  mode: ModeConfig
}

export function textToUtf8(text: string): Uint8Array {
  return new TextEncoder().encode(text)
}

export function utf8ToText(bytes: Uint8Array): string {
  return new TextDecoder('utf-8', { fatal: true }).decode(bytes)
}

export function buildFrame(
  text: string,
  modeId: TransferMode = DEFAULT_MODE,
): FrameBuildResult {
  const mode = getMode(modeId)
  const payload = textToUtf8(text)
  if (payload.length > MAX_PAYLOAD) {
    throw new Error(`Text too long (max ${MAX_PAYLOAD} bytes UTF-8)`)
  }
  const header = new Uint8Array(2 + 1 + 2 + payload.length)
  header[0] = MAGIC[0]!
  header[1] = MAGIC[1]!
  header[2] = mode.version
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
  return { frame, payloadBytes: payload.length, mode }
}

export function parseFrame(frame: Uint8Array, expectedVersion?: number): string {
  if (frame.length < 2 + 1 + 2 + 4) {
    throw new Error('Frame too short')
  }
  if (frame[0] !== MAGIC[0] || frame[1] !== MAGIC[1]) {
    throw new Error('Bad magic')
  }
  const version = frame[2]!
  if (expectedVersion != null && version !== expectedVersion) {
    throw new Error(`Version mismatch (got ${version}, expected ${expectedVersion})`)
  }
  if (!modeByVersion(version)) {
    throw new Error(`Unsupported protocol version ${version}`)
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
  if (got !== crc32(header)) {
    throw new Error('CRC mismatch')
  }
  return utf8ToText(frame.subarray(5, 5 + len))
}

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

export function withRepetition(symbols: number[], repeat: number): number[] {
  const out: number[] = []
  for (const s of symbols) {
    for (let r = 0; r < repeat; r++) out.push(s)
  }
  return out
}

export function fullSymbolStream(frame: Uint8Array, mode: ModeConfig): number[] {
  return [...PREAMBLE, ...SOF, ...withRepetition(bytesToSymbols(frame), mode.repeat)]
}

export function payloadBitrate(mode: ModeConfig = getMode()): number {
  return (2 * 1000) / (mode.symbolMs * mode.repeat)
}

export function estimateDurationSeconds(
  text: string,
  modeId: TransferMode = DEFAULT_MODE,
  tailSeconds = 0.15,
): number {
  const { frame, mode } = buildFrame(text, modeId)
  const dataSyms = frame.length * 4 * mode.repeat
  const total = PREAMBLE.length + SOF.length + dataSyms
  return (total * mode.samplesPerSymbol) / SAMPLE_RATE + tailSeconds
}

/** Back-compat aliases used by older helpers. */
export const VERSION = MODES.robust.version
export const SYMBOL_MS = MODES.robust.symbolMs
export const SAMPLES_PER_SYMBOL = MODES.robust.samplesPerSymbol
export const REPEAT = MODES.robust.repeat
