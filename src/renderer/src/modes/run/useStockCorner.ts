// Hardening DF198 SP4: where Run's setup has its stock on the machine once X/Y zero is set (the
// stock corner from the travel's left/front ends, core `stockCorner`), against the setup's planned
// placement. The run's setup is the one `useRunWorkholding` takes: a run job's own setup when it is
// of the chosen plan, else the chosen one. Read by the Position panel's stock line and the Plan
// inspector's "Take from Run". `undefined` without a plan or until X/Y zero is set. DF198 BH5: each
// drift names the bed bolts it brings closer to the cut (`driftBolts`, the planned bolts).
// Doc: docs/modes/stock-placement.md#ui-sketch, #how-it-is-set
import { useMemo } from 'react'
import { setupWorkholding } from '../../../../core/plan/workholding/setup'
import { driftBolts, placedBedBolts } from '../../../../core/run/run-bed-bolts'
import type { PlanDTO, SetupDTO } from '../../../../core/plan/plan.dto'
import {
  cornerZero,
  lastCutCorner,
  PLACEMENT_JUMP_MM,
  placementJumps,
  placementDrift,
  stockCorner,
  travelMins,
  type PlacementDrift,
  type StockCorner,
} from '../../../../core/run/stock-corner'
import { useReplica } from '../../shell/ShellContext'
import { allows, loadedPlanOf } from '../plan/model'
import { activeJob } from './machine-state'
import { useRunPlan } from './run-plan'
import { runSetup } from './plan-info'
import { useRun } from './run-store'
import { useSettledStatus } from './settled-status'

export interface RunStockCorner {
  readonly plan: PlanDTO
  readonly setup: SetupDTO
  readonly corner: StockCorner
  /**
   * The placed axes more than 0.5 mm off the plan, each with the bed bolts it brings closer to
   * the cut (BH5; holes in item order, empty without bed bolts).
   */
  readonly drift: readonly (PlacementDrift & {
    readonly bolts: readonly string[]
    /** DF1630: a zero moved the planned placement away, and the stock is where it was before. */
    readonly asBefore?: true
  })[]
  /** DF1630: the axes on which the zero is far from where the stock was last known; no `drift`. */
  readonly jumps: readonly PlacementDrift[]
  /** The plan takes `plan.setup.update` (draft, settled design; SQ5) and the setup is no tile copy. */
  readonly editable: boolean
  /** A tile copy (tile 2…): its placement follows tile 1's. */
  readonly copy: boolean
}

export function useStockCorner(): RunStockCorner | undefined {
  const replica = useReplica()
  const status = useSettledStatus()
  const planId = useRun((s) => s.planId)
  const chosenSetup = useRun((s) => s.setupId)
  const file = useRun((s) => s.file)
  const doc = replica.status === 'open' ? replica.doc : undefined
  const plan = useRunPlan(
    file === undefined && planId !== undefined ? doc?.plans[planId] : undefined,
  )
  const job = activeJob(status)
  const setupId =
    job?.plan !== undefined && job.plan.planId === planId ? job.plan.setupId : chosenSetup
  const base = useMemo(() => {
    if (doc === undefined || plan === undefined || plan.setups.length === 0) return undefined
    const loaded = loadedPlanOf(doc, plan)
    if (loaded === undefined) return undefined
    const setup = runSetup(plan, setupId)
    // DF620: the corner the placement checks measure to (a tilted setup's posed low side)
    const zero = cornerZero(loaded, setup)
    const holding = setupWorkholding(setup, loaded)
    return {
      setup,
      zero,
      bolts: placedBedBolts(holding.items),
      stock: holding.stock,
    }
  }, [doc, plan, setupId])
  const env = status.envelope
  const [gx, gy] = status.workZero
  const connected = status.connection.state
  const serial = status.connection.target === 'serial'
  const stockMoved = useRun((s) => s.stockMoved)
  const { x: lastX, y: lastY } =
    (base !== undefined && plan !== undefined && env !== undefined
      ? lastCutCorner(status.operationRecord, plan, base.setup, serial, travelMins(env))
      : undefined) ?? {}
  const homed = status.homed
  return useMemo(() => {
    if (base === undefined || plan === undefined) return undefined
    const corner = stockCorner(
      { connection: { state: connected }, homed, workZero: [gx, gy, 0], envelope: env },
      base.zero,
    )
    if (corner === undefined) return undefined
    const copy = (base.setup.tile?.index ?? 0) > 0
    const { setup } = base
    const mine = stockMoved?.planId === plan.id && stockMoved.setupId === setup.id
    const moved = mine ? { axes: stockMoved.axes, known: stockMoved.known ?? {} } : undefined
    const last = lastX === undefined || lastY === undefined ? undefined : { x: lastX, y: lastY }
    const asBefore = (axis: 'x' | 'y'): boolean => {
      const known = moved?.axes.includes(axis) ? moved.known[axis] : undefined
      return known !== undefined && Math.abs(corner[axis] - known) < PLACEMENT_JUMP_MM
    }
    return {
      plan,
      setup: base.setup,
      corner,
      drift: placementDrift(corner, base.setup.placement).map((d) => ({
        ...d,
        bolts: driftBolts(d, base.bolts, base.stock),
        ...(asBefore(d.axis) ? { asBefore: true as const } : {}),
      })),
      jumps: placementJumps(corner, setup.placement, moved, last),
      editable: allows(plan, 'plan.setup.update') && !copy,
      copy,
    }
    // the envelope by value (a new status each report)
  }, [base, plan, connected, serial, homed, gx, gy, JSON.stringify(env), lastX, lastY, stockMoved])
}
