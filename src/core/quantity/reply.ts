/**
 * Quantities as command args: text as entered (`"6 mm"`, `"1/4\""`, a formula), or a value as a
 * read returns it, sent back: a JSON number, `{ source, value, tolerance? }` or the stored DTO.
 * Doc: docs/architecture/llm-api.md#values-sent-back
 *
 * What a value means depends on its field (kind and unit of a bare number), which only the
 * handler knows. So the schema hands a returned value on as marked text (`encodeReply`), and the
 * one place that parses a field's text reads it (`Quantity.parse`, `quantityFromSource`). A
 * marked text is never stored: the quantity gets plain text. Only the schema makes one:
 * `parseArgs` refuses every text from outside that starts with the mark, in any arg. The schema
 * itself takes its own marked text again, because pass values are parsed twice (passes/edit.ts).
 */
import { z } from 'zod'
import { fail, Ok, tryCatch, type AppResult } from '../../shared/result'
import type { ErrorCode } from '../../shared/errors/codes'
import { MAX_SOURCE_LENGTH, type ParseContext } from './parse'
import { Quantity } from './quantity'
import { QuantityDtoSchema, type QuantityDTO } from './quantity.dto'
import { UNITS, type UnitId } from './units'

/** Starts a marked text; a control character, so no text a person or an agent writes. */
const MARK = '\u0002'

interface CompactQuantity {
  readonly source: string
  readonly value: number
  readonly tolerance?: { readonly upper: number; readonly lower: number } | undefined
}
/** A quantity as a read returns it (compact, or the DTO of a one-shot CLI call). */
export type QuantityReply = number | CompactQuantity | QuantityDTO

/** Does a text from outside start with the mark? Then it is no arg (`parseArgs` refuses it). */
export const startsWithMark = (text: string): boolean => text.startsWith(MARK)

const SourceText = z
  .string()
  .min(1)
  .max(MAX_SOURCE_LENGTH)
  .refine((s) => !startsWithMark(s), 'starts with a control character')
/** The forms a marked text carries. */
const REPLY = z.union([
  z.number(),
  z.strictObject({
    source: SourceText,
    value: z.number(),
    tolerance: z.strictObject({ upper: z.number(), lower: z.number() }).optional(),
  }),
  QuantityDtoSchema.strict().refine(
    (q) => !startsWithMark(q.source),
    'starts with a control character',
  ),
])
const QUANTITY_INPUT = z.union([
  SourceText,
  // parsed before: only `isReply` texts, which `parseArgs` lets no caller send
  z.string().refine((s) => isReply(s), 'starts with a control character'),
  REPLY,
])

/**
 * The schema of a quantity arg. Typed as text: that is what callers in the app send and what
 * handlers get; only an agent sends a returned value back.
 */
export const QuantityArg = QUANTITY_INPUT.transform((v) =>
  typeof v === 'string' ? v : encodeReply(v),
) as unknown as z.ZodType<string, string>

/** Is `schema` a quantity arg (also one with a description of its own)? */
export function isQuantityArg(schema: unknown): boolean {
  const def = (schema as { _zod?: { def?: { type?: string; in?: unknown } } } | null)?._zod?.def
  return def?.type === 'pipe' && def.in === QUANTITY_INPUT
}

export const encodeReply = (v: QuantityReply): string => MARK + JSON.stringify(v)
export const isReply = (source: string): boolean => decode(source) !== undefined
/** The value a marked text carries; undefined for any other text, whatever it starts with. */
function decode(source: string): QuantityReply | undefined {
  if (!startsWithMark(source)) return undefined
  const json = tryCatch(
    () => JSON.parse(source.slice(MARK.length)) as unknown,
    'input.malformed',
    'QuantityArg',
  )
  const reply = REPLY.safeParse(json.isOk() ? json.unwrap() : undefined)
  return reply.success ? (reply.data as QuantityReply) : undefined
}

/** A number written out without an exponent (`1e-7` → `0.0000001`): the literal grammar has none. */
export function decimalText(n: number): string {
  const s = String(n)
  if (!/e/i.test(s)) return s
  const [mantissa, exponent] = s.split('e') as [string, string]
  const [whole, frac = ''] = mantissa.replace('-', '').split('.') as [string, string?]
  const point = whole.length + Number(exponent)
  const digits = whole + frac
  const text =
    point <= 0
      ? `0.${'0'.repeat(-point)}${digits}`
      : point >= digits.length
        ? digits + '0'.repeat(point - digits.length)
        : `${digits.slice(0, point)}.${digits.slice(point)}`
  return n < 0 ? `-${text}` : text
}

/** A returned value as text for a field that is no quantity (a count, a percentage) or a log. */
export function replyText(source: string): string {
  const v = decode(source)
  if (v === undefined) return source
  return typeof v === 'number' ? decimalText(v) : v.source
}

/** `args` with every marked text as plain text: the action log and the history show it. */
export function plainArgs(args: unknown): unknown {
  if (typeof args === 'string') return replyText(args)
  if (typeof args !== 'object' || args === null) return args
  let changed = false
  const map = (v: unknown): unknown => {
    const out = plainArgs(v)
    if (out !== v) changed = true
    return out
  }
  const copy = Array.isArray(args)
    ? args.map(map)
    : Object.fromEntries(Object.entries(args).map(([k, v]) => [k, map(v)]))
  return changed ? copy : args
}

/** What a read rounds to (`round` in core/agent/shape.ts): 10 significant digits. */
const rounded = (n: number) => Number(n.toPrecision(10))
const same = (a: number, b: number) => rounded(a) === rounded(b)

