// @module-tag heavy
// DF970 (docs/plans/proposal-stock-and-part.md#what-holds-the-part-df970): a framed part's pocket
// opened into the waste never cuts what holds the part there. The oracle: the outline's toolpath
// alone, swept through a height field of the stock, leaves its tabs or onion skin standing; the
// pocket's toolpath may not lower them anywhere outside the part frame.
import { describe, expect, it } from 'vitest'
import { Ok } from '../../shared/result'
import { expectOk } from '../../shared/testing/result'
import { createInProcessWorkers } from '../commands/jobs'
import { uiSource } from '../commands/testing'
import { nodeRegion2d } from '../geometry/2d/testing/node-wasm'
import { createToolpathCache } from '../toolpath/cache'
import { toolpathTool } from '../toolpath/inputs'
import type { Toolpath } from '../toolpath/model'
import { Heightmap } from '../toolpath/testing/oracles'
import type { PlanWarning } from './checks'
import { loadPlan } from './plan'
import { planSetup } from './plan.fixture'
import { cut, skinSheet } from './skin.fixture'

const region2d = nodeRegion2d()
const ui = uiSource()
const CELL = 0.2
/** The part frame on the 100 × 60 × 20 test block. */
const FRAME = { x0: 20, y0: 10, x1: 80, y1: 50 }

type Setup = Awaited<ReturnType<typeof planSetup>>

interface Case {
  /** The outline's hold: `tabs` or `skin`. */
  readonly hold: object
  /** The pocket's depth; it spans the frame's lower side from x 30 to 70 and 12 mm up. */
  readonly depth: string
  /** Across the part instead, its corners (R 1) 1 mm past the frame's two sides. */
  readonly across?: boolean
  /** A region facing of the pocket's shape instead. */
  readonly facing?: boolean
  /** After the outline, before the pocket. */
  readonly before?: (s: Setup) => Promise<unknown>
  /** On the plan: the pocket's plan operation. */
  readonly onPlan?: (s: Setup, planId: string, pocket: string) => Promise<unknown>
}

/** The pocket's shape, or the region facing's. */
function area(c: Case): object {
  const shape = {
    kind: 'rectangle',
    center: ['30', c.across === true ? '20' : '6'],
    length: '40',
    width: c.across === true ? '42' : '12',
    cornerRadius: c.across === true ? '1' : '4',
  }
  return c.facing === true ? { region: { shape } } : { shape }
}

const planned = async (c: Case) => {
  const svc = {
    region2d,
    toolpaths: createToolpathCache(),
    workers: createInProcessWorkers({ region2d: () => Ok(region2d) }),
  }
  const s = await planSetup({ part: false, services: svc })
  await s.run('design.part.update', {
    partId: s.partId,
    frame: { size: ['60', '40'], at: ['20', '10'] },
  })
  const { operationId: outline } = (await s.run('design.profile.add', {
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
    ...c.hold,
  })) as { operationId: string }
  await c.before?.(s)
  const { operationId: pocket } = (await s.run(
    c.facing === true ? 'design.facing.add' : 'design.pocket.add',
    {
      partId: s.partId,
      ...area(c),
      depth: c.depth,
      tool: { kind: 'specific', toolLibraryItemId: s.tools.flat6 },
    },
  )) as { operationId: string }
  await s.run('project.apply', {})
  const planId = await s.create({ machineLibraryItemId: s.machineId })
  const opOf = (id: string) =>
    loadPlan(s.d.doc, planId, 'test')
      .unwrap()
      .operations.find((o) => o.designOperationIds.includes(id))!.id
  await c.onPlan?.(s, planId, opOf(pocket))
  const { warnings } = s.query('plan.warning.list', { planId }) as { warnings: PlanWarning[] }
  return { s, planId, outline: opOf(outline), pocket: opOf(pocket), warnings }
}

