/**
 * The text feature kind (docs/modes/text.md): letters on a face, engraved on the strokes of a
 * single-line font, or an outline font pocketed or traced. It owns one read-only shape
 * `<id>_glyphs` (a text record, resolved by text/resolve.ts) and one operation that cuts it: the
 * Line `<id>_line` or the pocket `<id>_pocket`, placed like a pocket's named shape, so Clones,
 * mirrors, side faces and user planes need nothing of their own.
 *
 * The record holds the glyphs the text uses, so a project opens, draws and cuts without the font;
 * the font is read only when the text or the font changes (text/commands.ts `prepare`).
 * Only types come from feature.ts, which registers this kind as built in.
 */
import { z } from 'zod'
import type { Issue, IssuePath } from '../../../shared/errors/app-error'
import { parseWith } from '../../../shared/parse'
import { collect, fail, None, Ok, Some, type AppResult, type Option } from '../../../shared/result'
import type { Region2dPort } from '../../geometry/2d/port'
import { grooveWidth } from '../../geometry/line'
import type { DfmWarning } from '../../geometry/model'
import { quantityDto, quantityFromDTO } from '../../library/item'
import type { Stock } from '../../library/stock'
import type { ProjectDoc } from '../../project/document'
import type { Quantity } from '../../quantity/quantity'
import type { QuantityDTO } from '../../quantity/quantity.dto'
import { Rational } from '../../quantity/rational'
import {
  BUILTIN_FONTS,
  builtinFont,
  missingCharacters,
  TEXT_ALIGNS,
  TEXT_MAX,
  type TextAlign,
  type TextFont,
} from '../../text/font'
import type {
  ExpandedOperation,
  ExpansionContext,
  FeatureBase,
  FeatureKindSpec,
  SpanGeometry,
} from '../feature'
import { FeatureDtoSchema, type FeatureDTO } from '../feature.dto'
import { derivedLength } from '../hole'
import { lineDeepest, type Anchor, type Operation, type Point } from '../operation'
import { AnchorDtoSchema } from '../part.dto'
import type { ShapeDTO, TextRecord } from '../shape.dto'
import { lineCutter } from '../tool-choice'
import { textGaps } from './narrow'

/** A font of the app, or an outline font copied into the project (`path`: its asset). */
export type FontRef =
  | { readonly kind: 'builtin'; readonly id: string }
  | { readonly kind: 'asset'; readonly name: string; readonly path: string }

/** `engrave`: a groove on the strokes or outlines; `pocket`: recessed letters (outline fonts). */
export const TEXT_CUTS = ['engrave', 'pocket'] as const
export type TextCut = (typeof TEXT_CUTS)[number]

/** Baseline distances allowed, × the height. */
export const LINE_SPACING_MAX = 10

export interface Text extends FeatureBase {
  readonly kind: 'text'
  readonly text: string
  readonly font: FontRef
  /** Cap height. */
  readonly height: Quantity
  readonly letterSpacing: Quantity
  /** × `height`, baseline to baseline. */
  readonly lineSpacing: Quantity
  readonly align: TextAlign
  /** Where `anchor` of the text's box goes (face frame). */
  readonly center: Point
  readonly anchor: Anchor
  readonly rotation: Option<Quantity>
  readonly mirror: boolean
  readonly cut: TextCut
  readonly depth: Quantity
  /**
   * The glyphs a command just read of an asset font for this text (text/commands.ts): transient,
   * never in the record; without it the owned shape keeps the glyphs it has.
   */
  readonly read?: TextFont | undefined
}

export const glyphsId = (featureId: string): string => `${featureId}_glyphs`

/** The font's key in a text record (`TextFont.key`): the built-in id or the asset's path. */
export const fontKey = (f: FontRef): string => (f.kind === 'builtin' ? f.id : f.path)

/** Only the built-in fonts are strokes; an outline font's letters have an inside to pocket. */
export const isSingleLine = (f: FontRef): boolean => f.kind === 'builtin'

// ── record ─────────────────────────────────────────────────────────────────────────────────

const length = () => quantityDto('length')

export const FontRefSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('builtin'), id: z.string().min(1).max(64) }),
  z.object({
    kind: z.literal('asset'),
    name: z.string().min(1).max(200),
    path: z.string().regex(/^assets\/[0-9a-f]{64}\.(ttf|otf)$/),
  }),
])

