// A through Cut along closed shapes held by tabs (DF1198 LC-3, engraved-patterns.md § Line for
// cutting): the record and its rule, the design's tabs, and the toolpath, which is the Profile "On
// line" with a slot as wide as the tool, move by move; against a simulated stock the tabs stand
// and nothing beside the slot is cut.
// Doc: docs/modes/engraved-patterns.md#implementation-lc-3
import { beforeAll, describe, expect, it } from 'vitest'
import { Ok } from '../../shared/result'
import { expectOk } from '../../shared/testing/result'
import { createInProcessWorkers } from '../commands/jobs'
import { uiSource } from '../commands/testing'
import { partGeometryInput } from '../design/load'
import { evaluatePart } from '../geometry/evaluate'
import { nodeRegion2d } from '../geometry/2d/testing/node-wasm'
import { loadManifold } from '../geometry/manifold'
import type { SolidKernel } from '../geometry/solid-port'
import { nodeManifoldSource } from '../geometry/testing/node-wasm'
import { createToolpathCache } from '../toolpath/cache'
import type { Toolpath } from '../toolpath/model'
import { endMill } from '../toolpath/testing/fixtures'
import { Heightmap } from '../toolpath/testing/oracles'
import type { PlanWarning } from './checks'
import { generated, planned, PLATE, userTools } from './line-through.fixture'
import { planSetup } from './plan.fixture'

const region2d = nodeRegion2d()
let kernel: SolidKernel
beforeAll(async () => {
  kernel = (await loadManifold(nodeManifoldSource())).unwrap()
})

const D = 6.22
const TABS = { count: '4', width: '6', thickness: '3' }

async function setup() {
  const svc = {
    region2d,
    toolpaths: createToolpathCache(),
    workers: createInProcessWorkers({ region2d: () => Ok(region2d) }),
  }
  const s = await planSetup({ part: false, services: svc, stock: PLATE })
  const { flat } = await userTools(s)
  const square = async (size: string) =>
    (
      (await s.run('design.shape.add', {
        partId: s.partId,
        items: [{ kind: 'rectangle', center: ['0', '0'], length: size, width: size }],
      })) as { shapeId: string }
    ).shapeId
  const tool = (operationId: string) =>
    s.run('design.operation.tool.set', {
      partId: s.partId,
      operationId,
      tool: { kind: 'specific', toolLibraryItemId: flat },
    })
  const line = async (shapeIds: readonly string[], more: object = {}) => {
    const { operationId } = (await s.run('design.line.add', {
      partId: s.partId,
      paths: shapeIds.map((shapeId) => ({ shapeId, center: ['50', '50'] })),
      depth: 'through',
      ...more,
    })) as { operationId: string }
    await tool(operationId)
    return operationId
  }
  const record = () => s.d.doc.parts[s.partId]!.operations[0]!
  const update = (args: object) =>
    s.d.dispatch(
      'design.line.update',
      { partId: s.partId, operationId: 'line1', ...args },
      uiSource(),
    )
  return { s, svc, square, line, tool, record, update }
}

const feedMoves = (tp: Toolpath) =>
  tp.passes.flatMap((p) => p.moves.filter((m) => m.kind !== 'rapid'))

/** The stock as the toolpath leaves it. */
function stock(tp: Toolpath) {
  const hm = new Heightmap(100, 100, 0.25)
  hm.sweep(endMill(D, 22), tp, 0.25)
  return hm
}