/** How far (mm) the pocket lowers the outline's hold outside the frame, and how far out it cuts. */
async function held(c: Case) {
  const p = await planned(c)
  const { s, planId } = p
  const { jobId } = expectOk(await s.d.dispatch('plan.toolpath.generate', { planId }, ui))
    .value as { jobId: string }
  expectOk(await s.d.job(jobId).unwrap().result)
  const loaded = loadPlan(s.d.doc, planId, 'test').unwrap()
  const sweep = (planOperationId: string) => {
    const { toolpath } = s.query('plan.toolpath.get', { planId, planOperationId }) as {
      toolpath: Toolpath
    }
    const map = new Heightmap(100, 60, CELL)
    map.sweep(toolpathTool(loaded.tools.get(toolpath.tool)!, toolpath.tool), toolpath, 0.1)
    return map
  }
  const hold = sweep(p.outline)
  const cut = sweep(p.pocket)
  let lowered = 0
  let out = 0
  for (let j = 0; j < cut.ny; j++)
    for (let i = 0; i < cut.nx; i++) {
      const [x, y] = cut.center(i, j)
      if (x > FRAME.x0 && x < FRAME.x1 && y > FRAME.y0 && y < FRAME.y1) continue
      const z = cut.z[j * cut.nx + i]!
      if (z < -1e-6) out = Math.max(out, FRAME.y0 - y)
      // the slot stands lower than the stock face; above its own bottom what is left holds
      const top = hold.z[j * cut.nx + i]!
      if (top < -1e-6 && top > -20 + 1e-6) lowered = Math.max(lowered, top - z)
    }
  return { lowered, out }
}

const floorPass = (s: Setup, planId: string, planOperationId: string) =>
  s.run('plan.operation.update', { planId, planOperationId, passes: [{ type: 'floor' }] })
const TABS = { tabs: { count: '8', width: '6', thickness: '3' } }

/** The cut of the waste past the frame a side opened into it makes (mm), about the reach. */
const OPEN = 3
const bottom = (depth: string) => (s: Setup) =>
  s.run('design.facing.add', { partId: s.partId, on: 'stock.bottom', depth })

