// Fonts and layout (docs/modes/text.md#layout, #reading-font-files, #cutting): the built-in fonts,
// what is read of a font file, hostile files, the layout rules and the text of a gCode comment.
// From cnc-code (the user's own project, D103), adapted: `src/core/text/font.test.ts`.
import { describe, expect, it, vi } from 'vitest'
import { expectOk } from '../../shared/testing/result'
import { fixtureFontBytes } from './font.fixture'
import {
  BUILTIN_FONTS,
  builtinFont,
  cleanText,
  commentText,
  FontGlyphsSchema,
  layoutText,
  missingCharacters,
  textPairs,
  type FontGlyphs,
  type TextLayout,
} from './font'
import { fontFace, parseFont, textFontOf } from './outline-font'

const ALPHABET = 'HELLO'
const sans = (text: string) => expectOk(builtinFont('hershey-sans', text))
const base: TextLayout = {
  text: ALPHABET,
  height: 10,
  letterSpacing: 0,
  lineSpacing: 1.5,
  align: 'left',
}
/** Horizontal extent of a glyph's path data at `scale`. */
const inkOf = (f: FontGlyphs, scale: number) => (ch: string) => {
  const d = f.glyphs[ch]!.d
  if (d === '') return undefined
  const xs = [...d.matchAll(/[ML](-?[\d.]+) /g)].map((m) => Number(m[1]) * scale)
  return [Math.min(...xs), Math.max(...xs)] as const
}
const lay = (f: FontGlyphs, l: TextLayout) => layoutText(f, l, inkOf(f, l.height / f.capHeight))
/** Ink extent of one laid out line. */
const extent = (f: FontGlyphs, l: TextLayout, line = 0) => {
  const t = lay(f, l)
  const ink = inkOf(f, t.scale)
  const g = t.glyphs.filter((x) => x.line === line)
  return [
    Math.min(...g.map((x) => x.x + ink(x.char)![0])),
    Math.max(...g.map((x) => x.x + ink(x.char)![1])),
  ] as const
}
const readFont = (bytes: Uint8Array, text: string) =>
  fontFace(bytes, 0)
    .andThen((f) => parseFont(f.bytes))
    .andThen((f) => textFontOf(f, text))

describe('the built-in fonts', () => {
  it('are the four Hershey designs and give only the characters asked for', () => {
    expect(BUILTIN_FONTS).toEqual([
      { id: 'hershey-sans', name: 'Hershey Sans' },
      { id: 'hershey-sans-bold', name: 'Hershey Sans Bold' },
      { id: 'hershey-serif', name: 'Hershey Serif' },
      { id: 'hershey-script', name: 'Hershey Script' },
    ])
    for (const f of BUILTIN_FONTS) {
      const font = expectOk(builtinFont(f.id, 'AB A'))
      expect(Object.keys(font.glyphs).sort()).toEqual([' ', 'A', 'B'])
      expect(font.singleLine).toBe(true)
      expect(FontGlyphsSchema.safeParse(font).success).toBe(true)
    }
  })

  it('have every printable ASCII character', () => {
    const ascii = Array.from({ length: 95 }, (_, i) => String.fromCharCode(32 + i)).join('')
    for (const f of BUILTIN_FONTS)
      expect(missingCharacters(expectOk(builtinFont(f.id, ascii)), ascii), f.id).toEqual([])
  })

  it('an unknown id is an error at the font', () => {
    expect(builtinFont('nope', 'A').unwrapErr().issues[0]).toMatchObject({
      path: ['font'],
      rule: 'unknownFont',
    })
  })
})

