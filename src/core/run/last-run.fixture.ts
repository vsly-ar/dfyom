import type { ProjectDoc } from '../project/document'
import { runPlanHash } from './plan-hash'
import type { LastRun, MachineService } from './service'

/** A machine that says of its last run only what a run mark reads of it (cut-state.md, DF1319). */
export function ranMachine() {
  let lastRun: Partial<LastRun> | undefined
  return {
    machine: { status: () => ({ lastRun }) } as unknown as MachineService,
    /** It ran a setup of `planId` (its first), as `doc` has the plan now. */
    ran(doc: ProjectDoc, planId: string, setupId = doc.plans[planId]!.setups[0]!.id) {
      lastRun = { planId, setupId, planHash: runPlanHash(doc.plans[planId]!, setupId), real: true }
    },
  }
}
