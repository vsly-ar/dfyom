// The overcut check (docs/architecture/stock-model.md#overcut-check): a program that cuts into the
// designed part is an error, whichever operation, side, copy or part it is; what is cut on purpose
// is not. Every case is measured twice: as the app generates it (nothing found) and with its
// generator made wrong (found, at the operation that does it).
import { strFromU8, unzipSync } from 'fflate'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { AppError } from '../../shared/errors/app-error'
import { expectErrCode, expectOk } from '../../shared/testing/result'
import { exportPlan } from '../post/plan-export'
import { fail, Ok } from '../../shared/result'
import { acceptOvercutGate } from '../run/job'
import { testStock } from '../design/design.fixture'
import { rect, region2d } from '../design/edge-break.fixture'
import { deg, len, libraryInput } from '../library/library.fixture'
import { loadManifold } from '../geometry/manifold'
import { Library } from '../library/library'
import { createMemoryLibraryStorage } from '../library/memory-storage'
import { loadProjectFilesReset } from '../project/layout'
import { OVERCUT_SIDE } from '../stock/overcut'
import { flat6, planSetup, type PlanSetup } from './plan.fixture'
import { partIndexOf } from './plan-parts'
import {
  overcutApp,
  shifted,
  smallerTool,
  type OvercutAppOptions,
  type Wrong,
} from './overcut.fixture'
import { tiltedPlan } from './tilted.fixture'

type Feature = [string, object]
const circle = (x: number, y: number, d: number) => ({
  kind: 'circle',
  center: [String(x), String(y)],
  diameter: String(d),
})
const pocket = (depth: number, shape: object, more: object = {}): Feature => [
  'pocket',
  { depth: String(depth), shape, ...more },
]
const outline = (more: object = {}): Feature => [
  'profile',
  { side: 'outside', shape: rect(50, 30, 80, 40, 3), ...more },
]

/** A plan of a 100 × 60 × 20 part made of `features`. */
async function planned(
  features: readonly Feature[],
  before: (s: PlanSetup) => Promise<unknown> = () => Promise.resolve(),
  args: object = {},
  chamferMill = '12',
) {
  const s = await planSetup({ part: false, stock: testStock('20'), services: { region2d } })
  await s.run('library.tool.add', {
    values: libraryInput({
      ...flat6(),
      name: `Chamfer ${chamferMill}`,
      type: 'chamferMill',
      diameter: len(chamferMill),
      angle: deg('90'),
      fluteLength: len('8'),
    }),
  })
  for (const [kind, a] of features)
    await s.run(kind.includes('.') ? `design.${kind}` : `design.${kind}.add`, {
      partId: s.partId,
      ...a,
    })
  await before(s)
  await s.run('project.apply', {})
  const planId = await s.create({ machineLibraryItemId: s.machineId, ...args })
  return { s, planId, app: (o?: OvercutAppOptions) => overcutApp(s.d.doc, s.library, planId, o) }
}

/** A fixture's records (core stays environment-neutral: node's fs via the test's process). */
function projectFiles(name: string): Map<string, string> {
  const proc = (
    globalThis as unknown as {
      process: { getBuiltinModule(id: 'node:fs'): { readFileSync(p: URL): Uint8Array } }
    }
  ).process
  const file = new URL(`../../../e2e/fixtures/${name}.dfyom`, import.meta.url)
  return new Map(
    Object.entries(unzipSync(proc.getBuiltinModule('node:fs').readFileSync(file)))
      .filter(([n]) => n !== 'manifest.json')
      .map(([n, b]) => [n, strFromU8(b)]),
  )
}

const DEEP: Wrong = shifted([0, 0, -0.3])
const ASIDE: Wrong = shifted([0.3, 0, 0])
const RIM = rect(50, 30, 40, 20, 4)

