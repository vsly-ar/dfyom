/**
 * `design.text.set` (docs/modes/text.md#agent-api) and `design.text.fonts`, the fonts
 * they take. A new font, or a changed text in an outline font, is read before the document changes
 * (`prepare`): a file the caller named or an installed font goes through a worker and is copied
 * into the project; the glyphs then live in the owned shape, so nothing else needs the font.
 */
import { z } from 'zod'
import {
  Err,
  fail,
  None,
  Ok,
  Some,
  type AppResult,
  type AsyncAppResult,
} from '../../../shared/result'
import { AppError } from '../../../shared/errors/app-error'
import type { CommandContext } from '../../commands/context'
import { defineCommand, type AnyCommand } from '../../commands/define'
import { assetPathOf, isAssetPath } from '../../project/assets'
import type { ProjectDoc } from '../../project/document'
import type { Quantity } from '../../quantity/quantity'
import { Rational } from '../../quantity/rational'
import {
  BUILTIN_FONTS,
  cleanText,
  DEFAULT_FONT,
  TEXT_ALIGNS,
  TEXT_MAX,
  type FontGlyphs,
  type TextFont,
} from '../../text/font'
import { readFontTask, type ReadFontInput, type ReadFontOutput } from '../../text/font-task'
import { AnchorArg, PointArg, Src } from '../commands'
import { featureKindCommands, type FeatureCommandSpec } from '../feature-commands'
import { derivedLength } from '../hole'
import { CENTRE_ANCHOR, DEFAULTS, type Point } from '../operation'
import { faceRect } from '../pattern/pattern'
import { ABSOLUTE_PATH } from '../reference-commands'
import { textDetach } from './detach'
import {
  fontKey,
  glyphsId,
  isSingleLine,
  TEXT_CUTS,
  textSpec,
  type FontRef,
  type Text,
  type TextCut,
} from './text'

/** Font files an agent or the file dialog may name; the content decides, not the name. */
export const FONT_FILE = /\.(ttf|otf|ttc|otc)$/i

/** An installed font's id: `installed:<family>/<style>` (src/main/fonts.ts). */
const INSTALLED = /^installed:/

const FontArg = z.union([
  z.string().min(1).max(200),
  z.object({
    file: z.string().min(1).max(4096),
    face: z.number().int().min(0).max(255).optional(),
  }),
])

const params = {
  text: z.string().min(1).max(TEXT_MAX).describe('Line breaks start new lines'),
  font: FontArg.describe(
    `design.text.fonts id, or { file } (absolute .ttf/.otf/.ttc, copied in); default ${DEFAULT_FONT}`,
  ),
  height: Src.describe('Cap height, default 10 mm'),
  letterSpacing: Src.describe('Added between letters, may be negative'),
  lineSpacing: Src.describe('× height, default 1.6'),
  align: z.enum(TEXT_ALIGNS),
  center: PointArg.describe('Default face centre'),
  anchor: AnchorArg,
  rotation: Src,
  mirror: z.boolean(),
  cut: z.enum(TEXT_CUTS).describe('pocket (default): outline fonts only'),
  depth: Src.describe('Default engrave 0.5, pocket 1.5 mm'),
}
type Args = Partial<z.output<z.ZodObject<typeof params>>>

/** What `prepare` found: the font to use and, when it was read, the text's glyphs. */
interface Prepared {
  readonly font: FontRef
  readonly read?: TextFont | undefined
}

// ── fonts ───────────────────────────────────────────────────────────────────────────────────

const WHERE = 'design.text.font'

const fontIssue = (rule: string, message: string, params?: Record<string, unknown>) =>
  fail('input.malformed', `font: ${message}`, {
    issues: [{ path: ['font'], rule, message, ...(params === undefined ? {} : { params }) }],
    where: WHERE,
  })

interface TextDto {
  readonly kind: string
  readonly id: string
  readonly text?: string
  readonly font?: FontRef
}

