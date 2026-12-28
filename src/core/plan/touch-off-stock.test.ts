// The touch-off spots against the simulated stock (DF1620): at every tool run's spot, all of the
// tool's footprint lies at the height the program takes the surface to have. Grooves, texts,
// engraved patterns, slopes, alignment aids, finishes and slots widened into the offcut, on both
// sides. Spec: docs/modes/z-reference.md#grooves-df1620
import { describe, expect, it, vi } from 'vitest'
import { Ok } from '../../shared/result'
import { expectOk } from '../../shared/testing/result'
import { createInProcessWorkers } from '../commands/jobs'
import { fontServices } from '../design/text/text.fixture'
import { nodeRegion2d } from '../geometry/2d/testing/node-wasm'
import { oppositeDirection } from '../geometry/face'
import type { PatchPolygon } from '../geometry/flat-patch'
import type { Vec2 } from '../geometry/model'
import { deg, len, libraryInput } from '../library/library.fixture'
import { stockGeometry } from '../library/stock'
import { createToolpathCache } from '../toolpath/cache'
import { toolpathTool } from '../toolpath/inputs'
import type { Toolpath } from '../toolpath/model'
import { simulateHeightmap, type CutMap, type SimulateSetup } from '../toolpath/simulate'
import { fromWcs, setupWcs } from '../toolpath/wcs'
import { setupAlignment } from './alignment'
import type { PlanWarning } from './checks'
import { loadPlan } from './plan'
import { addRoughPass, flat4, planSetup, type PlanSetup } from './plan.fixture'
import { setupDirection, setupRotation } from './setups'
import { planZReferences } from './z-reference'

const region2d = nodeRegion2d()
const CELL = 0.2

const rect = (x: number, y: number, l: number, w: number) => ({
  kind: 'rectangle',
  center: [String(x), String(y)],
  length: String(l),
  width: String(w),
  cornerRadius: '3',
})

const TOOLS = [
  { ...flat4(), name: 'V 60', type: 'chamferMill' as const, diameter: len('6'), angle: deg('60') },
  { ...flat4(), name: 'V 90', type: 'chamferMill' as const, diameter: len('6'), angle: deg('90') },
  { ...flat4(), name: 'Ball 4', type: 'ballEndMill' as const },
]

interface Job {
  readonly s: PlanSetup
  readonly planId: string
}

async function job(build: (s: PlanSetup) => Promise<unknown>, plan = {}): Promise<Job> {
  const services = {
    ...fontServices(region2d).services,
    region2d,
    toolpaths: createToolpathCache(),
    workers: createInProcessWorkers({ region2d: () => Ok(region2d) }),
  }
  const s = await planSetup({ part: false, services })
  for (const values of TOOLS) await s.run('library.tool.add', { values: libraryInput(values) })
  await build(s)
  await s.run('project.apply', {})
  const planId = await s.create({ machineLibraryItemId: s.machineId, ...plan })
  return { s, planId }
}

interface Checked {
  readonly run: string
  readonly surface: string
  readonly at: Vec2
  /** The stock's height under the tool, over the level the program goes by (mm). */
  readonly low: number
  readonly high: number
  /** A place the user may drag the spot to where the stock is not at that level; none: undefined. */
  readonly drag: Vec2 | undefined
}

/**
 * Every run's spot, and the stock under the tool (or the plate) there as the runs before it leave
 * it; the rest of the area a spot may be dragged to every 3 mm.
 */