const CASES: [name: string, features: Feature[], wrong: Wrong, wall: 0 | 1][] = [
  ['facing', [['facing', { depth: '1' }]], DEEP, 0],
  ['pocket: its floor', [pocket(5, RIM)], DEEP, 0],
  ['pocket: its walls', [pocket(5, RIM)], smallerTool(0.6), 1],
  ['pocket on the bottom', [pocket(5, rect(35, 30, 40, 20, 4), { on: 'stock.bottom' })], ASIDE, 1],
  ['pocket on a side', [pocket(3, circle(25, 10, 8), { on: 'stock.side[0]' })], ASIDE, 1],
  ['outside profile', [outline({ tabs: { count: '0' } })], smallerTool(0.6), 1],
  ['outside profile with tabs', [outline()], smallerTool(0.6), 1],
  ['step', [outline({ depth: '6' })], smallerTool(0.6), 1],
  ['inside profile', [['profile', { side: 'inside', shape: RIM }]], smallerTool(0.6), 1],
  ['bored hole', [pocket(5, circle(50, 30, 14))], ASIDE, 1],
  ['chamfer', [pocket(5, RIM), ['edgeBreak', { edges: 'rim' }]], DEEP, 0],
  [
    'engraved line',
    [['line', { paths: [{ segment: { start: ['20', '30'], end: ['80', '30'] } }], depth: '0.5' }]],
    DEEP,
    0,
  ],
]

/** The chamfer of a pocket's rim, as `design.chamfer.add` takes it. */
const real = (features: readonly Feature[]): Feature[] =>
  features.map(([kind, a]) =>
    kind === 'edgeBreak'
      ? ['chamfer', { edgeOf: 'pocket1', width: '0.5', angle: '90' }]
      : [kind, a],
  )

// whole plans, generated and exported: the limit is for a hang only, a loaded machine takes 7 × as long
vi.setConfig({ testTimeout: 90_000 })

beforeAll(async () => {
  expectOk(await loadManifold())
}, 60_000)

describe('per operation type', () => {
  it.each(CASES)('%s', async (_, features, wrong, wall) => {
    const p = await planned(real(features))
    const good = p.app()
    expect(await good.generate()).toEqual({ failed: [], overcuts: [] })
    expect(good.listed()).toEqual([])
    for (const { id: setupId } of good.setups()) expectOk(await good.export({ setupId }))

    const bad = p.app({ wrong })
    const { failed, overcuts } = await bad.generate()
    expect(failed).toEqual([])
    expect(overcuts.length).toBeGreaterThan(0)
    for (const o of overcuts) {
      expect(o).toMatchObject({ severity: 'error', rule: 'part' })
      expect(o.planOperationId).toBeDefined()
    }
    const last = overcuts.at(-1)!
    expect(last.params['wall']).toBe(wall)
    // 0.3 mm: the depth as it is, across a wall less the limit, to about a cell
    const reach = Number(last.params['into'])
    if (wall === 0) expect(reach).toBeCloseTo(0.3, 1)
    else {
      expect(reach).toBeGreaterThan(0.3 - OVERCUT_SIDE - 0.1)
      expect(reach).toBeLessThan(0.3 + 0.11)
    }
    // the query says the same as the job (its messages name the operation)
    expect(bad.listed().map((w) => w.params)).toEqual(overcuts.map((w) => w.params))
    const setupId = String(last.params['setupId'])
    const e = expectErrCode(await bad.export({ setupId }), 'plan.overcut')
    expect(e.message).toMatch(/^\S.* cuts .* mm .* at X .* Y .* Z .* in .*: change its tool/)
  })

  it('drill', async () => {
    const p = await planned([['drilling', { diameter: '6', center: ['30', '30'] }]])
    const [op] = p.app().setups()[0]!.operations
    const overrides = { spindleSpeed: '9000', feedRate: '200', plungeRate: '200' }
    await p.s.run('plan.operation.update', {
      planId: p.planId,
      planOperationId: op!.id,
      passes: [{ feeds: { overrides } }],
    })
    const app = (o?: OvercutAppOptions) => overcutApp(p.s.d.doc, p.s.library, p.planId, o)
    expect(await app().generate()).toEqual({ failed: [], overcuts: [] })
    const { overcuts } = await app({ wrong: ASIDE }).generate()
    expect(overcuts).toHaveLength(1)
    expect(overcuts[0]).toMatchObject({ rule: 'part', params: { wall: 1 } })
  })
})

