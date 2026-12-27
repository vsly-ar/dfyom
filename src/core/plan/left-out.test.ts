// RE4: a chamfer the part does not have, or whose toolpath cannot follow it yet, never blocks a
// plan: from the design to the exported program it has no toolpath, no tool error and no line, only
// its finding; everything else is generated and exported as in a plan without it. RE6: the edges a
// chamfer breaks in the plan's input, its order and its mark.
// Spec: docs/modes/edge-chamfers.md#chamfers-a-plan-does-not-cut
import { describe, expect, it, vi } from 'vitest'
import { AppError } from '../../shared/errors/app-error'
import { expectErrCode, expectOk } from '../../shared/testing/result'
import { chamfer, noBevelAt, pocket, rect, region2d } from '../design/edge-break.fixture'
import type { EvaluationService } from '../design/evaluation'
import type { EdgeBreakResult } from '../geometry/edge-break-bevels'
import { loadManifold } from '../geometry/manifold'
import type { Vec3 } from '../geometry/model'
import type { PlanWarning } from './checks'
import { planOperationInputs } from './inputs'
import { awaitMachinedDoc, machinedDoc, machinedPlan } from './left-out'
import { CHAMFER, on, planOf, rim, step, ui, type Features } from './left-out.fixture'

/** On the bevel of the rim's front side. */
const RIM_FRONT: Vec3 = [50, 19.9, -0.1]

/** Without the lines that name the time of the export. */
const moves = (texts: string[]) => texts.map((t) => t.replace(/\(.*\)/g, ''))

