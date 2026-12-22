// RE4: a chamfer the part does not have, or whose toolpath cannot follow it yet, never blocks a
// plan: from the design to the exported program it has no toolpath, no tool error and no line, only
// its finding; everything else is generated and exported as in a plan without it.
// Spec: docs/modes/edge-chamfers.md#chamfers-a-plan-does-not-cut
import { describe, expect, it } from 'vitest'
import { Ok } from '../../shared/result'
import { expectErrCode, expectOk } from '../../shared/testing/result'
import { createDispatcher } from '../commands/dispatcher'
import { createInProcessWorkers } from '../commands/jobs'
import { createAppRegistry } from '../commands/registry'
import { fakeClock, fakeIds, uiSource } from '../commands/testing'
import { testStock } from '../design/design.fixture'
import { chamfer, pocket, rect, region2d } from '../design/edge-break.fixture'
import { createEvaluationScheduler } from '../design/evaluation'
import { loadManifold } from '../geometry/manifold'
import { deg, len, libraryInput } from '../library/library.fixture'
import type { ExportFiles } from '../post/plan-export'
import { createToolpathCache } from '../toolpath/cache'
import type { PlanWarning } from './checks'
import { flat6, planSetup } from './plan.fixture'

const ui = uiSource()
const CHAMFER = 'edgeBreak1_edge1'
type Outcome = { planOperationId: string; status: string }
type Features = [string, object][]

const rim = pocket(5, rect(50, 30, 40, 20, 3))
const step: Features = [
  ['facing', { depth: '0.4' }],
  pocket(6, rect(15, 30, 30, 80, 3), { on: 'facing1.floor' }),
  ['profile', { side: 'outside', slotWidth: '6.3', shape: rect(50, 30, 80, 40) }],
]
const on = (levelFrom: string, [kind, args]: [string, object]): [string, object] => [
  kind,
  { ...args, levelFrom },
]
const slope = (angle: number): Features => [
  ['plane.set', { hinge: 'uMin', angle: `${angle}°` }],
  ['pocket', { depth: '0', slope: 'plane1', shape: rect(8, 30, 16.2, 70, 3) }],
  ['pocket', { depth: '17', shape: rect(8, 30, 10, 20, 3) }],
]

/** A plan of a part made of `features`, in an app with (or without) the part's evaluation. */
async function planOf(features: Features, { evaluated = true, mill = true } = {}) {
  const s = await planSetup({ part: false, stock: testStock('20'), services: { region2d } })
  if (mill)
    await s.run('library.tool.add', {
      values: libraryInput({
        ...flat6(),
        name: 'Chamfer 12',
        type: 'chamferMill',
        diameter: len('12'),
        angle: deg('90'),
        fluteLength: len('8'),
      }),
    })
  for (const [kind, args] of features)
    await s.run(kind.includes('.') ? `design.${kind}` : `design.${kind}.add`, {
      partId: s.partId,
      ...args,
    })
  await s.run('project.apply', {})
  const planId = await s.create({ machineLibraryItemId: s.machineId })
  const workers = createInProcessWorkers({ region2d: () => Ok(region2d), solids: loadManifold })
  const evaluations = createEvaluationScheduler({ workers, clock: fakeClock(0), region2d })
  const written: string[] = []
  const files: ExportFiles = {
    write(target, text) {
      written.push(text)
      return Promise.resolve(Ok({ filePath: target }))
    },
  }
  const d = createDispatcher({
    registry: expectOk(createAppRegistry()),
    doc: s.d.doc,
    revision: s.d.revision,
    ids: fakeIds(),
    services: {
      workers,
      region2d,
      library: s.library,
      toolpaths: createToolpathCache(),
      exportFiles: files,
      ...(evaluated ? { evaluations } : {}),
    },
  })
  evaluations.attach(d)
  const query = (name: string, args: object = {}) =>
    expectOk(d.query(name, { planId, ...args }, ui)).value
  const run = async (name: string, args: object = {}) =>
    expectOk(await d.dispatch(name, { planId, ...args }, ui)).value
  return {
    d,
    planId,
    query,
    run,
    /** The plan operation that has the chamfer. */
    op: () =>
      d.doc.plans[planId]!.setups.flatMap((x) => x.operations).find((o) =>
        o.designOperationIds.includes(CHAMFER),
      )!,
    evaluate: async () =>
      expectOk(await evaluations.evaluatePlan(planId, new AbortController().signal)),
    /** The operations' outcomes. */
    async generate() {
      const { jobId } = (await run('plan.toolpath.generate')) as { jobId: string }
      const done = await d.job(jobId).unwrap().result
      return (expectOk(done) as { operations: Outcome[] }).operations
    },
    async export() {
      const setups = d.doc.plans[planId]!.setups
      for (const x of setups)
        await run('plan.export', { setupId: x.id, target: `/out/${written.length}.nc` })
      return written.splice(0)
    },
    findings: () => (query('plan.warning.list') as { warnings: PlanWarning[] }).warnings,
  }
}
/** Without the lines that name the time of the export. */
const moves = (texts: string[]) => texts.map((t) => t.replace(/\(.*\)/g, ''))

