// DF941 (docs/plans/proposal-stock-and-part.md#plans-roughing-tool-at-the-frame-df941): the roughing
// tool choice measures a pocket with the sides its toolpath opens into the waste, per planned part.
import { describe, expect, it } from 'vitest'
import { Ok } from '../../../shared/result'
import { expectOk } from '../../../shared/testing/result'
import { createInProcessWorkers } from '../../commands/jobs'
import { uiSource } from '../../commands/testing'
import { nodeRegion2d } from '../../geometry/2d/testing/node-wasm'
import { len, libraryInput } from '../../library/library.fixture'
import type { Tool } from '../../library/tool'
import { createToolpathCache } from '../../toolpath/cache'
import { toolpathTool } from '../../toolpath/inputs'
import type { Toolpath } from '../../toolpath/model'
import { Heightmap } from '../../toolpath/testing/oracles'
import { loadPlan } from '../plan'
import { flat6, planSetup } from '../plan.fixture'
import type { PlanDTO } from '../plan.dto'
import { roughingTools } from './rough-tool'

const region2d = nodeRegion2d()
type Setup = Awaited<ReturnType<typeof planSetup>>

interface Case {
  readonly framed?: boolean
  /** Before the pocket is added. */
  readonly before?: (s: Setup) => Promise<unknown>
  /** The named pocket's size and centre (part frame, 60 × 40 at 20, 10). */
  readonly size?: readonly [string, string]
  readonly center?: readonly [number, number]
  readonly depth?: string
}

/** The case's plan and the diameters a roughing pass of its pocket may take, sorted. */
async function roughed(c: Case) {
  const svc = {
    region2d,
    toolpaths: createToolpathCache(),
    workers: createInProcessWorkers({ region2d: () => Ok(region2d) }),
  }
  const s = await planSetup({ part: false, services: svc })
  for (const d of ['10', '16'])
    await s.run('library.tool.add', {
      values: libraryInput({ ...flat6(), name: `Flat ${d}`, diameter: len(d) }),
    })
  const framed = c.framed !== false
  if (framed)
    await s.run('design.part.update', {
      partId: s.partId,
      frame: { size: ['60', '40'], at: ['20', '10'] },
    })
  await c.before?.(s)
  const [length, width] = c.size ?? ['30', '12']
  const { shapeId } = (await s.run('design.shape.add', {
    partId: s.partId,
    items: [{ kind: 'rectangle', center: ['0', '0'], length, width, cornerRadius: '2' }],
  })) as { shapeId: string }
  const [x, y] = c.center ?? [30, 6]
  const center = framed ? [String(x), String(y)] : [String(x + 20), String(y + 10)]
  const { operationId } = (await s.run('design.pocket.add', {
    partId: s.partId,
    shape: { kind: 'named', shapeId, center },
    depth: c.depth ?? '3',
  })) as { operationId: string }
  await s.run('project.apply', {})
  const planId = await s.create({ machineLibraryItemId: s.machineId })
  const plan = s.d.doc.plans[planId]! as PlanDTO
  const target = plan.setups
    .flatMap((x) => x.operations)
    .find((o) => o.designOperationIds.includes(operationId))!.id
  const tools = s.library.list('tool').items
  const found = expectOk(roughingTools(plan, [target], { tools, units: 'mm', region2d }))
    .map((i) => (i.values as Tool).diameter.canonical)
    .sort((a, b) => a - b)
  return { s, planId, target, found }
}
const diameters = async (c: Case) => (await roughed(c)).found

const outline = (extra: object) => (s: Setup) =>
  s.run('design.profile.add', {
    partId: s.partId,
    shape: {
      kind: 'rectangle',
      center: ['30', '20'],
      length: '60',
      width: '40',
      cornerRadius: '3',
    },
    side: 'outside',
    slotWidth: '8',
    ...extra,
  })
const TABS = { tabs: { count: '4', width: '6', thickness: '3' } }
/** Another part below the frame, `gap` mm away. */
const lid = (gap: number) => (s: Setup) =>
  s.run('design.part.add', {
    name: 'Lid',
    onStockOf: s.partId,
    frame: { size: ['60', String(10 - gap)], at: ['20', '0'] },
  })

