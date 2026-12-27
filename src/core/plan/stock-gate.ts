/**
 * DF1532: what this version cannot do with a stock that is not a block. A plan on a round bar is
 * designed and simulated, but no program of it leaves the app: Z0, clamping and turning the bar
 * over are not worked out for a round yet. Everything that writes gCode or moves the machine for a
 * plan asks `refuseStockShape` first; a new way out must too.
 * Doc: docs/architecture/library.md#shape-df1532
 */
import { fail, Ok, type AppResult } from '../../shared/result'
import type { ProjectDoc } from '../project/document'
import type { PlanDTO } from './plan.dto'
import type { PlanWarning } from './checks'
import { stockCopyOf } from './stock-copy'

/** Whether the plan's stock is a shape no program is written for. */
export function onUnsupportedStock(plan: PlanDTO): boolean {
  const values = stockCopyOf(plan)?.values
  return values?.kind === 'stock' && values.shape !== 'block'
}

const NO_PROGRAM =
  'the stock is a round bar: it can be designed and simulated, but not yet exported or run'

/** Refuses a program or a move of the plan on a stock of such a shape (no such plan: not ours). */
export function refuseStockShape(doc: ProjectDoc, planId: string, where: string): AppResult<void> {
  const plan = Object.hasOwn(doc.plans, planId) ? doc.plans[planId] : undefined
  if (plan === undefined || !onUnsupportedStock(plan)) return Ok(undefined)
  return fail('plan.check', NO_PROGRAM, {
    where,
    data: { planId },
    issues: [{ path: ['planId'], rule: 'stockShape', message: NO_PROGRAM }],
  })
}

/** The same said in the plan's findings, before anything is asked for. */
export const stockShapeFindings = (plan: PlanDTO): PlanWarning[] =>
  onUnsupportedStock(plan)
    ? [
        {
          code: 'plan.stockShape',
          severity: 'warning',
          message: NO_PROGRAM,
          rule: 'noProgram',
          params: {},
        },
      ]
    : []
