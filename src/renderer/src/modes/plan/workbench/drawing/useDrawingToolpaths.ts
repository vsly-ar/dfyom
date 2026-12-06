// The toolpaths the operation drawing draws (v0.7 PW9): the selected operation's and, for a shared
// pass, its other targets' (the plan store's `plan.toolpath.get` per operation), and for a roughing
// pass (PW8) each target's machining operation `<op>_rough`, read here as the store lists only the
// stored operations. Re-read with the plan data (a revision, a generation).
// Doc: docs/plans/proposal-plan-workbench.md#implementation-pw9
import { useEffect, useState } from 'react'
import type { Toolpath } from '../../../../../../core/toolpath/model'
import { useShell } from '../../../../shell/ShellContext'
import type { ToolpathEntry } from '../../model'
import type { PlanData } from '../../plan-store'

/** A toolpath with whether it matches the current inputs. */
export interface DrawnToolpath {
  readonly toolpath: Toolpath
  /** Not current: the last one generated, or the plan has changes not applied yet. */
  readonly outdated: boolean
}

const drawn = (e: ToolpathEntry | undefined, pending: boolean): DrawnToolpath | undefined =>
  e?.toolpath == null
    ? undefined
    : { toolpath: e.toolpath, outdated: e.stale || e.pendingApply === true || pending }

export interface DrawingToolpaths {
  /** The selected operation's toolpath. */
  readonly own: DrawnToolpath | undefined
  /** A roughing pass: the operation's own roughing toolpath (`<op>_rough`). */
  readonly rough: DrawnToolpath | undefined
  /** A shared pass's other targets: their toolpaths (a roughing pass: their roughing ones). */
  readonly others: readonly DrawnToolpath[]
}

/**
 * The drawing's toolpaths for operation `opId` showing a pass of `type` that targets `targets`
 * (in cut order, `opId` among them).
 */
export function useDrawingToolpaths(
  planId: string,
  data: PlanData | undefined,
  opId: string,
  type: string | undefined,
  targets: readonly string[],
): DrawingToolpaths {
  const { bridge } = useShell()
  const pending = data?.pendingApply === true
  const own = drawn(data?.toolpaths[opId], pending)
  const roughing = type === 'rough'
  const targetKey = targets.join('|')
  const [rough, setRough] = useState<{
    key: string
    byOp: ReadonlyMap<string, DrawnToolpath>
  }>({ key: '', byOp: new Map() })
  useEffect(() => {
    if (!roughing) return
    let live = true
    const ids = targetKey.split('|').filter((t) => t !== '')
    void Promise.all(
      ids.map((t) => bridge.call('plan.toolpath.get', { planId, planOperationId: `${t}_rough` })),
    ).then((replies) => {
      if (!live) return
      const byOp = new Map<string, DrawnToolpath>()
      replies.forEach((r, i) => {
        const d = r.ok ? drawn(r.value as ToolpathEntry, pending) : undefined
        if (d !== undefined) byOp.set(ids[i]!, d)
      })
      setRough({ key: `${planId}:${targetKey}`, byOp })
    })
    return () => {
      live = false
    }
    // the plan data object changes with each revision and generation: read again then
  }, [bridge, planId, targetKey, roughing, data, pending])
  const others = targets.filter((t) => t !== opId)
  if (roughing) {
    const byOp = rough.key === `${planId}:${targetKey}` ? rough.byOp : new Map()
    return {
      own,
      rough: byOp.get(opId),
      others: others.flatMap((t) => byOp.get(t) ?? []),
    }
  }
  return {
    own,
    rough: undefined,
    others: others.flatMap((t) => drawn(data?.toolpaths[t], pending) ?? []),
  }
}
