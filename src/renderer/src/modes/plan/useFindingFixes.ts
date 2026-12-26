// Hardening DF300: sends a plan finding's fix (finding-fixes.ts): one `plan.operation.update` per
// operation, a feeds override turned into the cutting pass's edit (`passArgsFor`), all as one
// gesture (DF984, DF1236: a setup's pass order or heights by `plan.setup.update`) so the fix is one undo step.
// DF1439: a design facing before a Line is two design commands, for a plan that follows its design.
// Doc: docs/conventions/ui.md#warnings-and-dfm
import { useCallback } from 'react'
import { passArgsFor } from '../../../../core/plan/passes/edit'
import { operationKindOf, operationPasses } from '../../../../core/plan/passes/persisted'
import type { PlanDTO } from '../../../../core/plan/plan.dto'
import type { FindingEdit } from './finding-fixes'
import { allPlanOperations } from './model'
import { usePlanCommand } from './plan-store'

let fixes = 0

export function useFindingFixes(
  plan: PlanDTO | undefined,
): ((edits: readonly FindingEdit[]) => void) | undefined {
  const call = usePlanCommand()
  const apply = useCallback(
    (edits: readonly FindingEdit[]) => {
      if (plan === undefined) return
      const gesture = `finding-fix-${++fixes}`
      void (async () => {
        for (const e of edits) {
          if ('setupId' in e) {
            const r = await call('plan.setup.update', { planId: plan.id, ...e }, { gesture })
            if (!r.ok) break
            continue
          }
          if ('facePlane' in e) {
            const { partId, part } = plan.design
            const at = part.operations.findIndex((o) => o.id === e.before)
            if (at < 0) break
            const added = await call(
              'design.facing.add',
              { partId, on: e.facePlane, depth: '0 mm' },
              { gesture },
            )
            if (!added.ok) break
            const { operationId } = added.value as { operationId: string }
            const args = { partId, operationId, toIndex: at }
            if (!(await call('design.operation.move', args, { gesture })).ok) break
            continue
          }
          const op = allPlanOperations(plan).find((o) => o.id === e.planOperationId)
          if (op === undefined) continue
          let passes = 'passes' in e ? e.passes : undefined
          if ('overrides' in e && e.passType !== undefined) {
            // an own-tool pass's feeds (a slope finish, a decorative or roughing pass, DF862)
            const pass = operationPasses(plan, op).find((p) => p.type === e.passType)
            if (pass === undefined) continue
            passes = [
              {
                id: pass.id,
                feeds: {
                  overrides: e.overrides,
                  ...(e.locks === undefined ? {} : { locks: e.locks }),
                },
              },
            ]
          } else if ('overrides' in e) {
            const kind = operationKindOf(plan, op)
            if (kind === undefined) continue
            passes = passArgsFor(plan, op, kind, {
              overrides: e.overrides,
              ...(e.locks === undefined ? {} : { locks: e.locks }),
            })
          }
          if (passes === undefined || passes.length === 0) continue
          const r = await call(
            'plan.operation.update',
            { planId: plan.id, planOperationId: op.id, passes },
            { gesture },
          )
          if (!r.ok) break
        }
      })()
    },
    [plan, call],
  )
  return plan === undefined ? undefined : apply
}