const CASES: [rule: string, title: string, features: Features][] = [
  ['gone', 'its edge is cut away', [rim, pocket(5, rect(50, 30, 60, 40, 3)), chamfer('pocket1')]],
  [
    'level',
    'none of its edge lies on the surface under On',
    [...step, on('stock.top', chamfer('profile1'))],
  ],
  [
    'at',
    'the picked stretch is gone',
    [
      rim,
      chamfer('pocket1', {
        at: { face: 'stock.top', ends: ['pocket2.wall[1]', 'pocket1.wall[1]'] },
      }),
    ],
  ],
  ['steep', 'its edge is too steep', [...slope(45), chamfer('pocket2', { sides: [0] })]],
  [
    'failed',
    'its bevel cannot be made',
    [
      step[0]!,
      pocket(6, rect(6, 30, 12, 80, 3), { on: 'facing1.floor' }),
      step[2]!,
      chamfer('profile1', {}, '3'),
    ],
  ],
  [
    'sides',
    'its picked sides are gone',
    [
      ['profile', { side: 'outside', slotWidth: '6.3', shape: rect(50, 30, 80, 40, 3) }],
      chamfer('profile1', { sides: [0] }),
      ['profile.update', { operationId: 'profile1', shape: rect(50, 30, 80, 40) }],
      rim,
    ],
  ],
  ['slope', 'its edge climbs', [...slope(20), chamfer('pocket2', { sides: [0] }, '2')]],
  ['step', 'its edge has a step', [...step, chamfer('profile1')]],
  [
    'height',
    'a cut from a side face lowered all of its edge',
    [
      rim,
      pocket(20, rect(50, 22, 60, 10, 3), { on: 'stock.side[0]' }),
      chamfer('pocket1', { sides: [0] }),
    ],
  ],
  [
    'more',
    'only a stretch of its side is picked',
    [
      rim,
      pocket(5, rect(50, 45, 10, 20, 3)),
      chamfer('pocket1', {
        at: { face: 'stock.top', ends: ['pocket1.corner[2]', 'pocket2.wall[1]'] },
      }),
    ],
  ],
]