/** The stored text (`part.features[]`); `anchor`, `rotation` and `mirror` only when set. */
const TextDtoSchema = FeatureDtoSchema.extend({
  kind: z.literal('text'),
  text: z.string().min(1).max(TEXT_MAX),
  font: FontRefSchema,
  height: length(),
  letterSpacing: length(),
  lineSpacing: quantityDto('scalar'),
  align: z.enum(TEXT_ALIGNS),
  center: z.tuple([length(), length()]),
  anchor: AnchorDtoSchema.optional(),
  rotation: quantityDto('angle').optional(),
  mirror: z.literal(true).optional(),
  cut: z.enum(TEXT_CUTS),
  depth: length(),
})

const CENTRE: Anchor = Object.freeze({ u: 'centre', v: 'centre' })

function textFromDTO(raw: FeatureDTO): AppResult<Text> {
  const parsed = parseWith(TextDtoSchema, raw, 'textFromDTO')
  if (parsed.isErr()) return parsed
  const d = parsed.unwrap()
  const q = (dto: QuantityDTO, ...path: (string | number)[]) => quantityFromDTO(dto, ...path)
  return collect([
    q(d.height, 'height'),
    q(d.letterSpacing, 'letterSpacing'),
    q(d.lineSpacing, 'lineSpacing'),
    q(d.center[0], 'center', 0),
    q(d.center[1], 'center', 1),
    q(d.depth, 'depth'),
    ...(d.rotation === undefined ? [] : [q(d.rotation, 'rotation')]),
  ]).map(([height, letterSpacing, lineSpacing, u, v, depth, rotation]) => ({
    kind: 'text' as const,
    id: d.id,
    name: d.name,
    on: d.on,
    text: d.text,
    font: d.font,
    height: height!,
    letterSpacing: letterSpacing!,
    lineSpacing: lineSpacing!,
    align: d.align,
    center: [u!, v!] as const,
    anchor: d.anchor ?? CENTRE,
    rotation: rotation === undefined ? None : Some(rotation),
    mirror: d.mirror === true,
    cut: d.cut,
    depth: depth!,
  }))
}

function textToDTO(t: Text): FeatureDTO {
  return {
    id: t.id,
    kind: 'text',
    name: t.name,
    on: t.on,
    text: t.text,
    font: { ...t.font },
    height: t.height.toDTO(),
    letterSpacing: t.letterSpacing.toDTO(),
    lineSpacing: t.lineSpacing.toDTO(),
    align: t.align,
    center: [t.center[0].toDTO(), t.center[1].toDTO()],
    ...(t.anchor.u === 'centre' && t.anchor.v === 'centre' ? {} : { anchor: { ...t.anchor } }),
    ...(t.rotation.isSome() ? { rotation: t.rotation.unwrap().toDTO() } : {}),
    ...(t.mirror ? { mirror: true } : {}),
    cut: t.cut,
    depth: t.depth.toDTO(),
  }
}

/** The text with every quantity re-evaluated (a depth given as an expression of a surface). */
function reevaluateText(
  t: Text,
  at: (q: Quantity, path: string) => AppResult<Quantity>,
): AppResult<Text> {
  return collect([
    at(t.height, 'height'),
    at(t.letterSpacing, 'letterSpacing'),
    at(t.lineSpacing, 'lineSpacing'),
    at(t.center[0], 'center.0'),
    at(t.center[1], 'center.1'),
    at(t.depth, 'depth'),
    ...(t.rotation.isSome() ? [at(t.rotation.unwrap(), 'rotation')] : []),
  ]).map(([height, letterSpacing, lineSpacing, u, v, depth, rotation]) => ({
    ...t,
    height: height!,
    letterSpacing: letterSpacing!,
    lineSpacing: lineSpacing!,
    center: [u!, v!] as const,
    depth: depth!,
    rotation: rotation === undefined ? None : Some(rotation),
  }))
}

// ── invariants ─────────────────────────────────────────────────────────────────────────────

/** Field rules that need no geometry; the depth's and the face's are the owned operation's. */
function textInvariants(t: Text): Issue[] {
  const issues: Issue[] = []
  const check = (ok: boolean, path: string, rule: string, message: string) => {
    if (!ok) issues.push({ path: [path], rule, message })
  }
  check(t.text.trim() !== '', 'text', 'textEmpty', 'needs at least one character to cut')
  check(t.height.exact.compare(Rational.ZERO) > 0, 'height', 'positive', 'must be greater than 0')
  const ls = t.lineSpacing.canonical
  check(
    ls > 0 && ls <= LINE_SPACING_MAX,
    'lineSpacing',
    'lineSpacingRange',
    `must be over 0 and at most ${LINE_SPACING_MAX}`,
  )
  check(
    !(t.cut === 'pocket' && isSingleLine(t.font)),
    'cut',
    'textPocketFont',
    'a single-line font has no inside to pocket; choose an outline font or engrave',
  )
  return issues
}

