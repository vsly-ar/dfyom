// PW14b: the plan scene's decorative reliefs (viewport DecorLayer.tsx): per enabled decorative
// pass of the window's setup with a tool, each target's machining operation `<op>_<type>`'s
// toolpath (`plan.toolpath.get`, read again with the plan data) as a relief (core
// `toolpath/decor-relief.ts`) shaded to multiply over the stock. PW15b: made off the main thread
// by the window's relief worker (`decor-relief-client.ts`, kept by the toolpath's moves and the
// tool), shown once there. The plan scene picks the ones it shows: in the Simulation view those
// its job has cut by the playhead, in the 3D view all.
// Doc: docs/plans/proposal-plan-workbench.md#implementation-pw14b,
// docs/plans/proposal-plan-workbench.md#implementation-pw15b
import { useEffect, useMemo, useState } from 'react'
import { isDecorType } from '../../../../core/plan/passes/model'
import { passesHere } from '../../../../core/plan/passes/persisted'
import { decorPlanOperationId } from '../../../../core/plan/passes/roughing'
import type { PlanDTO, SetupDTO } from '../../../../core/plan/plan.dto'
import type { ProjectDoc } from '../../../../core/project/document'
import { toolpathTool } from '../../../../core/toolpath/inputs'
import type { Toolpath } from '../../../../core/toolpath/model'
import { useShell } from '../../shell/ShellContext'
import type { DecorOverlay } from '../../viewport/DecorLayer'
import { reliefClient, type ReliefMade } from './decor-relief-client'
import { loadedPlanOf, type ToolpathEntry } from './model'
import type { PlanData } from './plan-store'

/** The overlay of a relief made (stable: the layer keeps its texture). */
const overlays = new WeakMap<ReliefMade, DecorOverlay>()

export function useDecorOverlays(
  doc: ProjectDoc | undefined,
  plan: PlanDTO | undefined,
  setup: SetupDTO | undefined,
  data: PlanData | undefined,
): readonly DecorOverlay[] {
  const { bridge } = useShell()
  // the setup's decorative operations and their tools' plan copies
  const wanted = useMemo(() => {
    if (plan === undefined || setup === undefined) return []
    return passesHere(plan, setup).flatMap((p) => {
      const { type, tool } = p
      return isDecorType(type) && p.enabled && tool !== undefined
        ? p.targets.map((t) => ({ id: decorPlanOperationId(t.op, type), tool }))
        : []
    })
  }, [plan, setup])
  const key = wanted.map((w) => `${w.id}:${w.tool}`).join('|')
  const [read, setRead] = useState<{ key: string; toolpaths: (Toolpath | undefined)[] }>({
    key: '',
    toolpaths: [],
  })
  useEffect(() => {
    if (plan === undefined || wanted.length === 0) return
    let live = true
    void Promise.all(
      wanted.map((w) =>
        bridge.call('plan.toolpath.get', { planId: plan.id, planOperationId: w.id }),
      ),
    ).then((replies) => {
      if (!live) return
      setRead({
        key: `${plan.id}:${key}`,
        toolpaths: replies.map((r) =>
          r.ok ? ((r.value as ToolpathEntry).toolpath ?? undefined) : undefined,
        ),
      })
    })
    return () => {
      live = false
    }
    // the plan data object changes with each revision and generation: read again then
  }, [bridge, plan, key, data, wanted])
  // the reliefs wanted, each once made (a relief arriving re-renders)
  const [arrived, setArrived] = useState(0)
  const jobs = useMemo(() => {
    if (doc === undefined || plan === undefined || read.key !== `${plan.id}:${key}`) return []
    const loaded = loadedPlanOf(doc, plan)
    return wanted.flatMap((w, i) => {
      const tp = read.toolpaths[i]
      const lib = loaded?.tools.get(w.tool)
      return tp === undefined || lib === undefined
        ? []
        : [{ id: w.id, tp, tool: toolpathTool(lib, w.tool) }]
    })
  }, [doc, plan, key, read, wanted])
  useEffect(() => {
    let live = true
    for (const j of jobs)
      void reliefClient.relief(j.tp, j.tool).then(() => {
        if (live) setArrived((n) => n + 1)
      })
    return () => {
      live = false
    }
  }, [jobs])
  return useMemo(() => {
    void arrived
    const out: DecorOverlay[] = []
    for (const j of jobs) {
      const r = reliefClient.ready(j.tp, j.tool)
      if (r === undefined) continue
      let o = overlays.get(r)
      if (o?.id !== j.id) {
        o = {
          id: j.id,
          pixels: r.multiply,
          nu: r.nu,
          nv: r.nv,
          x0: r.x0,
          y0: r.y0,
          x1: r.x1,
          y1: r.y1,
          z: r.z,
        }
        overlays.set(r, o)
      }
      out.push(o)
    }
    return out
  }, [jobs, arrived])
}