/** The outline fonts the project's texts use, each once. */
export function projectFonts(
  doc: Pick<ProjectDoc, 'parts'>,
): Extract<FontRef, { kind: 'asset' }>[] {
  const out = new Map<string, Extract<FontRef, { kind: 'asset' }>>()
  for (const p of Object.values(doc.parts))
    for (const f of (p.features ?? []) as readonly TextDto[])
      if (f.kind === 'text' && f.font?.kind === 'asset') out.set(f.font.path, f.font)
  return [...out.values()]
}

const read = (ctx: CommandContext, input: ReadFontInput): AsyncAppResult<ReadFontOutput> =>
  ctx.services.workers.run(readFontTask, input, {
    signal: new AbortController().signal,
    progress: () => undefined,
  })

/** A failed read at the font field: a file that cannot be opened, or a task stopped by its time. */
const atFont = (e: AppError): AppError =>
  e.issues.length > 0
    ? e.mapIssues((i) => ({ ...i, path: ['font'] }))
    : new AppError(e.code, e.message, {
        issues: [
          {
            path: ['font'],
            rule: 'unreadableFont',
            message:
              e.code === 'op.timeout'
                ? 'reading the font takes too long'
                : 'the font file cannot be read',
          },
        ],
        cause: e,
      })

/** A font file copied into the project, with the text's glyphs. */
async function importFont(
  ctx: CommandContext,
  path: string,
  face: number,
  text: string,
): AsyncAppResult<Prepared> {
  const session = ctx.services.project
  if (session === undefined)
    return fail('internal.unexpected', 'no project session configured', { where: WHERE })
  const r = await read(ctx, { path, face, text, bytes: true })
  if (r.isErr()) return Err(atFont(r.unwrapErr()).withContext(WHERE))
  const { family, style, ext, font, bytes } = r.unwrap()
  if (bytes === undefined)
    return fail('internal.unexpected', 'the font task gave no bytes', { where: WHERE })
  const stored = await session.storeAsset(bytes, ext)
  if (stored.isErr()) return Err(stored.unwrapErr().withContext(WHERE))
  const ref: FontRef = {
    kind: 'asset',
    name: style === 'Regular' ? family : `${family} ${style}`,
    path: assetPathOf(stored.unwrap().sha256, ext),
  }
  return Ok({ font: ref, read: keyed(ref, font) })
}

const keyed = (ref: FontRef, font: FontGlyphs): TextFont => ({ key: fontKey(ref), ...font })

/** The font a `font` argument names, read when it is an outline font. */
async function chosenFont(
  doc: ProjectDoc,
  ctx: CommandContext,
  arg: NonNullable<Args['font']>,
  text: string,
): AsyncAppResult<Prepared> {
  if (typeof arg !== 'string') {
    if (!ABSOLUTE_PATH.test(arg.file)) return fontIssue('absolutePath', 'must be an absolute path')
    if (!FONT_FILE.test(arg.file))
      return fontIssue('fontFile', 'must be a .ttf, .otf, .ttc or .otc file')
    return importFont(ctx, arg.file, arg.face ?? 0, text)
  }
  if (BUILTIN_FONTS.some((f) => f.id === arg)) return Ok({ font: { kind: 'builtin', id: arg } })
  if (isAssetPath(arg)) {
    const font = projectFonts(doc).find((f) => f.path === arg)
    if (font !== undefined) return readAsset(ctx, font, text)
  }
  if (INSTALLED.test(arg)) {
    const found = await ctx.services.fonts?.find(arg)
    if (found?.isErr() === true) return Err(found.unwrapErr().withContext(WHERE))
    const file = found?.unwrap()
    if (file !== undefined) return importFont(ctx, file.path, file.face, text)
  }
  return fontIssue('unknownFont', 'no such font; design_text_fonts lists them', {
    font: arg.slice(0, 100),
  })
}