async function spots({ s, planId }: Job): Promise<Checked[]> {
  // (a drill has no data to calculate its feeds from)
  const feeds = { overrides: { spindleSpeed: '3000', feedRate: '150', plungeRate: '150' } }
  for (const planOperationId of opsFor(s, planId, /^drill/))
    await s.run('plan.operation.update', { planId, planOperationId, passes: [{ feeds }] })
  const { jobId } = (await s.run('plan.toolpath.generate', { planId })) as { jobId: string }
  expectOk(await s.d.job(jobId).unwrap().result)
  const plan = expectOk(loadPlan(s.d.doc, planId, 'test'))
  const stock = stockGeometry(plan.stock)
  const refs = new Map(planZReferences(plan, region2d).map((r) => [r.planOperationId, r]))
  const out: Checked[] = []
  const setups: SimulateSetup[] = []
  for (const setup of plan.setups) {
    const direction = setupDirection(setup)
    const rotation = setupRotation(setup)
    const zero = setupAlignment(plan, setup).zero
    const toolpaths: { tool: ReturnType<typeof toolpathTool>; toolpath: Toolpath }[] = []
    setups.push({ direction, rotation, zero, toolpaths })
    const wcs = setupWcs(direction, rotation, stock, zero)
    for (const op of setup.operations) {
      const ref = refs.get(op.id)
      const tool = op.tool === undefined ? undefined : plan.tools.get(op.tool)
      if (ref?.zRef !== undefined && ref.zRef.blocked !== true && tool !== undefined) {
        const { zRef, outline } = ref
        const maps = expectOk(simulateHeightmap({ stock, cell: CELL, setups }))
        const under = heights(maps, direction, stock.width, stock.thickness)
        // DF670: a plate across cuts (25 mm without a probe) rests on the highest of them, and the
        // spot itself is on material
        const r = tool.diameter.canonical / 2
        // (a flat end mill by hand lies across a narrow groove in the same way)
        const across = zRef.small && tool.type === 'flatEndMill'
        const [solid, reach] = zRef.bridged ? [1, 12.5] : [across ? 1 : r, r]
        const at = (p: Vec2) => under(wcs === undefined ? p : fromWcs(p, wcs), solid, reach)
        const [low, high] = at(zRef.at)
        const { level } = zRef
        out.push({
          ...{ run: `${setup.id} ${op.designOperationIds.join('+') || op.id}`, at: zRef.at },
          ...{ surface: zRef.surface, low: low - level, high: high - level },
          drag: inside(outline?.spotArea ?? []).find((p) =>
            at(p).some((h) => Math.abs(h - level) > 0.02),
          ),
        })
      }
      const got = s.query('plan.toolpath.get', { planId, planOperationId: op.id }) as {
        toolpath: Toolpath | null
      }
      expect(got.toolpath, `${op.id} (${op.designOperationIds.join()})`).not.toBeNull()
      const id = op.tool ?? got.toolpath!.tool
      toolpaths.push({ tool: toolpathTool(plan.tools.get(id)!, id), toolpath: got.toolpath! })
    }
  }
  return out
}

/** The stock's lowest height within `solid` of a point and its highest within `reach`. */
function heights(
  maps: readonly CutMap[],
  direction: SimulateSetup['direction'],
  width: number,
  thickness: number,
) {
  const own = maps.find((m) => m.direction === direction)!
  const other = maps.find((m) => m.direction === oppositeDirection(direction))
  const cell = (m: CutMap, x: number, y: number) =>
    m.h[Math.floor(y / m.cell) * m.nu + Math.floor(x / m.cell)]
  return (at: Vec2, solid: number, reach: number): [number, number] => {
    let [low, high] = [Infinity, -Infinity]
    for (let x = at[0] - reach; x <= at[0] + reach; x += CELL)
      for (let y = at[1] - reach; y <= at[1] + reach; y += CELL) {
        const off = Math.hypot(x - at[0], y - at[1])
        if (off > reach) continue
        const top = cell(own, x, y) ?? -Infinity
        // cut through from below: nothing is there
        const below = other === undefined ? -thickness : -thickness - cell(other, x, width - y)!
        const h = below >= top - 1e-6 ? -Infinity : top
        if (off <= solid) low = Math.min(low, h)
        high = Math.max(high, h)
      }
    return [low, high]
  }
}

/** The points of `area` on a 3 mm grid. */
function inside(area: readonly PatchPolygon[]): Vec2[] {
  const out: Vec2[] = []
  const rings = area.flatMap((p) => [p.outer, ...p.holes])
  const all = rings.flat()
  const range = (k: 0 | 1): Vec2 => [
    Math.min(...all.map((p) => p[k])),
    Math.max(...all.map((p) => p[k])),
  ]
  if (all.length === 0) return out
  const [[x0, x1], [y0, y1]] = [range(0), range(1)]
  for (let x = x0 + 0.01; x <= x1; x += 3)
    for (let y = y0 + 0.01; y <= y1; y += 3) {
      const crossed = rings.reduce(
        (n, ring) =>
          n +
          ring.filter((a, i) => {
            const b = ring[(i + 1) % ring.length]!
            return a[1] > y !== b[1] > y && x < a[0] + ((y - a[1]) / (b[1] - a[1])) * (b[0] - a[0])
          }).length,
        0,
      )
      if (crossed % 2 === 1) out.push([x, y])
    }
  return out
}

