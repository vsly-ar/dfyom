// The default Z reference on an uneven stock (hardening DF1132): a faced floor goes before the raw
// top, choices stay, and the raw top's place says how much it may be off.
// Spec: docs/modes/z-reference.md#an-uneven-stock-df1132
import { describe, expect, it } from 'vitest'
import { Ok } from '../../shared/result'
import { expectOk } from '../../shared/testing/result'
import { createInProcessWorkers } from '../commands/jobs'
import { nodeRegion2d } from '../geometry/2d/testing/node-wasm'
import { STOCK_FLATNESS, type StockFlatness } from '../library/stock.dto'
import { libraryInput, machineValues } from '../library/library.fixture'
import { programToolChanges } from '../post/export'
import { exportPlan, withoutAppVersion } from '../post/plan-export'
import { createToolpathCache } from '../toolpath/cache'
import type { PlanWarning } from './checks'
import { allCutKeys } from './cut-keys'
import { planOperationInputs } from './inputs'
import { loadPlan } from './plan'
import { planSetup, type PlanSetup } from './plan.fixture'
import { setupTouchOffs } from './touch-off'
import { planZReferences } from './z-reference'

const region2d = nodeRegion2d()

type Flatness = StockFlatness | undefined
const EVEN: readonly Flatness[] = [undefined, '0.05', '0.1']
const UNEVEN: readonly Flatness[] = ['0.2', '0.5', 'uneven']

interface Shape {
  /** The facing's region: a part inside its stock by default, null the whole face. */
  readonly region?: object | null
  /** The machine's touch plate (mm). */
  readonly plate?: string
}

const LEFT = { band: { edge: 'left', width: '60' } }

/** 100 × 60 × 20: the left 60 mm faced 0.5 deep (6 mm flat), two pockets on it (4, 6 mm flat). */
async function planned(flatness: Flatness, shape: Shape = {}) {
  const s = await planSetup({ part: false, services: { region2d } })
  const partId = s.partId
  if (flatness !== undefined) await s.run('design.part.update', { partId, stock: { flatness } })
  const region = shape.region === undefined ? LEFT : shape.region
  await s.run('design.facing.add', {
    partId,
    depth: '0.5',
    ...(region === null ? {} : { region }),
  })
  for (const x of ['15', '42'])
    await s.run('design.pocket.add', {
      partId,
      on: 'facing1.floor',
      shape: { kind: 'rectangle', center: [x, '30'], length: '16', width: '20', cornerRadius: '3' },
      depth: '3',
      floorRadius: '0',
    })
  await s.run('project.apply', {})
  let machineLibraryItemId = s.machineId
  if (shape.plate !== undefined) {
    const { kind: _, ...values } = machineValues()
    const added = (await s.run('library.machine.add', {
      values: { ...libraryInput(values), name: 'Plate', probePlateSize: shape.plate },
    })) as { id: string }
    machineLibraryItemId = added.id
  }
  const planId = await s.create({ machineLibraryItemId })
  const tools = [s.tools.flat6, s.tools.flat4, s.tools.flat6]
  for (const [i, design] of ['facing1', 'pocket1', 'pocket2'].entries()) {
    const id = opOf(s, planId, design)
    await s.run('plan.tool.assign', { planId, planOperationId: id, toolLibraryItemId: tools[i]! })
    await s.run('plan.operation.move', { planId, planOperationId: id, toIndex: i })
  }
  return { s, planId }
}

const opOf = (s: PlanSetup, planId: string, design: string) =>
  s.plan(planId).setups[0]!.operations.find((o) => o.designOperationIds[0] === design)!.id

const refs = (s: PlanSetup, planId: string) =>
  planZReferences(expectOk(loadPlan(s.d.doc, planId, 'test')), region2d)

const surfaces = (s: PlanSetup, planId: string) => refs(s, planId).map((r) => r.zRef?.surface)

const zFindings = (s: PlanSetup, planId: string) =>
  (s.query('plan.warning.list', { planId }) as { warnings: PlanWarning[] }).warnings.filter(
    (w) => w.code === 'plan.zRef',
  )

const exported = async (s: PlanSetup, planId: string) =>
  expectOk(
    await exportPlan(s.d.doc, planId, {
      workers: createInProcessWorkers({ region2d: () => Ok(region2d) }),
      toolpaths: createToolpathCache(),
      region2d,
    }),
  )

