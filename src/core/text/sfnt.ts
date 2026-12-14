/**
 * Just enough of the TrueType/OpenType ("sfnt") file format to list a file's faces by name and
 * to copy one face out of a collection, without parsing outlines.
 * From cnc-code (the user's own project, D103): `src/core/text/sfnt.ts`; added here: limits on
 * what a damaged file may claim, and reading a file's faces without reading the whole file.
 * Format reference: the OpenType spec, "Font file" and "name" table chapters.
 * Doc: docs/modes/text.md#reading-font-files
 *
 * These functions throw a plain Error on bytes that are no font; callers wrap them (`tryCatch`).
 */

export interface SfntFace {
  /** Face index inside a collection; 0 for a plain font file. */
  index: number
  family: string
  style: string
  /** Has TrueType (`glyf`) or CFF outlines; false for bitmap-only fonts like colour emoji. */
  hasOutlines: boolean
  /** 'otf' for CFF outlines, 'ttf' otherwise. */
  ext: 'ttf' | 'otf'
}

const TRUETYPE = 0x00010000
const OTTO = 0x4f54544f // 'OTTO': CFF outlines
const TRUE = 0x74727565 // 'true': old Apple TrueType
const TTCF = 0x74746366 // 'ttcf': collection

/** What a font file may claim: real ones stay far below, a damaged one must not cost much. */
const MAX_FACES = 256
const MAX_TABLES = 256
const MAX_NAME_RECORDS = 4096
const MAX_NAME_BYTES = 2 * 1024 * 1024

/** Largest font file read, and the largest face stored in a project. */
export const FONT_MAX_BYTES = 64 * 1024 * 1024

interface TableRecord {
  tag: string
  checksum: number
  offset: number
  length: number
}

const view = (bytes: Uint8Array) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)

/**
 * Offsets of each face's table directory: one for a plain font, several for a collection.
 * `bytes` is the file or its start.
 */
function faceOffsets(bytes: Uint8Array): number[] {
  if (bytes.length < 12) throw new Error('Not a font file (too short)')
  const v = view(bytes)
  const tag = v.getUint32(0)
  if (tag === TTCF) {
    const n = v.getUint32(8)
    if (n === 0 || n > MAX_FACES || 12 + 4 * n > bytes.length)
      throw new Error('Damaged font collection')
    return Array.from({ length: n }, (_, i) => v.getUint32(12 + 4 * i))
  }
  if (tag === TRUETYPE || tag === OTTO || tag === TRUE) return [0]
  throw new Error('Not a TrueType or OpenType font')
}

/** The table directory at `dirOffset` of `bytes`; `size`: the file the offsets count in. */
function tables(
  bytes: Uint8Array,
  dirOffset: number,
  size = bytes.length,
): { version: number; tables: TableRecord[] } {
  const v = view(bytes)
  if (dirOffset + 12 > bytes.length) throw new Error('Damaged font file')
  const version = v.getUint32(dirOffset)
  const n = v.getUint16(dirOffset + 4)
  if (n > MAX_TABLES || dirOffset + 12 + 16 * n > bytes.length) throw new Error('Damaged font file')
  const out: TableRecord[] = []
  for (let i = 0; i < n; i++) {
    const p = dirOffset + 12 + 16 * i
    const rec = {
      tag: String.fromCharCode(bytes[p]!, bytes[p + 1]!, bytes[p + 2]!, bytes[p + 3]!),
      checksum: v.getUint32(p + 4),
      offset: v.getUint32(p + 8),
      length: v.getUint32(p + 12),
    }
    if (rec.offset + rec.length > size) throw new Error(`Damaged font table ${rec.tag}`)
    out.push(rec)
  }
  return { version, tables: out }
}

/** Mac Roman is ASCII in the range font names use; anything else becomes '?'. */
const macRoman = (b: Uint8Array) =>
  Array.from(b, (c) => (c < 128 ? String.fromCharCode(c) : '?')).join('')