// ── expansion ──────────────────────────────────────────────────────────────────────────────

/** The one operation that cuts the letters, placing the owned shape as a pocket places a shape. */
function expandText(t: Text, ctx: ExpansionContext): AppResult<readonly ExpandedOperation[]> {
  const place = {
    kind: 'named' as const,
    center: t.center,
    anchor: t.anchor,
    shapeId: glyphsId(t.id),
    rotation: t.rotation,
    mirror: t.mirror,
  }
  if (t.cut === 'pocket')
    return derivedLength(Rational.ZERO, ctx.units).map((zero) => [
      {
        role: 'pocket',
        operation: { kind: 'pocket', on: t.on, shape: place, depth: t.depth, floorRadius: zero },
      },
    ])
  return Ok([
    {
      role: 'line',
      words: 'engrave',
      operation: {
        kind: 'line',
        on: t.on,
        paths: [place],
        depth: { kind: 'constant', depth: t.depth },
        blend: None,
        within: None,
      },
    },
  ])
}

/**
 * The owned shape: the layout in mm and the glyphs. A built-in font gives them here; an asset
 * font's come from the command that read it (`t.read`), else from a record that already has this
 * text in this font (a duplicate), else the feature keeps its last letters (`dfm.textFont`).
 */
function textShapes(t: Text, ctx: ExpansionContext): AppResult<readonly ShapeDTO[]> {
  const key = fontKey(t.font)
  const records = ctx.shapes.flatMap((s) => (s.text === undefined ? [] : [{ id: s.id, r: s.text }]))
  const own = records.find((x) => x.id === glyphsId(t.id))?.r
  const same = (r: TextRecord | undefined) => r?.font.key === key && r.text === t.text
  const letters: AppResult<Pick<TextRecord, 'text' | 'font'>> =
    t.font.kind === 'builtin'
      ? builtinFont(t.font.id, t.text).map((font) => ({ text: t.text, font }))
      : t.read !== undefined
        ? Ok({ text: t.text, font: t.read })
        : same(own)
          ? Ok(own!)
          : lastLetters(records.find((x) => same(x.r))?.r ?? own)
  if (letters.isErr()) return letters
  const { text, font } = letters.unwrap()
  // nothing of the text in the font: refused at the field, not a shape that draws nothing
  if (!Object.values(font.glyphs).some((g) => g.d !== ''))
    return fail('input.malformed', 'the font has none of these characters', {
      issues: [
        {
          path: ['text'],
          rule: 'textNoGlyphs',
          message: 'the font has none of these characters',
          params: { characters: missingCharacters(font, text).join(' ') },
        },
      ],
      where: 'textShapes',
    })
  return Ok([
    {
      id: glyphsId(t.id),
      name: `${t.name} · letters`,
      items: [],
      owner: t.id,
      text: {
        text,
        height: t.height.canonical,
        letterSpacing: t.letterSpacing.canonical,
        lineSpacing: t.lineSpacing.canonical,
        align: t.align,
        font,
      },
    },
  ])
}

function lastLetters(r: TextRecord | undefined): AppResult<Pick<TextRecord, 'text' | 'font'>> {
  return r !== undefined
    ? Ok(r)
    : fail('input.malformed', 'the font of the text was not read', {
        issues: [{ path: ['font'], rule: 'unreadableFont', message: 'the font was not read' }],
        where: 'textShapes',
      })
}

// ── checks ─────────────────────────────────────────────────────────────────────────────────

/** Owned operation parameter → text field. */
function textFieldOf(role: string, path: IssuePath): IssuePath | undefined {
  if (role !== 'line' && role !== 'pocket') return undefined
  const head = String(path[0])
  if (head === 'on' || head === 'depth') return [head, ...path.slice(1)]
  // `shape.center.0` (pocket), `paths.0.center.0` (Line)
  const rest = head === 'shape' ? path.slice(1) : head === 'paths' ? path.slice(2) : undefined
  if (rest !== undefined)
    return ['center', 'anchor', 'rotation', 'mirror'].includes(String(rest[0])) ? rest : ['text']
  // the owned shape's resolution names the text's own fields (resolve.ts)
  if (head === 'shapes') return path.slice(2)
  return undefined
}

