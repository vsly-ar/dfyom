/**
 * `plan.passesFollow` (Plan workbench PW4): after every document command, each changed plan's
 * setup passes follow its operations (`syncPasses`): an operation moved to another setup takes
 * its passes along, a new one gets its default passes, a parked one keeps them for its return.
 * Doc: docs/plans/proposal-plan-workbench.md#passes-belong-to-the-setup
 */
import { isDraft, original, type Draft } from 'immer'
import { Ok } from '../../../shared/result'
import type { DocumentHook } from '../../commands/define'
import { baseOf } from '../../design/frozen-memo'
import { pruneNotes } from '../../design/notes'
import { deepEqual } from '../../library/snapshot'
import type { ProjectDoc } from '../../project/document'
import type { PlanDTO } from '../plan.dto'
import { syncPasses } from './persisted'
import { orderSkins } from './skin-order'

/** The ids a plan's notes may name; a parked operation keeps its own and its passes'. */
export const notedIds = (plan: PlanDTO): Set<string> =>
  new Set([
    ...plan.setups.flatMap((s) => [
      s.id,
      ...s.operations.map((o) => o.id),
      ...s.passes.map((p) => p.id),
    ]),
    ...(plan.parked ?? []).flatMap((p) => [p.operation.id, ...(p.passes ?? []).map((x) => x.id)]),
  ])

export const passesFollowHook: DocumentHook = {
  name: 'plan.passesFollow',
  after: (draft: Draft<ProjectDoc>, _command, ctx) => {
    for (const id of Object.keys(draft.plans)) {
      const plan = draft.plans[id]!
      const before = isDraft(plan) ? (original(plan) as PlanDTO | undefined) : undefined
      // an unchanged plan is left alone (and is in step: every change went through here)
      const now = baseOf(plan) as PlanDTO
      if (before !== undefined && now === before) continue
      const work = JSON.parse(JSON.stringify(now)) as PlanDTO
      syncPasses(work, before)
      orderSkins(work, ctx.services.region2d)
      work.setups.forEach((s, i) => {
        const target = plan.setups[i]
        if (target !== undefined && !deepEqual(target.passes, s.passes)) target.passes = s.passes
      })
      if (!deepEqual(plan.parked, work.parked)) {
        if (work.parked === undefined) delete plan.parked
        else plan.parked = work.parked
      }
      // DF1533: a note goes with its setup, operation or pass (docs/modes/notes.md)
      pruneNotes(plan, notedIds(work))
    }
    return Ok(undefined)
  },
}
