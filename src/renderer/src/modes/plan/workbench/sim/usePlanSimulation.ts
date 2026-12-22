// The Plan simulation's input while the Simulation view shows (v0.7 PW10): every machining
// operation's toolpath read (`plan.toolpath.get`, again with the plan data: a revision, a
// generation), the setups' work zeros as the window knows them, C4's as-cut stamps, and the
// scope (the operation, or the pass shown in the dock) built into a job (`planSimInput`) that the
// window's simulation lays (plan-sim-store.ts). SV5: cut so far or from the raw blank (the Stock
// group).
// Docs: docs/plans/proposal-plan-workbench.md#implementation-pw10,
// docs/plans/proposal-plan-simulation.md#stock-as-cut-so-far
import { useEffect } from 'react'
import { asCutStamps, type CutToolpathEntry } from '../../../../../../core/plan/in-process-stock'
import { loadMachiningPlan } from '../../../../../../core/plan/plan'
import type { PlanDTO } from '../../../../../../core/plan/plan.dto'
import { planSimInput, type PlanSimScope } from '../../../../../../core/plan/sim/job'
import type { UnitSystem } from '../../../../../../core/project/document'
import { useRegion2d, useShell } from '../../../../shell/ShellContext'
import { setupZeroOf, type ToolpathEntry } from '../../model'
import { usePlanData } from '../../plan-store'
import { planSimStore } from './plan-sim-store'

export function usePlanSimulation(
  plan: PlanDTO,
  units: UnitSystem,
  scope: PlanSimScope | undefined,
  active: boolean,
  { raw = false }: { raw?: boolean } = {},
): void {
  const { bridge } = useShell()
  const data = usePlanData(plan.id)
  const port = useRegion2d()
  const store = planSimStore()
  const scopeKey = scope === undefined ? '' : JSON.stringify(scope)
  useEffect(() => {
    store.getState().setActive(active)
  }, [active, store])
  useEffect(() => () => store.getState().setActive(false), [store])
  useEffect(() => {
    if (!active || scopeKey === '') return
    const loaded = loadMachiningPlan(plan, units, 'plan simulation')
    if (loaded.isErr()) {
      store.getState().load(undefined)
      return
    }
    const machining = loaded.unwrap()
    const ids = machining.setups.flatMap((s) => s.operations.map((o) => o.id))
    const pending = data?.pendingApply === true
    let live = true
    void Promise.all(
      ids.map((planOperationId) =>
        bridge.call('plan.toolpath.get', { planId: plan.id, planOperationId }),
      ),
    ).then((replies) => {
      if (!live) return
      const entries = new Map<string, CutToolpathEntry>()
      replies.forEach((r, i) => {
        if (!r.ok) return
        const e = r.value as ToolpathEntry
        entries.set(ids[i]!, {
          toolpath: e.toolpath,
          stale: e.stale || e.pendingApply === true || pending,
        })
      })
      // RE4: the simulation is the program: without the chamfers that are not cut
      const isCut = (o: { readonly id: string }) => {
        const e = entries.get(o.id)
        return e === undefined || e.toolpath !== null || e.stale
      }
      const input = planSimInput(
        {
          ...machining,
          setups: machining.setups.map((s) =>
            s.operations.every(isCut) ? s : { ...s, operations: s.operations.filter(isCut) },
          ),
        },
        plan,
        JSON.parse(scopeKey) as PlanSimScope,
        (id) => entries.get(id),
        {
          zeroOf: (s) =>
            setupZeroOf(
              s,
              data?.alignment.find((a) => a.setupId === s.id),
            ),
          stamps: asCutStamps(machining, port),
          raw,
        },
      )
      store.getState().load(input, machining.stock.material)
    })
    return () => {
      live = false
    }
    // the plan data object changes with each revision and generation: read again then
  }, [active, raw, bridge, plan, units, scopeKey, data, port, store])
}