/** The feature's letters record in the part's shapes. */
export const textRecord = (featureId: string, shapes: readonly ShapeDTO[]) =>
  shapes.find((s) => s.id === glyphsId(featureId))?.text

/** The characters a finding lists (each once), at most ten. */
const listed = (chars: readonly string[]): string =>
  `${chars.slice(0, 10).join(' ')}${chars.length > 10 ? ' …' : ''}`

/**
 * `dfm.textMissingGlyphs`, `dfm.textFont` (the letters cut are not the text typed: its font could
 * not be read) and `dfm.textNarrow`; `operation` = the feature id.
 * Doc: docs/modes/text.md#checks-dfm
 */
function textWarnings(
  t: Text,
  _ops: readonly Operation[],
  _stock: Stock,
  _units: unknown,
  shapes: readonly ShapeDTO[],
  geometry: SpanGeometry,
): DfmWarning[] {
  const rec = textRecord(t.id, shapes)
  if (rec === undefined) return []
  const out: DfmWarning[] = []
  if (rec.text !== t.text || rec.font.key !== fontKey(t.font))
    out.push({
      code: 'dfm.textFont',
      severity: 'warning',
      message: `${t.name}: the font ${t.font.kind === 'asset' ? t.font.name : t.font.id} cannot be read, so the letters are still those of the text before`,
      operation: t.id,
      parameter: 'font',
      params: {
        feature: t.id,
        font: t.font.kind === 'asset' ? t.font.name : t.font.id,
      },
    })
  const missing = missingCharacters(rec.font, rec.text)
  if (missing.length > 0)
    out.push({
      code: 'dfm.textMissingGlyphs',
      severity: 'warning',
      message: `${t.name}: the font does not have ${listed(missing)}; left out`,
      operation: t.id,
      parameter: 'text',
      params: { feature: t.id, characters: listed(missing), count: missing.length },
    })
  const line = geometry.operations.find((o) => o.id === `${t.id}_line`)
  if (line?.kind === 'line' && geometry.region2d !== undefined) {
    const width = grooveWidth(line.cutter, t.depth.canonical)
    const narrow = textGaps(geometry.region2d, rec).filter((g) => g.gap <= width)
    if (narrow.length > 0) {
      const gap = Math.min(...narrow.map((g) => g.gap))
      const chars = [...new Set(narrow.map((g) => g.char))]
      out.push({
        code: 'dfm.textNarrow',
        severity: 'warning',
        message: `${t.name}: the groove is ${round2(width)} mm wide and the strokes of ${listed(chars)} are ${round2(gap)} mm apart, so letters fill in; make it shallower, the text larger or the tool finer`,
        operation: t.id,
        parameter: 'depth',
        params: {
          feature: t.id,
          width: round2(width),
          gap: round2(gap),
          characters: listed(chars),
        },
      })
    }
  }
  return out
}

const round2 = (v: number): number => Math.round(v * 100) / 100

/** Results of `design.text.set`: the groove's width at depth (engrave). */
function textResult(
  t: Text,
  _shapes: readonly ShapeDTO[],
  _port: Region2dPort | undefined,
  owned: {
    readonly operations: readonly Operation[]
    readonly snapshots?: ProjectDoc['snapshots']
  },
): Record<string, number> {
  const line = owned.operations.find((o) => o.id === `${t.id}_line`)
  return line?.kind === 'line'
    ? { maxWidth: round2(grooveWidth(lineCutter(line, owned.snapshots), lineDeepest(line.depth))) }
    : {}
}

/** The font's name as people read it ("Hershey Sans", "Arial Bold"). */
export const fontName = (f: FontRef): string =>
  f.kind === 'asset' ? f.name : (BUILTIN_FONTS.find((b) => b.id === f.id)?.name ?? f.id)

export const textSpec: FeatureKindSpec<Text> = {
  kind: 'text',
  idPrefix: 'text',
  label: 'Text',
  schema: TextDtoSchema,
  fromDTO: textFromDTO,
  toDTO: textToDTO,
  invariants: textInvariants,
  expand: expandText,
  reevaluate: reevaluateText,
  ownedShapes: textShapes,
  fieldOf: textFieldOf,
  spanWarnings: textWarnings,
  resultOf: textResult,
}
