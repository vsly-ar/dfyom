// The toolpaths a view holds, by plan operation: one that did not change is neither sent again nor
// a new object, so what was made from it (the drawn lines) stays.
// Doc: docs/architecture/commands.md#kept-per-plan-record (Over IPC)
import type { Toolpath } from '../../../core/toolpath/model'
import type { PreloadApi } from '../../../shared/preload-api'

export interface ToolpathReply {
  readonly toolpath: Toolpath | null
  readonly stale: boolean
}

/** `plan.toolpath.get`, or undefined when it is refused. */
export type HeldToolpaths = (
  planId: string,
  planOperationId: string,
) => Promise<ToolpathReply | undefined>

/** Holds the toolpaths of one plan at a time (the last one asked for). */
export function heldToolpaths(bridge: Pick<PreloadApi, 'call'>): HeldToolpaths {
  let held: { readonly planId: string; readonly byId: Map<string, Held> } | undefined
  return async (planId, planOperationId) => {
    if (held?.planId !== planId) held = { planId, byId: new Map() }
    const { byId } = held
    const had = byId.get(planOperationId)
    const args = { planId, planOperationId }
    const r = await (had === undefined
      ? bridge.call('plan.toolpath.get', args)
      : bridge.call('plan.toolpath.get', args, { toolpathTag: had.tag }))
    if (!r.ok) return undefined
    const v = r.value as ToolpathReply
    if (r.toolpathKept === true && had !== undefined) return { ...v, toolpath: had.toolpath }
    if (r.toolpathTag !== undefined && v.toolpath !== null)
      byId.set(planOperationId, { tag: r.toolpathTag, toolpath: v.toolpath })
    return v
  }
}

interface Held {
  readonly tag: string
  readonly toolpath: Toolpath
}
