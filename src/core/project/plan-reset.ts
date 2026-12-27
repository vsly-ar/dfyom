/**
 * Scoped plan reset (Plan workbench PW4, pre-alpha): a plan record that no longer fits the
 * current schema (e.g. saved before setup passes) blocks only itself. Without confirmation the
 * load fails with `plan.incompatible` naming those plans; with it (`resetPlans`) each one is
 * rebuilt: kept as it is with default passes when the rest of it parses, else created again from
 * its part (same id and name), else (its part is gone) removed. The design and the other plans
 * load unchanged. Never a migration: nothing of the old values is converted.
 * Docs: docs/architecture/persistence.md#open,
 * docs/conventions/error-handling/migrations.md#pre-alpha-exception-no-data-preservation-yet
 */
import { fail, Ok, type AppResult } from '../../shared/result'
import { systemIds, type IdGenerator } from '../commands/context'
import { createPlan } from '../plan/build'
import { PlanDtoSchema, type PlanDTO } from '../plan/plan.dto'
import { syncPasses } from '../plan/passes/persisted'
import type { ProjectDoc } from './document'

/** What became of a reset plan. */
export interface PlanReset {
  readonly planId: string
  readonly name: string
  readonly outcome: 'rebuilt' | 'recreated' | 'removed'
}

export interface PlanResetOptions {
  /** The user confirmed: reset the plans that don't load (else `plan.incompatible`). */
  readonly resetPlans?: boolean
  readonly ids?: IdGenerator
  /** ISO time of the recreated plans' snapshots. */
  readonly now?: string
}

/** The `plan.incompatible` error's data: the plans that don't load. */
export interface IncompatiblePlans {
  readonly plans: readonly { readonly planId: string; readonly name: string }[]
}

const nameOf = (raw: unknown, id: string): string => {
  const n = typeof raw === 'object' && raw !== null ? (raw as Record<string, unknown>)['name'] : ''
  return typeof n === 'string' && n.trim() !== '' ? n.trim().slice(0, 200) : id
}

/**
 * The plans of `raw` (by id; `read`: each parsed) on top of `doc` (the rest of the project,
 * already loaded): the ones that parse as they are, the others reset with `resetPlans`, else
 * `plan.incompatible`. The caller has refused content of a newer version.
 */
export function loadPlans(
  raw: Readonly<Record<string, unknown>>,
  read: Readonly<Record<string, AppResult<PlanDTO>>>,
  doc: ProjectDoc,
  opts: PlanResetOptions = {},
): AppResult<{ plans: Record<string, PlanDTO>; reset: readonly PlanReset[] }> {
  const plans: Record<string, PlanDTO> = {}
  const failed: string[] = []
  for (const [id, r] of Object.entries(read)) {
    if (r.isOk()) plans[id] = r.unwrap()
    else failed.push(id)
  }
  if (failed.length === 0) return Ok({ plans, reset: [] })
  const listed = failed.map((planId) => ({ planId, name: nameOf(raw[planId], planId) }))
  if (opts.resetPlans !== true)
    return fail(
      'plan.incompatible',
      `${listed.map((p) => `"${p.name}"`).join(', ')} ${listed.length === 1 ? 'was' : 'were'} saved by an earlier version and must be reset`,
      { where: 'layout.loadPlans', data: { plans: listed } satisfies IncompatiblePlans },
    )
  const reset: PlanReset[] = []
  for (const { planId, name } of listed) {
    const rebuilt = rebuild(raw[planId])
    if (rebuilt !== undefined) {
      plans[planId] = rebuilt
      reset.push({ planId, name, outcome: 'rebuilt' })
      continue
    }
    const partId = partOf(raw[planId])
    const created =
      partId === undefined || !Object.hasOwn(doc.parts, partId)
        ? undefined
        : createPlan(
            { ...doc, plans: plans as ProjectDoc['plans'] },
            { partId, name },
            {
              ids: opts.ids ?? systemIds,
              now: opts.now ?? new Date().toISOString(),
              units: doc.unitSystem,
              tools: [],
            },
            'layout.loadPlans',
          )
    if (created?.isOk() === true) {
      plans[planId] = { ...created.unwrap(), id: planId, name }
      reset.push({ planId, name, outcome: 'recreated' })
    } else reset.push({ planId, name, outcome: 'removed' })
  }
  return Ok({ plans, reset })
}

/** The plan with every setup's passes reset to the defaults, when the rest of it parses. */
function rebuild(record: unknown): PlanDTO | undefined {
  if (typeof record !== 'object' || record === null) return undefined
  const r = JSON.parse(JSON.stringify(record)) as Record<string, unknown>
  if (Array.isArray(r['setups']))
    for (const s of r['setups'] as Record<string, unknown>[])
      if (typeof s === 'object' && s !== null) s['passes'] = []
  if (Array.isArray(r['parked']))
    for (const p of r['parked'] as Record<string, unknown>[])
      if (typeof p === 'object' && p !== null) delete p['passes']
  const parsed = PlanDtoSchema.safeParse(r)
  if (!parsed.success) return undefined
  const plan = parsed.data
  syncPasses(plan)
  return PlanDtoSchema.safeParse(plan).success ? plan : undefined
}

function partOf(record: unknown): string | undefined {
  if (typeof record !== 'object' || record === null) return undefined
  const d = (record as Record<string, unknown>)['design']
  const id = typeof d === 'object' && d !== null ? (d as Record<string, unknown>)['partId'] : ''
  return typeof id === 'string' ? id : undefined
}
