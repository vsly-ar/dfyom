// @module-tag heavy
// DF943 (docs/plans/proposal-stock-and-part.md#slot-ends-at-the-frame-df943): on a framed part a
// slot as wide as the tool that ends on the part frame, or less than R past it, is cut past the
// frame into the waste, so the part keeps no corners; where the waste holds the part or another
// part's frame is near, it ends as before. The oracle sweeps the generated toolpaths through a
// height field of the stock and compares it with the slot, knowing nothing of the slot rule.
import { describe, expect, it } from 'vitest'
import { Ok } from '../../shared/result'
import { expectOk } from '../../shared/testing/result'
import { createInProcessWorkers } from '../commands/jobs'
import { uiSource } from '../commands/testing'
import { nodeRegion2d } from '../geometry/2d/testing/node-wasm'
import { openReach } from '../geometry/open-sides'
import { createToolpathCache } from '../toolpath/cache'
import { toolpathTool } from '../toolpath/inputs'
import type { Toolpath } from '../toolpath/model'
import { Heightmap } from '../toolpath/testing/oracles'
import type { PlanWarning } from './checks'
import { loadPlan } from './plan'
import { planSetup } from './plan.fixture'

const region2d = nodeRegion2d()
const ui = uiSource()
const CELL = 0.1

/** The frame on the 100 × 60 × 20 test block. */
const FRAME = { x0: 20, y0: 10, x1: 80, y1: 50 }
/** The slot's walls: 6 wide about x 50 (the part frame's 30). */
const SLOT = { x0: 47, x1: 53 }

type Setup = Awaited<ReturnType<typeof planSetup>>

interface Case {
  /** Before the slot: facings, outlines, other pockets, parts. */
  readonly before?: (s: Setup) => Promise<unknown>
  /** On the plan before it is generated. */
  readonly onPlan?: (s: Setup, planId: string) => Promise<unknown>
  /** The slot's ends in stock y. */
  readonly y?: readonly [number, number]
  readonly depth?: string
  readonly width?: string
  readonly on?: string
  readonly framed?: boolean
  readonly through?: boolean
  /** A rectangle instead of a named shape. */
  readonly plain?: boolean
  /** Its corner radius. */
  readonly radius?: string
}

/** The plan of the case's part, its slot's design operation and its warnings. */
async function planned(c: Case) {
  const svc = {
    region2d,
    toolpaths: createToolpathCache(),
    workers: createInProcessWorkers({ region2d: () => Ok(region2d) }),
  }
  const s = await planSetup({ part: false, services: svc })
  const framed = c.framed !== false
  if (framed)
    await s.run('design.part.update', {
      partId: s.partId,
      frame: { size: ['60', '40'], at: ['20', '10'] },
    })
  await c.before?.(s)
  const [y0, y1] = c.y ?? [8, 52]
  const at = framed ? [FRAME.x0, FRAME.y0] : [0, 0]
  const center = [String(50 - at[0]!), String((y0 + y1) / 2 - at[1]!)]
  const size = { length: c.width ?? '6', width: String(y1 - y0), cornerRadius: c.radius ?? '0' }
  let shape: object = { kind: 'rectangle', center, ...size }
  if (c.plain !== true) {
    const { shapeId } = (await s.run('design.shape.add', {
      partId: s.partId,
      items: [{ kind: 'rectangle', center: ['0', '0'], ...size }],
    })) as { shapeId: string }
    shape = { kind: 'named', shapeId, center }
  }
  const { operationId } = (await s.run('design.pocket.add', {
    partId: s.partId,
    shape,
    depth: c.depth ?? '3',
    ...(c.on === undefined ? {} : { on: c.on }),
    ...(c.through === true ? { through: true } : {}),
    tool: { kind: 'specific', toolLibraryItemId: s.tools.flat6 },
  })) as { operationId: string }
  await s.run('project.apply', {})
  const planId = await s.create({ machineLibraryItemId: s.machineId })
  await c.onPlan?.(s, planId)
  const { warnings } = s.query('plan.warning.list', { planId }) as { warnings: PlanWarning[] }
  const planOperationId = loadPlan(s.d.doc, planId, 'test')
    .unwrap()
    .operations.find((o) => o.designOperationIds.includes(operationId))!.id
  const own = warnings.filter((w) => w.planOperationId === planOperationId)
  return { s, planId, operationId, y: [y0, y1] as const, own }
}