describe('where it is', () => {
  it('a tilted plane, in the tilted setup', async () => {
    const t = await tiltedPlan()
    const s = await planSetup({ part: false })
    const app = (o?: OvercutAppOptions) => overcutApp(t.d.doc, s.library, t.planId, o)
    expect(await app().generate()).toEqual({ failed: [], overcuts: [] })
    const { overcuts } = await app({ wrong: DEEP }).generate()
    const tilted = t.d.doc.plans[t.planId]!.setups[1]!
    const own = overcuts.filter((w) => w.params['setupId'] === tilted.id)
    expect(own).toHaveLength(1)
    // 0.3 mm along the setup's own axis
    expect(own[0]!.params['into']).toBeCloseTo(0.3, 1)
  })

  it('every copy: the message counts the places', async () => {
    const p = await planned([
      pocket(5, circle(20, 30, 14)),
      [
        'clones',
        {
          source: { operationIds: ['pocket1'] },
          rows: [{ kind: 'offset', count: 3, du: '30', dv: '0' }],
        },
      ],
    ])
    expect((await p.app().generate()).overcuts).toEqual([])
    const { overcuts } = await p.app({ wrong: DEEP }).generate()
    expect(overcuts).toHaveLength(1)
    expect(overcuts[0]!.params['count']).toBe(3)
  })

  /** Two framed parts on one stock, 12 mm apart, each with a pocket and its outline. */
  const pair = async (parts: 'all' | 'one') => {
    const p = await planSetup({ part: false, stock: testStock('20'), services: { region2d } })
    await p.run('design.part.update', {
      partId: p.partId,
      frame: { size: ['36', '40'], at: ['8', '10'] },
    })
    const { partId: lid } = (await p.run('design.part.add', {
      name: 'Lid',
      onStockOf: p.partId,
      frame: { size: ['36', '40'], at: ['56', '10'] },
    })) as { partId: string }
    for (const partId of [p.partId, lid]) {
      await p.run('design.pocket.add', { partId, depth: '4', shape: rect(18, 20, 20, 20, 4) })
      if (partId === lid)
        await p.run('design.profile.add', {
          partId,
          side: 'outside',
          shape: rect(18, 20, 36, 40, 2),
        })
    }
    await p.run('project.apply', {})
    const planId = await p.create({
      machineLibraryItemId: p.machineId,
      parts: parts === 'all' ? 'all' : [p.partId],
    })
    return (o?: OvercutAppOptions) => overcutApp(p.d.doc, p.library, planId, o)
  }

  it('a neighbour on the same stock, in the plan: each part by its own outline or frame', async () => {
    const app = await pair('all')
    expect(await app().generate()).toEqual({ failed: [], overcuts: [] })
    // the framed part has no outline of its own: the other's must not make it waste
    const { overcuts } = await app({ wrong: DEEP }).generate()
    const { operations } = app().setups()[0]!
    const cut = operations.filter((o) => overcuts.some((w) => w.planOperationId === o.id))
    const parts = cut.flatMap((o) => o.designOperationIds.map(partIndexOf))
    expect([...new Set(parts)].sort()).toEqual([0, 1])
  })

  it('a neighbour the plan leaves out: nothing is cut in its frame', async () => {
    const app = await pair('one')
    expect(await app().generate()).toEqual({ failed: [], overcuts: [] })
    const { overcuts } = await app({ wrong: shifted([40, 0, 0]) }).generate()
    expect(overcuts.map((o) => o.rule)).toContain('otherPart')
  })

  it('a tab cut away', async () => {
    const p = await planned([outline()])
    const { overcuts } = await p
      .app({
        wrong: {
          request: (r) => {
            const none = (v: unknown): unknown =>
              Array.isArray(v)
                ? v.map(none)
                : typeof v === 'object' && v !== null
                  ? Object.fromEntries(
                      Object.entries(v).map(([k, x]) =>
                        k === 'tabs' && typeof x === 'object' && x !== null
                          ? 'count' in x
                            ? [k, { ...x, count: 0 }]
                            : [k, { ...x, positions: [] }]
                          : [k, none(x)],
                      ),
                    )
                  : v
            return none(r) as typeof r
          },
        },
      })
      .generate()
    expect(overcuts).toHaveLength(1)
    expect(overcuts[0]).toMatchObject({ rule: 'tab', severity: 'error' })
    expect(overcuts[0]!.message).toContain('into a tab')
  })
})

