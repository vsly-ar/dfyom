// A text record to geometry (docs/modes/text.md#geometry): golden shapes, arcs where letters are
// round, overlaps and counters by the non-zero rule, the anchor frame, and records without text.
import { describe, expect, it } from 'vitest'
import { expectErrCode, expectOk } from '../../../shared/testing/result'
import { chainLength } from '../../geometry/2d/measure'
import { regionArea } from '../../geometry/2d/model'
import { fixtureFontBytes } from '../../text/font.fixture'
import { builtinFont, type FontGlyphs } from '../../text/font'
import { fontFace, parseFont, textFontOf } from '../../text/outline-font'
import type { TextRecord } from '../shape.dto'
import { resolveText } from './resolve'
import { nodeRegion2d } from '../../geometry/2d/testing/node-wasm'

const region2d = nodeRegion2d()
const LAYOUT = { height: 10, letterSpacing: 0, lineSpacing: 1.6, align: 'center' as const }
const hershey = (text: string, id = 'hershey-sans'): TextRecord => ({
  text,
  ...LAYOUT,
  font: expectOk(builtinFont(id, text)),
})
const outline = (text: string, over: Partial<FontGlyphs> = {}): TextRecord => {
  const face = expectOk(fontFace(fixtureFontBytes(), 0))
  const font = expectOk(textFontOf(expectOk(parseFont(face.bytes)), text))
  return { text, ...LAYOUT, font: { key: 'k', ...font, ...over } }
}
const r4 = (v: number) => Math.round(v * 1e4) / 1e4 + 0

function summary(t: TextRecord) {
  const r = expectOk(resolveText(region2d, t))
  const frame = [...r.frame.min, ...r.frame.max].map(r4)
  if (r.kind === 'region') {
    const loops = r.region.pieces.flatMap((p) => [p.outer, ...p.holes])
    const els = loops.flatMap((l) => l.elements)
    return {
      pieces: r.region.pieces.length,
      holes: loops.length - r.region.pieces.length,
      lines: els.filter((e) => e.kind === 'line').length,
      arcs: els.filter((e) => e.kind === 'arc').length,
      area: r4(regionArea(r.region)),
      frame,
    }
  }
  const els = r.paths.flatMap((p) => p.elements)
  return {
    paths: r.paths.length,
    lines: els.filter((e) => e.kind === 'line').length,
    arcs: els.filter((e) => e.kind === 'arc').length,
    length: r4(r.paths.reduce((n, p) => n + chainLength(p), 0)),
    frame,
  }
}

describe('golden shapes: the same record gives the same geometry', () => {
  it('single-line letters', () => {
    expect(summary(hershey('DFYOM 12'))).toMatchInlineSnapshot(`
      {
        "arcs": 72,
        "frame": [
          -35.219,
          0,
          35.219,
          10,
        ],
        "length": 175.7458,
        "lines": 13,
        "paths": 14,
      }
    `)
    expect(summary(hershey('Signs\n& Labels', 'hershey-script'))).toMatchInlineSnapshot(`
      {
        "arcs": 348,
        "frame": [
          -27.1391,
          -16,
          27.1391,
          10,
        ],
        "length": 321.3379,
        "lines": 14,
        "paths": 19,
      }
    `)
  })

  it('outline letters', () => {
    expect(summary(outline('HOXIC'))).toMatchInlineSnapshot(`
      {
        "arcs": 8,
        "area": 219.3062,
        "frame": [
          -17.1429,
          0,
          17.1429,
          10,
        ],
        "holes": 1,
        "lines": 27,
        "pieces": 5,
      }
    `)
    expect(summary(outline('XO\nC'))).toMatchInlineSnapshot(`
      {
        "arcs": 8,
        "area": 156.449,
        "frame": [
          -7.1429,
          -16,
          7.1429,
          10,
        ],
        "holes": 1,
        "lines": 19,
        "pieces": 3,
      }
    `)
  })
})

describe('what a record draws', () => {
  it('a letter whose contours stop short of their start is closed', () => {
    const open: FontGlyphs['glyphs'] = { H: { a: 600, d: 'M100 0L100 700L500 700L500 0' } }
    const closed = { H: { a: 600, d: 'M100 0L100 700L500 700L500 0L100 0' } }
    expect(summary(outline('H', { glyphs: open }))).toEqual(
      summary(outline('H', { glyphs: closed })),
    )
    expect(summary(outline('H', { glyphs: open })).area).toBeCloseTo((400 / 70) * 10, 4)
  })

  it('the frame is the ink width by the letters’ height, whatever hangs below', () => {
    const plain = expectOk(resolveText(region2d, hershey('HI'))).frame
    const hang = expectOk(resolveText(region2d, hershey('HIgj'))).frame
    expect([plain.min[1], plain.max[1]]).toEqual([0, 10])
    expect([hang.min[1], hang.max[1]]).toEqual([0, 10])
    expect(expectOk(resolveText(region2d, hershey('H\nI'))).frame.min[1]).toBe(-16)
  })

  it('damaged path data draws nothing: an error at the text, never bad geometry', () => {
    for (const d of ['M1', 'M0 0L', 'M0 0Lx 1', 'C1 2 3', 'M0 0L0 0', ''])
      expect(
        expectErrCode(
          resolveText(region2d, outline('H', { glyphs: { H: { a: 600, d } } })),
          'model.invariant',
        ).issues[0],
      ).toMatchObject({ path: ['text'], rule: 'textEmpty' })
  })

  it('too much detail is refused', () => {
    const zig = Array.from({ length: 1900 }, (_, i) => `L${i} ${i % 2 === 0 ? 700 : 0}`).join('')
    const font: TextRecord['font'] = {
      key: 'k',
      singleLine: true,
      unitsPerEm: 1000,
      capHeight: 700,
      glyphs: { H: { a: 2000, d: `M0 0${zig}` } },
    }
    expect(
      expectErrCode(
        resolveText(region2d, { text: 'H'.repeat(40), ...LAYOUT, height: 700, font }),
        'model.invariant',
      ).issues[0],
    ).toMatchObject({ rule: 'textTooDetailed' })
  })
})