async function readAsset(
  ctx: CommandContext,
  font: Extract<FontRef, { kind: 'asset' }>,
  text: string,
): AsyncAppResult<Prepared> {
  const file =
    ctx.services.project?.assetFile(font.path) ??
    fail('internal.unexpected', 'no project session configured', { where: WHERE })
  if (file.isErr()) return Err(file.unwrapErr())
  const r = await read(ctx, { path: file.unwrap(), face: 0, text, bytes: false })
  return r
    .map((o): Prepared => ({ font, read: keyed(font, o.font) }))
    .mapErr((e) => e.withContext(WHERE, { font: font.name }))
}

async function prepare(
  doc: ProjectDoc,
  args: Args & { readonly partId: string; readonly featureId?: string },
  ctx: CommandContext,
): AsyncAppResult<Prepared> {
  const part = Object.hasOwn(doc.parts, args.partId) ? doc.parts[args.partId] : undefined
  const prev = (part?.features as readonly TextDto[] | undefined)?.find(
    (f) => f.kind === 'text' && f.id === args.featureId,
  )
  // a missing part, feature or text is the command's own error
  const text = args.text === undefined ? prev?.text : cleanText(args.text)
  const font: FontRef = prev?.font ?? { kind: 'builtin', id: DEFAULT_FONT }
  if (text === undefined || text === '') return Ok({ font })
  if (args.font !== undefined) return chosenFont(doc, ctx, args.font, text)
  if (font.kind === 'builtin') return Ok({ font })
  // the record may hold an older text (its font was unreadable then): read again
  const rec = part?.shapes?.find((s) => s.owner === args.featureId)?.text
  if (rec?.text === text && rec.font.key === font.path) return Ok({ font })
  const r = await readAsset(ctx, font, text)
  // an embedded font that cannot be read keeps the last letters (`dfm.textFont`)
  return r.isOk() ? r : Ok({ font })
}

// ── commands ────────────────────────────────────────────────────────────────────────────────

/** A new text's depth by its cut. */
const depthDefault = (cut: TextCut): 'textEngraveDepth' | 'textPocketDepth' =>
  cut === 'engrave' ? 'textEngraveDepth' : 'textPocketDepth'

const spec: FeatureCommandSpec<typeof params, Text> = {
  ...textSpec,
  params,
  required: ['text'],
  onSeen: true,
  folded: {
    summary: 'Add (no featureId) or update a text, engraved or pocketed.',
    // the tools/list budget: types only where a wrong guess is likely; the primer says the rest
    listed: {
      text: z.string(),
      font: z.unknown().describe('Id, or {file: path}'),
      height: z.string(),
      letterSpacing: z.unknown(),
      lineSpacing: z.unknown(),
      align: z.enum(TEXT_ALIGNS),
      center: z.unknown(),
      anchor: z.unknown(),
      rotation: z.unknown(),
      mirror: z.unknown(),
      cut: z.enum(TEXT_CUTS),
      depth: z.unknown(),
    },
  },
  prepare: (doc, args, ctx) => prepare(doc, args as never, ctx),
  /** Fields not given keep their previous value (add: the defaults of text.md § Parameters). */
  build(a: Args, prev, c): Text {
    const { f } = c
    const got = c.prepared as Prepared | undefined
    const font = got?.font ?? prev?.font ?? { kind: 'builtin' as const, id: DEFAULT_FONT }
    // a font of the other kind takes its own cut; a cut its own default depth, unless edited
    const other = prev === undefined || isSingleLine(prev.font) !== isSingleLine(font)
    const cut = a.cut ?? (other ? (isSingleLine(font) ? 'engrave' : 'pocket') : prev.cut)
    const fresh =
      prev !== undefined &&
      prev.cut !== cut &&
      prev.depth.source === DEFAULTS[depthDefault(prev.cut)][f.units]
    const center = (): Point => {
      if (a.center !== undefined)
        return [f.q('center.0', 'length', a.center[0]), f.q('center.1', 'length', a.center[1])]
      // another anchor alone keeps the letters where they are, as a pocket's
      if (prev !== undefined)
        return f.placedShape(undefined, a.anchor, {
          kind: 'named',
          shapeId: glyphsId(prev.id),
          center: prev.center,
          anchor: prev.anchor,
          rotation: prev.rotation,
          mirror: prev.mirror,
        }).center
      const { max } =
        c.box === undefined ? { max: [0, 0] as const } : faceRect(c.on, c.before, c.box)
      return [middle(max[0], f), middle(max[1], f)]
    }
    return {
      kind: 'text',
      id: c.id,
      name: c.name,
      on: c.on,
      text: a.text === undefined ? (prev?.text ?? '') : cleanText(a.text),
      font,
      height: f.pick('height', 'length', a.height, prev?.height, 'textHeight'),
      letterSpacing: f.pick(
        'letterSpacing',
        'length',
        a.letterSpacing,
        prev?.letterSpacing,
        'textLetterSpacing',
      ),
      lineSpacing: f.pick(
        'lineSpacing',
        'scalar',
        a.lineSpacing,
        prev?.lineSpacing,
        'textLineSpacing',
      ),
      align: a.align ?? prev?.align ?? 'center',
      center: center(),
      anchor: a.anchor ?? prev?.anchor ?? CENTRE_ANCHOR,
      rotation:
        a.rotation === undefined
          ? (prev?.rotation ?? None)
          : notZero(f.q('rotation', 'angle', a.rotation)),
      mirror: a.mirror ?? prev?.mirror ?? false,
      cut,
      depth: f.pick('depth', 'length', a.depth, fresh ? undefined : prev?.depth, depthDefault(cut)),
      ...(got?.read === undefined ? {} : { read: got.read }),
    }
  },
}

