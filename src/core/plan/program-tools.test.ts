// @module-tag heavy
// DF972: the tools of a setup's program, against the exported program itself: the same tools,
// numbers and stickouts (docs/modes/run-layout.md#tools-of-the-setup-df972).
import { describe, expect, it } from 'vitest'
import { Ok } from '../../shared/result'
import { expectOk } from '../../shared/testing/result'
import { createInProcessWorkers } from '../commands/jobs'
import { nodeRegion2d } from '../geometry/2d/testing/node-wasm'
import { programToolChanges } from '../post/export'
import { splitStickout } from '../post/grbl/stickout-text'
import { exportPlan } from '../post/plan-export'
import { createToolpathCache } from '../toolpath/cache'
import { laserPlan, plateEtch } from './laser-marks.fixture'
import { loadPlanDTO } from './plan'
import { setupToolChanges } from './tool-runs'
import { addRoughPass, planSetup, type PlanSetup } from './plan.fixture'
import { programToolOrder, programToolRuns, setupProgram, setupTools } from './program-tools'

const region2d = nodeRegion2d()

/** The tool changes of the exported program: number, name and stickout. */
async function exported(s: PlanSetup, planId: string, setupId: string) {
  const services = {
    region2d,
    workers: createInProcessWorkers({ region2d: () => Ok(region2d) }),
    toolpaths: createToolpathCache(),
  }
  const e = expectOk(await exportPlan(s.d.doc, planId, services as never, { setupId }))
  return programToolChanges(e).map((t) => {
    const { name, stickout } = splitStickout(t.name)
    return { n: t.n, name: name.split(', ')[0], ...stickout }
  })
}

function listed(s: PlanSetup, planId: string, setupId: string) {
  const dto = s.plan(planId)
  const plan = loadPlanDTO(dto, s.d.doc.unitSystem, 'test').unwrap()
  const tools = setupTools(
    plan,
    plan.setups.find((x) => x.id === setupId)!,
    region2d,
  )
  if (tools === 'leg') return tools
  return tools.map((t) => ({
    n: t.n,
    name: t.tool.name,
    stickout: t.stickout,
    ...(t.exact === undefined ? {} : { exact: t.exact }),
  }))
}

const FEEDS = { spindleSpeed: '10000', feedRate: '300', plungeRate: '100' }

/** The test part's plan on a machine, every operation with feeds. */
async function milled() {
  const s = await planSetup()
  const planId = await s.create({ machineLibraryItemId: s.machineId })
  for (const op of s.plan(planId).setups[0]!.operations)
    await s.run('plan.operation.update', {
      planId,
      planOperationId: op.id,
      passes: [{ feeds: { overrides: FEEDS } }],
    })
  return { s, planId }
}

/** Each tool of the program once, as the list shows it. */
const once = <T extends { readonly n: number }>(changes: readonly T[]): T[] =>
  changes.filter((t, i) => changes.findIndex((x) => x.n === t.n) === i)

describe('setupTools (DF972)', () => {
  it('the program’s tools, numbers and stickouts; a tool that comes back is listed once', async () => {
    const { s, planId } = await milled()
    const setup = s.plan(planId).setups[0]!
    // the facing and the profile take the same tool, others between them
    const runs = programToolRuns(s.plan(planId), setup.id)
    expect(runs.length).toBeGreaterThan(new Set(runs).size)
    const changes = await exported(s, planId, setup.id)
    expect(changes).toHaveLength(runs.length)
    expect(listed(s, planId, setup.id)).toEqual(once(changes))
  })

  it('a roughing pass’s own tool is in the list at its place', async () => {
    const s = await planSetup({ part: false })
    await s.run('design.pocket.add', {
      partId: s.partId,
      shape: {
        kind: 'rectangle',
        center: ['50', '30'],
        length: '50',
        width: '30',
        cornerRadius: '4',
      },
      depth: '4',
    })
    await s.run('project.apply', {})
    const planId = await s.create({ machineLibraryItemId: s.machineId })
    const { id: setupId, operations } = s.plan(planId).setups[0]!
    const pocket = operations[0]!
    await s.run('plan.tool.assign', {
      planId,
      planOperationId: pocket.id,
      toolLibraryItemId: s.tools.flat4,
    })
    await s.run('plan.operation.update', {
      planId,
      planOperationId: pocket.id,
      passes: [{ feeds: { overrides: FEEDS } }],
    })
    const pass = await addRoughPass(s, planId, [pocket.id])
    await s.run('plan.operation.update', {
      planId,
      planOperationId: pocket.id,
      passes: [{ id: pass, tool: s.tools.flat6 }],
    })
    const changes = await exported(s, planId, setupId)
    expect(changes.map((t) => t.name)).toEqual(['Flat 6', 'Flat 4'])
    expect(listed(s, planId, setupId)).toEqual(once(changes))
    expect(programToolRuns(s.plan(planId), setupId)).toHaveLength(changes.length)
    expect(programToolOrder(s.plan(planId), setupId)).toHaveLength(once(changes).length)
    // DF979: the runs Plan's Tools list shows, and the changes it counts
    const program = setupProgram(s.plan(planId), setupId)!
    expect(program.runs.map((r) => r.operations.map((o) => o.id))).toEqual([
      [`${pocket.id}_rough`],
      [pocket.id],
    ])
    expect(setupToolChanges(program.plan.setups, 0)).toBe(changes.length)
    expect(setupProgram(s.plan(planId), 'none')).toBeUndefined()
  })

  it('a laser’s Z0 tool is exact, after milling and in a setup that mills nothing', async () => {
    const p = await laserPlan()
    const tools = listed(p.s, p.planId, p.setupId)
    expect(tools).toEqual(once(await exported(p.s, p.planId, p.setupId)))
    expect(tools).toContainEqual(expect.objectContaining({ exact: true }))
    const etch = await plateEtch({ stickout: '30' })
    expect(listed(etch.s, etch.planId, etch.etchId)).toEqual([
      { n: 1, name: 'Flat 6', stickout: 30, exact: true },
    ])
    expect(await exported(etch.s, etch.planId, etch.etchId)).toEqual(
      listed(etch.s, etch.planId, etch.etchId),
    )
  })

  it('the Z0 tool of a setup that mills nothing: the recommended stickout, as exact', async () => {
    const p = await plateEtch()
    await p.zero({ zeroTool: p.copy })
    // flutes 25 + 1
    expect(listed(p.s, p.planId, p.etchId)).toMatchObject([{ stickout: 26, exact: true }])
  })

  it('a milled setup: exact where a laser counts from the tool at that stickout', async () => {
    const first = async (stickout?: string) => {
      const p = await plateEtch({ after: true, ...(stickout === undefined ? {} : { stickout }) })
      const tools = listed(p.s, p.planId, p.afterId!)
      return tools === 'leg' ? tools : tools[0]
    }
    expect(await first('25')).toMatchObject({ stickout: 25, exact: true })
    // one stickout per tool copy: set for zeroing Z, it counts where the tool mills too
    expect(await first('30')).toMatchObject({ stickout: 30, exact: true })
    expect(await first()).toEqual({ n: 1, name: 'Flat 6', stickout: 25 })
  })

  it('the laser’s leg: no tool', async () => {
    const p = await plateEtch()
    expect(listed(p.s, p.planId, p.etchId)).toBe('leg')
    expect(programToolRuns(p.plan(), p.etchId)).toEqual([])
  })
})
