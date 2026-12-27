/**
 * SF5, AI10: the plan's open warnings beside a program's own, so a caller that reads only the
 * export or the check does not take the plan for clean.
 * Doc: docs/architecture/grbl.md#the-plans-open-warnings-sf5
 */
import { z } from 'zod'
import type { QueryContext } from '../commands/context'
import type { PlanWarning } from '../plan/checks'
import { warningList } from '../plan/commands'
import { checkOnLane } from '../plan/lane-check'
import { machinedDoc } from '../plan/left-out'
import { warmFindings } from '../plan/warm-findings'
import type { ProjectDoc } from '../project/document'
import type { PlanExport } from './plan-export'

export const OpenWarningsSchema = z
  .object({
    count: z.number().int(),
    rules: z.record(z.string(), z.number().int()).describe('How many per code:rule'),
  })
  .describe(
    "The plan's open warnings for this setup that `warnings` does not list: plan.warning.list has them",
  )
export type OpenWarnings = z.infer<typeof OpenWarningsSchema>

const keyOf = (w: PlanWarning) =>
  JSON.stringify([w.code, w.rule, w.planOperationId ?? w.params['setupId'] ?? null])

/**
 * `openWarnings` after an export: toolpaths it generated itself (`regenerated`) have no checks yet,
 * so they are made as after a generation, on the lane and in slices, not in one go here (DF1435).
 */
export async function openWarningsAfter(
  doc: ProjectDoc,
  planId: string,
  exported: Pick<PlanExport, 'setupId' | 'warnings' | 'regenerated'>,
  ctx: Pick<QueryContext, 'source' | 'services'>,
): Promise<OpenWarnings | undefined> {
  const toolpaths = ctx.services.toolpaths?.pinned()
  if (exported.regenerated.length > 0 && toolpaths !== undefined) {
    const { signal } = new AbortController()
    const machined = machinedDoc(doc, planId, ctx.services)
    const job = { services: ctx.services, signal, checkpoint: () => Promise.resolve() }
    await checkOnLane(machined, planId, toolpaths, job, () => undefined)
    await warmFindings(machined, planId, toolpaths, ctx.services.region2d, signal)
  }
  return openWarnings(doc, planId, exported.setupId, ctx, exported.warnings)
}

/**
 * What `plan.warning.list` says of the setup or of the whole plan (no notes, nothing dismissed)
 * and `said` does not. Undefined when the list cannot be made: the program stands without it.
 */
export function openWarnings(
  doc: ProjectDoc,
  planId: string,
  setupId: string,
  ctx: Pick<QueryContext, 'source' | 'services'>,
  said: readonly PlanWarning[],
): OpenWarnings | undefined {
  const list = warningList.run(doc, { planId }, ctx)
  if (list.isErr()) return undefined
  const setups = doc.plans[planId]?.setups ?? []
  const elsewhere = new Set(
    setups.filter((s) => s.id !== setupId).flatMap((s) => s.operations.map((o) => o.id)),
  )
  const known = new Set(said.map(keyOf))
  const open = (list.unwrap().warnings as readonly PlanWarning[]).filter(
    (w) =>
      w.severity !== 'info' &&
      !known.has(keyOf(w)) &&
      !elsewhere.has(w.planOperationId ?? '') &&
      (w.params['setupId'] ?? setupId) === setupId,
  )
  const rules: Record<string, number> = {}
  for (const w of open) {
    const k = `${w.code}:${w.rule}`
    rules[k] = (rules[k] ?? 0) + 1
  }
  return { count: open.length, rules }
}
