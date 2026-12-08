// The plan's optimisation metrics for the window (stock model SM-11): asked from main
// (`stock.metrics`), which reads the toolpaths' path metrics and waits for the truth's sweep in the
// compute worker (kept by input key, so asking again without a new toolpath sweeps nothing).
// Asked again after every toolpath generation and when the plan changes.
// Doc: docs/architecture/stock-model.md#optimisation-metrics-sm-11
import { useEffect, useState } from 'react'
import type { PlanMetrics } from '../../../../core/plan/metrics'
import type { PlanDTO } from '../../../../core/plan/plan.dto'
import { useShell } from '../../shell/ShellContext'

/** The plan's metrics while `active` (undefined until the first answer, or without any). */
export function usePlanMetrics(plan: PlanDTO | undefined, active = true): PlanMetrics | undefined {
  const { bridge, replica: events } = useShell()
  const [metrics, setMetrics] = useState<{ planId: string; value: PlanMetrics } | undefined>()
  // a generation (Plan, an Apply, another window) writes toolpaths without a revision
  const [generated, setGenerated] = useState(0)
  useEffect(
    () =>
      events.onEvent((e) => {
        if (e.type === 'job' && e.name.startsWith('plan.toolpath') && e.state === 'finished')
          setGenerated((n) => n + 1)
      }),
    [events],
  )
  const planId = plan?.id
  useEffect(() => {
    if (!active || planId === undefined) return
    let live = true
    void bridge.stock.metrics(planId).then((r) => {
      if (!live) return
      setMetrics(r.ok && r.metrics !== null ? { planId, value: r.metrics } : undefined)
    })
    return () => {
      live = false
    }
  }, [active, planId, plan, generated, bridge])
  return active && metrics?.planId === planId ? metrics?.value : undefined
}
