/**
 * Fonts as the text feature reads them: the built-in Hershey single-line fonts, the glyphs a text
 * needs of a font (`TextFont`, plain data in font units that the owned shape stores) and the
 * layout (positions of the characters in mm). Outline font files are read in a worker
 * (outline-font.ts), never here: this module holds no font parser.
 * From cnc-code (the user's own project, D103): `src/core/text/font.ts`, with DFYOM's glyph data
 * (path strings instead of flattened polylines: DFYOM fits arcs).
 * Doc: docs/modes/text.md#layout, docs/modes/text.md#fonts-and-licences
 */
import { z } from 'zod'
import { fail, Ok, type AppResult } from '../../shared/result'
import hershey from './hershey/fonts.json'

/** Characters a text holds at most (line breaks included). */
export const TEXT_MAX = 500

/** One character: its advance and its drawing in font units, Y up, the pen at the origin. */
export interface TextGlyph {
  a: number
  /**
   * The drawing as path data of absolute `M`, `L`, `Q` and `C` ('' draws nothing): open strokes
   * for a single-line font, contours closed implicitly for an outline font.
   */
  d: string
}

/** What a text takes of its font: enough to draw that text again without the font. */
export interface TextFont {
  /** Which font: a built-in id or the project asset's path. */
  key: string
  /** true: strokes (cut on the line); false: outlines (pocketed or traced). */
  singleLine: boolean
  unitsPerEm: number
  /** Height of a capital H in font units: what the text's height scales to. */
  capHeight: number
  /** By character, each once, in order of appearance. A character not here is missing. */
  glyphs: Record<string, TextGlyph>
  /** Kerning of the neighbouring pairs the text has (`"AV"`), font units, 0 left out. */
  kerning?: Record<string, number> | undefined
}

const num = z.number().finite()

/** A font's glyphs as read, before it is known where the font is kept. */
export type FontGlyphs = Omit<TextFont, 'key'>

const glyphFields = z.object({
  singleLine: z.boolean(),
  unitsPerEm: num.positive(),
  capHeight: num.positive(),
  glyphs: z.record(
    z.string().min(1).max(8),
    z.object({ a: num, d: z.string().regex(/^[MLQC0-9 .e-]*$/) }),
  ),
  kerning: z.record(z.string().min(2).max(16), num).optional(),
})
export const FontGlyphsSchema: z.ZodType<FontGlyphs> = glyphFields
export const TextFontSchema: z.ZodType<TextFont> = glyphFields.extend({
  key: z.string().min(1).max(200),
})

export interface BuiltinFontInfo {
  readonly id: string
  readonly name: string
}

interface HersheyFont {
  id: string
  name: string
  capHeight: number
  glyphs: Record<string, { a: number; s: number[][] }>
}
const hersheyFonts = hershey.fonts as HersheyFont[]

export const DEFAULT_FONT = 'hershey-sans'

/** The built-in fonts, all single-line, in the picker's order. */
export const BUILTIN_FONTS: readonly BuiltinFontInfo[] = hersheyFonts.map((f) => ({
  id: f.id,
  name: f.name.replace(/ \(.*\)$/, ''),
}))

/**
 * A typed or pasted text as it is stored: `\n` line breaks, a tab as a space, no other control
 * characters, accents composed ("e" + "´" is the font's "é").
 */
export const cleanText = (text: string): string =>
  text
    .replace(/\r\n?|\u2028|\u2029/g, '\n')
    .replace(/\t/g, ' ')
    .replace(/(?!\n)[\p{Cc}\u200b-\u200f\ufeff]/gu, '')
    .normalize('NFC')

/** The text as its lines: CR LF and CR break lines too. */
export const textLines = (text: string): string[] => text.split(/\r\n|\r|\n/)

/** Whether a character only takes room (never missing, never drawn without a glyph). */
export const isSpace = (ch: string): boolean => /^\s$/u.test(ch)

/** The distinct characters of a text's lines, in order of appearance. */
export function textCharacters(text: string): string[] {
  return [...new Set(textLines(text).flatMap((l) => [...l]))]
}

/** The distinct neighbouring pairs of a text's lines, skipping characters `has` refuses. */
export function textPairs(text: string, has: (ch: string) => boolean): [string, string][] {
  const out = new Map<string, [string, string]>()
  for (const l of textLines(text)) {
    const chars = [...l].filter((ch) => has(ch) || isSpace(ch))
    for (let i = 0; i + 1 < chars.length; i++)
      out.set(chars[i]! + chars[i + 1]!, [chars[i]!, chars[i + 1]!])
  }
  return [...out.values()]
}

