// The touch-off spot beside clamps and screws (hardening DF1592): never within the workholding
// check's reach of an item, the same spot as before where nothing is in the way, a finding for the
// user's own spot, and no spot named where none is free.
// Spec: docs/modes/z-reference.md#clear-of-the-workholding-df1592
import { describe, expect, it } from 'vitest'
import { expectErrCode, expectOk } from '../../shared/testing/result'
import { createInProcessWorkers } from '../commands/jobs'
import { nodeRegion2d } from '../geometry/2d/testing/node-wasm'
import { line } from '../geometry/2d/model'
import type { Vec2 } from '../geometry/model'
import { exportPlan } from '../post/plan-export'
import { createToolpathCache } from '../toolpath/cache'
import type { PlanWarning } from './checks'
import { loadPlan } from './plan'
import { planSetup, type PlanSetup } from './plan.fixture'
import { setupTouchOffs } from './touch-off'
import {
  clearOfHolding,
  keptOutBy,
  spotHit,
  spotKeepOut,
  type SpotHolding,
} from './workholding/spot-clearance'
import { planZReferences, spotSearches } from './z-reference'

const region2d = nodeRegion2d()

/** 100 × 60 × 20: a pocket (4 mm flat), then a hole (6 mm drill): both on the stock top. */
async function pocketAndHole({ facing = false, width = '10' } = {}): Promise<{
  s: PlanSetup
  planId: string
}> {
  const s = await planSetup({ part: false, services: { region2d } })
  const { partId } = s
  if (facing) await s.run('design.facing.add', { partId, depth: '0.5' })
  await s.run('design.pocket.add', {
    partId,
    on: facing ? 'facing1.floor' : 'stock.top',
    shape: {
      kind: 'rectangle',
      center: ['50', '30'],
      length: '20',
      width,
      cornerRadius: '3',
    },
    depth: '3',
    floorRadius: '0',
  })
  await s.run('design.drilling.add', { partId, center: ['50', '30'], diameter: '6' })
  await s.run('project.apply', {})
  const planId = await s.create({ machineLibraryItemId: s.machineId })
  const ops = s.plan(planId).setups[0]!.operations
  const of = (id: string) => ops.find((o) => o.designOperationIds[0] === id)!.id
  await s.run('plan.operation.move', {
    planId,
    planOperationId: of('drill1'),
    toIndex: ops.length - 1,
  })
  if (facing)
    await s.run('plan.tool.assign', {
      planId,
      planOperationId: of('facing1'),
      toolLibraryItemId: s.tools.flat6,
    })
  await s.run('plan.tool.assign', {
    planId,
    planOperationId: of('pocket1'),
    toolLibraryItemId: s.tools.flat4,
  })
  await s.run('plan.tool.assign', {
    planId,
    planOperationId: of('drill1'),
    toolLibraryItemId: s.tools.drill6,
  })
  await s.run('plan.operation.update', {
    planId,
    planOperationId: of('drill1'),
    passes: [
      { feeds: { overrides: { spindleSpeed: '3000', feedRate: '150', plungeRate: '150' } } },
    ],
  })
  return { s, planId }
}

const load = (s: PlanSetup, planId: string) => expectOk(loadPlan(s.d.doc, planId, 'test'))
const refs = (s: PlanSetup, planId: string) => planZReferences(load(s, planId), region2d)
const lastRef = (s: PlanSetup, planId: string) => refs(s, planId).at(-1)!
const hold = (s: PlanSetup, planId: string, items: object[]) =>
  s.run('plan.workholding.set', { planId, setupId: s.plan(planId).setups[0]!.id, items })
const screw = (at: Vec2, headDiameter = '8') => ({
  kind: 'screw',
  center: [`${at[0]}`, `${at[1]}`],
  headDiameter,
  top: '3',
})
const zFindings = (s: PlanSetup, planId: string) =>
  (s.query('plan.warning.list', { planId }) as { warnings: PlanWarning[] }).warnings.filter(
    (w) => w.code === 'plan.zRef',
  )
const exported = (s: PlanSetup, planId: string) =>
  exportPlan(s.d.doc, planId, {
    workers: createInProcessWorkers(),
    toolpaths: createToolpathCache(),
    region2d,
  })
const away = (a: Vec2 | undefined, b: Vec2) => Math.hypot(a![0] - b[0], a![1] - b[1])

/** The 6 mm drill beside an 8 mm head: both radii and the margin (2 mm). */
const APART = 4 + 3 + 2 - 0.01

/** Covers the whole top but the pocket and 3 mm round it: room to cut, none to touch off. */
const COVER = [
  { kind: 'block', center: ['50', '11'], length: '100', width: '22', top: '5' },
  { kind: 'block', center: ['50', '49'], length: '100', width: '22', top: '5' },
  { kind: 'block', center: ['18.5', '30'], length: '37', width: '60', top: '5' },
  { kind: 'block', center: ['81.5', '30'], length: '37', width: '60', top: '5' },
]