describe('layout', () => {
  it('aligns every line by its ink, not by its advances', () => {
    const f = sans('HI\nHELLO')
    const width = (l: TextLayout) => extent(f, l)[1] - extent(f, l)[0]
    for (const line of [0, 1]) {
      const l = { ...base, text: 'HI\nHELLO' }
      expect(extent(f, l, line)[0]).toBeCloseTo(0, 9)
      expect(extent(f, { ...l, align: 'right' }, line)[1]).toBeCloseTo(0, 9)
      const c = extent(f, { ...l, align: 'center' }, line)
      expect(c[0] + c[1]).toBeCloseTo(0, 9)
    }
    expect(width({ ...base, align: 'center' })).toBeCloseTo(width(base), 9)
  })

  it('letter spacing widens a line by (letters − 1) × spacing, a negative one narrows it', () => {
    const f = sans(ALPHABET)
    const w = (letterSpacing: number) => {
      const [a, b] = extent(f, { ...base, letterSpacing })
      return b - a
    }
    expect(w(2) - w(0)).toBeCloseTo(8, 9)
    expect(w(-1) - w(0)).toBeCloseTo(-4, 9)
  })

  it('a line is lineSpacing × height lower; an empty one keeps its place', () => {
    const t = lay(sans('H\n\nH'), { ...base, text: 'H\n\nH' })
    expect(t.glyphs.map((g) => g.y)).toEqual([0, -30])
    expect(t.lines).toBe(3)
  })

  it('missing characters are listed once and take no room; spaces are never missing', () => {
    const f = sans('A中 B中')
    const t = lay(f, { ...base, text: 'A中 B中' })
    expect(t.missing).toEqual(['中'])
    expect(t.glyphs.map((g) => g.char)).toEqual(['A', 'B'])
    expect(lay(f, { ...base, text: 'A B' }).glyphs[1]!.x).toBe(t.glyphs[1]!.x)
  })

  it('pairs are kerned within a line only', () => {
    expect(textPairs('AV\nAT', () => true).map((p) => p.join(''))).toEqual(['AV', 'AT'])
  })
})

describe('a font file', () => {
  const bytes = fixtureFontBytes()

  it('gives the used glyphs as Béziers in font units, its cap height and advances', () => {
    const f = expectOk(readFont(bytes, 'HO C?'))
    expect(f).toMatchObject({ singleLine: false, unitsPerEm: 1000, capHeight: 700 })
    expect(Object.keys(f.glyphs)).toEqual(['H', 'O', ' ', 'C'])
    expect(f.glyphs['H']!.a).toBe(600)
    expect(f.glyphs['O']!.d.match(/M/g)).toHaveLength(2)
    expect(f.glyphs['C']!.d).toMatch(/[CQ]/)
    expect(missingCharacters(f, 'HO C?')).toEqual(['?'])
    expect(FontGlyphsSchema.safeParse(f).success).toBe(true)
  })

  it('the same bytes give the same glyphs', () => {
    expect(readFont(bytes, 'HOXIC').unwrap()).toEqual(readFont(bytes.slice(), 'HOXIC').unwrap())
  })

  it('damaged files give a typed error or plain glyphs, never a throw or a hang', () => {
    // a small deterministic generator: the same damage in every run
    let seed = 7
    const next = (n: number) => {
      seed = (seed * 1103515245 + 12345) % 2147483648
      return seed % n
    }
    // the parser writes notes of its own about damaged glyphs
    vi.spyOn(console, 'log').mockImplementation(() => undefined)
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const started = performance.now()
    let refused = 0
    for (let i = 0; i < 1500; i++) {
      let b = bytes.slice()
      for (let k = 0; k <= next(6); k++) b[next(b.length)] = [0, 255, 127, 128, next(256)][next(5)]!
      if (i % 10 === 0) b = b.slice(0, next(b.length))
      const r = readFont(b, 'HOXIC ')
      if (r.isErr()) {
        refused++
        expect(r.unwrapErr().code).toBe('input.malformed')
        expect(r.unwrapErr().issues[0]!.path).toEqual(['font'])
      } else expect(FontGlyphsSchema.safeParse(r.unwrap()).success).toBe(true)
    }
    vi.restoreAllMocks()
    expect(refused).toBeGreaterThan(100)
    expect(performance.now() - started).toBeLessThan(60_000)
  }, 90_000)
})

describe('the stored text and the text of a comment', () => {
  it('keeps line breaks and composes accents; other control characters go', () => {
    expect(cleanText('A\r\nB\rC D\tE\u0000\u0018\u007f​')).toBe('A\nB\nC\nD E')
    expect(cleanText('é')).toBe('é')
  })

  it('is the first line with something in it, plain ASCII, at most 24 characters', () => {
    expect(commentText('HELLO')).toBe('HELLO')
    expect(commentText('\n  \nSecond\nThird')).toBe('Second')
    expect(commentText('Müller & Söhne')).toBe('Muller & Sohne')
    expect(commentText(') G0 Z-50 (; M3')).toBe('G0 Z-50 M3')
    expect(commentText('!~?$%\u0018漢字')).toBe('')
    expect(commentText('x'.repeat(100))).toHaveLength(24)
    for (let c = 0; c < 0x3000; c++)
      expect(commentText(`a${String.fromCharCode(c)}b`)).toMatch(/^[A-Za-z0-9 .,:+_/#&'"-]*$/)
  })
})