const refuse = (code: ErrorCode, rule: string, message: string, params: Record<string, unknown>) =>
  fail(code, message, { issues: [{ path: [], rule, message, params }], where: 'QuantityArg' })

const OTHER_UNIT: Partial<Record<UnitId, UnitId>> = {
  mm: 'in',
  in: 'mm',
  'mm/min': 'in/min',
  'in/min': 'mm/min',
}

const CANONICAL: Partial<Record<UnitId, UnitId>> = { in: 'mm', 'in/min': 'mm/min' }

/**
 * Is `source` the value `was` written out with fewer decimals (`0.16548"` for 4.2032 mm)? The app
 * writes the values it computes like that; the value is the truth, not its text. `now`: what the
 * source gives. From three decimals on: "5 mm" is no rounded 5.3.
 */
function isRounded(source: string, now: number, was: number): boolean {
  const m = /^(-?\d*\.(\d{3,}))\s*[a-z°"'″/]*$/i.exec(source.trim())
  const written = Number(m?.[1])
  if (m === null || written === 0) return false
  const unit = Math.abs(now / written)
  return Math.abs(now - was) <= 0.5000001 * unit * 10 ** -m[2]!.length
}

/**
 * The quantity a returned value stands for in a field, read with the field's own `parse`:
 *
 * - a number is what the text of the same digits is, and only where that text is in the unit of
 *   the replies; elsewhere (a length or feed of an inch project) it is refused;
 * - `{ source, value }` is its source, if that still gives the value, with bare numbers in the
 *   field's unit or in the other system's (an item entered in inches);
 * - a DTO is itself, if its source gives its value in its own unit.
 *
 * Where the source is the value rounded, the value counts.
 */
export function fromReply(
  marked: string,
  context: ParseContext,
  parse: (source: string, context: ParseContext) => AppResult<Quantity>,
): AppResult<Quantity> {
  const v = decode(marked)
  if (v === undefined) return refuse('quantity.syntax', 'reply', 'is no returned value', {})
  if (typeof v === 'number') {
    const text = decimalText(v)
    const { defaultUnit: unit, kind } = context
    if (UNITS[unit].factor.toString() === '1') return parse(text, context)
    const canonical = kind === 'feedRate' ? 'mm/min' : 'mm'
    return refuse(
      'quantity.unit',
      'numberUnit',
      `the number ${text} could be ${unit} or ${canonical} here: write "${text} ${unit}" or "${text} ${canonical}"`,
      { value: v, units: [unit, canonical] },
    )
  }
  const changed = (now: string, was: string) =>
    refuse(
      'quantity.syntax',
      'sourceValue',
      `"${v.source}" is ${now} here, not ${was}: to set a new value send only its text, e.g. "8 mm"`,
      { source: v.source },
    )
  if ('exact' in v) {
    if (v.kind !== context.kind)
      return refuse('quantity.unit', 'unitKind', `is a ${v.kind}, expected ${context.kind}`, {
        expected: context.kind,
        actual: v.kind,
      })
    return Quantity.fromDTO(v).andThen((was) =>
      parse(v.source, { kind: v.kind, defaultUnit: v.defaultUnit }).andThen((q) =>
        q.equals(was) || isRounded(v.source, q.canonical, was.canonical)
          ? Ok(was)
          : changed(String(rounded(q.canonical)), String(rounded(was.canonical))),
      ),
    )
  }
  const holds = (q: Quantity): boolean => {
    if (!same(q.canonical, v.value)) return false
    if (q.tolerance.isNone() || v.tolerance === undefined)
      return q.tolerance.isNone() && v.tolerance === undefined
    const t = q.tolerance.unwrap()
    return (
      same(t.upper.toNumber(), v.tolerance.upper) && same(t.lower.toNumber(), v.tolerance.lower)
    )
  }
  /** `q`, or with the value given when its source is that value rounded. */
  const kept = (q: Quantity): AppResult<Quantity> | undefined => {
    if (holds(q)) return Ok(q)
    if (v.tolerance !== undefined || q.tolerance.isSome()) return undefined
    if (!isRounded(v.source, q.canonical, v.value)) return undefined
    return parse(decimalText(v.value), {
      kind: context.kind,
      defaultUnit: CANONICAL[context.defaultUnit] ?? context.defaultUnit,
    }).andThen(({ exact }) =>
      Quantity.create({
        kind: q.kind,
        source: q.source,
        defaultUnit: q.defaultUnit,
        exact,
        tolerance: q.tolerance,
      }),
    )
  }
  const own = parse(v.source, context)
  if (own.isErr()) return own
  const mine = kept(own.unwrap())
  if (mine !== undefined) return mine
  const other = OTHER_UNIT[context.defaultUnit]
  if (other !== undefined) {
    const read = parse(v.source, { kind: context.kind, defaultUnit: other })
    const theirs = read.isOk() ? kept(read.unwrap()) : undefined
    if (theirs !== undefined) return theirs
  }
  const of = (value: number, t: { upper: number; lower: number } | undefined) =>
    `${rounded(value)}${t === undefined ? '' : ` (+${rounded(t.upper)}/${rounded(t.lower)})`}`
  const q = own.unwrap()
  return changed(
    of(
      q.canonical,
      q.tolerance.isNone()
        ? undefined
        : {
            upper: q.tolerance.unwrap().upper.toNumber(),
            lower: q.tolerance.unwrap().lower.toNumber(),
          },
    ),
    of(v.value, v.tolerance),
  )
}
