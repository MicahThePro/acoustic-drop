import { crc32 } from './crc32'

/** Acoustic Drop v7 — obfuscated multi-carrier file↔WAV modem (download-only). */
export const SAMPLE_RATE = 44100
export const VERSION = 7
export const MAGIC = new Uint8Array([0xad, 0xd0, 0xf1, 0x6e])
export const MAX_FILE_BYTES = 1024 * 1024 * 1024 // 1 GiB
/** Must fit in the uint16 chunk length field (max 65535). */
export const CHUNK_PAYLOAD = 32 * 1024

/**
 * 32 mid/high tones (200 Hz spacing). Grouped into 8 carriers × 4-FSK.
 * Runtime carrier/tone order is nonce-shuffled for obfuscation.
 */
export const TONE_POOL: number[] = Array.from({ length: 32 }, (_, i) => 1100 + i * 200)

export const TONES_PER_CARRIER = 4
export const CARRIER_COUNT = TONE_POOL.length / TONES_PER_CARRIER // 8
export const BITS_PER_SLOT = CARRIER_COUNT * 2 // 16
/** Longer symbols survive MP3 and keep Goertzel bins clean. */
export const SYMBOL_MS = 20
export const SAMPLES_PER_SYMBOL = Math.round((SAMPLE_RATE * SYMBOL_MS) / 1000)

export const PREAMBLE: number[] = [
  0, 1, 2, 3, 0, 1, 2, 3, 0, 1, 2, 3, 0, 1, 2, 3, 3, 2, 1, 0, 3, 2, 1, 0,
]
export const SOF: number[] = [0, 0, 3, 3, 1, 2, 1, 2, 2, 1, 3, 0]

export type FileMeta = {
  name: string
  mime: string
  size: number
  nonce: Uint8Array
}

export function assertFileSize(size: number): void {
  if (size < 0 || !Number.isFinite(size)) throw new Error('Invalid file size')
  if (size > MAX_FILE_BYTES) throw new Error('File exceeds the 1 GB limit')
}

export function payloadBitrate(): number {
  return (BITS_PER_SLOT * 1000) / SYMBOL_MS
}

export function estimateDurationSeconds(fileBytes: number, name = 'file.bin'): number {
  const header = estimateHeaderBytes(name, 'application/octet-stream')
  const chunks = Math.max(1, Math.ceil(fileBytes / CHUNK_PAYLOAD))
  const wire = header + chunks * (4 + 2 + 4) + fileBytes
  const dataSymbols = Math.ceil((wire * 8) / BITS_PER_SLOT)
  const slots = PREAMBLE.length + SOF.length + dataSymbols
  return (slots * SAMPLES_PER_SYMBOL) / SAMPLE_RATE + 0.2
}

function estimateHeaderBytes(name: string, mime: string): number {
  const nb = new TextEncoder().encode(name).length
  const mb = new TextEncoder().encode(mime).length
  return 4 + 1 + 1 + 16 + 2 + nb + 2 + mb + 4 + 4
}

export function buildHeader(meta: FileMeta): Uint8Array {
  assertFileSize(meta.size)
  if (meta.nonce.length !== 16) throw new Error('Nonce must be 16 bytes')
  const nameBytes = new TextEncoder().encode(meta.name.slice(0, 255))
  const mimeBytes = new TextEncoder().encode(
    (meta.mime || 'application/octet-stream').slice(0, 127),
  )
  const body = new Uint8Array(
    4 + 1 + 1 + 16 + 2 + nameBytes.length + 2 + mimeBytes.length + 4,
  )
  let o = 0
  body.set(MAGIC, o)
  o += 4
  body[o++] = VERSION
  body[o++] = 0
  body.set(meta.nonce, o)
  o += 16
  body[o++] = (nameBytes.length >> 8) & 0xff
  body[o++] = nameBytes.length & 0xff
  body.set(nameBytes, o)
  o += nameBytes.length
  body[o++] = (mimeBytes.length >> 8) & 0xff
  body[o++] = mimeBytes.length & 0xff
  body.set(mimeBytes, o)
  o += mimeBytes.length
  const size = meta.size >>> 0
  body[o++] = (size >>> 24) & 0xff
  body[o++] = (size >>> 16) & 0xff
  body[o++] = (size >>> 8) & 0xff
  body[o++] = size & 0xff
  const sum = crc32(body)
  const out = new Uint8Array(body.length + 4)
  out.set(body, 0)
  out[body.length] = (sum >>> 24) & 0xff
  out[body.length + 1] = (sum >>> 16) & 0xff
  out[body.length + 2] = (sum >>> 8) & 0xff
  out[body.length + 3] = sum & 0xff
  return out
}

export function parseHeader(bytes: Uint8Array): { meta: FileMeta; headerLen: number } {
  if (bytes.length < 4 + 1 + 1 + 16 + 2 + 2 + 4 + 4) throw new Error('Header too short')
  for (let i = 0; i < 4; i++) {
    if (bytes[i] !== MAGIC[i]) {
      throw new Error('Bad magic — not an Acoustic Drop WAV (re-encode with the current app)')
    }
  }
  if (bytes[4] !== VERSION) {
    throw new Error(
      `Unsupported Acoustic Drop version ${bytes[4]} (need v${VERSION}). Re-encode with the current app.`,
    )
  }
  const nonce = bytes.slice(6, 22)
  let o = 22
  const nameLen = ((bytes[o]! << 8) | bytes[o + 1]!) >>> 0
  o += 2
  if (o + nameLen + 2 > bytes.length) throw new Error('Corrupt header (name)')
  const name = new TextDecoder().decode(bytes.subarray(o, o + nameLen))
  o += nameLen
  const mimeLen = ((bytes[o]! << 8) | bytes[o + 1]!) >>> 0
  o += 2
  if (o + mimeLen + 4 + 4 > bytes.length) throw new Error('Corrupt header (mime)')
  const mime =
    new TextDecoder().decode(bytes.subarray(o, o + mimeLen)) || 'application/octet-stream'
  o += mimeLen
  const size =
    ((bytes[o]! << 24) | (bytes[o + 1]! << 16) | (bytes[o + 2]! << 8) | bytes[o + 3]!) >>> 0
  o += 4
  assertFileSize(size)
  const got =
    ((bytes[o]! << 24) | (bytes[o + 1]! << 16) | (bytes[o + 2]! << 8) | bytes[o + 3]!) >>> 0
  if (got !== crc32(bytes.subarray(0, o))) throw new Error('Header CRC mismatch')
  return { meta: { name, mime, size, nonce: new Uint8Array(nonce) }, headerLen: o + 4 }
}

