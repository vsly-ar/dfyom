// The in-process stock of a plan for the Plan and Run scenes (hardening DF135, cut-state slice
// C5): the window asks main for the solid (`stock.inProcess`), which sweeps the plan's already-cut
// operations' toolpaths into the stock model's truth and meshes it in the compute worker (stock
// model SM-5, `planInProcessStock`); main keeps the last few solids by the input's key (the same
// cut toolpaths, stock and zeros give the same solid), so switching modes or setups does not
// recompute. Nothing while the plan has no cut operation or one of them has no toolpath yet. A
// recut unit's as-cut regions are stamped in (C4 follow-up). Asked again after a generation.
// Doc: docs/modes/cut-state.md#in-process-stock-display-c5, docs/architecture/stock-model.md#where-it-runs
import { useEffect, useMemo, useState } from 'react'
import type { Vec2 } from '../../../../core/geometry/model'
import { recutUnits } from '../../../../core/design/already-cut'
import { cutIds } from '../../../../core/plan/cut'
import type { PlanDTO } from '../../../../core/plan/plan.dto'
import { useShell } from '../../shell/ShellContext'
import type { InProcessStockView } from '../../viewport'

/**
 * The plan's in-process stock while `active`, else undefined. `zeros`: the setups' work zeros as
 * the window knows them (Plan: the plan's alignment answer), else the core's own.
 */
export function useInProcessStock(
  plan: PlanDTO | undefined,
  active: boolean,
  zeros?: Readonly<Record<string, Vec2>>,
  /** SM-10e: the stock after this plan operation (the Simulation view of a tilted setup). */
  through?: string,
): InProcessStockView | undefined {
  const { bridge, replica: events } = useShell()
  const [view, setView] = useState<InProcessStockView | undefined>(undefined)
  // a generation (Plan, the run's own, another window) writes toolpaths without a revision
  const [generated, setGenerated] = useState(0)
  useEffect(
    () =>
      events.onEvent((e) => {
        if (e.type === 'job' && e.name === 'plan.toolpath.generate' && e.state === 'finished')
          setGenerated((n) => n + 1)
      }),
    [events],
  )
  const cut = useMemo(() => (plan === undefined ? 0 : cutIds(plan).size), [plan])
  const recut = useMemo(() => (plan === undefined ? 0 : recutUnits(plan.design.part).size), [plan])
  const zeroKey = zeros === undefined ? '' : JSON.stringify(zeros)
  useEffect(() => {
    if (!active || plan === undefined || (cut === 0 && recut === 0 && through === undefined)) {
      setView(undefined)
      return
    }
    let live = true
    const given = zeroKey === '' ? undefined : (JSON.parse(zeroKey) as Record<string, Vec2>)
    void bridge.stock
      .inProcess({
        planId: plan.id,
        ...(given === undefined ? {} : { zeros: given }),
        ...(through === undefined ? {} : { through }),
      })
      .then((r) => {
        if (!live) return
        setView(r.ok && r.mesh !== null ? { mesh: r.mesh, operations: r.operations } : undefined)
      })
    return () => {
      live = false
    }
  }, [active, plan, cut, recut, zeroKey, generated, bridge, through])
  return active ? view : undefined
}