const flatAt = (found: readonly Checked[]) =>
  found.filter((c) => Math.abs(c.low) > 0.02 || Math.abs(c.high) > 0.02 || c.drag !== undefined)

const TOP = 'stock.top'
const BOTTOM = 'stock.bottom'

/** Work on `on` that comes before a hole of its own tool: the hole's run touches off after it. */
const cases: Record<string, (s: PlanSetup, on: string) => Promise<unknown>> = {
  'three grooves': async (s, on) => {
    for (const y of ['15', '30', '45'])
      await s.run('design.line.add', {
        ...{ partId: s.partId, on, depth: '1.5' },
        paths: [{ segment: { start: ['0', y], end: ['100', y] } }],
      })
  },
  'a slot cut by a Line': (s, on) =>
    s.run('design.line.add', {
      ...{ partId: s.partId, on, depth: '2', cut: true },
      paths: [{ segment: { start: ['5', '22'], end: ['95', '40'] } }],
    }),
  'a text': (s, on) =>
    s.run('design.text.set', {
      ...{
        partId: s.partId,
        on,
        text: 'TEXT 86',
        height: '16',
        center: ['50', '30'],
        depth: '0.6',
      },
    }),
  waves: (s, on) => pattern(s, on, 'waves'),
  scales: (s, on) => pattern(s, on, 'scales'),
  crosshatch: (s, on) => pattern(s, on, 'crosshatch'),
}
const pattern = (s: PlanSetup, on: string, preset: string) =>
  s.run('design.engraving.add', {
    ...{ partId: s.partId, on, motif: { preset }, depth: '0.5', margin: '8' },
  })

/** `design`'s operation first in its setup: every other tool touches off after it. */
async function first({ s, planId }: Job, design: (id: string) => boolean): Promise<void> {
  for (const setup of s.plan(planId).setups) {
    const own = setup.operations.filter((o) => o.designOperationIds.some(design))
    for (const op of own.toReversed())
      await s.run('plan.operation.move', { planId, planOperationId: op.id, toIndex: 0 })
  }
}

/** A hole and a pocket in the corners, for tools that come after. */
async function corners(s: PlanSetup, on: string) {
  await s.run('design.drilling.add', {
    ...{ partId: s.partId, on, center: ['93', '53'], diameter: '6' },
  })
  await s.run('design.pocket.add', {
    ...{ partId: s.partId, on, shape: rect(12, 50, 12, 8), depth: '3' },
  })
}

describe('every touch-off spot lies on stock at the height assumed', () => {
  for (const [name, build] of Object.entries(cases))
    for (const on of [TOP, BOTTOM])
      it(`${name} on ${on}`, async () => {
        const j = await job(async (s) => {
          await build(s, on)
          await corners(s, on)
        })
        await first(j, (id) => !/^(drill|pocket)/.test(id))
        const found = await spots(j)
        expect(found.filter((c) => c.surface === on).length).toBeGreaterThan(1)
        expect(flatAt(found)).toEqual([])
      })
})

/** Cuts that are no groove, or beside the design's: the tool of a hole touches off after them. */
interface Other {
  readonly design: (s: PlanSetup) => Promise<unknown>
  readonly plan?: (j: Job) => Promise<unknown>
}
const top = (s: PlanSetup, name: string, args: object) =>
  s.run(name, { partId: s.partId, on: TOP, ...args })
