// A plan operation's commands as the inspector and the Plan dock send them (PW4, PW5): `send`
// one command for the operation, `update` a flat edit (strategy keys, preset, auto, feeds
// overrides and locks) turned into the pass edits of `plan.operation.update { passes }`
// (`passArgsFor`), `passes` explicit pass edits; `failed` is the last refusal, shown by the caller.
// Doc: docs/plans/proposal-plan-workbench.md#implementation-pw4, #implementation-pw5
import { useState } from 'react'
import type { OperationKind } from '../../../../core/design/part.dto'
import type { PlanDTO, PlanOperationDTO } from '../../../../core/plan/plan.dto'
import { passArgsFor, type FlatEdit, type PassArg } from '../../../../core/plan/passes/edit'
import type { AppErrorData } from '../../../../shared/errors/app-error'
import { usePlanCommand } from './plan-store'

export interface OperationUpdate {
  readonly failed: AppErrorData | undefined
  send(cmd: string, args: object, gesture?: string): Promise<void>
  /** A flat edit; `gesture` for a live adjust-panel step (one undo step per panel session). */
  update(args: object, gesture?: string): void
  /** Explicit pass edits (enable, add a default pass); `gesture` as in `update`. */
  passes(passes: readonly PassArg[], gesture?: string): void
}

export function useOperationUpdate(
  plan: PlanDTO,
  op: PlanOperationDTO,
  kind: OperationKind | undefined,
): OperationUpdate {
  const call = usePlanCommand()
  const [failed, setFailed] = useState<AppErrorData | undefined>(undefined)
  const send = async (cmd: string, args: object, gesture?: string) => {
    const r = await call(
      cmd,
      { planId: plan.id, planOperationId: op.id, ...args },
      gesture === undefined ? undefined : { gesture },
    )
    setFailed(r.ok ? undefined : r.error)
  }
  // PW4: the values live in the setup's passes; the groups read them flat and their flat edits
  // become pass edits (proposal-plan-workbench.md § Implementation (PW4))
  const update = (args: object, gesture?: string) => {
    const { strategy, presetName, auto, overrides, locks, level, load, ...rest } =
      args as FlatEdit & Record<string, unknown>
    const passes =
      kind === undefined
        ? []
        : passArgsFor(plan, op, kind, {
            ...(strategy === undefined ? {} : { strategy }),
            ...(presetName === undefined ? {} : { presetName }),
            ...(auto === undefined ? {} : { auto }),
            ...(overrides === undefined ? {} : { overrides }),
            ...(locks === undefined ? {} : { locks }),
            ...(level === undefined ? {} : { level }),
            ...(load === undefined ? {} : { load }),
          })
    void send('plan.operation.update', passes.length > 0 ? { ...rest, passes } : rest, gesture)
  }
  return {
    failed,
    send,
    update,
    passes: (passes, gesture) => void send('plan.operation.update', { passes }, gesture),
  }
}