describe('the default rule by flatness (DF1132)', () => {
  it('covers every choice', () => {
    expect([...EVEN, ...UNEVEN].filter((f) => f !== undefined)).toEqual([...STOCK_FLATNESS])
  })

  it.each(EVEN)('%s: the uncut top stays the reference', async (flatness) => {
    const { s, planId } = await planned(flatness)
    expect(surfaces(s, planId)).toEqual(['stock.top', 'stock.top', 'stock.top'])
  })

  it.each(UNEVEN)('%s: every tool after the facing takes its floor', async (flatness) => {
    const { s, planId } = await planned(flatness)
    const r = refs(s, planId)
    expect(r.map((x) => [x.zRef?.surface, x.zRef?.rule, x.zRef?.level])).toEqual([
      ['stock.top', 'top', 0],
      ['facing1.floor', 'facing', -0.5],
      ['facing1.floor', 'facing', -0.5],
    ])
    // on the faced part, off its edge at X 60
    for (const x of r.slice(1)) expect(x.zRef!.at[0]).toBeLessThan(57)
    expect(zFindings(s, planId)).toEqual([])
  })

  it('a wholly faced stock: the same surfaces for every flatness', async () => {
    for (const f of [undefined, 'uneven'] as const) {
      const { s, planId } = await planned(f, { region: null })
      expect(surfaces(s, planId)).toEqual(['stock.top', 'facing1.floor', 'facing1.floor'])
    }
  })

  it('a floor without room for the touch plate does not replace a raw top that has it', async () => {
    const { s, planId } = await planned('uneven', {
      region: { band: { edge: 'left', width: '24' } },
      plate: '30',
    })
    const r = refs(s, planId)
    expect(r[1]!.candidates.find((c) => c.surface === 'facing1.floor')?.small).toBe(true)
    expect(r[1]!.zRef!.surface).toBe('stock.top')
  })
})

describe('which faces count (DF1132)', () => {
  it('a flipped stock: the raw bottom stays the reference, the faced top is no help to it', async () => {
    const s = await planSetup({ part: false, services: { region2d } })
    const partId = s.partId
    await s.run('design.part.update', { partId, stock: { flatness: 'uneven' } })
    await s.run('design.facing.add', { partId, depth: '0.5', region: LEFT })
    const pocket = (on: string, x: string) =>
      s.run('design.pocket.add', {
        partId,
        on,
        shape: {
          kind: 'rectangle',
          center: [x, '30'],
          length: '16',
          width: '20',
          cornerRadius: '3',
        },
        depth: '3',
        floorRadius: '0',
      })
    await pocket('facing1.floor', '30')
    await pocket('stock.bottom', '30')
    await s.run('project.apply', {})
    const planId = await s.create({ machineLibraryItemId: s.machineId })
    const of = (design: string) =>
      s
        .plan(planId)
        .setups.flatMap((x) => x.operations)
        .find((o) => o.designOperationIds[0] === design)!.id
    for (const [design, tool] of [
      ['facing1', s.tools.flat6],
      ['pocket1', s.tools.flat4],
      ['pocket2', s.tools.flat4],
    ] as const)
      await s.run('plan.tool.assign', {
        planId,
        planOperationId: of(design),
        toolLibraryItemId: tool,
      })
    const from = Object.fromEntries(
      refs(s, planId).map((r) => [r.planOperationId, r.zRef?.surface]),
    )
    expect(from).toEqual({
      [of('facing1')]: 'stock.top',
      [of('pocket1')]: 'facing1.floor',
      [of('pocket2')]: 'stock.bottom',
    })
    const plan = expectOk(loadPlan(s.d.doc, planId, 'test'))
    const bottom = plan.setups.find((x) => x.operations.some((o) => o.id === of('pocket2')))!
    expect(setupTouchOffs(plan, bottom, region2d).get(of('pocket2'))?.raw).toEqual({
      off: 0.5,
      over: true,
    })
  })

  it('a side face has no flatness', async () => {
    const s = await planSetup({ part: false, services: { region2d } })
    const partId = s.partId
    await s.run('design.part.update', { partId, stock: { flatness: 'uneven' } })
    await s.run('design.hole.add', {
      partId,
      on: 'stock.side[0]',
      center: ['50', '10'],
      bottom: 'flat',
      diameter: '6',
      depth: '5',
    })
    await s.run('project.apply', {})
    const planId = await s.create({ machineLibraryItemId: s.machineId })
    const plan = expectOk(loadPlan(s.d.doc, planId, 'test'))
    const places = [...setupTouchOffs(plan, plan.setups[0]!, region2d).values()]
    expect(places).toHaveLength(1)
    expect(places[0]!.raw).toBeUndefined()
  })
})

