/**
 * A tiny outline font built in memory, so text tests don't depend on installed fonts
 * (CI has none of them). Units per em 1000, cap height 700.
 * From cnc-code (the user's own project, D103): `src/core/testing/font.ts`.
 */
import type { Path as GlyphPath } from 'opentype.js'
import { opentype } from './opentype-module'

const { Font, Glyph, Path } = opentype

/** Axis-aligned rectangle contour; `ccw` picks the winding. */
function rect(p: GlyphPath, x0: number, y0: number, x1: number, y1: number, ccw: boolean) {
  p.moveTo(x0, y0)
  const corners: [number, number][] = ccw
    ? [
        [x1, y0],
        [x1, y1],
        [x0, y1],
      ]
    : [
        [x0, y1],
        [x1, y1],
        [x1, y0],
      ]
  for (const [x, y] of corners) p.lineTo(x, y)
  p.close()
}

function glyph(name: string, ch: string | null, advance: number, draw: (p: GlyphPath) => void) {
  const path = new Path()
  draw(path)
  return new Glyph({
    name,
    ...(ch ? { unicode: ch.codePointAt(0)! } : {}),
    advanceWidth: advance,
    path,
  })
}

/**
 * Glyphs: "H" a solid 400 × 700 block; "O" a block with a 200 × 300 hole; "X" two overlapping
 * bars of the same winding (one area by the non-zero rule, a hole by even-odd); "I" a 40 units
 * wide bar; "C" a block with a curved bottom; space. Family "Test Sans", style "Bold".
 */
export function fixtureFontBytes(family = 'Test Sans'): Uint8Array {
  const glyphs = [
    glyph('.notdef', null, 500, () => {}),
    glyph('space', ' ', 300, () => {}),
    glyph('H', 'H', 600, (p) => rect(p, 100, 0, 500, 700, false)),
    glyph('O', 'O', 600, (p) => {
      rect(p, 100, 0, 500, 700, false)
      rect(p, 200, 200, 400, 500, true)
    }),
    glyph('X', 'X', 600, (p) => {
      rect(p, 100, 0, 400, 700, false)
      rect(p, 200, 0, 500, 700, false)
    }),
    glyph('I', 'I', 200, (p) => rect(p, 80, 0, 120, 700, false)),
    glyph('C', 'C', 600, (p) => {
      p.moveTo(100, 100)
      p.quadraticCurveTo(300, -100, 500, 100)
      p.lineTo(500, 700)
      p.lineTo(100, 700)
      p.close()
    }),
  ]
  const font = new Font({
    familyName: family,
    styleName: 'Bold',
    unitsPerEm: 1000,
    ascender: 800,
    descender: -200,
    glyphs,
  })
  return new Uint8Array(font.toArrayBuffer())
}

/** A font collection (.ttc) of the given fonts, each with its own copy of its tables. */
export function collection(fonts: Uint8Array[]): Uint8Array {
  const header = 12 + 4 * fonts.length
  const out = new Uint8Array(header + fonts.reduce((s, f) => s + f.length, 0))
  const v = new DataView(out.buffer)
  out.set([0x74, 0x74, 0x63, 0x66], 0) // 'ttcf'
  v.setUint32(4, 0x00010000)
  v.setUint32(8, fonts.length)
  let at = header
  for (const [i, f] of fonts.entries()) {
    v.setUint32(12 + 4 * i, at)
    out.set(f, at)
    // Table offsets in a collection count from the start of the file.
    const n = new DataView(f.buffer, f.byteOffset).getUint16(4)
    for (let t = 0; t < n; t++) {
      const p = at + 12 + 16 * t + 8
      v.setUint32(p, v.getUint32(p) + at)
    }
    at += f.length
  }
  return out
}
