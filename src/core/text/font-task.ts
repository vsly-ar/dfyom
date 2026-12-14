/**
 * `text.readFont`: reads a font file in the import lane and answers what a text needs of it. A
 * damaged, huge or hostile file costs this task (its time limit ends it), never the app.
 * Doc: docs/modes/text.md#reading-font-files, docs/architecture/workers.md#what-runs-on-a-worker
 */
import type { Font } from 'opentype.js'
import { z } from 'zod'
import { Err, Ok, tryAsync, type AppResult } from '../../shared/result'
import type { TaskControl, WorkerTask } from '../commands/jobs'
import { FontGlyphsSchema, TEXT_MAX, type FontGlyphs } from './font'
import { fontFace, parseFont, textFontOf, unreadableFont } from './outline-font'
import { FONT_MAX_BYTES } from './sfnt'

export interface ReadFontInput {
  readonly path: string
  readonly face: number
  readonly text: string
  /** Also answer the face as a file of its own (an import stores it). */
  readonly bytes: boolean
}

export interface ReadFontOutput {
  readonly family: string
  readonly style: string
  readonly ext: 'ttf' | 'otf'
  readonly font: FontGlyphs
  readonly bytes?: Uint8Array | undefined
}

/** A time limit a real font stays far below (the largest parse in about a second). */
export const READ_FONT_TIMEOUT_MS = 15_000

/** The font of the last stored asset read (named by its content, so it never changes). */
let kept:
  | { readonly path: string; readonly font: Font; readonly names: Omit<ReadFontOutput, 'font'> }
  | undefined

export const readFontTask: WorkerTask<ReadFontInput, ReadFontOutput> = {
  name: 'text.readFont',
  lane: 'import',
  input: z.object({
    path: z.string().min(1),
    face: z.number().int().min(0).max(255),
    text: z.string().min(1).max(TEXT_MAX),
    bytes: z.boolean(),
  }),
  output: z.object({
    family: z.string(),
    style: z.string(),
    ext: z.enum(['ttf', 'otf']),
    font: FontGlyphsSchema,
    bytes: z
      .custom<Uint8Array>((v) => ArrayBuffer.isView(v) && !(v instanceof DataView))
      .optional(),
  }) as unknown as z.ZodType<ReadFontOutput>,
  timeoutMs: READ_FONT_TIMEOUT_MS,
  transfer: (o) => (o.bytes === undefined ? [] : [o.bytes]),
  async run({ path, face, text, bytes }, ctl) {
    if (!bytes && kept?.path === path)
      return textFontOf(kept.font, text).map((font) => ({ ...kept!.names, font }))
    const file = await readAll(path, ctl)
    if (file.isErr()) return file
    const own = fontFace(file.unwrap(), face)
    if (own.isErr()) return own
    const parsed = parseFont(own.unwrap().bytes)
    if (parsed.isErr()) return parsed
    const { family, style, ext } = own.unwrap().face
    const names = { family, style, ext }
    if (!bytes) kept = { path, font: parsed.unwrap(), names }
    return textFontOf(parsed.unwrap(), text).map((font) => ({
      ...names,
      font,
      // an own buffer: it is transferred, and the parsed font may still look at the file's
      ...(bytes ? { bytes: own.unwrap().bytes.slice() } : {}),
    }))
  },
}

async function readAll(path: string, ctl: TaskControl): Promise<AppResult<Uint8Array>> {
  const opened = await ctl.files.open(path)
  if (opened.isErr()) return Err(opened.unwrapErr())
  const { size, chunks } = opened.unwrap()
  const tooLarge = () =>
    unreadableFont(`larger than ${FONT_MAX_BYTES / 1024 / 1024} MB`, 'tooLarge')
  if (size > FONT_MAX_BYTES) return tooLarge()
  const read = await tryAsync(
    async (): Promise<AppResult<Uint8Array>> => {
      const out = new Uint8Array(size)
      let at = 0
      for await (const chunk of chunks) {
        const step = ctl.steps.step({ done: at, total: size, label: 'Reading the font' })
        if (step.isErr()) return Err(step.unwrapErr())
        if (at + chunk.length > size) return tooLarge()
        out.set(chunk, at)
        at += chunk.length
      }
      return Ok(out.subarray(0, at))
    },
    'persist.io',
    'reading the font file failed',
  )
  return read.isErr() ? Err(read.unwrapErr()) : read.unwrap()
}