export function buildChunk(index: number, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(4 + 2 + data.length + 4)
  out[0] = (index >>> 24) & 0xff
  out[1] = (index >>> 16) & 0xff
  out[2] = (index >>> 8) & 0xff
  out[3] = index & 0xff
  if (data.length > 0xffff) throw new Error('Chunk payload exceeds uint16 length field')
  out[4] = (data.length >> 8) & 0xff
  out[5] = data.length & 0xff
  out.set(data, 6)
  const sum = crc32(out.subarray(0, 6 + data.length))
  const c = 6 + data.length
  out[c] = (sum >>> 24) & 0xff
  out[c + 1] = (sum >>> 16) & 0xff
  out[c + 2] = (sum >>> 8) & 0xff
  out[c + 3] = sum & 0xff
  return out
}

export function parseChunk(
  bytes: Uint8Array,
  offset: number,
): { index: number; data: Uint8Array; next: number } {
  if (offset + 6 > bytes.length) throw new Error('Truncated chunk header')
  const index =
    ((bytes[offset]! << 24) |
      (bytes[offset + 1]! << 16) |
      (bytes[offset + 2]! << 8) |
      bytes[offset + 3]!) >>>
    0
  const len = ((bytes[offset + 4]! << 8) | bytes[offset + 5]!) >>> 0
  if (len > CHUNK_PAYLOAD) throw new Error('Chunk too large')
  const end = offset + 6 + len + 4
  if (end > bytes.length) throw new Error('Truncated chunk')
  const slice = bytes.subarray(offset, offset + 6 + len)
  const got =
    ((bytes[offset + 6 + len]! << 24) |
      (bytes[offset + 6 + len + 1]! << 16) |
      (bytes[offset + 6 + len + 2]! << 8) |
      bytes[offset + 6 + len + 3]!) >>>
    0
  if (got !== crc32(slice)) throw new Error(`Chunk ${index} CRC mismatch`)
  return { index, data: bytes.subarray(offset + 6, offset + 6 + len), next: end }
}

export function bytesToSlots(bytes: Uint8Array): number[][] {
  const slots: number[][] = []
  let bitBuf = 0
  let bitCount = 0
  let bi = 0
  const mask = (1 << BITS_PER_SLOT) - 1
  const pushSlot = (slotBits: number) => {
    const ordered: number[] = []
    for (let c = 0; c < CARRIER_COUNT; c++) {
      ordered.push((slotBits >> ((CARRIER_COUNT - 1 - c) * 2)) & 0b11)
    }
    slots.push(ordered)
  }
  while (bi < bytes.length || bitCount >= BITS_PER_SLOT) {
    while (bitCount < BITS_PER_SLOT && bi < bytes.length) {
      bitBuf = (bitBuf << 8) | bytes[bi]!
      bitCount += 8
      bi++
    }
    if (bitCount < BITS_PER_SLOT) break
    const shift = bitCount - BITS_PER_SLOT
    const slotBits = (bitBuf >>> shift) & mask
    bitBuf &= (1 << shift) - 1
    bitCount = shift
    pushSlot(slotBits)
  }
  if (bitCount > 0) {
    pushSlot((bitBuf << (BITS_PER_SLOT - bitCount)) & mask)
  }
  return slots
}

export function slotsToBytes(slots: number[][], byteLength: number): Uint8Array {
  const out = new Uint8Array(byteLength)
  let bitBuf = 0
  let bitCount = 0
  let oi = 0
  for (const slot of slots) {
    if (slot.length !== CARRIER_COUNT) throw new Error('Bad slot width')
    let slotBits = 0
    for (let c = 0; c < CARRIER_COUNT; c++) {
      slotBits = (slotBits << 2) | (slot[c]! & 0b11)
    }
    bitBuf = (bitBuf << BITS_PER_SLOT) | slotBits
    bitCount += BITS_PER_SLOT
    while (bitCount >= 8 && oi < byteLength) {
      const shift = bitCount - 8
      out[oi++] = (bitBuf >>> shift) & 0xff
      bitBuf &= (1 << shift) - 1
      bitCount = shift
    }
    if (oi >= byteLength) break
  }
  if (oi < byteLength) throw new Error('Not enough slots for declared length')
  return out
}

export function randomNonce(): Uint8Array {
  const n = new Uint8Array(16)
  crypto.getRandomValues(n)
  return n
}

/**
 * Fixed public nonce for tone-map (needed before header parse).
 * Per-file secrecy for casual inspection comes from the random header nonce
 * used to scramble payload bytes.
 */
export const PUBLIC_TONE_NONCE = new Uint8Array([
  0xac, 0xd0, 0x70, 0x36, 0x70, 0x75, 0x62, 0x6c, 0x69, 0x63, 0x56, 0x36, 0x21, 0x21, 0x00, 0xff,
])
