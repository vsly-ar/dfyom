// A text record to geometry (docs/modes/text.md#geometry): golden shapes, arcs where letters are
// round, overlaps and counters by the non-zero rule, the anchor frame, and records without text.
import { describe, expect, it } from 'vitest'
import { expectErrCode, expectOk } from '../../../shared/testing/result'
import { chainLength } from '../../geometry/2d/measure'
import { arcSweep, regionArea, type Element } from '../../geometry/2d/model'
import { CHORD_TOLERANCE, type Vec2 } from '../../geometry/model'
import { fixtureFontBytes } from '../../text/font.fixture'
import { BUILTIN_FONTS, builtinFont, type FontGlyphs } from '../../text/font'
import { fontFace, parseFont, textFontOf } from '../../text/outline-font'
import type { TextRecord } from '../shape.dto'
import { glyphSegments, resolveText } from './resolve'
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
        "arcs": 64,
        "frame": [
          -35.219,
          0,
          35.219,
          10,
        ],
        "length": 175.739,
        "lines": 18,
        "paths": 14,
      }
    `)
    expect(summary(hershey('Signs\n& Labels', 'hershey-script'))).toMatchInlineSnapshot(`
      {
        "arcs": 307,
        "frame": [
          -27.1391,
          -16,
          27.1391,
          10,
        ],
        "length": 321.1163,
        "lines": 48,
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

// The strokes the font draws against the lines and arcs made of them (DF1395).
describe('single-line letters keep the font’s strokes', () => {
  const PRINTABLE = Array.from({ length: 94 }, (_, i) => String.fromCharCode(33 + i))
  const sampled = (e: Element): Vec2[] => {
    const at = (k: number): Vec2 => {
      if (e.kind === 'line')
        return [e.a[0] + ((e.b[0] - e.a[0]) * k) / 60, e.a[1] + ((e.b[1] - e.a[1]) * k) / 60]
      const g = Math.atan2(e.a[1] - e.centre[1], e.a[0] - e.centre[0]) + (arcSweep(e) * k) / 60
      const r = Math.hypot(e.a[0] - e.centre[0], e.a[1] - e.centre[1])
      return [e.centre[0] + r * Math.cos(g), e.centre[1] + r * Math.sin(g)]
    }
    return Array.from({ length: 61 }, (_, k) => at(k))
  }
  const toLine = (p: Vec2, a: Vec2, b: Vec2) => {
    const d: Vec2 = [b[0] - a[0], b[1] - a[1]]
    const t = ((p[0] - a[0]) * d[0] + (p[1] - a[1]) * d[1]) / (d[0] ** 2 + d[1] ** 2 || 1)
    const u = Math.max(0, Math.min(1, t))
    return Math.hypot(p[0] - a[0] - d[0] * u, p[1] - a[1] - d[1] * u)
  }
  /** One character: the font's chords, and the distance from a point to what is drawn. */
  const letter = (char: string, id: string) => {
    const t = hershey(char, id)
    const strokes = glyphSegments(t.font.glyphs[char]!.d, t.height / t.font.capHeight)
    const chords = strokes.flat().flatMap((s): [Vec2, Vec2][] => {
      if (s.kind !== 'line') throw new Error('Hershey strokes are lines')
      return [
        [
          [s.a.x, s.a.y],
          [s.b.x, s.b.y],
        ],
      ]
    })
    const r = expectOk(resolveText(region2d, t))
    if (r.kind !== 'paths') throw new Error('paths expected')
    // the layout moves the letter sideways only: back by the first stroke's start
    const dx = r.paths[0]!.elements[0]!.a[0] - chords[0]![0][0]
    const drawn = r.paths.map((p) => p.elements.flatMap(sampled))
    const off = ([x, y]: Vec2) =>
      Math.min(...drawn.flatMap((l) => l.slice(1).map((b, i) => toLine([x + dx, y], l[i]!, b))))
    return { chords, off, elements: r.paths.flatMap((p) => p.elements) }
  }
  const worst = ([a, b]: [Vec2, Vec2], off: (p: Vec2) => number) =>
    Math.max(
      ...Array.from({ length: 11 }, (_, k) =>
        off([a[0] + ((b[0] - a[0]) * k) / 10, a[1] + ((b[1] - a[1]) * k) / 10]),
      ),
    )
  const length = ([a, b]: [Vec2, Vec2]) => Math.hypot(b[0] - a[0], b[1] - a[1])

  it.each(BUILTIN_FONTS.map((f) => f.id))('%s: upright and level strokes are straight', (id) => {
    const bent: string[] = []
    let stems = 0
    for (const char of PRINTABLE) {
      const { chords, off } = letter(char, id)
      for (const c of chords) {
        const square = Math.min(Math.abs(c[0][0] - c[1][0]), Math.abs(c[0][1] - c[1][1])) < 1e-9
        if (!square || length(c) < 4) continue
        stems++
        const d = worst(c, off)
        if (d > CHORD_TOLERANCE + 1e-3) bent.push(`${char} ${d.toFixed(3)}`)
      }
    }
    expect(stems).toBeGreaterThan(0)
    expect(bent).toEqual([])
  })

  it('the arm and the stem of a "Y" and the slanted stem of a "t" stay straight', () => {
    for (const id of ['hershey-sans-bold', 'hershey-serif']) {
      const { chords, off } = letter('Y', id)
      expect(Math.max(...chords.map((c) => worst(c, off)))).toBeLessThan(CHORD_TOLERANCE + 1e-3)
    }
    // the slanted stem of the script "t"
    const { chords, off } = letter('t', 'hershey-script')
    const stem = chords.reduce((m, c) => (length(c) > length(m) ? c : m))
    expect(length(stem)).toBeGreaterThan(8)
    expect(worst(stem, off)).toBeLessThan(CHORD_TOLERANCE + 1e-3)
  })

  it('round letters stay round', () => {
    for (const { id } of BUILTIN_FONTS)
      for (const char of 'OSC') {
        const { elements } = letter(char, id)
        const arcs = elements.filter((e) => e.kind === 'arc').length
        expect(arcs, `${id} ${char}`).toBeGreaterThan(elements.length * 0.6)
      }
    expect(letter('O', 'hershey-sans').elements.every((e) => e.kind === 'arc')).toBe(true)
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