describe('DF941: the roughing tool on a framed part', () => {
  it('a pocket opening into the waste takes a larger tool; an unframed or inner one does not', async () => {
    expect(await diameters({ framed: false })).toEqual([4, 6])
    expect(await diameters({ center: [30, 20] })).toEqual([4, 6])
    expect(await diameters({})).toEqual([4, 6, 10, 16])
  })

  it('only where the toolpath opens it: not down to the tabs, not beside another part', async () => {
    expect(await diameters({ before: outline(TABS) })).toEqual([4, 6, 10, 16])
    expect(await diameters({ before: outline(TABS), depth: '18' })).toEqual([4, 6])
    expect(await diameters({ before: lid(2) })).toEqual([4, 6])
  })

  it('a slot open at its end takes no tool too wide for its walls', async () => {
    expect(await diameters({ size: ['9', '20'], center: [30, 10] })).toEqual([4])
  })

  it('the chosen tool roughs the pocket: into the waste, not into the part', async () => {
    const { s, planId, target } = await roughed({})
    await s.run('plan.operation.update', {
      planId,
      planOperationId: target,
      passes: [{ type: 'rough' }],
    })
    const { jobId } = expectOk(await s.d.dispatch('plan.toolpath.generate', { planId }, uiSource()))
      .value as { jobId: string }
    const gen = expectOk(await s.d.job(jobId).unwrap().result) as { operations: object[] }
    expect(gen.operations).toHaveLength(2)
    for (const o of gen.operations) expect(o).toMatchObject({ status: 'generated' })
    const loaded = loadPlan(s.d.doc, planId, 'test').unwrap()
    const rough = loaded.operations.find((o) => o.id === `${target}_rough`)!
    const { toolpath } = s.query('plan.toolpath.get', { planId, planOperationId: rough.id }) as {
      toolpath: Toolpath
    }
    const tool = toolpathTool(loaded.tools.get(toolpath.tool)!, toolpath.tool)
    expect(tool.diameter).toBe(16)
    const map = new Heightmap(100, 60, 0.2)
    map.sweep(tool, toolpath, 0.1)
    // the pocket in stock coordinates: x 35…65, y 10…22
    let cleared = 0
    let gouged = 0
    for (let j = 0; j < map.ny; j++)
      for (let i = 0; i < map.nx; i++) {
        const [x, y] = map.center(i, j)
        if (y < 10 || map.z[j * map.nx + i]! > -1e-6) continue
        if (x > 35 && x < 65 && y < 22) cleared += 0.04
        else gouged += 0.04
      }
    expect(gouged).toBe(0)
    expect(cleared).toBeGreaterThan((30 * 12) / 2)
  })

  it("in a plan of two parts each pocket has its own part's frame", async () => {
    const s = await planSetup({ part: false, services: { region2d } })
    await s.run('library.tool.add', {
      values: libraryInput({ ...flat6(), name: 'Flat 16', diameter: len('16') }),
    })
    await s.run('design.part.update', {
      partId: s.partId,
      frame: { size: ['35', '40'], at: ['0', '10'] },
    })
    const { partId: second } = (await s.run('design.part.add', {
      name: 'Lid',
      onStockOf: s.partId,
      frame: { size: ['35', '40'], at: ['65', '10'] },
    })) as { partId: string }
    // both on their frame's lower side; the second's frame lies 65 mm along the stock
    for (const partId of [s.partId, second]) {
      const { shapeId } = (await s.run('design.shape.add', {
        partId,
        items: [
          { kind: 'rectangle', center: ['0', '0'], length: '30', width: '12', cornerRadius: '2' },
        ],
      })) as { shapeId: string }
      await s.run('design.pocket.add', {
        partId,
        shape: { kind: 'named', shapeId, center: ['17.5', '6'] },
        depth: '3',
      })
    }
    await s.run('project.apply', {})
    const planId = await s.create({ machineLibraryItemId: s.machineId })
    const plan = s.d.doc.plans[planId]! as PlanDTO
    expect(plan.design.parts).toHaveLength(2)
    const tools = s.library.list('tool').items
    const targets = plan.setups.flatMap((x) => x.operations).map((o) => o.id)
    expect(targets).toHaveLength(2)
    for (const t of targets) {
      const found = expectOk(roughingTools(plan, [t], { tools, units: 'mm', region2d }))
      expect(found.map((i) => (i.values as Tool).diameter.canonical)).toContain(16)
    }
  })
})