const others: Record<string, Other> = {
  'a sloped pocket': {
    design: async (s) => {
      await s.run('design.plane.set', { partId: s.partId, hinge: 'uMin', angle: '4°' })
      await top(s, 'design.pocket.add', {
        shape: rect(50, 30, 60, 30),
        ...{ depth: '0.5', slope: 'plane1' },
      })
    },
  },
  'a sloped pocket in a faced top': {
    design: async (s) => {
      await s.run('design.facing.add', { partId: s.partId, depth: '2' })
      await s.run('design.plane.set', { partId: s.partId, hinge: 'uMin', angle: '4°' })
      await top(s, 'design.pocket.add', {
        shape: rect(50, 30, 60, 30),
        ...{ depth: '0.5', slope: 'plane1' },
      })
    },
  },
  'an outside edge break and tabs': {
    design: async (s) => {
      await top(s, 'design.profile.add', { shape: rect(45, 28, 50, 26), side: 'outside' })
      await s.run('design.edgeBreak.add', {
        ...{ partId: s.partId, targets: [{ edgeOf: 'profile1' }], width: '1.5' },
      })
    },
  },
  'a pocket with a chamfer and dog bones': {
    design: async (s) => {
      await top(s, 'design.pocket.add', {
        ...{ shape: { ...rect(50, 30, 50, 26), cornerRadius: '0' }, depth: '4' },
        reliefs: { kind: 'dogbone' },
      })
      await s.run('design.edgeBreak.add', {
        ...{ partId: s.partId, targets: [{ edgeOf: 'pocket1' }], width: '1' },
      })
    },
  },
  'an adaptive roughing slot, widened': {
    design: (s) =>
      top(s, 'design.profile.add', {
        ...{ shape: rect(50, 30, 30, 20), side: 'outside', slotWidth: '7' },
      }),
    plan: async ({ s, planId }) => {
      const own = opsFor(s, planId, /^profile/)[0]!
      const rough = await addRoughPass(s, planId, [own])
      await s.run('plan.operation.update', {
        ...{ planId, planOperationId: own },
        passes: [{ id: rough, params: { clearing: 'adaptive' } }],
      })
    },
  },
  'a texture on a faced top': {
    design: (s) => s.run('design.facing.add', { partId: s.partId, depth: '1' }),
    plan: ({ s, planId }) =>
      s.run('plan.operation.update', {
        ...{ planId, planOperationId: opsFor(s, planId, /^facing/)[0]! },
        passes: [{ type: 'texture', params: { depthMax: '0.4' } }],
      }),
  },
  'witness marks and a registration hole': {
    design: (s) => top(s, 'design.pocket.add', { shape: rect(70, 30, 20, 20), depth: '2' }),
    plan: async ({ s, planId }) => {
      const setupId = s.plan(planId).setups[0]!.id
      const aids = [
        { kind: 'witnessMark', from: ['10', '30'], to: ['50', '30'] },
        { kind: 'witnessMark', at: ['50', '15'] },
        { kind: 'registrationHole', center: ['50', '45'], diameter: '6' },
      ]
      for (const aid of aids) await s.run('plan.aid.set', { planId, setupId, aid })
    },
  },
}
const opsFor = (s: PlanSetup, planId: string, design: RegExp): string[] =>
  s
    .plan(planId)
    .setups.flatMap((x) => x.operations)
    .filter((o) => o.designOperationIds.some((id) => design.test(id)))
    .map((o) => o.id)

/** 4 to 6 s each alone: in the full run, not in the quick tier. */
const SLOW = [
  'a sloped pocket',
  'a sloped pocket in a faced top',
  'an adaptive roughing slot, widened',
]

describe('beside other cuts', () => {
  it('knows its slow cases', () => {
    expect(Object.keys(others)).toEqual(expect.arrayContaining(SLOW))
  })
  for (const [name, { design, plan }] of Object.entries(others))
    it(name, { tags: SLOW.includes(name) ? ['heavy'] : [] }, async () => {
      const j = await job(async (s) => {
        await design(s)
        await top(s, 'design.drilling.add', { center: ['93', '53'], diameter: '6' })
        await s.run('design.drilling.add', {
          ...{ partId: s.partId, on: BOTTOM, center: ['7', '53'], diameter: '6' },
        })
      })
      await plan?.(j)
      const { s, planId } = j
      for (const { operations } of s.plan(planId).setups)
        for (const op of operations.filter((o) =>
          o.designOperationIds.some((d) => /^drill/.test(d)),
        ))
          await s.run('plan.operation.move', {
            ...{ planId, planOperationId: op.id, toIndex: operations.length - 1 },
          })
      const found = await spots(j)
      expect(found.length).toBeGreaterThan(2)
      expect(flatAt(found)).toEqual([])
    })
})