/** A stock just thick enough (mm): fewer levels, the same edges (DF1541). */
const THIN = '12'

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
  // (a short slope: its generation tries several depths and widths, DF1159, DF1177)
  [
    'steep',
    'its edge is too steep',
    [
      ['plane.set', { hinge: 'uMin', angle: '45°' }],
      ['pocket', { depth: '0', slope: 'plane1', shape: rect(4, 30, 8.2, 12, 3) }],
      ['pocket', { depth: '9', shape: rect(4, 30, 6.4, 8, 3) }],
      chamfer('pocket2', { sides: [0] }),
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
]

describe('a chamfer that is not cut (RE4)', () => {
  const leftOut = async (rule: string, features: Features, solids = loadManifold) => {
    const p = await planOf([...features, pocket(3, rect(92, 52, 10, 10, 3))], {
      solids,
      thickness: THIN,
    })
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
  }
  const slow = (rule: string) => rule === 'steep'
  it.each(CASES.filter(([rule]) => !slow(rule)))('%s: %s', (rule, _title, features) =>
    leftOut(rule, features),
  )
  it('failed: its bevel cannot be made', () =>
    leftOut('failed', [rim, chamfer('pocket1', { sides: [0] })], async () =>
      (await loadManifold()).map((k) => noBevelAt(k, RIM_FRONT)),
    ))
  // the slope's own passes, generated twice
  it.each(CASES.filter(([rule]) => slow(rule)))(
    '%s: %s',
    { tags: ['heavy'] },
    (rule, _title, features) => leftOut(rule, features),
  )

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

  it('on a gentle slope with rounded corners the toolpath leaves the bevel of the design', async () => {
    const angle = 10
    const p = await planOf([
      ['plane.set', { hinge: 'uMin', angle: `${angle}°` }],
      ['pocket', { depth: '0', slope: 'plane1', shape: rect(9, 30, 18.2, 36, 3) }],
      ['profile', { side: 'outside', slotWidth: '6.3', shape: rect(9, 30, 12, 20, 3) }],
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
        Array.from({ length: 1000 }, (_, k) =>
          to.map((v, j) => ends[i]![j]! + ((v - ends[i]![j]!) * k) / 1000),
        ),
      )
    // the front side runs along y = 20, d into the part; the face lies at −x · tan 10°
    const t = Math.tan((angle * Math.PI) / 180)
    const g = Math.sqrt(1 - t * t)
    const at = (x: number, d: number) =>
      Math.min(...tips.map((q) => q[2]! + Math.hypot(q[0]! - x, q[1]! - 20 - d)))
    for (const x of [7, 8, 9, 10])
      for (const d of [0, 0.2, 0.4])
        expect(Math.abs(at(x, d) - (-x * t - (0.5 - d) * g))).toBeLessThan(0.02)
  })

  it('a part that cannot be made is a clear failure, and only where there are chamfers', async () => {
    const broken = new AppError('geometry.evaluation', 'the solid is empty', {
      where: 'evaluatePart',
      data: { operation: 'pocket2' },
    })
    const evaluations = {
      planState: () => ({ status: 'failed' as const, error: broken }),
    } as unknown as EvaluationService
    const features: Features = [rim, pocket(3, rect(92, 52, 10, 10, 3))]
    const [bevelled, plain] = [
      await planOf([...features, chamfer('pocket1')]),
      await planOf(features),
    ]
    const read = (p: typeof plain) =>
      awaitMachinedDoc(p.d.doc, p.planId, { evaluations }, new AbortController().signal)
    const failure = expectErrCode(await read(bevelled), 'geometry.evaluation')
    expect(failure.message).toMatch(/cannot be made at Pocket 2 \(pocket2\).*the solid is empty/)
    expect(expectOk(await read(plain))).toBe(plain.d.doc)
  })

  it('a part that cannot be evaluated is said by the list, generate and export (DF1293)', async () => {
    const p = await planOf([rim])
    const partFailed = (w: readonly { code: string }[] = []) =>
      w.filter((x) => x.code === 'plan.partFailed')
    const answers = async () => {
      const { jobId } = (await p.run('plan.toolpath.generate')) as { jobId: string }
      const made = expectOk(await p.d.job(jobId).unwrap().result) as {
        operations: { status: string }[]
        warnings?: PlanWarning[]
      }
      const out = (await p.run('plan.export', { target: '/out/a.nc' })) as {
        warnings: PlanWarning[]
      }
      return { made, listed: p.findings(), exported: out.warnings }
    }
    const good = await answers()
    expect(good.made).not.toHaveProperty('warnings')
    expect(partFailed([...good.listed, ...good.exported])).toEqual([])

    const error = new AppError('geometry.evaluation', 'the solid is empty', {
      where: 'evaluatePart',
      data: { operation: 'pocket1' },
    })
    vi.spyOn(p.evaluations, 'planState').mockReturnValue({ status: 'failed', error })
    const bad = await answers()
    // never a gate: the toolpaths follow the design's values
    expect(bad.made.operations.map((o) => o.status)).toEqual(['cached'])
    const finding = {
      code: 'plan.partFailed',
      severity: 'warning',
      message: expect.stringMatching(/cannot be evaluated at .*\(pocket1\): the solid is empty/),
      params: { operation: 'pocket1', error: 'the solid is empty' },
    }
    for (const w of [bad.made.warnings, bad.listed, bad.exported])
      expect(partFailed(w)).toMatchObject([finding])
  })

  it('a chamfer whose edge is there is cut as before, evaluated or not', async () => {
    const features: Features = [rim, chamfer('pocket1')]
    const program = await (await planOf(features)).export()
    expect(program).toEqual(await (await planOf(features, { evaluated: false })).export())
  })
})

describe('the edges in the plan (RE6)', () => {
  const inputs = (p: Awaited<ReturnType<typeof planOf>>) => {
    const { evaluations } = p
    const doc = machinedDoc(p.d.doc, p.planId, { evaluations })
    return new Map(
      expectOk(planOperationInputs(doc, p.planId, undefined, region2d)).map((i) => [
        i.planOperationId,
        i,
      ]),
    )
  }

  it('the edges a chamfer breaks are its input; moved, they outdate it and nothing else', async () => {
    const p = await planOf([rim, chamfer('pocket1')])
    const { evaluation } = await p.evaluate()
    const before = inputs(p)
    const own = p.op().id
    expect(before.get(own)?.edges?.get(CHAMFER)).toHaveLength(8)
    const other = [...before.keys()].find((id) => id !== own)!
    expect(before.get(other)?.edges).toBeUndefined()

    const [result] = evaluation!.breaks
    const read = (breaks: readonly EdgeBreakResult[]) => {
      // a plan object of its own, as after any edit of the plan
      const doc = p.d.doc
      const plans = { ...doc.plans, [p.planId]: { ...doc.plans[p.planId]! } }
      const planState = () => ({ status: 'done' as const, evaluation: { ...evaluation!, breaks } })
      const evaluations = { planState } as unknown as EvaluationService
      const view = machinedDoc({ ...doc, plans }, p.planId, { evaluations })
      const all = expectOk(planOperationInputs(view, p.planId, undefined, region2d))
      return (id: string) => all.find((i) => i.planOperationId === id)!.inputHash
    }
    const moved = (dz: number) =>
      result!.runs!.map((r) => ({
        ...r,
        points: r.points.map(([u, v, z]) => [u, v, z + dz] as const),
      }))
    // evaluated again, the same edges to a rounding: the toolpath stays
    expect(read([{ ...result!, runs: moved(1e-6) }])(own)).toBe(before.get(own)!.inputHash)
    const lower = read([{ ...result!, runs: moved(-0.1) }])
    expect(lower(own)).not.toBe(before.get(own)!.inputHash)
    expect(lower(other)).toBe(before.get(other)!.inputHash)
  })

  it('a chamfer before the pocket that lowers its edge has a warning', async () => {
    const p = await planOf([
      rim,
      pocket(3, rect(50, 50, 80, 30, 3)),
      chamfer('pocket1', { sides: [0] }),
    ])
    await p.evaluate()
    const rules = () =>
      p.findings().flatMap((w) => (w.code === 'plan.edgeBreak' ? [[w.rule, w.severity]] : []))
    expect(rules()).toEqual([])
    const own = p.op().id
    await p.run('plan.operation.move', { planOperationId: own, toIndex: 1 })
    expect(p.d.doc.plans[p.planId]!.setups[0]!.operations.map((o) => o.id)[1]).toBe(own)
    expect(rules()).toEqual([])
    const q = await planOf([
      rim,
      pocket(3, rect(50, 35, 80, 50, 3)),
      ['pocket.update', { operationId: 'pocket1', depth: '8' }],
      chamfer('pocket1'),
    ])
    await q.evaluate()
    await q.run('plan.operation.move', { planOperationId: q.op().id, toIndex: 1 })
    const found = q.findings().filter((w) => w.rule === 'beforeWall')
    expect(found).toMatchObject([
      { severity: 'warning', planOperationId: q.op().id, params: { later: 'Pocket 2' } },
    ])
  })

  it('a chamfer marked as cut stays when its edge is cut away afterwards', async () => {
    const p = await planOf([rim, chamfer('pocket1')])
    const own = p.op().id
    const { partId } = p
    const design = async (name: string, args: object) =>
      expectOk(await p.d.dispatch(name, args, ui))
    await design('design.part.update', { partId, alreadyCut: ['edgeBreak1'], cutByRun: p.planId })
    await design('design.pocket.add', { partId, ...pocket(5, rect(50, 30, 60, 40, 3))[1] })
    await design('project.apply', {})
    const { evaluation } = await p.evaluate()
    expect(evaluation!.breaks).toHaveLength(1)
    const shown = machinedPlan(p.d.doc.plans[p.planId]!, [CHAMFER])
    expect(shown).toBe(p.d.doc.plans[p.planId])
    expect(p.op().id).toBe(own)
    const operations = await p.generate()
    expect(operations.map((o) => o.planOperationId)).toContain(own)
  })

  it.each([
    ['on its loops: only the difference', [rim, chamfer('pocket1')], true, true],
    ['over a step: only the difference', [...step, chamfer('profile1')], true, true],
    // DF1167: without the run's edges nothing says where the old bevel stands
    ['on its loops, edges not known: in full', [rim, chamfer('pocket1')], false, false],
    ['over a step, edges not known: in full', [...step, chamfer('profile1')], false, false],
  ] as [string, Features, boolean, boolean][])(
    'a chamfer widened after a run cut it, %s',
    async (_, features, known, credited) => {
      const p = await planOf(features, { thickness: THIN })
      if (known) await p.program(true)
      else await p.generate()
      const { partId } = p
      const design = async (name: string, args: object) =>
        expectOk(await p.d.dispatch(name, args, ui))
      await design('design.part.update', { partId, alreadyCut: ['edgeBreak1'], cutByRun: p.planId })
      await design('design.edgeBreak.update', { partId, featureId: 'edgeBreak1', width: '0.8' })
      await design('project.apply', {})
      await p.evaluate()
      expect(inputs(p).get(p.op().id)?.materials?.has(CHAMFER) ?? false).toBe(credited)
    },
  )
})