describe('the touch-off spot beside the workholding', () => {
  it('leaves a screw standing where it was, in the plan, for Run and in the program', async () => {
    const { s, planId } = await pocketAndHole()
    const before = lastRef(s, planId).zRef!.at
    await hold(s, planId, [screw(before)])
    const { zRef } = lastRef(s, planId)
    expect(zRef).toMatchObject({ surface: 'stock.top', chosen: false })
    expect(away(zRef!.at, before)).toBeGreaterThanOrEqual(APART)
    const plan = load(s, planId)
    const place = [...setupTouchOffs(plan, plan.setups[0]!, region2d).values()].at(-1)!
    expect(away(place.at, before)).toBeGreaterThanOrEqual(APART)
    const { text } = expectOk(await exported(s, planId))
    expect(text).toContain(`M5\nX${zRef!.at[0]} Y${zRef!.at[1]}\n`)
  })

  it('is the same record while no item is near, and back again after an undo', async () => {
    const { s, planId } = await pocketAndHole()
    const before = refs(s, planId)
    const { at } = before.at(-1)!.zRef!
    await hold(s, planId, [screw([at[0] + 12, at[1]])])
    const searches = spotSearches()
    expect(refs(s, planId) === before).toBe(true)
    expect(spotSearches()).toBe(searches)
    await hold(s, planId, [screw(at)])
    expect(refs(s, planId)).not.toEqual(before)
    await hold(s, planId, [screw([at[0] + 12, at[1]])])
    expect(refs(s, planId) === before).toBe(true)
  })

  it('counts the work zero: the items stand in the setup frame, the spot in the program', async () => {
    const { s, planId } = await pocketAndHole()
    const setupId = s.plan(planId).setups[0]!.id
    await s.run('plan.setup.update', { planId, setupId, zero: { at: ['50', '30'] } })
    const { at } = lastRef(s, planId).zRef!
    const inSetup: Vec2 = [at[0] + 50, at[1] + 30]
    await hold(s, planId, [screw(inSetup)])
    const now = lastRef(s, planId).zRef!.at
    expect(away([now[0] + 50, now[1] + 30], inSetup)).toBeGreaterThanOrEqual(APART)
  })

  it("keeps the user's own spot and says what is in the way", async () => {
    const { s, planId } = await pocketAndHole()
    const run = lastRef(s, planId)
    await s.run('plan.operation.update', {
      planId,
      planOperationId: run.planOperationId,
      zRef: { at: ['80', '30'] },
    })
    expect(zFindings(s, planId)).toEqual([])
    await hold(s, planId, [screw([82, 30])])
    expect(lastRef(s, planId).zRef!.at).toEqual([80, 30])
    const [f] = zFindings(s, planId)
    expect(f).toMatchObject({ rule: 'spotBlocked', severity: 'error' })
    expect(f!.message).toContain('Screw 1')
    expect(f!.params).toHaveProperty('fixAt')
    expectErrCode(await exported(s, planId), 'plan.check')
  })

  it('names no spot where the items cover the surface, and says so in the program', async () => {
    // the pocket's floor has no room for a touch-off either
    const { s, planId } = await pocketAndHole({ width: '7' })
    await hold(s, planId, COVER)
    const run = lastRef(s, planId)
    expect(run.zRef).toMatchObject({ surface: 'stock.top', blocked: true })
    expect(zFindings(s, planId).map((f) => [f.rule, f.severity])).toContainEqual([
      'noFreeSpot',
      'warning',
    ])
    const plan = load(s, planId)
    const place = [...setupTouchOffs(plan, plan.setups[0]!, region2d).values()].at(-1)!
    expect(place).toMatchObject({ blocked: true })
    expect(place.at).toBeUndefined()
    const { text } = expectOk(await exported(s, planId))
    expect(text).toContain(
      'M5\nG53 G0 Z-1\n(Touch off Z: the workholding leaves no free place on the stock top)\n',
    )
  })

  it('takes another surface with a free place before none, with the check of an unusual one', async () => {
    const { s, planId } = await pocketAndHole()
    await hold(s, planId, COVER)
    expect(lastRef(s, planId).zRef).toMatchObject({ surface: 'pocket1.floor', at: [50, 30] })
    expect(zFindings(s, planId).map((f) => f.rule)).toEqual(['chosen'])
    // a chosen surface stays chosen
    await s.run('plan.operation.update', {
      planId,
      planOperationId: lastRef(s, planId).planOperationId,
      zRef: { surface: 'stock.top' },
    })
    expect(lastRef(s, planId).zRef).toMatchObject({ surface: 'stock.top', blocked: true })
    expect(zFindings(s, planId).map((f) => f.rule)).toEqual(['noFreeSpot'])
  })

  it('looks for another place on a faced floor too', async () => {
    const { s, planId } = await pocketAndHole({ facing: true })
    const before = lastRef(s, planId)
    expect(before.zRef!.surface).toBe('facing1.floor')
    await hold(s, planId, [screw(before.zRef!.at)])
    const after = lastRef(s, planId)
    expect(after.zRef!.surface).toBe('facing1.floor')
    expect(away(after.zRef!.at, before.zRef!.at)).toBeGreaterThanOrEqual(APART)
  })
})

