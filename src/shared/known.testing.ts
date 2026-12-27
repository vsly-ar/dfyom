// Test helper: from a file's schema, one document per place where a later app could add something,
// each with that addition. The schema is walked, not a list kept, so a new field or kind is
// covered at once. Doc: docs/architecture/file-versions.md
import type { z } from 'zod'

type Schema = z.core.$ZodType
type Types = z.core.$ZodTypes

export interface Later {
  /** Where the addition is, e.g. `parts.{}.operations.[]<pocket>.tool +field`. */
  readonly at: string
  readonly raw: unknown
}

/** Texts that fit the patterns of ids, paths, hashes and times; tried in this order. */
const HASH = 'a'.repeat(64)
const TEXTS = [
  'a',
  'pocket1',
  'hole1',
  'shape1',
  'stock.top',
  'a.b',
  'x1',
  '1',
  '10 mm',
  HASH,
  `assets/${HASH}.stl`,
  `assets/${HASH}.step`,
  `assets/${HASH}.ttf`,
  'project.json',
  '2026-12-27T00:00:00.000Z',
  '2026-12-27',
  'G54',
  '$20',
  'top',
]
/** A value of no closed list. */
const LATER = 'laterValue'
const NUMBERS = [1, 0, 2, 10, 100, 0.5, -1, 1000]

const fits = (s: Schema, v: unknown): boolean => (s as unknown as z.ZodType).safeParse(v).success

const first = (s: Schema, values: readonly unknown[]): unknown =>
  values.find((v) => fits(s, v)) ?? values[0]

const defOf = (s: Schema): Types['_zod']['def'] => (s as Types)._zod.def

const isOptional = (s: Schema): boolean => s._zod.optin !== undefined

/** A small value of `s`: required fields only, first option, one element. */
export function sampleOf(s: Schema): unknown {
  const def = defOf(s)
  switch (def.type) {
    case 'object':
      return Object.fromEntries(
        Object.entries(def.shape)
          .filter(([, v]) => !isOptional(v))
          .map(([k, v]) => [k, sampleOf(v)]),
      )
    case 'union':
      return sampleOf(def.options[0]!)
    case 'array':
      return [sampleOf(def.element)]
    case 'tuple':
      return def.items.map(sampleOf)
    case 'record':
      return { [String(sampleOf(def.keyType))]: sampleOf(def.valueType) }
    case 'optional':
    case 'nullable':
    case 'default':
    case 'readonly':
      return sampleOf(def.innerType)
    case 'literal':
      return def.values[0]
    case 'enum':
      return Object.values(def.entries)[0]
    case 'boolean':
      return true
    case 'number':
      return first(s, NUMBERS)
    case 'string': {
      const patterns = def.checks?.flatMap((c) => {
        const oneOf = (c._zod.def as { params?: { oneOf?: readonly string[] } }).params?.oneOf
        return oneOf ?? []
      })
      return first(s, [...(patterns ?? []), ...TEXTS])
    }
    default:
      return null
  }
}

/**
 * Every addition to a document of `schema`: an unknown field in each object, a value outside each
 * closed list of texts or numbers (the kinds of operations, tools, … among them). `skip` names
 * places by their end (`.format`).
 */
export function laterDocuments(schema: z.ZodType, skip: readonly string[] = []): Later[] {
  const out: Later[] = []
  const seen = new Set<Schema>()
  const visit = (s: Schema, path: string, wrap: (v: unknown) => unknown): void => {
    // a shared schema is one place: its first use stands for all
    if (seen.has(s)) return
    seen.add(s)
    const def = defOf(s)
    const add = (what: string, v: unknown) => {
      if (!skip.some((e) => path.endsWith(e))) out.push({ at: `${path} +${what}`, raw: wrap(v) })
    }
    switch (def.type) {
      case 'object': {
        const base = sampleOf(s) as Record<string, unknown>
        const kind = Object.values(def.shape)
          .map(defOf)
          .find((d) => d.type === 'literal' && typeof d.values[0] === 'string')
        const here = kind?.type === 'literal' ? `${path}<${String(kind.values[0])}>` : path
        if (def.catchall === undefined || defOf(def.catchall).type === 'never')
          add('field', { ...base, laterField: { any: 1 } })
        for (const [k, v] of Object.entries(def.shape))
          visit(v, `${here}.${k}`, (x) => wrap({ ...base, [k]: x }))
        return
      }
      case 'union':
        // beside a free text (an operation's id) a closed list is not closed
        def.options.forEach((o) => {
          const list = defOf(o).type === 'enum' || defOf(o).type === 'literal'
          if (!list || !def.options.some((other) => fits(other, LATER))) visit(o, path, wrap)
        })
        return
      case 'array':
        visit(def.element, `${path}[]`, (x) => wrap([x]))
        return
      case 'tuple':
        def.items.forEach((item, i) =>
          visit(item, `${path}[${i}]`, (x) => {
            const all = sampleOf(s) as unknown[]
            return wrap(all.map((v, n) => (n === i ? x : v)))
          }),
        )
        return
      case 'record': {
        const key = String(sampleOf(def.keyType))
        visit(def.valueType, `${path}{}`, (x) => wrap({ [key]: x }))
        return
      }
      case 'optional':
      case 'nullable':
      case 'default':
      case 'readonly':
        visit(def.innerType, path, wrap)
        return
      case 'literal':
      case 'enum': {
        const values = def.type === 'literal' ? def.values : Object.values(def.entries)
        if (values.some((v) => typeof v === 'string')) add('value', LATER)
        else if (values.some((v) => typeof v === 'number')) add('value', 987_654)
        return
      }
      case 'string':
        if (def.checks?.some((c) => 'oneOf' in ((c._zod.def as { params?: object }).params ?? {})))
          add('value', LATER)
        return
      default:
    }
  }
  visit(schema, '', (v) => v)
  return out
}