/** The slot's toolpath and what is left of the stock after the whole plan. */
async function cut(c: Case) {
  const { s, planId, operationId, y, own: findings } = await planned(c)
  const { jobId } = expectOk(await s.d.dispatch('plan.toolpath.generate', { planId }, ui))
    .value as { jobId: string }
  const gen = expectOk(await s.d.job(jobId).unwrap().result) as { operations: object[] }
  expect(gen.operations.filter((o) => (o as { status: string }).status !== 'generated')).toEqual([])
  const loaded = loadPlan(s.d.doc, planId, 'test').unwrap()
  const of = loaded.operations.find((o) => o.designOperationIds.includes(operationId))!
  const pathOf = (planOperationId: string) =>
    (s.query('plan.toolpath.get', { planId, planOperationId }) as { toolpath: Toolpath }).toolpath
  const toolOf = (tp: Toolpath) => toolpathTool(loaded.tools.get(tp.tool)!, tp.tool)
  const toolpath = pathOf(of.id)
  const tool = toolOf(toolpath)
  // what the setup's operations before the slot leave (the top setup's)
  const before = new Heightmap(100, 60, CELL)
  const own = loaded.setups.find((x) => x.operations.some((o) => o.id === of.id))!.operations
  for (const o of own.slice(0, own.indexOf(own.find((x) => x.id === of.id)!))) {
    const tp = pathOf(o.id)
    before.sweep(toolOf(tp), tp, 0.1)
  }
  expect(tool.diameter).toBe(6)
  const map = new Heightmap(100, 60, CELL)
  map.sweep(tool, toolpath, 0.05)
  return { s, planId, toolpath, tool, map, before, y, findings }
}

type Cut = Awaited<ReturnType<typeof cut>>

/**
 * mm² of the slot in the frame left above `floor`; mm² cut in the frame outside the slot; the
 * lowest and highest y cut anywhere (stock); mm² cut beside the slot's walls anywhere.
 */
function measure(c: Cut, floor: number) {
  let left = 0
  let gouge = 0
  let beside = 0
  let lo = Infinity
  let hi = -Infinity
  for (let j = 0; j < c.map.ny; j++)
    for (let i = 0; i < c.map.nx; i++) {
      const [x, y] = c.map.center(i, j)
      const z = c.map.z[j * c.map.nx + i]!
      const inFrame = x > FRAME.x0 && x < FRAME.x1 && y > FRAME.y0 && y < FRAME.y1
      const inWalls = x > SLOT.x0 && x < SLOT.x1
      const inSlot = inWalls && y > c.y[0] && y < c.y[1]
      if (inFrame && inSlot && z > floor + 1e-6) left += CELL * CELL
      if (z >= -1e-6) continue
      if (inFrame && !inSlot) gouge += CELL * CELL
      if (!inWalls) beside += CELL * CELL
      lo = Math.min(lo, y)
      hi = Math.max(hi, y)
    }
  return { left, gouge, beside, lo, hi }
}

/** Rapids and plunges (straight down) into material the moves before them left. */
function intoMaterial(c: Cut): string[] {
  const map = new Heightmap(100, 60, CELL)
  map.z.set(c.before.z)
  const out: string[] = []
  let at: readonly number[] | undefined
  for (const m of c.toolpath.passes.flatMap((p) => p.moves)) {
    if (!('to' in m)) continue
    const from = at ?? m.to
    at = m.to
    const run = Math.hypot(m.to[0] - from[0]!, m.to[1] - from[1]!)
    const n = Math.max(1, Math.ceil(run / 0.05))
    const steep = run < 1e-9 && m.to[2] < from[2]! - 1e-9
    for (let k = 1; k <= n; k++) {
      const p = [0, 1, 2].map((a) => from[a]! + ((m.to[a]! - from[a]!) * k) / n) as [
        number,
        number,
        number,
      ]
      const deep = map.probe(c.tool, p)
      if (deep > 1e-6 && (m.kind === 'rapid' || steep))
        out.push(`${m.kind} ${deep.toFixed(3)} at ${p.map((v) => v.toFixed(2)).join(',')}`)
      map.stamp(c.tool, p)
    }
  }
  return out
}

/** The corners two closed ends leave, 2 mm past the frame (R 3, the centre 1 mm inside it). */
const CORNERS = 2 * (2 * 3 * 1 - (Math.sqrt(8) + 9 * Math.asin(1 / 3)))

const REACH = openReach(3, 0.5)
/** The cut reaches into the waste past both frame sides, no further than the reach band. */
function expectOpen(c: Cut, floor: number) {
  const m = measure(c, floor)
  expect(m.left).toBeLessThan(0.05)
  expect(m.gouge).toBe(0)
  expect(m.beside).toBe(0)
  expect(m.lo).toBeGreaterThanOrEqual(FRAME.y0 - REACH)
  expect(m.hi).toBeLessThanOrEqual(FRAME.y1 + REACH)
  expect(m.lo).toBeLessThan(FRAME.y0 - 3)
  expect(m.hi).toBeGreaterThan(FRAME.y1 + 3)
  expect(intoMaterial(c)).toEqual([])
  expect(atFrame(c)).toEqual([])
}