describe('what grooves do to the findings', () => {
  const warnings = ({ s, planId }: Job) =>
    (s.query('plan.warning.list', { planId }) as { warnings: PlanWarning[] }).warnings
  const refsOf = ({ s, planId }: Job) =>
    planZReferences(expectOk(loadPlan(s.d.doc, planId, 'test')), region2d)
  /** A groove along Y 30, a hole after it. */
  const grooved = async (depth = '1.5') => {
    const j = await job(async (s) => {
      await top(s, 'design.line.add', {
        paths: [{ segment: { start: ['0', '30'], end: ['100', '30'] } }],
        depth,
      })
      await top(s, 'design.drilling.add', { center: ['93', '53'], diameter: '6' })
    })
    await first(j, (id) => id.startsWith('line'))
    return { ...j, after: opsFor(j.s, j.planId, /^drill/)[0]! }
  }

  it('a spot dragged into a groove is refused as one over any cut', async () => {
    const j = await grooved()
    const drag = (y: string) =>
      j.s.run('plan.operation.update', {
        ...{ planId: j.planId, planOperationId: j.after, zRef: { at: ['50', y] } },
      })
    await drag('31')
    expect(warnings(j).filter((w) => w.code === 'plan.zRef')).toMatchObject([
      { severity: 'error', rule: 'spotNotFlat', planOperationId: j.after },
    ])
    await drag('45')
    expect(warnings(j).filter((w) => w.code === 'plan.zRef')).toEqual([])
  })

  it('a groove cut already keeps the spots of all tools off it, wherever the plan has it', async () => {
    const j = await grooved()
    const planOperationId = opsFor(j.s, j.planId, /^line/)[0]!
    await j.s.run('plan.operation.move', { planId: j.planId, planOperationId, toIndex: 1 })
    expect(refsOf(j)[0]).toMatchObject({ planOperationId: j.after, zRef: { at: [50, 30] } })
    await j.s.run('design.part.update', { partId: j.s.partId, alreadyCut: ['line1'] })
    await j.s.run('project.apply', {})
    const run = refsOf(j).find((r) => r.planOperationId === j.after)!
    expect(Math.abs(run.zRef!.at[1] - 30)).toBeGreaterThan(4)
  })

  it('a face engraved up to its edges is still there: no zero is gone, it can be picked', async () => {
    const lines = (n: number) => async (s: PlanSetup) => {
      for (const on of [TOP, BOTTOM])
        for (let i = 0; i < n; i++)
          await s.run('design.line.add', {
            ...{ partId: s.partId, on, depth: '1.5' },
            paths: [{ segment: { start: ['0', `${i * 3}`], end: ['100', `${i * 3}`] } }],
          })
      await top(s, 'design.drilling.add', { center: ['93', '53'], diameter: '6' })
    }
    const j = await job(lines(21))
    await first(j, (id) => id.startsWith('line'))
    const found = warnings(j)
    expect(found.filter((w) => w.rule === 'zeroCutAway')).toEqual([])
    const after = opsFor(j.s, j.planId, /^drill/)[0]!
    const run = refsOf(j).find((r) => r.planOperationId === after)!
    expect(run.zRef).toBeUndefined()
    expect(run.findings).toMatchObject([{ rule: 'none' }])
    expect(run.pickable).toMatchObject([{ surface: TOP, eligible: false }])
    await j.s.run('plan.operation.update', {
      ...{ planId: j.planId, planOperationId: after, zRef: { surface: TOP } },
    })
    expect(refsOf(j).find((r) => r.planOperationId === after)!.findings).toMatchObject([
      { rule: 'notFlat', message: expect.stringMatching(/no place clear of the cuts in it/) },
    ])
    await j.s.run('plan.operation.update', {
      ...{ planId: j.planId, planOperationId: after, zRef: { surface: TOP, manual: true } },
    })
    expect(refsOf(j).find((r) => r.planOperationId === after)!.zRef).toMatchObject({
      ...{ surface: TOP, manual: true },
    })
  })

  it('an edit elsewhere on a part engraved all over offsets none of its grooves again', async () => {
    const j = await job(async (s) => {
      await pattern(s, TOP, 'crosshatch')
      await corners(s, TOP)
    })
    await first(j, (id) => !/^(drill|pocket)/.test(id))
    warnings(j)
    await j.s.run('plan.operation.update', {
      ...{ planId: j.planId, planOperationId: opsFor(j.s, j.planId, /^pocket/)[0]! },
      passes: [{ feeds: { overrides: { feedRate: '321' } } }],
    })
    const offset = vi.spyOn(region2d, 'offset')
    warnings(j)
    const large = offset.mock.calls.filter(
      ([r]) => r.pieces.reduce((n, p) => n + 1 + p.holes.length, 0) > 50,
    )
    offset.mockRestore()
    expect(large).toHaveLength(0)
  })
})
