/**
 * Content of a project's open records that this app does not know: a feature is stored with its
 * kind's own fields, an import with its read options, both kept unseen by the part's schema
 * (`openRecord`). Doc: docs/architecture/file-versions.md#how-it-is-read
 */
import type { z } from 'zod'
import type { Issue } from '../../shared/errors/app-error'
import { unknownIn } from '../../shared/known'
import { ReadOptionsSchema, ReferenceReadOptionsSchema } from '../design/import-source.dto'
import { featureKind } from '../design/feature'

const field = (v: unknown, key: string): unknown =>
  typeof v === 'object' && v !== null ? (v as Record<string, unknown>)[key] : undefined
const list = (v: unknown): readonly unknown[] => (Array.isArray(v) ? v : [])
const under = (issues: readonly Issue[], ...path: Issue['path']): Issue[] =>
  issues.map((i) => ({ ...i, path: [...path, ...i.path] }))

function inFeature(raw: unknown): Issue[] {
  const kind = field(raw, 'kind')
  if (typeof kind !== 'string') return []
  const spec = featureKind(kind)
  return spec.isSome()
    ? unknownIn(spec.unwrap().schema, raw)
    : [{ path: ['kind'], rule: 'unknownValue', message: `this version does not know "${kind}"` }]
}

/** The read options of an import record. */
function inSource(schema: z.ZodType, record: unknown): Issue[] {
  const options = field(field(record, 'source'), 'options')
  return options === undefined ? [] : under(unknownIn(schema, options), 'source', 'options')
}

export const unknownInReference = (reference: unknown): Issue[] =>
  inSource(ReferenceReadOptionsSchema, reference)

/** The features and import records of a part (in Design, or a plan's copy of one). */
export function unknownInPart(part: unknown): Issue[] {
  return [
    ...list(field(part, 'features')).flatMap((f, i) => under(inFeature(f), 'features', i)),
    ...list(field(part, 'shapes')).flatMap((s, i) =>
      under(inSource(ReadOptionsSchema, s), 'shapes', i),
    ),
  ]
}

/** A plan's design copies. */
export function unknownInPlan(plan: unknown): Issue[] {
  const design = field(plan, 'design')
  return ['part', 'taken'].flatMap((k) => under(unknownInPart(field(design, k)), 'design', k))
}