describe('choices on an uneven stock (DF1132)', () => {
  it('a chosen raw top stays, and back to the default is the floor', async () => {
    const { s, planId } = await planned('0.5')
    const planOperationId = opOf(s, planId, 'pocket1')
    await s.run('plan.operation.update', {
      planId,
      planOperationId,
      zRef: { surface: 'stock.top' },
    })
    expect(refs(s, planId)[1]!.zRef).toMatchObject({ surface: 'stock.top', chosen: true })
    await s.run('plan.operation.update', { planId, planOperationId, zRef: null })
    expect(refs(s, planId)[1]!.zRef).toMatchObject({ surface: 'facing1.floor', chosen: false })
  })

  it('a moved spot keeps the surface it lies on', async () => {
    const { s, planId } = await planned('0.5')
    const planOperationId = opOf(s, planId, 'pocket1')
    for (const [x, surface] of [
      ['80', 'stock.top'],
      ['28', 'facing1.floor'],
    ] as const) {
      await s.run('plan.operation.update', { planId, planOperationId, zRef: { at: [x, '10'] } })
      expect(refs(s, planId)[1]!.zRef).toMatchObject({ surface, at: [Number(x), 10], chosen: true })
      expect(zFindings(s, planId)).toEqual([])
    }
  })
})

describe('the program and the operator (DF1132)', () => {
  it('without the field and with a flat stock the program is the same', async () => {
    const plain = await planned(undefined)
    const flat = await planned('0.1')
    const uneven = await planned('uneven')
    const text = async (p: typeof plain) => withoutAppVersion((await exported(p.s, p.planId)).text)
    expect(await text(flat)).toBe(await text(plain))
    const later = await text(uneven)
    expect(
      later.split('\n').filter((l) => l.startsWith('M0 ;') && /on Facing 1/.test(l)),
    ).toHaveLength(2)
  })

  it('set on a planned part: the plan takes it with Apply, link, toolpaths and cut keys stay', async () => {
    const { s, planId } = await planned(undefined)
    const keys = () => [...allCutKeys(s.d.doc, planId, region2d).keys]
    const hashes = () =>
      expectOk(planOperationInputs(s.d.doc, planId, undefined, region2d)).map((i) => i.inputHash)
    const link = () => s.d.doc.snapshots[s.d.doc.parts[s.partId]!.stock]!
    const before = { keys: keys(), hashes: hashes(), link: link() }
    await s.run('design.part.update', { partId: s.partId, stock: { flatness: 'uneven' } })
    await s.run('project.apply', {})
    expect(surfaces(s, planId)).toEqual(['stock.top', 'facing1.floor', 'facing1.floor'])
    expect(keys()).toEqual(before.keys)
    expect(hashes()).toEqual(before.hashes)
    expect({ ...link(), values: before.link.values }).toEqual(before.link)
    // back to not known: nothing is stored, the raw top again
    await s.run('design.part.update', { partId: s.partId, stock: { flatness: 'unknown' } })
    await s.run('project.apply', {})
    expect(link()).toEqual(before.link)
    expect(surfaces(s, planId)).toEqual(['stock.top', 'stock.top', 'stock.top'])
  })

  it.each([
    [undefined, undefined],
    ['0.1', undefined],
    ['0.2', { off: 0.2 }],
    ['0.5', { off: 0.5 }],
    ['uneven', { off: 0.5, over: true }],
  ] as const)('%s: the raw top may be off by %o', async (flatness, raw) => {
    const { s, planId } = await planned(flatness)
    const plan = expectOk(loadPlan(s.d.doc, planId, 'test'))
    const first = opOf(s, planId, 'facing1')
    const place = setupTouchOffs(plan, plan.setups[0]!, region2d).get(first)
    expect(place?.at).toBeDefined()
    expect(place?.raw).toEqual(raw)
    const changes = programToolChanges(await exported(s, planId))
    expect(changes[0]!.place?.raw).toEqual(raw)
    expect(changes[0]!.place?.again?.raw).toEqual(raw)
  })
})