const utf16be = (b: Uint8Array) => {
  let s = ''
  for (let i = 0; i + 1 < b.length; i += 2) s += String.fromCharCode((b[i]! << 8) | b[i + 1]!)
  return s
}

/**
 * Name ids 16/17 (typographic family/style), else 1/2, of a `name` table's bytes (empty: none).
 * English Windows names preferred.
 */
function readNames(table: Uint8Array): { family: string; style: string } {
  const found = new Map<number, { score: number; text: string }>()
  if (table.length >= 6) {
    const v = view(table)
    const count = Math.min(v.getUint16(2), MAX_NAME_RECORDS)
    const strings = v.getUint16(4)
    for (let i = 0; i < count; i++) {
      const p = 6 + 12 * i
      if (p + 12 > table.length) break
      const [platform, encoding, language, nameId, length, offset] = [0, 2, 4, 6, 8, 10].map((k) =>
        v.getUint16(p + k),
      ) as [number, number, number, number, number, number]
      if (![1, 2, 16, 17].includes(nameId)) continue
      const start = strings + offset
      if (length > 512 || start + length > table.length) continue
      const raw = table.subarray(start, start + length)
      let score: number
      let text: string
      if (platform === 3 && (encoding === 1 || encoding === 0 || encoding === 10)) {
        score = language === 0x409 ? 4 : 3
        text = utf16be(raw)
      } else if (platform === 0) {
        score = 2
        text = utf16be(raw)
      } else if (platform === 1 && encoding === 0) {
        score = language === 0 ? 1 : 0
        text = macRoman(raw)
      } else continue
      const prev = found.get(nameId)
      if (text.trim() && (!prev || score > prev.score)) found.set(nameId, { score, text })
    }
  }
  // a name is a label: no control characters, bounded
  const get = (id: number) =>
    found
      .get(id)
      ?.text.replace(/[\p{Cc}\p{Cf}\p{Cs}]/gu, '')
      .trim()
      .slice(0, 80) || undefined
  return { family: get(16) ?? get(1) ?? 'Unnamed font', style: get(17) ?? get(2) ?? 'Regular' }
}

function faceOf(
  index: number,
  t: { version: number; tables: TableRecord[] },
  names: Uint8Array,
): SfntFace {
  const has = (tag: string) => t.tables.some((r) => r.tag === tag)
  return {
    index,
    ...readNames(names),
    hasOutlines: has('glyf') || has('CFF '),
    ext: t.version === OTTO ? 'otf' : 'ttf',
  }
}

/** Every face in a font file or collection. Throws if the bytes aren't a font. */
export function sfntFaces(bytes: Uint8Array): SfntFace[] {
  return faceOffsets(bytes).map((dir, index) => {
    const t = tables(bytes, dir)
    const name = t.tables.find((r) => r.tag === 'name')
    return faceOf(
      index,
      t,
      name === undefined
        ? new Uint8Array(0)
        : bytes.subarray(name.offset, name.offset + Math.min(name.length, MAX_NAME_BYTES)),
    )
  })
}

/**
 * `sfntFaces` of a file of `size` bytes reading only its directories and name tables (a list of
 * installed fonts reads kilobytes of each file, not all of it). `read` gives up to `length` bytes
 * at `offset`.
 */
export async function readSfntFaces(
  read: (offset: number, length: number) => Promise<Uint8Array>,
  size: number,
): Promise<SfntFace[]> {
  const head = await read(0, Math.min(size, 12 + 4 * MAX_FACES))
  const out: SfntFace[] = []
  for (const [index, dir] of faceOffsets(head).entries()) {
    if (dir + 12 > size) throw new Error('Damaged font file')
    const t = tables(await read(dir, Math.min(size - dir, 12 + 16 * MAX_TABLES)), 0, size)
    const name = t.tables.find((r) => r.tag === 'name')
    const names =
      name === undefined
        ? new Uint8Array(0)
        : await read(name.offset, Math.min(name.length, MAX_NAME_BYTES))
    out.push(faceOf(index, t, names))
  }
  return out
}