describe('a through Cut held by tabs (DF1198)', () => {
  it('keeps, edits and drops its tabs; refuses them where they hold nothing', async () => {
    const { square, line, record, update } = await setup()
    await line([await square('50')], { tabs: {} })
    // the profile's defaults
    expect(record()).toMatchObject({
      tabs: { count: { source: '4' }, width: { source: '6 mm' }, thickness: { source: '2 mm' } },
    })
    expectOk(await update({ tabs: { count: '3' } }))
    expect(record()).toMatchObject({ tabs: { count: { source: '3' }, width: { source: '6 mm' } } })
    // blind: the tabs go with the depth; given together they are refused
    const blind = await update({ depth: '3', tabs: { count: '2' } })
    expect(JSON.stringify(blind.unwrapErr().toWireData())).toContain('lineTabs')
    expectOk(await update({ depth: '3' }))
    expect('tabs' in record()).toBe(false)
    // too wide for the loop
    const wide = await update({ depth: 'through', tabs: { count: '4', width: '60' } })
    expect(JSON.stringify(wide.unwrapErr().toWireData())).toContain('tabsFit')
    // along a straight line
    const open = await update({
      depth: 'through',
      paths: [{ segment: { start: ['0', '22'], end: ['100', '22'] } }],
      tabs: {},
    })
    expect(JSON.stringify(open.unwrapErr().toWireData())).toContain('lineTabs')
  })

  it('is held in the design and in Plan, and cut as the Profile On line of that slot', async () => {
    const a = await setup()
    await a.line([await a.square('50')], { tabs: TABS })
    await a.s.run('project.apply', {})
    const input = expectOk(partGeometryInput(a.s.d.doc, a.s.partId, region2d))
    const solid = kernel.withSolids((x) => evaluatePart(input, x, undefined, region2d)).unwrap()
    expect(solid.pieces).toBe(1)
    expect(solid.warnings.filter((w) => w.code === 'dfm.loosePiece')).toEqual([])
    const planId = await planned(a.s)
    const warnings = (a.s.query('plan.warning.list', { planId }) as { warnings: PlanWarning[] })
      .warnings
    expect(warnings.filter((w) => w.severity === 'error')).toEqual([])
    expect(warnings.map((w) => w.code)).not.toContain('plan.workholding.partLoose')
    const own = await generated(a.s, planId, 'line1')

    const b = await setup()
    await b.s.run('design.profile.add', {
      partId: b.s.partId,
      shape: { kind: 'named', shapeId: await b.square('50'), center: ['50', '50'] },
      side: 'on',
      slotWidth: String(D),
      tabs: TABS,
    })
    await b.tool('profile1')
    await b.s.run('project.apply', {})
    const other = await b.s.create({ machineLibraryItemId: b.s.machineId })
    const op = b.s.plan(other).setups[0]!.operations[0]!
    await b.s.run('plan.operation.update', {
      planId: other,
      planOperationId: op.id,
      passes: [
        {
          // a Line's own default ramp
          params: { breakthrough: '0.4', rampAngle: '10' },
          feeds: {
            overrides: {
              spindleSpeed: '18000',
              feedRate: '600',
              plungeRate: '150',
              stepdown: '0.5',
            },
          },
        },
      ],
    })
    const profile = await generated(b.s, other, 'profile1')
    expect(feedMoves(own)).toEqual(feedMoves(profile))

    // simulated: on the line every cell is a tab's top or cut through, four 6 mm tabs of it; beside
    // the slot nothing is touched
    const hm = stock(own)
    const cells = { gouge: 0, tab: 0, through: 0, between: 0 }
    for (let j = 0; j < hm.ny; j++)
      for (let i = 0; i < hm.nx; i++) {
        const [x, y] = hm.center(i, j)
        const z = hm.z[j * hm.nx + i]!
        const away = Math.abs(Math.max(Math.abs(x - 50), Math.abs(y - 50)) - 25)
        if (away > D / 2 + 0.2 && z < -1e-9) cells.gouge++
        // the straight sides, off the loop's round corners
        if (away > 0.5 || Math.min(Math.abs(x - 50), Math.abs(y - 50)) > 21) continue
        if (Math.abs(z + 7) < 1e-6) cells.tab++
        else if (z <= -10) cells.through++
        else cells.between++
      }
    expect(cells).toMatchObject({ gouge: 0, between: 0 })
    // a 1 mm strip along the line
    expect(cells.tab * 0.25 * 0.25).toBeGreaterThan(4 * 5.8)
    expect(cells.tab * 0.25 * 0.25).toBeLessThan(4 * 6.6)
    expect(cells.through).toBeGreaterThan(1000)
  })

  it('stays on the line with another tool of the plan: the slot is as wide as that tool', async () => {
    const { s, square, line } = await setup()
    await line([await square('50')], { tabs: TABS })
    await s.run('project.apply', {})
    const planId = await planned(s)
    const { id } = (await s.run('library.tool.add', {
      values: {
        name: '4 mm flat',
        type: 'flatEndMill',
        diameter: '4',
        fluteLength: '15',
        overallLength: '50',
        fluteCount: '1',
      },
    })) as { id: string }
    await s.run('plan.tool.assign', {
      planId,
      planOperationId: s.plan(planId).setups[0]!.operations[0]!.id,
      toolLibraryItemId: id,
    })
    const tp = await generated(s, planId, 'line1')
    for (const m of feedMoves(tp))
      if (m.kind !== 'drill')
        expect(Math.max(Math.abs(m.to[0] - 50), Math.abs(m.to[1] - 50))).toBeLessThan(25 + 1e-6)
    expect(tp.passes.length).toBeGreaterThan(0)
  })

  it('goes as deep as an opposite facing leaves stock, its tabs measured from there', async () => {
    const { s, square, line } = await setup()
    await s.run('design.facing.add', { partId: s.partId, on: 'stock.bottom', depth: '2' })
    await line([await square('50')], { tabs: TABS })
    await s.run('project.apply', {})
    const input = expectOk(partGeometryInput(s.d.doc, s.partId, region2d))
    const solid = kernel.withSolids((x) => evaluatePart(input, x, undefined, region2d)).unwrap()
    expect(solid.pieces).toBe(1)
    const planId = await planned(s)
    // the Line is in the second setup
    const op = s
      .plan(planId)
      .setups.flatMap((x) => x.operations)
      .find((o) => o.designOperationIds[0] === 'line1')!
    await s.run('plan.operation.update', {
      planId,
      planOperationId: op.id,
      passes: [
        {
          params: { breakthrough: '0.4' },
          feeds: {
            overrides: {
              spindleSpeed: '18000',
              feedRate: '600',
              plungeRate: '150',
              stepdown: '0.5',
            },
          },
        },
      ],
    })
    const job = expectOk(await s.d.dispatch('plan.toolpath.generate', { planId }, uiSource()))
    expectOk(await s.d.job((job.value as { jobId: string }).jobId).unwrap().result)
    const { toolpath: tp } = s.query('plan.toolpath.get', {
      planId,
      planOperationId: op.id,
    }) as { toolpath: Toolpath }
    const zs = feedMoves(tp).flatMap((m) => (m.kind === 'drill' ? [] : [m.to[2]]))
    // the 10 mm plate less the facing's 2, and the breakthrough; the tabs 3 above the bottom
    expect(Math.min(...zs)).toBeCloseTo(-8.4, 9)
    expect(zs.some((z) => Math.abs(z + 5) < 1e-9)).toBe(true)
  })

  it('cuts a loop inside another first, with its own tabs; untabbed Lines keep their geometry', async () => {
    const { s, square, line, update } = await setup()
    const outer = await square('60')
    const inner = await square('30')
    await line([outer, inner], { tabs: { ...TABS, count: '2' } })
    await s.run('project.apply', {})
    const planId = await planned(s)
    const tp = await generated(s, planId, 'line1')
    const reach = feedMoves(tp).flatMap((m) =>
      m.kind === 'drill' ? [] : [Math.max(Math.abs(m.to[0] - 50), Math.abs(m.to[1] - 50))],
    )
    const firstOuter = reach.findIndex((r) => r > 20)
    expect(firstOuter).toBeGreaterThan(0)
    expect(reach.slice(firstOuter).every((r) => r > 20)).toBe(true)
    expectOk(await update({ tabs: null }))
    const input = expectOk(partGeometryInput(s.d.doc, s.partId, region2d))
    expect(input.operations[0]).toMatchObject({ kind: 'line', through: true })
  })
})