describe('a chamfer that is not cut (RE4)', () => {
  it.each(CASES)('%s: %s', async (rule, _title, features) => {
    const p = await planOf([...features, pocket(3, rect(92, 52, 10, 10, 3))])
    const op = p.op()
    expect(op).toBeDefined()
    const operations = await p.generate()
    expect(operations.map((o) => o.planOperationId)).not.toContain(op.id)
    expect(operations.map((o) => o.status)).not.toContain('failed')
    expect(operations.length).toBeGreaterThan(0)
    expect(p.query('plan.toolpath.get', { planOperationId: op.id })).toMatchObject({
      toolpath: null,
      stale: false,
    })
    // still listed, with that finding and no other
    const listed = p.query('plan.operation.list') as { operations: { id: string }[] }
    expect(listed.operations.map((o) => o.id)).toContain(op.id)
    const own = p.findings().filter((w) => w.planOperationId === op.id)
    expect(own.map((w) => [w.code, w.severity, w.rule])).toEqual([
      ['plan.edgeBreak', 'warning', rule],
    ])
    expect(p.findings().filter((w) => w.severity === 'error')).toEqual([])
    // the program is the one of the plan without it
    const program = await p.export()
    await p.run('plan.update', { disabled: ['edgeBreak1'] })
    expect(p.op()).toBeUndefined()
    expect(moves(program)).toEqual(moves(await p.export()))
  })

  it('without a tool for it there is no tool error', async () => {
    const p = await planOf([...CASES[0]![2], pocket(3, rect(92, 52, 10, 10, 3))], { mill: false })
    const { id } = p.op()
    // until the part is evaluated it is checked like any other
    expect(p.findings().map((w) => [w.planOperationId, w.severity])).toContainEqual([id, 'error'])
    await p.evaluate()
    expect(p.findings().filter((w) => w.planOperationId === id)).toMatchObject([{ rule: 'gone' }])
    expect(p.findings().filter((w) => w.severity === 'error')).toEqual([])
    expect(await p.export()).toHaveLength(1)
  })

  it('a setup with nothing else says why it has no program; the other one exports', async () => {
    const ends = ['stock.side[0]', 'pocket1.wall[1]']
    const p = await planOf([rim, chamfer('stock.bottom', { at: { face: 'stock.bottom', ends } })])
    const setups = p.d.doc.plans[p.planId]!.setups
    expect(setups).toHaveLength(2)
    const own = setups.find((x) => x.operations.includes(p.op()))!
    for (const x of setups) {
      const args = { planId: p.planId, setupId: x.id, target: '/out/a.nc' }
      const r = await p.d.dispatch('plan.export', args, ui)
      if (x === own)
        expect(expectErrCode(r, 'plan.check')).toMatchObject({
          message: expect.stringMatching(/cuts nothing/) as string,
        })
      else expectOk(r)
    }
    expect(p.findings().filter((w) => w.severity === 'error')).toEqual([])
  })

  it('a stretch the toolpath passes over is said; the rest is cut', async () => {
    const p = await planOf([
      rim,
      pocket(20, rect(50, 22, 60, 10, 3), { on: 'stock.side[0]' }),
      chamfer('pocket1'),
    ])
    const operations = await p.generate()
    expect(operations.find((o) => o.planOperationId === p.op().id)?.status).toBe('generated')
    expect(p.findings().filter((w) => w.code === 'plan.edgeBreak')).toMatchObject([
      { rule: 'partly', params: { sharp: 34, of: 114.8 } },
    ])
  })

  it('on a gentle slope with rounded corners the toolpath leaves the bevel of the design', async () => {
    const angle = 10
    const p = await planOf([
      ['plane.set', { hinge: 'uMin', angle: `${angle}°` }],
      ['pocket', { depth: '0', slope: 'plane1', shape: rect(9, 30, 18.2, 70, 3) }],
      ['profile', { side: 'outside', slotWidth: '6.3', shape: rect(9, 30, 12, 30, 3) }],
      chamfer('profile1', { sides: [0, 4] }),
    ])
    const state = await p.evaluate()
    expect(state.evaluation?.breaks).toMatchObject([{ bevel: 'runs' }])
    expect(state.evaluation?.breaks[0]?.uncut).toBeUndefined()
    await p.generate()
    const { toolpath } = p.query('plan.toolpath.get', { planOperationId: p.op().id }) as {
      toolpath: { passes: { moves: { to?: number[] }[] }[] }
    }
    const ends = toolpath.passes.flatMap((x) => x.moves.flatMap((m) => (m.to ? [m.to] : [])))
    const tips = ends
      .slice(1)
      .flatMap((to, i) =>
        Array.from({ length: 50 }, (_, k) =>
          to.map((v, j) => ends[i]![j]! + ((v - ends[i]![j]!) * k) / 50),
        ),
      )
    // the front side runs along y = 15, d into the part; the face lies at −x · tan 10°
    const t = Math.tan((angle * Math.PI) / 180)
    const g = Math.sqrt(1 - t * t)
    const at = (x: number, d: number) =>
      Math.min(...tips.map((q) => q[2]! + Math.hypot(q[0]! - x, q[1]! - 15 - d)))
    for (const x of [7, 8, 9, 10])
      for (const d of [0, 0.2, 0.4])
        expect(Math.abs(at(x, d) - (-x * t - (0.5 - d) * g))).toBeLessThan(0.02)
  })

  it('a chamfer whose edge is there is cut as before, evaluated or not', async () => {
    const features: Features = [rim, chamfer('pocket1')]
    const program = await (await planOf(features)).export()
    expect(program).toEqual(await (await planOf(features, { evaluated: false })).export())
  })
})