/** Half an extent of the face as a length in the project's units. */
function middle(extent: number, f: { readonly units: ProjectDoc['unitSystem'] }): Quantity {
  const exact = Rational.create(BigInt(Math.round(extent * 5e5)), 1_000_000n).unwrap()
  return derivedLength(exact, f.units).unwrap()
}

/** No rotation is stored as none (a value that did not parse is reported by `Fields`). */
const notZero = (q: Quantity | undefined) => (q === undefined || q.canonical === 0 ? None : Some(q))

const FontEntry = z.object({
  id: z.string().describe('design.text font'),
  name: z.string(),
  source: z.enum(['builtin', 'project', 'installed']),
})

/**
 * An effect, not a query: the installed fonts are read from disk (asynchronously). Built-in fonts
 * are single-line, the others outlines.
 */
export const textFonts = defineCommand({
  kind: 'effect',
  name: 'design.text.fonts',
  summary: 'Fonts for text: builtin (single-line), project and installed (outlines).',
  title: () => 'List fonts',
  machine: false,
  readOnly: true,
  listed: false,
  args: z.object({
    query: z.string().max(100).optional().describe('Part of the name'),
    limit: z.number().int().min(1).max(5000).optional().describe('Default 50'),
  }),
  result: z.object({ fonts: z.array(FontEntry), more: z.number().int().optional() }),
  async run(doc, args, ctx) {
    const installed = await (ctx.services.fonts?.list() ?? Promise.resolve(Ok([])))
    if (installed.isErr()) return Err(installed.unwrapErr().withContext('design.text.fonts'))
    const all: z.output<typeof FontEntry>[] = [
      ...BUILTIN_FONTS.map((f) => ({ id: f.id, name: f.name, source: 'builtin' as const })),
      ...projectFonts(doc).map((f) => ({ id: f.path, name: f.name, source: 'project' as const })),
      ...installed.unwrap().map((f) => ({ ...f, source: 'installed' as const })),
    ]
    const q = args.query?.toLowerCase() ?? ''
    const found = all.filter((f) => f.name.toLowerCase().includes(q))
    const fonts = found.slice(0, args.limit ?? 50)
    return Ok({
      fonts,
      ...(found.length > fonts.length ? { more: found.length - fonts.length } : {}),
    }) as AppResult<{ fonts: typeof fonts; more?: number }>
  },
})

/** `design.text.*`; the kind itself is built in (feature.ts). */
export const TEXT_COMMANDS: readonly AnyCommand[] = [
  ...featureKindCommands(spec).unwrap(),
  textFonts,
  textDetach,
]
