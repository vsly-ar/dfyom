// PW14b: the plan scene's decorative reliefs (viewport DecorLayer.tsx): per enabled decorative
// pass of the window's setup with a tool, each target's machining operation `<op>_<type>`'s
// toolpath (`plan.toolpath.get`, read again with the plan data) as a relief (core
// `toolpath/decor-relief.ts`) shaded to multiply over the stock. Each relief is computed once
// per toolpath (about 50 ms for a 60 × 40 mm floor). `simulated` picks the ones the scene shows:
// in the Simulation view those its job has cut by the playhead, in the 3D view all.
// Doc: docs/plans/proposal-plan-workbench.md#implementation-pw14b
import { useEffect, useMemo, useState } from 'react'
import { isDecorType } from '../../../../core/plan/passes/model'
import { decorPlanOperationId } from '../../../../core/plan/passes/roughing'
import type { PlanDTO, SetupDTO } from '../../../../core/plan/plan.dto'
import type { ProjectDoc } from '../../../../core/project/document'
import { decorRelief, reliefMultiply } from '../../../../core/toolpath/decor-relief'
import { toolpathTool } from '../../../../core/toolpath/inputs'
import type { Toolpath } from '../../../../core/toolpath/model'
import { useShell } from '../../shell/ShellContext'
import type { DecorOverlay } from '../../viewport/DecorLayer'
import { loadedPlanOf, type ToolpathEntry } from './model'
import type { PlanData } from './plan-store'

/** A relief per toolpath object (toolpaths are immutable replies). */
const reliefs = new WeakMap<Toolpath, DecorOverlay | null>()

export function useDecorOverlays(
  doc: ProjectDoc | undefined,
  plan: PlanDTO | undefined,
  setup: SetupDTO | undefined,
  data: PlanData | undefined,
): readonly DecorOverlay[] {
  const { bridge } = useShell()
  // the setup's decorative operations and their tools' plan copies
  const wanted = useMemo(() => {
    if (setup === undefined) return []
    return setup.passes.flatMap((p) => {
      const { type, tool } = p
      return isDecorType(type) && p.enabled && tool !== undefined
        ? p.targets.map((t) => ({ id: decorPlanOperationId(t.op, type), tool }))
        : []
    })
  }, [setup])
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
  return useMemo(() => {
    if (doc === undefined || plan === undefined || read.key !== `${plan.id}:${key}`) return []
    const loaded = loadedPlanOf(doc, plan)
    const out: DecorOverlay[] = []
    wanted.forEach((w, i) => {
      const tp = read.toolpaths[i]
      const lib = loaded?.tools.get(w.tool)
      if (tp === undefined || lib === undefined) return
      let o = reliefs.get(tp)
      if (o === undefined) {
        const r = decorRelief(tp, toolpathTool(lib, w.tool))
        o =
          r === undefined
            ? null
            : {
                id: w.id,
                pixels: reliefMultiply(r),
                nu: r.nu,
                nv: r.nv,
                x0: r.x0,
                y0: r.y0,
                x1: r.x0 + r.nu * r.cell,
                y1: r.y0 + r.nv * r.cell,
                z: r.surface,
              }
        reliefs.set(tp, o)
      }
      if (o !== null) out.push(o)
    })
    return out
  }, [doc, plan, key, read, wanted])
}