/** DF942: the areas (mm²) the plan reports as left at the part frame. */
const atFrame = (c: Pick<Cut, 'findings'>): number[] =>
  c.findings.filter((w) => w.rule === 'restAtFrame').map((w) => w.params['area'] as number)

/** The cut stays within the slot's own ends. */
function expectClosed(c: Cut) {
  const m = measure(c, -100)
  expect(m.gouge).toBe(0)
  expect(m.lo).toBeGreaterThanOrEqual(c.y[0] - CELL)
  expect(m.hi).toBeLessThanOrEqual(c.y[1] + CELL)
}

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

describe('DF943: slot ends on the part frame', () => {
  it.each([
    ['2 mm past it', [8, 52]],
    ['on it', [10, 50]],
  ] as const)('a slot that ends %s is cut whole, within the reach band', async (_, y) => {
    expectOpen(await cut({ y }), -3)
  })

  it('a rectangle through the stock, and a slot a little wider than the tool', async () => {
    const r = await cut({ plain: true, through: true, depth: '20' })
    expectOpen(r, -20)
    const n = await cut({ width: '6.3' })
    const m = measure(n, -3)
    expect(m.left).toBeLessThan(0.05)
    expect(m.lo).toBeGreaterThanOrEqual(FRAME.y0 - REACH)
    expect(m.hi).toBeLessThanOrEqual(FRAME.y1 + REACH)
    expect(intoMaterial(n)).toEqual([])
  })

  it('an end at least R past the frame, and one inside the part, stay where they are', async () => {
    const c = await cut({ y: [6, 40] })
    const m = measure(c, -3)
    expect(m.gouge).toBe(0)
    expect(m.lo).toBeGreaterThanOrEqual(6)
    expect(m.hi).toBeLessThanOrEqual(40)
  })

  it('on a faced floor the waste is cut from the stock face', async () => {
    const before = (s: Setup) => s.run('design.facing.add', { partId: s.partId, depth: '2' })
    const c = await cut({ before, on: 'facing1.floor' })
    expectOpen(c, -5)
  })

  it('above the tabs it opens; down to them it stays closed', async () => {
    expectOpen(await cut({ before: outline(TABS) }), -3)
    const c = await cut({ before: outline(TABS), depth: '18' })
    expectClosed(c)
    expect(measure(c, -18).left).toBeCloseTo(CORNERS, 0)
    // DF942: and the plan reports each end's
    expect(atFrame(c)).toEqual([expect.closeTo(CORNERS / 2, 3), expect.closeTo(CORNERS / 2, 3)])
  })

  it('tabs lifted by a cut from the bottom, whatever the setup order', async () => {
    const before = async (s: Setup) => {
      await outline(TABS)(s)
      await s.run('design.facing.add', { partId: s.partId, on: 'stock.bottom', depth: '2' })
    }
    // the tabs end at most at −20 + 2 + 3 = −15
    expectClosed(await cut({ before, depth: '16' }))
    expectOpen(await cut({ before, depth: '14' }), -14)
  })

  it('an onion skin holds too, cut later by a skin pass or by hand (DF970 is not repeated)', async () => {
    for (const pass of [true, false]) {
      const before = outline({ skin: { thickness: '1', pass } })
      expectClosed(await cut({ before, depth: '19.2' }))
      expectOpen(await cut({ before, depth: '3' }), -3)
    }
  })

  it('a part held from its other face stays closed', async () => {
    expectClosed(await cut({ before: outline({ ...TABS, on: 'stock.bottom' }) }))
  })

  it('a clamp in the setup: nothing is cut in its keep-out', async () => {
    const onPlan = (s: Setup, planId: string) =>
      s.run('plan.workholding.set', {
        planId,
        setupId: s.plan(planId).setups[0]!.id,
        items: [{ kind: 'toeClamp', edge: 'vMin', at: '50' }],
      })
    const c = await cut({ onPlan })
    expect(c.s.plan(c.planId).setups[0]!.workholding).toHaveLength(1)
    // the slot rule does not run with workholding: no centre line into the waste
    const m = measure(c, -3)
    expect(m.gouge).toBe(0)
    expect(m.lo).toBeGreaterThanOrEqual(FRAME.y0 - REACH)
  })

  it('a partly cleared slot stays closed', async () => {
    const before = (s: Setup) =>
      s.run('design.pocket.add', {
        partId: s.partId,
        shape: {
          kind: 'rectangle',
          center: ['30', '20'],
          length: '20',
          width: '14',
          cornerRadius: '4',
        },
        depth: '2',
      })
    expectClosed(await cut({ before, depth: '6' }))
  })

  it('never into another part: shortened where it still reaches, else closed', async () => {
    const lid = (gap: number) => (s: Setup) =>
      s.run('design.part.add', {
        name: 'Lid',
        onStockOf: s.partId,
        frame: { size: ['60', String(10 - gap)], at: ['20', '0'] },
      })
    const near = await cut({ before: lid(4) })
    const m = measure(near, -3)
    // the gap takes the tool: the frame side is reached, the other frame (y ≤ 6) is not
    expect(m.lo).toBeGreaterThanOrEqual(6)
    expect(m.left).toBeLessThan(0.05)
    const tight = await cut({ before: lid(2.5) })
    // a gap narrower than R: the end at y 8 stays (the design's own cut), the far end opens
    expect(measure(tight, -3).lo).toBeGreaterThanOrEqual(8 - CELL)
    expect(measure(tight, -3).hi).toBeGreaterThan(FRAME.y1 + 3)
    expect(atFrame(near)).toEqual([])
    expect(atFrame(tight)).toEqual([expect.closeTo(CORNERS / 2, 3)])
  })

  it('without a frame the slot keeps its closed ends', async () => {
    const c = await cut({ framed: false })
    expect(measure(c, -3).lo).toBeGreaterThanOrEqual(8 - CELL)
    expect(measure(c, -3).hi).toBeLessThanOrEqual(52 + CELL)
  })
})

