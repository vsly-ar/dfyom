/**
 * `ProjectDoc` – the state document commands act on.
 * Doc: docs/architecture/commands.md#project-state
 *
 * One immutable tree of plain JSON DTOs (records keyed by id once domain content exists).
 * Handlers build models from it with `Model.create()` and write DTOs back, so Immer patches
 * and the action log stay JSON. Selection, camera, run/machine and job state do not belong here.
 */
import { freeze } from 'immer'
import { z } from 'zod'
import { readKnown } from '../../shared/known'
import type { AppResult } from '../../shared/result'
import { PartDtoSchema, WorkpieceDtoSchema } from '../design/part.dto'
import { SnapshotDtoSchema } from '../library/snapshot'
import { PlanDtoSchema } from '../plan/plan.dto'
import { ReferenceDtoSchema } from '../design/reference.dto'
import { VariablesDtoSchema } from '../design/variables'

/** Display unit system of a project (docs/architecture/quantities.md, glossary "Unit system"). */
export const UnitSystemSchema = z.enum(['mm', 'inch']).describe('Project display unit system')
export type UnitSystem = z.output<typeof UnitSystemSchema>

/**
 * Project settings (hardening DF248, docs/modes/cut-state.md#mark-as-cut-after-a-run-df248):
 * choices that belong to the project's work rather than the app (those are `src/shared/settings.ts`).
 * Every field optional, absent = its default; no `schemaVersion` change (pre-alpha).
 */
export const ProjectSettingsSchema = z
  .object({
    markCutAfterRun: z
      .boolean()
      .optional()
      .describe('A real run to the end marks what it cut as already cut (default off)'),
  })
  .describe('Project settings')
export type ProjectSettings = z.output<typeof ProjectSettingsSchema>

/** DF248: whether a real run to the end marks its operations already cut by itself. */
export const marksCutAfterRun = (doc: Pick<ProjectDoc, 'settings'>): boolean =>
  doc.settings?.markCutAfterRun === true

/**
 * Ids are never used twice (docs/modes/design.md#ids-are-never-used-twice): per part and id prefix
 * the highest number a removed operation, feature, shape or plane had, e.g.
 * `{ part1: { pocket: 5 } }`. Absent = nothing above the ids in use was removed (or the file is
 * older). Of the project, not of the part: a plan's copy of a part does not carry it.
 */
export const LastIdsSchema = z
  .record(z.string(), z.record(z.string(), z.number().int().positive()))
  .describe('Highest removed id number by part and prefix')
export type LastIds = z.output<typeof LastIdsSchema>

/**
 * Shape of the document. `parts`, `snapshots`, `plans`, `references` and `workpieces` are record collections
 * keyed by id (docs/architecture/persistence.md#working-folder-layout; parts:
 * docs/modes/design.md; plans: docs/modes/plan-v0.1.md#plan-record; references:
 * docs/modes/reference-model.md#data-model).
 */
export const ProjectDocSchema = z.object({
  name: z.string().describe('Project name'),
  unitSystem: UnitSystemSchema,
  parts: z.record(z.string(), PartDtoSchema).default({}).describe('Parts by id'),
  snapshots: z
    .record(z.string(), SnapshotDtoSchema)
    .default({})
    .describe('Library snapshots used by the design, by id'),
  plans: z
    .record(z.string(), PlanDtoSchema)
    .default({})
    .describe('Plans by id, each with its own design snapshot and library copies'),
  references: z
    .record(z.string(), ReferenceDtoSchema)
    .default({})
    .describe('Reference models by id, each belonging to a part (never input to the design)'),
  /**
   * Stock and part PF5 (docs/plans/proposal-stock-and-part.md#implementation-pf5): shared stocks
   * by id; absent = none (every older project); no `schemaVersion` change (pre-alpha).
   */
  workpieces: z
    .record(z.string(), WorkpieceDtoSchema)
    .optional()
    .describe('Shared stocks by id: one stock snapshot several parts sit on'),
  settings: ProjectSettingsSchema.optional(),
  /** FR7 (docs/modes/variables.md#data): absent = none; no `schemaVersion` change (pre-alpha). */
  variables: VariablesDtoSchema.optional(),
  lastIds: LastIdsSchema.optional(),
})

export type ProjectDoc = Readonly<z.output<typeof ProjectDocSchema>>

/** A new, deeply frozen document. */
export function newProjectDoc(init: Pick<ProjectDoc, 'name' | 'unitSystem'>): ProjectDoc {
  return freeze(
    {
      name: init.name,
      unitSystem: init.unitSystem,
      parts: {},
      snapshots: {},
      plans: {},
      references: {},
    },
    true,
  )
}

/**
 * Shape check of a file's document; content this app does not know is `persist.newer`
 * (docs/architecture/file-versions.md). The result is deeply frozen.
 */
export function parseProjectDoc(raw: unknown, where: string): AppResult<ProjectDoc> {
  return readKnown(ProjectDocSchema, raw, where).map((d) => freeze(d, true))
}
