/**
 * Linked sources (IM5): `design.source.list` lists the files the project's imports link to with
 * their state (each path fingerprinted once through `services.sourceFiles`; the renderer asks on
 * open, on focus and every 10 s while focused, no watchers), and `design.source.forget` (UI only)
 * drops a file's link and keeps the geometry. Updates are `design.shape.import { update }` and
 * `design.reference.import { update }`. Doc: docs/modes/import.md#change-detection-and-update
 */
import { z } from 'zod'
import { fail, Ok } from '../../shared/result'
import { defineAsyncQuery, defineCommand, type AnyCommand } from '../commands/define'
import type { ProjectDoc } from '../project/document'
import { linkedSource, sourceState, type LinkedSource } from './import-source'
import { SOURCE_FORMATS } from './import-source.dto'
import { PartIdSchema } from './part.dto'

const SOURCE_STATES = ['current', 'changed', 'missing', 'unknown'] as const

const SourceRowSchema = z.object({
  path: z.string(),
  name: z.string(),
  format: z.enum(SOURCE_FORMATS).optional(),
  state: z.enum(SOURCE_STATES),
  shapes: z.array(
    z.object({
      partId: z.string(),
      shapeId: z.string(),
      name: z.string(),
      gone: z.literal(true).optional().describe('Not in the file any more'),
    }),
  ),
  references: z.array(z.object({ partId: z.string(), referenceId: z.string(), name: z.string() })),
})
export type SourceRow = z.output<typeof SourceRowSchema>

interface Linked {
  readonly partId: string
  readonly id: string
  readonly name: string
  readonly kind: 'shape' | 'reference'
  readonly source: LinkedSource
}

/** Every linked record of the project (of one part), in document order. */
function linkedRecords(doc: ProjectDoc, partId?: string): Linked[] {
  const out: Linked[] = []
  for (const p of Object.values(doc.parts)) {
    if (partId !== undefined && p.id !== partId) continue
    for (const s of p.shapes ?? [])
      if (s.source !== undefined)
        out.push({
          partId: p.id,
          id: s.id,
          name: s.name,
          kind: 'shape',
          source: linkedSource(s.source),
        })
  }
  for (const r of Object.values(doc.references)) {
    if (partId !== undefined && r.partId !== partId) continue
    if (r.source !== undefined)
      out.push({
        partId: r.partId,
        id: r.id,
        name: r.name,
        kind: 'reference',
        source: linkedSource(r.source),
      })
  }
  return out
}

const sourceList = defineAsyncQuery({
  name: 'design.source.list',
  async: true,
  summary:
    'Files the imported shapes and references link to, with their state (changed: design.shape.import or design.reference.import with update).',
  args: z.object({ partId: PartIdSchema.optional().describe('Default: all parts') }),
  result: z.object({ sources: z.array(SourceRowSchema) }),
  async run(doc, args, ctx) {
    const byPath = new Map<string, Linked[]>()
    for (const l of linkedRecords(doc, args.partId)) {
      const list = byPath.get(l.source.path)
      if (list === undefined) byPath.set(l.source.path, [l])
      else list.push(l)
    }
    const files = ctx.services.sourceFiles
    const sources: SourceRow[] = []
    for (const [path, list] of byPath) {
      const fp = files === undefined ? undefined : await files.fingerprint(path)
      const first = list[0]!.source
      sources.push({
        path,
        name: first.name,
        ...(first.format === undefined ? {} : { format: first.format }),
        state: sourceState(
          list.map((l) => l.source),
          fp,
        ),
        shapes: list
          .filter((l) => l.kind === 'shape')
          .map((l) => ({
            partId: l.partId,
            shapeId: l.id,
            name: l.name,
            ...(l.source.gone ? { gone: true as const } : {}),
          })),
        references: list
          .filter((l) => l.kind === 'reference')
          .map((l) => ({ partId: l.partId, referenceId: l.id, name: l.name })),
      })
    }
    return Ok({ sources })
  },
})

const sourceForget = defineCommand({
  kind: 'document',
  name: 'design.source.forget',
  summary: "Drop a file's link from the shapes and references imported from it; geometry stays.",
  title: () => 'Forget source',
  machine: false,
  agentTool: false,
  args: z.object({ path: z.string().min(1).max(4096) }),
  result: z.object({ shapes: z.number().int(), references: z.number().int() }),
  run(draft, args) {
    const where = 'design.source.forget'
    let shapes = 0
    let references = 0
    for (const p of Object.values(draft.parts))
      for (const s of p.shapes ?? [])
        if (s.source !== undefined && linkedSource(s.source).path === args.path) {
          delete s.source
          shapes++
        }
    for (const r of Object.values(draft.references))
      if (r.source !== undefined && linkedSource(r.source).path === args.path) {
        delete r.source
        references++
      }
    if (shapes + references === 0)
      return fail('input.malformed', `nothing is linked to ${args.path}`, {
        issues: [{ path: ['path'], rule: 'unknownSource', message: 'no import links to it' }],
        where,
      })
    return Ok({ shapes, references })
  },
})

export const SOURCE_COMMANDS: readonly AnyCommand[] = [sourceForget]
export const SOURCE_QUERIES = [sourceList] as const