/** The glyphs of a built-in font that `text` uses. */
export function builtinFont(id: string, text: string): AppResult<TextFont> {
  const f = hersheyFonts.find((h) => h.id === id)
  if (f === undefined)
    return fail('input.malformed', `there is no built-in font ${id}`, {
      issues: [
        {
          path: ['font'],
          rule: 'unknownFont',
          message: 'no such font; design_text_fonts lists them',
          params: { font: id },
        },
      ],
      where: 'builtinFont',
    })
  const glyphs: Record<string, TextGlyph> = {}
  for (const ch of textCharacters(text))
    if (Object.hasOwn(f.glyphs, ch)) {
      const g = f.glyphs[ch]!
      glyphs[ch] = { a: g.a, d: g.s.map(strokePath).join('') }
    }
  return Ok({ key: id, singleLine: true, unitsPerEm: 1000, capHeight: f.capHeight, glyphs })
}

/** A flat `[x, y, …]` stroke as path data. */
function strokePath(s: readonly number[]): string {
  let d = `M${s[0]} ${s[1]}`
  for (let i = 2; i + 1 < s.length; i += 2) d += `L${s[i]} ${s[i + 1]}`
  return d
}

// ── layout ──────────────────────────────────────────────────────────────────────────────────

export const TEXT_ALIGNS = ['left', 'center', 'right'] as const
export type TextAlign = (typeof TEXT_ALIGNS)[number]

/** The numbers of a text's layout (mm; `lineSpacing` a factor of `height`). */
export interface TextLayout {
  text: string
  /** The cap height (a capital H). */
  height: number
  /** Added between neighbouring characters, may be negative. */
  letterSpacing: number
  lineSpacing: number
  align: TextAlign
}

/** A drawn character: its pen position (mm), the first line's baseline at y = 0. */
export interface PlacedGlyph {
  readonly char: string
  readonly line: number
  readonly x: number
  readonly y: number
}

export interface TextPlacement {
  readonly glyphs: readonly PlacedGlyph[]
  /** Font units to mm. */
  readonly scale: number
  /** Characters the font does not have, each once, in order of appearance. */
  readonly missing: readonly string[]
  readonly lines: number
}

/**
 * Places a text's characters (docs/modes/text.md#layout). `ink(char)` is a drawn character's
 * horizontal extent at `scale` (mm, from the pen), undefined when it draws nothing: lines align by
 * the ink of their first and last drawn characters, x = 0 being the left edge, centre or right
 * edge by `align`.
 */
export function layoutText(
  font: FontGlyphs,
  layout: TextLayout,
  ink: (char: string) => readonly [number, number] | undefined,
): TextPlacement {
  const scale = layout.height / font.capHeight
  const glyphs: PlacedGlyph[] = []
  const missing = new Set<string>()
  const lines = textLines(layout.text)
  lines.forEach((line, i) => {
    const y = i === 0 ? 0 : -i * layout.lineSpacing * layout.height
    const placed: { char: string; x: number }[] = []
    let pen = 0
    let min = Infinity
    let max = -Infinity
    let prev: string | undefined
    for (const char of line) {
      const g = Object.hasOwn(font.glyphs, char) ? font.glyphs[char] : undefined
      if (g === undefined && !isSpace(char)) {
        missing.add(char)
        continue
      }
      if (prev !== undefined)
        pen += (font.kerning?.[prev + char] ?? 0) * scale + layout.letterSpacing
      const x = g === undefined ? undefined : ink(char)
      if (x !== undefined) {
        placed.push({ char, x: pen })
        min = Math.min(min, pen + x[0])
        max = Math.max(max, pen + x[1])
      }
      // a font without a space glyph still gets a word gap: a quarter em
      pen += (g === undefined ? font.unitsPerEm / 4 : g.a) * scale
      prev = char
    }
    if (placed.length === 0) return
    const dx = layout.align === 'left' ? -min : layout.align === 'right' ? -max : -(min + max) / 2
    for (const p of placed) glyphs.push({ char: p.char, line: i, x: p.x + dx, y })
  })
  return { glyphs, scale, missing: [...missing], lines: lines.length }
}

/** The characters of `text` that `font` does not have, each once (spaces are never missing). */
export const missingCharacters = (font: FontGlyphs, text: string): string[] =>
  textCharacters(text).filter((ch) => !isSpace(ch) && !Object.hasOwn(font.glyphs, ch))

// ── the text in a gCode comment ─────────────────────────────────────────────────────────────

/** Characters a gCode comment carries of a text at most. */
export const COMMENT_TEXT_MAX = 24

/**
 * A text's first line with something to show, for a gCode comment: letters, digits, spaces and
 * the few marks that mean nothing to a controller. Everything else (parentheses, semicolons,
 * `%`, `!`, `~`, `?`, `$`, control and non-ASCII characters) is left out, so it can never close
 * the comment, start a line or reach GRBL as a real-time command; at most `COMMENT_TEXT_MAX`
 * characters. '' when nothing is left.
 */
export function commentText(text: string): string {
  for (const line of textLines(text)) {
    const safe = line
      // "Müller" reads Muller, not M ller
      .normalize('NFD')
      .replace(/\p{M}/gu, '')
      .replace(/[^A-Za-z0-9 .,:+_/#&'"-]/g, ' ')
      .replace(/ +/g, ' ')
      .trim()
    if (safe !== '') return safe.slice(0, COMMENT_TEXT_MAX).trim()
  }
  return ''
}
