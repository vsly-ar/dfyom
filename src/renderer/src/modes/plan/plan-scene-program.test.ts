// @module-tag heavy
// DF1375: Plan's 3D view draws the moves of the program: a pass with a tool of its own among them,
// in an untiled plan and in every tile. The drawn lines are held against the program's own.
// Doc: docs/modes/safe-links.md
import { describe, expect, it } from 'vitest'
import { machiningDTO } from '../../../../core/plan/passes/roughing'
import { tilePanel } from '../../../../core/plan/tile-panel.fixture'
import { namedProgram } from '../../../../core/toolpath/links'
import { setupOverreach, type ToolpathEntry } from './model'
import { sceneToolpaths } from './plan-scene-toolpaths'
import type { PlanData } from './plan-store'

describe('the 3D view shows the program (DF1375)', () => {
  it.each([false, true])('tiled: %s', async (tiled) => {
    const { s, planId, setups } = await tilePanel(tiled)
    for (const { id } of setups()) await s.program({ setupId: id })
    const plan = s.plan(planId)
    const view = machiningDTO(plan)
    const toolpaths: Record<string, ToolpathEntry> = {}
    for (const o of view.setups.flatMap((x) => x.operations))
      toolpaths[o.id] = s.query('plan.toolpath.get', {
        planId,
        planOperationId: o.id,
      }) as ToolpathEntry
    const { links } = s.query('plan.warning.list', { planId }) as Pick<PlanData, 'links'>
    expect(plan.setups).toHaveLength(tiled ? 3 : 1)
    for (const setup of plan.setups) {
      const out = sceneToolpaths(plan, setup, { toolpaths, links, pendingApply: false }, true)
      const ops = view.setups
        .find((x) => x.id === setup.id)!
        .operations.filter((o) => toolpaths[o.id]!.toolpath !== null)
      const rough = ops.find((o) => o.id.endsWith('_rough'))!
      expect(out.owners[out.ids.indexOf(rough.id)]).toBe(rough.id.slice(0, -'_rough'.length))
      const own = links.find((l) => l.setupId === setup.id)?.links
      const program = namedProgram(
        ops.map((o) => ({ id: o.id, toolpath: toolpaths[o.id]!.toolpath! })),
        own?.lowered ?? [],
        own?.raisedRuns ?? [],
      )
      // the raster is drawn as a relief
      const lines = ops.flatMap((o, i) => (o.id.endsWith('_raster') ? [] : [{ id: o.id, i }]))
      expect(out.ids).toEqual(lines.map((x) => x.id))
      expect(out.toolpaths).toEqual(lines.map((x) => program[x.i]))
      // its own reach past the stock counts
      expect(setupOverreach(plan, setup, toolpaths)).toBeDefined()
      expect(setupOverreach(plan, setup, { ...toolpaths, [rough.id]: undefined! })).toBeUndefined()
    }
  })
})