describe('cut on purpose, or before', () => {
  it('what an earlier run already cut is not this program’s', async () => {
    const features = [pocket(5, rect(30, 30, 30, 30, 4)), pocket(5, rect(70, 30, 30, 30, 4))]
    const p = await planned(features, (s) =>
      s.run('design.part.update', { partId: s.partId, alreadyCut: ['pocket1'] }),
    )
    const { overcuts } = await p.app({ wrong: DEEP }).generate()
    const cut = p
      .app()
      .setups()[0]!
      .operations.find((o) => o.designOperationIds.includes('pocket1'))
    expect(overcuts.map((o) => o.planOperationId)).not.toContain(cut!.id)
    expect(overcuts).toHaveLength(1)
  })

  it('cutting again where an earlier run went too deep is not this program’s', async () => {
    const both = [pocket(5, rect(40, 30, 40, 30, 4)), pocket(8, rect(40, 30, 20, 16, 4))]
    /** The overcut of pocket2, 0.3 mm deep, where pocket1 went 5 mm too deep. */
    const inPocket2 = async (alreadyCut: string[]) => {
      const p = await planned(both, (s) =>
        s.run('design.part.update', { partId: s.partId, alreadyCut }),
      )
      const of = (id: string) =>
        p
          .app()
          .setups()[0]!
          .operations.find((o) => o.designOperationIds.includes(id))!.id
      const wrong: Wrong = {
        toolpath: (t) =>
          shifted([0, 0, t.planOperationId === of('pocket1') ? -5 : -0.3]).toolpath!(t),
      }
      const { overcuts } = await p.app({ wrong }).generate()
      return overcuts.filter((o) => o.planOperationId === of('pocket2'))
    }
    expect(await inPocket2(['pocket1'])).toEqual([])
    // with the earlier run right, it is this program's
    const p = await planned(both, (s) =>
      s.run('design.part.update', { partId: s.partId, alreadyCut: ['pocket1'] }),
    )
    expect((await p.app({ wrong: DEEP }).generate()).overcuts).toHaveLength(1)
  })

  it('the offcut beyond the outline is waste, however deep it is cut', async () => {
    const p = await planned([pocket(5, rect(95, 30, 10, 40, 3)), outline({ tabs: { count: '0' } })])
    expect(await p.app({ wrong: DEEP }).generate()).toMatchObject({ overcuts: [] })
  })

  it('a wall size adjustment is allowed, and no more than it', async () => {
    const p = await planned([pocket(5, RIM)], undefined)
    const [op] = p.app().setups()[0]!.operations
    await p.s.run('plan.operation.update', {
      planId: p.planId,
      planOperationId: op!.id,
      passes: [{ type: 'walls', params: { sizeAdjustment: '0.4' } }],
    })
    const app = (o?: OvercutAppOptions) => overcutApp(p.s.d.doc, p.s.library, p.planId, o)
    expect((await app().generate()).overcuts).toEqual([])
    expect((await app({ wrong: smallerTool(0.6) }).generate()).overcuts).toHaveLength(1)
  })

  it('a facing takes the stock beside the part’s frame', async () => {
    const p = await planned([
      ['part.update', { frame: { size: ['60', '36'], at: ['20', '12'] } }],
      ['facing', { depth: '2' }],
      pocket(5, rect(30, 18, 20, 12, 4)),
    ])
    expect(await p.app().generate()).toEqual({ failed: [], overcuts: [] })
    // in the frame it is the part
    expect((await p.app({ wrong: DEEP }).generate()).overcuts.length).toBeGreaterThan(0)
  })

  it('an outline drawn past the frame does not make the strip between them the part', async () => {
    const p = await planned([
      ['part.update', { frame: { size: ['60', '36'], at: ['20', '12'] } }],
      ['facing', { depth: '2' }],
      ['profile', { shape: rect(30, 18, 66, 42, 4), tabs: { count: '0' } }],
    ])
    expect(await p.app().generate()).toEqual({ failed: [], overcuts: [] })
  })

  it('a decorative pass cuts its pattern into the floor, and no deeper', async () => {
    const p = await planned([pocket(5, RIM)])
    const ball = { ...flat6(), name: 'Ball 6', type: 'ballEndMill' }
    await p.s.run('library.tool.add', { values: libraryInput(ball) })
    const [op] = p.app().setups()[0]!.operations
    await p.s.run('plan.operation.update', {
      planId: p.planId,
      planOperationId: op!.id,
      passes: [{ type: 'texture' }],
    })
    const app = (o?: OvercutAppOptions) => overcutApp(p.s.d.doc, p.s.library, p.planId, o)
    const good = await app().generate()
    expect(good).toEqual({ failed: [], overcuts: [] })
    const bad = await app({ wrong: shifted([0, 0, -0.6]) }).generate()
    expect(bad.overcuts.map((o) => o.planOperationId)).toContain(`${op!.id}_texture`)
  })

  it('a bottom bevel ends in the cone’s taper at each tab, and must lift over it', async () => {
    const p = await planned(
      [
        outline({ tabs: { count: '4', width: '6', thickness: '2' } }),
        // cut from the top first: the tip runs in the slot
        ['chamfer', { edgeOf: 'profile1', width: '1' }],
        ['chamfer', { edgeOf: 'profile1', width: '1', on: 'stock.bottom' }],
      ],
      undefined,
      {},
      // fits the slot with its tip lower
      '6',
    )
    const app = (o?: OvercutAppOptions) => overcutApp(p.s.d.doc, p.s.library, p.planId, o)
    expect(await app().generate()).toEqual({ failed: [], overcuts: [] })
    // DF886: a tip 0.5 mm lower is wider at the face: its rim reaches √2 mm from the lift, 5 mm off
    const rings: number[] = []
    const seen = app({
      measure: (input) => {
        rings.push(...input.give.flatMap((g) => (g.rings ?? []).map((r) => r.from)))
        return Promise.resolve(Ok({ cell: 0.1, overcuts: [] }))
      },
    })
    await seen.generate()
    expect(rings).toHaveLength(4)
    for (const from of rings) expect(from).toBeCloseTo(5 - Math.SQRT2 - OVERCUT_SIDE, 6)
    // it must lift over the tab
    const aside = app({ wrong: shifted([2, 0, 0]), only: 'chamferMill' })
    expect((await aside.generate()).overcuts.length).toBeGreaterThan(0)
  })

  describe('a Line cut by a 90° V-bit', () => {
    const LINE = { paths: [{ segment: { start: ['20', '30'], end: ['80', '30'] } }], depth: '2' }
    /** `own`: the angle of the design's own tool. */
    const lined = async (own?: '60' | '90') => {
      let wide = ''
      const p = await planned([['line', LINE]], async (s) => {
        const add = async (name: string, angle: string) =>
          (
            (await s.run('library.tool.add', {
              values: libraryInput({
                ...flat6(),
                name,
                type: 'chamferMill',
                angle: deg(angle),
                fluteLength: len('5'),
              }),
            })) as { id: string }
          ).id
        const narrow = await add('V-bit 60', '60')
        wide = await add('V-bit 90 wide', '90')
        await s.run('design.operation.tool.set', {
          partId: s.partId,
          operationId: 'line1',
          tool: { kind: 'specific', toolLibraryItemId: own === '90' ? wide : narrow },
        })
      })
      if (own === '60') expect((await p.app().generate()).overcuts).toEqual([])
      await p.s.run('plan.tool.assign', {
        planId: p.planId,
        planOperationId: p.app().setups()[0]!.operations[0]!.id,
        toolLibraryItemId: wide,
      })
      const doc = structuredClone(p.s.d.doc) as typeof p.s.d.doc
      // a Line made with no V-bit in the library has none
      if (own === undefined) delete doc.plans[p.planId]!.design.part.operations[0]!.tool
      const generate = (o?: OvercutAppOptions) =>
        overcutApp(doc, p.s.library, p.planId, o).generate()
      return Object.assign(generate, { doc, planId: p.planId, library: p.s.library })
    }

    // the model draws a 60° groove whatever the design's tool is
    it.each([
      ['without a design tool: as wide as the plan’s cutter makes it', undefined],
      ['with a 90° design tool: as wide as that one', '90'],
    ] as const)('%s', async (_, own) => {
      const generate = await lined(own)
      expect(await generate()).toEqual({ failed: [], overcuts: [] })
      expect((await generate({ wrong: shifted([0, 0, -0.5]) })).overcuts).toHaveLength(1)
      expect((await generate({ wrong: ASIDE })).overcuts).toHaveLength(1)
    })

    it('with a 60° design tool is cut too wide', async () => {
      expect((await (await lined('60'))()).overcuts).toMatchObject([{ rule: 'part' }])
    })

    it('another design tool is another question, though the toolpath stays', async () => {
      const { doc, planId, library } = await lined('60')
      const without = structuredClone(doc) as typeof doc
      delete without.plans[planId]!.design.part.operations[0]!.tool
      const app = overcutApp(without, library, planId)
      expect(await app.generate()).toEqual({ failed: [], overcuts: [] })
      const setupId = doc.plans[planId]!.setups[0]!.id
      expectErrCode(await exportPlan(doc, planId, app.services, { setupId }), 'plan.overcut')
    })
  })

  it('an air pass cuts nothing', async () => {
    const p = await planned([pocket(5, RIM)])
    const app = p.app({ wrong: DEEP })
    expectErrCode(await app.export(), 'plan.overcut')
    const air = await app.export({ airPass: { lift: 30, lowLift: true } as never })
    expect(air.isOk() || air.unwrapErr().code !== 'plan.overcut').toBe(true)
  })
})

