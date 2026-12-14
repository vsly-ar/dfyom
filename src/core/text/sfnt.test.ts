// From cnc-code (the user's own project, D103): `src/core/text/sfnt.test.ts`; the limits and
// `readSfntFaces` are DFYOM's. Doc: docs/modes/text.md#reading-font-files
import { describe, expect, it } from 'vitest'
import { collection, fixtureFontBytes } from './font.fixture'
import { opentype } from './opentype-module'
import { extractFace, readSfntFaces, sfntFaces, withReadableCmap } from './sfnt'

describe('sfntFaces', () => {
  it('reads family, style, outline kind of a plain font', () => {
    expect(sfntFaces(fixtureFontBytes())).toEqual([
      { index: 0, family: 'Test Sans', style: 'Bold', hasOutlines: true, ext: 'otf' },
    ])
  })

  it('lists every face of a collection', () => {
    const ttc = collection([fixtureFontBytes('First'), fixtureFontBytes('Second')])
    expect(sfntFaces(ttc).map((f) => [f.index, f.family])).toEqual([
      [0, 'First'],
      [1, 'Second'],
    ])
  })

  it('reads the same faces without reading the whole file', async () => {
    const ttc = collection([fixtureFontBytes('First'), fixtureFontBytes('Second')])
    let bytes = 0
    const faces = await readSfntFaces((o, n) => {
      const part = ttc.slice(o, o + n)
      bytes += part.length
      return Promise.resolve(part)
    }, ttc.length)
    expect(faces).toEqual(sfntFaces(ttc))
    expect(bytes).toBeGreaterThan(0)
  })

  it('refuses a file that claims more than fonts have', () => {
    const many = new Uint8Array(12 + 16 * 300)
    new DataView(many.buffer).setUint32(0, 0x00010000)
    new DataView(many.buffer).setUint16(4, 300)
    expect(() => sfntFaces(many)).toThrow(/Damaged/)
    const faces = new Uint8Array(12 + 4 * 1000)
    new DataView(faces.buffer).setUint32(0, 0x74746366)
    new DataView(faces.buffer).setUint32(8, 1000)
    expect(() => sfntFaces(faces)).toThrow(/Damaged/)
  })

  it('refuses bytes that are not a font', () => {
    expect(() => sfntFaces(new Uint8Array(4))).toThrow(/too short/)
    expect(() => sfntFaces(new TextEncoder().encode('hello, this is not a font'))).toThrow(
      /Not a TrueType or OpenType font/,
    )
  })
})

describe('extractFace', () => {
  it('returns a plain font unchanged', () => {
    const f = fixtureFontBytes()
    expect(extractFace(f, 0)).toBe(f)
    expect(() => extractFace(f, 1)).toThrow(/no face 1/)
  })

  it('copies a face out of a collection into a standalone font that parses the same', () => {
    const second = fixtureFontBytes('Second')
    const face = extractFace(collection([fixtureFontBytes('First'), second]), 1)
    expect(sfntFaces(face)).toEqual(sfntFaces(second))
    const a = opentype.parse(face).charToGlyph('O').path.commands
    const b = opentype.parse(second).charToGlyph('O').path.commands
    expect(a).toEqual(b)
  })
})

/**
 * The font with a new cmap: its own subtable under (3, 1), then a format 6 subtable (which
 * opentype.js can't read) under (0, 3), listed last as Apple fonts do.
 */
function withFormat6Cmap(font: Uint8Array): Uint8Array {
  const v = new DataView(font.buffer, font.byteOffset)
  const n = v.getUint16(4)
  const rec = Array.from({ length: n }, (_, i) => 12 + 16 * i).find(
    (p) => String.fromCharCode(...font.subarray(p, p + 4)) === 'cmap',
  )!
  const old = v.getUint32(rec + 8)
  const sub = old + v.getUint32(old + 8) // the single (3, 1) subtable
  const subLen = v.getUint16(sub + 2)
  const f6 = [6, 12, 0, 72, 1, 2] // format, length, language, firstCode 'H', 1 entry, glyph 2
  const table = new Uint8Array(4 + 16 + subLen + 12)
  const tv = new DataView(table.buffer)
  tv.setUint16(2, 2)
  tv.setUint16(4, 3)
  tv.setUint16(6, 1)
  tv.setUint32(8, 20)
  tv.setUint16(12, 0)
  tv.setUint16(14, 3)
  tv.setUint32(16, 20 + subLen)
  table.set(font.subarray(sub, sub + subLen), 20)
  f6.forEach((x, i) => tv.setUint16(20 + subLen + 2 * i, x))
  const at = (font.length + 3) & ~3
  const out = new Uint8Array(at + table.length)
  out.set(font)
  out.set(table, at)
  const ov = new DataView(out.buffer)
  ov.setUint32(rec + 8, at)
  ov.setUint32(rec + 12, table.length)
  return out
}

describe('withReadableCmap', () => {
  it('leaves a font with one readable cmap entry alone', () => {
    const f = fixtureFontBytes()
    expect(withReadableCmap(f)).toBe(f)
  })

  it('keeps only the best readable cmap entry, so opentype.js can read the font', () => {
    const font = withFormat6Cmap(fixtureFontBytes())
    expect(() => opentype.parse(font)).toThrow(/format 6/)
    const fixed = withReadableCmap(font)
    expect(opentype.parse(fixed).charToGlyph('O').path.commands).toEqual(
      opentype.parse(fixtureFontBytes()).charToGlyph('O').path.commands,
    )
    expect(font[0]).toBe(fixed[0]) // a copy; the input is not changed
    expect(() => opentype.parse(font)).toThrow(/format 6/)
  })
})