describe('DF970: what holds the part is not cut', () => {
  it('(a) an onion skin cut by a skin pass, or by hand; above it the side opens', async () => {
    for (const pass of [true, false]) {
      const hold = { skin: { thickness: '1', pass } }
      const deep = await held({ hold, depth: '19.3' })
      expect(deep.lowered).toBeLessThan(1e-6)
      expect(deep.out).toBe(0)
      const above = await held({ hold, depth: '18.5' })
      expect(above.lowered).toBeLessThan(1e-6)
      expect(above.out).toBeGreaterThan(OPEN)
    }
  })

  it('(b) tabs under a floor pass whose allowance ends above them', async () => {
    const c = { hold: TABS, onPlan: floorPass }
    const deep = await held({ ...c, depth: '17.1' })
    expect(deep.lowered).toBeLessThan(1e-6)
    expect(deep.out).toBe(0)
    const above = await held({ ...c, depth: '16.9' })
    expect(above.lowered).toBeLessThan(1e-6)
    expect(above.out).toBeGreaterThan(OPEN)
  })

  it('(b) the same under the floor pass of a region facing', async () => {
    const r = await held({ hold: TABS, facing: true, depth: '17.1', onPlan: floorPass })
    expect(r.lowered).toBeLessThan(1e-6)
  })

  it('tabs and a skin lifted by a cut from the bottom, in either setup order', async () => {
    const swap = async (s: Setup, planId: string) => {
      const [first] = s.plan(planId).setups
      await s.run('plan.setup.move', { planId, setupId: first!.id, toIndex: 1 })
    }
    for (const hold of [TABS, { skin: { thickness: '3', pass: true } }])
      for (const onPlan of [undefined, swap]) {
        // a 2 mm facing: the hold ends at −15 where the bottom was cut first
        const c = { hold, before: bottom('2'), ...(onPlan === undefined ? {} : { onPlan }) }
        const deep = await held({ ...c, depth: '15.5' })
        expect(deep.lowered).toBeLessThan(1e-6)
        expect(deep.out).toBe(0)
        expect((await held({ ...c, depth: '14.5' })).out).toBeGreaterThan(OPEN)
      }
  })

  it('a deep cut from the bottom away from the tabs does not close the sides', async () => {
    const before = (s: Setup) =>
      s.run('design.pocket.add', {
        partId: s.partId,
        on: 'stock.bottom',
        shape: {
          kind: 'rectangle',
          center: ['30', '28'],
          length: '20',
          width: '12',
          cornerRadius: '4',
        },
        depth: '12',
      })
    const r = await held({ hold: TABS, before, depth: '10' })
    expect(r.out).toBeGreaterThan(OPEN)
    expect(r.lowered).toBeLessThan(1e-6)
  })

  it('a bottom a run cut deeper before counts after its facing became shallower', async () => {
    const recut = async (s: Setup, planId: string) => {
      const facing = s.d.doc.parts[s.partId]!.operations.find((o) => o.kind === 'facing')!.id
      await s.run('design.part.update', {
        partId: s.partId,
        alreadyCut: [facing],
        cutByRun: planId,
      })
      await s.run('project.apply', {})
      await s.run('design.facing.update', { partId: s.partId, operationId: facing, depth: '1' })
      await s.run('project.apply', {})
    }
    // 4 mm cut then: the tabs end at −13; by the design alone (1 mm) at −16
    const c = { hold: TABS, before: bottom('4'), onPlan: recut }
    const deep = await held({ ...c, depth: '14' })
    expect(deep.lowered).toBeLessThan(1e-6)
    expect(deep.out).toBe(0)
    expect((await held({ ...c, depth: '12' })).out).toBeGreaterThan(OPEN)
  })

  it('a side closed this way is reported: the tool leaves its corners in the part', async () => {
    const corner = async (c: Case) => {
      const { warnings, pocket } = await planned({ ...c, across: true })
      return warnings
        .filter((w) => w.planOperationId === pocket && w.code === 'plan.check')
        .map((w) => [w.severity, w.rule])
    }
    const skin = { hold: { skin: { thickness: '1', pass: true } } }
    const tabs = { hold: TABS, onPlan: floorPass }
    expect(await corner({ ...skin, depth: '19.3' })).toEqual([['error', 'cornerRadius']])
    expect(await corner({ ...skin, depth: '18.5' })).toEqual([])
    expect(await corner({ ...tabs, depth: '17.1' })).toEqual([['error', 'cornerRadius']])
    expect(await corner({ ...tabs, depth: '16.9' })).toEqual([])
  })

  it('a facing over the whole frame faces its corners, and the hold of the other face stays', async () => {
    const holds = [
      ['tabs', 1.2, { skin: null, tabs: { count: '4', width: '6 mm', thickness: '1.2 mm' } }],
      ['skin', 0.3, { skin: { thickness: '0.3 mm', pass: false } }],
    ] as const
    for (const [name, thickness, extra] of holds)
      for (const topFirst of [false, true]) {
        const s = await skinSheet()
        const partId = s.partId
        // the part 80 x 60 at (100, 60)
        const frame = { size: ['80 mm', '60 mm'], at: ['60 mm', '30 mm'] }
        await s.run('design.part.update', { partId, frame })
        await s.run('design.facing.add', { partId, on: 'stock.bottom', depth: '0.5 mm' })
        await s.outline([40, 30], 80, 60, extra)
        await s.planIt()
        const top = s.plan(s.planId).setups.find((x) => x.name === 'Top')!.id
        if (topFirst) await s.run('plan.setup.move', { planId: s.planId, setupId: top, toIndex: 0 })
        const c = await cut(s)
        for (const x of [60.25, 139.75])
          for (const y of [30.25, 89.75]) expect(c.bottom(x, y), name).toBeCloseTo(-5.5, 6)
        // what the slot leaves against the part's own bottom: the tabs' or the skin's thickness
        const left: number[] = []
        for (let x = 55.25; x < 145; x += 0.5)
          for (let y = 25.25; y < 95; y += 0.5) {
            if (x > 60 && x < 140 && y > 30 && y < 90) continue
            if (c.top(x, y) < -1 && c.left(x, y) > 0.01) left.push(c.left(x, y))
          }
        expect(left.length, name).toBeGreaterThan(100)
        expect(Math.min(...left), name).toBeGreaterThanOrEqual(thickness - 1e-6)
        expect(c.pieces, name).toBe(1)
      }
  })
})