/**
 * The face at `index` as a standalone font file: its table directory and tables copied into a
 * new buffer with the offsets rewritten. A plain font file comes back unchanged.
 */
export function extractFace(bytes: Uint8Array, index: number): Uint8Array {
  const offsets = faceOffsets(bytes)
  const dir = offsets[index]
  if (dir === undefined) throw new Error(`The font file has no face ${index}`)
  if (offsets.length === 1 && dir === 0) return bytes
  const t = tables(bytes, dir)
  const pad4 = (n: number) => (n + 3) & ~3
  const headerLen = 12 + 16 * t.tables.length
  const total = t.tables.reduce((sum, r) => sum + pad4(r.length), headerLen)
  // tables may overlap in a collection, but never add up to more than the file holds much over
  if (total > FONT_MAX_BYTES) throw new Error('Damaged font collection')
  const out = new Uint8Array(total)
  const ov = new DataView(out.buffer)
  out.set(bytes.subarray(dir, dir + 12), 0) // version, numTables, search hints
  let at = headerLen
  for (const [i, r] of t.tables.entries()) {
    const p = 12 + 16 * i
    for (let k = 0; k < 4; k++) out[p + k] = r.tag.charCodeAt(k)
    ov.setUint32(p + 4, r.checksum)
    ov.setUint32(p + 8, at)
    ov.setUint32(p + 12, r.length)
    out.set(bytes.subarray(r.offset, r.offset + r.length), at)
    at += pad4(r.length)
  }
  return out
}

/** cmap subtables opentype.js reads, best first: [platform, encoding, format]. */
const CMAP_PREFERENCE: [number, number, number][] = [
  [3, 10, 12],
  [0, 6, 12],
  [0, 4, 12],
  [3, 1, 4],
  [0, 3, 4],
  [0, 2, 4],
  [0, 1, 4],
  [0, 0, 4],
  [3, 0, 4],
  [1, 0, 0],
]

/**
 * The font with its `cmap` (character → glyph map) reduced to the one subtable opentype.js
 * reads best. opentype.js takes the last usable-looking entry, which in many Apple fonts is a
 * format it can't read (6) or a Mac Roman table it mis-decodes. Why: docs/modes/text.md#reading-font-files.
 * Returns the bytes unchanged when there is nothing to fix; never changes the outlines.
 */
export function withReadableCmap(bytes: Uint8Array): Uint8Array {
  const offsets = faceOffsets(bytes)
  if (offsets.length !== 1 || offsets[0] !== 0) return bytes
  const cmap = tables(bytes, 0).tables.find((t) => t.tag === 'cmap')
  if (!cmap || cmap.length < 4) return bytes
  const v = view(bytes)
  const n = v.getUint16(cmap.offset + 2)
  const records: { platform: number; encoding: number; offset: number; format: number }[] = []
  for (let i = 0; i < n; i++) {
    const p = cmap.offset + 4 + 8 * i
    if (p + 8 > cmap.offset + cmap.length) break
    const offset = v.getUint32(p + 4)
    if (offset + 2 > cmap.length) continue
    records.push({
      platform: v.getUint16(p),
      encoding: v.getUint16(p + 2),
      offset,
      format: v.getUint16(cmap.offset + offset),
    })
  }
  for (const [platform, encoding, format] of CMAP_PREFERENCE) {
    const best = records.find(
      (r) => r.platform === platform && r.encoding === encoding && r.format === format,
    )
    if (!best) continue
    if (records.length === 1) return bytes
    const out = bytes.slice()
    const ov = view(out)
    // One encoding record; the subtables stay where they are, so their offsets still hold.
    ov.setUint16(cmap.offset + 2, 1)
    ov.setUint16(cmap.offset + 4, best.platform)
    ov.setUint16(cmap.offset + 6, best.encoding)
    ov.setUint32(cmap.offset + 8, best.offset)
    return out
  }
  return bytes
}