describe("DF942: the plan's corner check and rest finding by the toolpath's rule", () => {
  /** A pocket 20 wide over the frame's lower side (stock y from `y0`), corners below R. */
  const wide = { plain: true, width: '20', radius: '1' } as const
  const corner = async (c: Case) =>
    (await planned(c)).own
      .filter((w) => w.code === 'plan.check' && w.rule === 'cornerRadius')
      .map((w) => w.severity)

  it('a rectangle across the frame: no corner above the tabs, an error down to them', async () => {
    const y = [8, 52] as const
    expect(await corner({ ...wide, y })).toEqual([])
    expect(await corner({ ...wide, y, before: outline(TABS) })).toEqual([])
    expect(await corner({ ...wide, y, before: outline(TABS), depth: '18' })).toEqual(['error'])
    // its corners 5 mm past the frame leave nothing in the part, closed or not
    expect(await corner({ ...wide, y: [5, 55], before: outline(TABS), depth: '18' })).toEqual([])
    // an end inside the part is a wall either way
    expect(await corner({ ...wide, y: [8, 40] })).toEqual(['error'])
  })

  it('a partly cleared region, and a part held from its other face', async () => {
    const before = (s: Setup) =>
      s.run('design.pocket.add', {
        partId: s.partId,
        shape: {
          kind: 'rectangle',
          center: ['30', '20'],
          length: '14',
          width: '14',
          cornerRadius: '4',
        },
        depth: '2',
      })
    expect(await corner({ ...wide, y: [8, 52], before, depth: '6' })).toEqual(['error'])
    const other = outline({ ...TABS, on: 'stock.bottom' })
    expect(await corner({ ...wide, y: [8, 52], before: other })).toEqual(['error'])
  })

  it("another part's frame near the open side", async () => {
    const lid = (gap: number) => (s: Setup) =>
      s.run('design.part.add', {
        name: 'Lid',
        onStockOf: s.partId,
        frame: { size: ['60', String(10 - gap)], at: ['20', '0'] },
      })
    expect(await corner({ ...wide, y: [9, 51], before: lid(6) })).toEqual([])
    expect(await corner({ ...wide, y: [9, 51], before: lid(2) })).toEqual(['error'])
  })

  it('a named pocket: reported at the frame exactly where the cut leaves material', async () => {
    const lid = (gap: number) => (s: Setup) =>
      s.run('design.part.add', {
        name: 'Lid',
        onStockOf: s.partId,
        frame: { size: ['60', String(10 - gap)], at: ['20', '0'] },
      })
    for (const gap of [1, 2, 4, 6]) {
      const c = await cut({ width: '20', y: [10, 50], before: lid(gap) })
      let left = 0
      for (let j = 0; j < c.map.ny; j++)
        for (let i = 0; i < c.map.nx; i++) {
          const [x, y] = c.map.center(i, j)
          if (Math.abs(x - 50) > 10 || Math.abs(y - 30) > 20) continue
          if (c.map.z[j * c.map.nx + i]! > -3 + 1e-6) left += CELL * CELL
        }
      const told = atFrame(c).reduce((a, b) => a + b, 0)
      expect({ gap, told: told > 0 }).toEqual({ gap, told: left > 0.05 })
      expect(Math.abs(told - left)).toBeLessThan(0.6)
    }
  })
})