describe('the answer', () => {
  it('is made once: the list and the export after a generation compare nothing again', async () => {
    const app = (await planned([pocket(5, RIM), outline()])).app()
    await app.generate()
    app.listed()
    expectOk(await app.export())
    expect(app.tasks.filter((t) => t === 'plan.overcut')).toHaveLength(1)
  })

  it('Continue anyway: the program is written, the overcut among its warnings', async () => {
    const app = (await planned([pocket(5, RIM)])).app({ wrong: DEEP })
    expectErrCode(await app.export(), 'plan.overcut')
    const e = expectOk(await app.export({ acceptOvercut: true }))
    expect(e.warnings).toContainEqual(
      expect.objectContaining({ code: 'plan.overcut', severity: 'error' }),
    )
    // an answer to one program, not a setting
    expectErrCode(await app.export(), 'plan.overcut')
  })

  it('is pending while it is made, never clean; a cancelled export stops it', async () => {
    const signals: AbortSignal[] = []
    const never = new Promise<never>(() => undefined)
    const app = (await planned([pocket(5, RIM)])).app({
      measure: (_, signal) => {
        signals.push(signal)
        return never
      },
    })
    const control = new AbortController()
    const exported = app.export({ signal: control.signal })
    await expect.poll(() => signals.length).toBe(1)
    control.abort()
    expectErrCode(await exported, 'op.aborted')
    expect(signals[0]!.aborted).toBe(true)
    expect(app.listed()).toEqual([expect.objectContaining({ severity: 'info', rule: 'pending' })])
  })

  it('one that could not be made stops the export as an overcut does (DF1482)', async () => {
    const app = (await planned([pocket(5, RIM)])).app({
      measure: () => Promise.resolve(fail('op.timeout', 'gone')),
    })
    const failed = expect.objectContaining({ severity: 'error', rule: 'failed' })
    expect((await app.generate()).overcuts).toEqual([failed])
    expect(app.listed()).toEqual([failed])
    const e = expectErrCode(await app.export(), 'plan.overcut')
    expect(e.issues).toMatchObject([{ rule: 'failed' }])
    expect(expectOk(await app.export({ acceptOvercut: true })).warnings).toContainEqual(failed)
  })

  it('one that could not be made is made again, not kept with its program (PF3)', async () => {
    let gone = true
    const app = (await planned([pocket(5, RIM)])).app({
      measure: () =>
        Promise.resolve(gone ? fail('op.timeout', 'gone') : Ok({ overcuts: [] } as never)),
    })
    const accept = { acceptOvercut: true }
    expect(expectOk(await app.export(accept)).overcut).toBe('unknown')
    gone = false
    expect(expectOk(await app.export(accept)).overcut).toBe('none')
    expect(app.services.programs!.hits).toBe(0)
    // compared and clean: the same program whether an overcut would have been accepted or not
    expectOk(await app.export())
    expect(app.services.programs!.hits).toBe(1)
  })

  it('a part that cannot be evaluated is not a clean program (DF1482)', async () => {
    const app = (await planned([pocket(5, RIM)])).app()
    await app.generate()
    expectOk(await app.export())
    const error = new AppError('geometry.evaluation', 'the solid is empty', { where: 'test' })
    vi.spyOn(app.evaluations, 'planState').mockReturnValue({ status: 'failed', error })
    const failed = expect.objectContaining({
      severity: 'error',
      rule: 'failed',
      message: expect.stringMatching(/the part cannot be evaluated: the solid is empty/),
      params: expect.objectContaining({ part: 1 }),
    })
    expect((await app.generate()).overcuts).toEqual([failed])
    expect(app.listed()).toEqual([failed])
    expectErrCode(await app.export(), 'plan.overcut')
    expect(expectOk(await app.export({ acceptOvercut: true })).warnings).toContainEqual(failed)
  })

  it('a turned facing alone leaves the part evaluated and compared (DF1482)', async () => {
    const turned = { ...rect(50, 30, 40, 24, 3), rotation: '30 deg' }
    const facing: Feature = ['facing', { depth: '1', region: { shape: turned } }]
    const p = await planned([facing])
    const right = p.app()
    expect(await right.generate()).toMatchObject({ failed: [], overcuts: [] })
    expectOk(await right.export())
    const wrong = p.app({ wrong: smallerTool(1) })
    await wrong.generate()
    const e = expectErrCode(await wrong.export(), 'plan.overcut')
    expect(e.issues?.[0]?.rule).toBe('part')
  })
})

