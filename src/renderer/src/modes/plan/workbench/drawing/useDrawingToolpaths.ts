// The toolpaths the operation drawing draws (v0.7 PW9): the selected operation's and, for a shared
// pass, its other targets' (the plan store's `plan.toolpath.get` per operation), and for a roughing
// pass (PW8) each target's machining operation `<op>_rough`, read here as the store lists only the
// stored operations. Re-read with the plan data (a revision, a generation).
// Doc: docs/plans/proposal-plan-workbench.md#implementation-pw9
import { useEffect, useMemo, useState } from 'react'
import { hasOwnTool } from '../../../../../../core/plan/passes/fields'
import type { PassType } from '../../../../../../core/plan/passes/model'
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
  /** A roughing (decorative, PW14) pass: the operation's own one (`<op>_rough`, `<op>_<type>`). */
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
  /** The shown pass (its own tool: a floor pass is an operation of its own only with one). */
  pass: { readonly type: PassType; readonly tool?: string | undefined } | undefined,
  targets: readonly string[],
): DrawingToolpaths {
  const { bridge } = useShell()
  const pending = data?.pendingApply === true
  const own = useMemo(() => drawn(data?.toolpaths[opId], pending), [data, opId, pending])
  // PW14: a decorative pass (and a skin pass) is drawn as a roughing pass is: its targets'
  // `<op>_<type>` operations
  const type = pass?.type
  const roughing = pass !== undefined && hasOwnTool(pass)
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
      ids.map((t) => bridge.call('plan.toolpath.get', { planId, planOperationId: `${t}_${type}` })),
    ).then((replies) => {
      if (!live) return
      const byOp = new Map<string, DrawnToolpath>()
      replies.forEach((r, i) => {
        const d = r.ok ? drawn(r.value as ToolpathEntry, pending) : undefined
        if (d !== undefined) byOp.set(ids[i]!, d)
      })
      setRough({ key: `${planId}:${type}:${targetKey}`, byOp })
    })
    return () => {
      live = false
    }
    // the plan data object changes with each revision and generation: read again then
  }, [bridge, planId, targetKey, roughing, type, data, pending])
  // the same answer until something of it changes (alpha PF2): the drawing keeps its sheet by it
  return useMemo(() => {
    const others = targetKey.split('|').filter((t) => t !== '' && t !== opId)
    if (roughing) {
      const byOp = rough.key === `${planId}:${type}:${targetKey}` ? rough.byOp : new Map()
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
  }, [own, rough, roughing, data, pending, planId, type, targetKey, opId])
}