describe('what must stay clear', () => {
  const holding = (more: Partial<SpotHolding['tool']> = {}): SpotHolding => ({
    prisms: [
      {
        itemId: 'wh1',
        footprint: { kind: 'circle', center: [50, 50], radius: 4 },
        zMin: -Infinity,
        zMax: 12,
      },
    ],
    names: { wh1: 'Screw 1' },
    margin: 2,
    zero: [0, 0],
    tool: { diameter: 6, ...more },
  })
  const nut = { nutDiameter: 20, nutLength: 15, bodyDiameter: 60 }
  const IDENTITY = { toWcs: (p: Vec2) => p, fromWcs: (p: Vec2) => p }

  it('is the same asked for every spot at once (DF1598)', () => {
    const block = {
      itemId: 'wh2',
      footprint: {
        kind: 'polygon' as const,
        points: [
          [10, 10],
          [30, 15],
          [25, 35],
          [5, 30],
        ] as Vec2[],
      },
      zMin: -Infinity,
      zMax: 25,
    }
    for (const tool of [{}, { shankDiameter: 8 }, { stickout: 10, holder: nut }])
      for (const margin of [0, 2])
        for (const level of [0, -3]) {
          const h: SpotHolding = { ...holding(tool), margin, zero: [3, -4] }
          const both = { ...h, prisms: [...h.prisms, block], names: { ...h.names, wh2: 'Block' } }
          const keepOut = spotKeepOut(both, level)
          for (let x = -40; x <= 100; x += 1.7)
            for (let y = -40; y <= 100; y += 1.7)
              expect(keptOutBy(keepOut, [x, y]) !== undefined, `${x} ${y}`).toBe(
                spotHit(both, [x, y], level) !== undefined,
              )
        }
  })

  it('is the shank, and the nut and body where they hang lower than the item is high', () => {
    // tool 3 + head 4 + margin 2
    expect(spotHit(holding(), [59.1, 50], 0)).toBeUndefined()
    expect(spotHit(holding(), [58.9, 50], 0)).toBe('Screw 1')
    expect(spotHit(holding({ shankDiameter: 8 }), [59.1, 50], 0)).toBe('Screw 1')
    // the nut 10 mm over the tip, below the head's top + margin: 10 + 4 + 2; higher: the tool only
    expect(spotHit(holding({ stickout: 10, holder: nut }), [59.1, 50], 0)).toBe('Screw 1')
    expect(spotHit(holding({ stickout: 10, holder: nut }), [66.1, 50], 0)).toBeUndefined()
    expect(spotHit(holding({ stickout: 20, holder: nut }), [59.1, 50], 0)).toBeUndefined()
    // on a floor 10 mm down the longer tool's nut is low enough as well
    expect(spotHit(holding({ stickout: 20, holder: nut }), [59.1, 50], -10)).toBe('Screw 1')
  })

  it('leaves the same places to the search as the check does', () => {
    const area = {
      pieces: [
        {
          outer: {
            elements: [
              line([0, 0], [100, 0]),
              line([100, 0], [100, 100]),
              line([100, 100], [0, 100]),
              line([0, 100], [0, 0]),
            ],
          },
          holes: [],
        },
      ],
    }
    const block: SpotHolding['prisms'][number] = {
      itemId: 'wh2',
      footprint: {
        kind: 'polygon',
        points: [
          [10, 10],
          [40, 20],
          [35, 35],
          [5, 25],
        ],
      },
      zMin: 0,
      zMax: 5,
    }
    for (const tool of [{}, { stickout: 10, holder: nut }]) {
      const h = holding(tool)
      const both = { ...h, prisms: [...h.prisms, block] }
      const left = clearOfHolding(region2d, area, both, 0, 0, IDENTITY)!
      for (let x = 1; x < 100; x += 3)
        for (let y = 1; y < 100; y += 3)
          expect(region2d.contains(left, [x, y]), `${x} ${y}`).toBe(
            spotHit(both, [x, y], 0) === undefined,
          )
    }
  })
})