describe('Continue anyway on a real machine', () => {
  const serial = { target: 'serial' } as const
  const virtual = { target: 'virtual' } as const
  const by = (kind: 'ui' | 'agent' | 'automation' | 'cli') => ({ kind, id: 'x' })
  it('only the app window may answer it', () => {
    const yes = { acceptOvercut: true }
    for (const kind of ['agent', 'automation', 'cli'] as const) {
      const e = expectErrCode(
        acceptOvercutGate(serial as never, yes, by(kind), 'test'),
        'permission.denied',
      )
      expect(e.issues?.[0]?.rule).toBe('acceptOvercut')
      expectOk(acceptOvercutGate(virtual as never, yes, by(kind), 'test'))
      expectOk(acceptOvercutGate(serial as never, {}, by(kind), 'test'))
    }
    expectOk(acceptOvercutGate(serial as never, yes, by('ui'), 'test'))
  })
})

describe('a fixture project cuts nothing into its part', () => {
  it.each(['clamp-40', 'pre-pw8-design-roughing-plan'])('%s.dfyom', async (name) => {
    const { doc } = expectOk(loadProjectFilesReset(projectFiles(name)))
    const library = expectOk(await Library.open(createMemoryLibraryStorage()))
    const planIds = Object.keys(doc.plans)
    expect(planIds.length).toBeGreaterThan(0)
    for (const planId of planIds) {
      const app = overcutApp(doc, library, planId)
      expect(await app.generate()).toEqual({ failed: [], overcuts: [] })
      // compared, not left out
      expect(app.tasks).toContain('plan.overcut')
    }
  })
})
