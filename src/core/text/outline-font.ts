/**
 * Reads an outline font file (TrueType, OpenType, a collection's face) for a text: the glyphs and
 * kerning that text uses, in font units. Runs in a worker (font-task.ts) only: a font file is
 * untrusted input, and parsing one may throw, take long or use much memory; there it costs a
 * timed-out task, never the app.
 * From cnc-code (the user's own project, D103): `outlineFont` of `src/core/text/font.ts`; here the
 * glyphs stay Béziers (DFYOM fits arcs) and are bounded.
 * Doc: docs/modes/text.md#reading-font-files
 */
import type { Font, PathCommand } from 'opentype.js'
import { fail, Ok, tryCatch, type AppResult } from '../../shared/result'
import { textCharacters, textPairs, type FontGlyphs, type TextGlyph } from './font'
import { opentype } from './opentype-module'
import { extractFace, sfntFaces, withReadableCmap, type SfntFace } from './sfnt'

/** Path commands of one glyph, and of all the glyphs a text uses, at most. */
export const GLYPH_COMMANDS_MAX = 2_000
export const TEXT_COMMANDS_MAX = 20_000
/** Coordinates, in em, beyond which a glyph is damaged. */
const MAX_EM = 20

export const unreadableFont = (message: string, rule = 'unreadableFont') =>
  fail('input.malformed', `the font cannot be read: ${message}`, {
    issues: [{ path: ['font'], rule, message }],
    where: 'readFont',
  })

/** A font face as a file of its own, with its names. */
export interface FontFace {
  readonly face: SfntFace
  /** The face as a standalone font file (a plain font file: the file itself). */
  readonly bytes: Uint8Array
}

/** The face at `index` of a font file's bytes (a collection holds several). */
export function fontFace(bytes: Uint8Array, index: number): AppResult<FontFace> {
  const faces = tryCatch(() => sfntFaces(bytes), 'input.malformed', 'not a font file')
  if (faces.isErr()) return unreadableFont(causeOf(faces.unwrapErr()))
  const face = faces.unwrap()[index]
  if (face === undefined) return unreadableFont(`the file has no face ${index}`)
  if (!face.hasOutlines)
    return unreadableFont(`${face.family} has no outlines (a bitmap or colour font)`, 'fontBitmap')
  const own = tryCatch(() => extractFace(bytes, index), 'input.malformed', 'damaged font file')
  if (own.isErr()) return unreadableFont(causeOf(own.unwrapErr()))
  return Ok({ face, bytes: own.unwrap() })
}

const causeOf = (e: { readonly cause?: unknown; readonly message: string }): string =>
  (e.cause instanceof Error ? e.cause.message : e.message).slice(0, 200)

/** A standalone font file parsed. */
export function parseFont(bytes: Uint8Array): AppResult<Font> {
  const r = tryCatch(
    () => opentype.parse(withReadableCmap(bytes)),
    'input.malformed',
    'damaged font file',
  )
  if (r.isErr()) return unreadableFont(causeOf(r.unwrapErr()))
  const em = r.unwrap().unitsPerEm
  if (!Number.isFinite(em) || em < 16 || em > 16_384)
    return unreadableFont(`${em} units per em`, 'fontDamaged')
  return r
}

/** What `text` takes of a parsed font. */
export function textFontOf(font: Font, text: string): AppResult<FontGlyphs> {
  const r = tryCatch(() => read(font, text), 'input.malformed', 'damaged font file')
  if (r.isErr()) return unreadableFont(causeOf(r.unwrapErr()))
  return r.unwrap()
}

function read(font: Font, text: string): AppResult<FontGlyphs> {
  const em = font.unitsPerEm
  const glyphOf = (ch: string) => {
    const g = font.charToGlyph(ch)
    // index 0 is .notdef: the font does not have the character
    return g !== undefined && g !== null && g.index !== 0 ? g : undefined
  }
  const glyphs: Record<string, TextGlyph> = {}
  let total = 0
  for (const ch of textCharacters(text)) {
    const g = glyphOf(ch)
    if (g === undefined) continue
    const commands = g.path.commands
    total += commands.length
    if (commands.length > GLYPH_COMMANDS_MAX || total > TEXT_COMMANDS_MAX)
      return unreadableFont(`its letters are too detailed (${ch})`, 'fontTooDetailed')
    const a = g.advanceWidth ?? 0
    const d = pathData(commands, em * MAX_EM)
    if (d === undefined || !Number.isFinite(a) || Math.abs(a) > em * MAX_EM)
      return unreadableFont(`the letter ${ch} is damaged`, 'fontDamaged')
    glyphs[ch] = { a: round(a), d }
  }
  const kerning: Record<string, number> = {}
  for (const [l, r] of textPairs(text, (ch) => Object.hasOwn(glyphs, ch))) {
    const a = glyphOf(l)
    const b = glyphOf(r)
    if (a === undefined || b === undefined) continue
    const k = font.getKerningValue(a, b)
    if (Number.isFinite(k) && k !== 0 && Math.abs(k) <= em) kerning[l + r] = round(k)
  }
  return Ok({
    singleLine: false,
    unitsPerEm: em,
    capHeight: capHeight(font, glyphOf('H')?.path.commands),
    glyphs,
    ...(Object.keys(kerning).length === 0 ? {} : { kerning }),
  })
}

/** The `OS/2` table's cap height, else the drawn H's, else 0.7 em; each only when plausible. */
function capHeight(font: Font, h: readonly PathCommand[] | undefined): number {
  const em = font.unitsPerEm
  const drawn = Math.max(0, ...(h ?? []).map((c) => c.y ?? 0))
  const ok = (v: number | undefined): v is number =>
    v !== undefined && Number.isFinite(v) && v >= em / 10 && v <= em * 3
  const stated = font.tables.os2?.sCapHeight
  return ok(stated) ? stated : ok(drawn) ? round(drawn) : 0.7 * em
}

const round = (v: number): number => Math.round(v * 100) / 100 + 0

/** Commands as path data; undefined when a coordinate is not a number or beyond `max`. */
function pathData(commands: readonly PathCommand[], max: number): string | undefined {
  let ok = true
  const n = (v: number | undefined) => {
    if (v === undefined || !Number.isFinite(v) || Math.abs(v) > max) {
      ok = false
      return 0
    }
    return round(v)
  }
  let d = ''
  for (const c of commands)
    switch (c.type) {
      case 'M':
      case 'L':
        d += `${c.type}${n(c.x)} ${n(c.y)}`
        break
      case 'Q':
        d += `Q${n(c.x1)} ${n(c.y1)} ${n(c.x)} ${n(c.y)}`
        break
      case 'C':
        d += `C${n(c.x1)} ${n(c.y1)} ${n(c.x2)} ${n(c.y2)} ${n(c.x)} ${n(c.y)}`
        break
      case 'Z':
        break
    }
  return ok ? d : undefined
}
