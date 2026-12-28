// @module-tag heavy
// KE5 (hardening DF1261): the checks that Generate leaves on the toolpath lane answer the findings,
// the same as computed at once; and only for exactly their inputs.
// Spec: docs/architecture/workers.md#the-checks-of-new-toolpaths-ke5
import { afterEach, describe, expect, it, vi } from 'vitest'
import { fail, Ok, type AppResult } from '../../shared/result'
import { expectErrCode, expectOk } from '../../shared/testing/result'
import { createInProcessWorkers, type WorkerPort } from '../commands/jobs'
import { chamfer, pocket, rect } from '../design/edge-break.fixture'
import { loadManifold } from '../geometry/manifold'
import { deg, len } from '../library/library.fixture'
import { mill, vbitOnly, widened } from './chamfer-recut.fixture'
import { keptAnswers } from './kept-by-content'
import { laserHead } from './laser-marks.fixture'
import { planOf, rim, step, ui, type Features } from './left-out.fixture'
import { flat6 } from './plan.fixture'
import { clamps, machineInput, port, queryPlan } from './plan-queries.fixture'
import { roughTrialSteps } from './rough-suggestion'
import type { SetupCheckResult } from './setup-check'
import { tiltedPlan } from './tilted.fixture'

// how often a check ran at once instead of in a task (which trials there are is no check: DF1260)
const { atOnce } = vi.hoisted(() => ({
  atOnce: { count: 0 },
}))
const { isTrials } = vi.hoisted(() => ({ isTrials: { of: (_: unknown): boolean => false } }))
vi.mock('../workers/steps', async (original) => {
  const real = await original<typeof import('../workers/steps')>()
  return {
    ...real,
    finish: <T>(work: import('../workers/steps').Stepped<T>): T => {
      if (!isTrials.of(work)) atOnce.count++
      return real.finish(work)
    },
  }
})
// DF1592: whether a clamp is in the way of one touch-off spot is a question about a point, asked anew
vi.mock('./workholding/spot-clearance', async (original) => {
  const real = await original<typeof import('./workholding/spot-clearance')>()
  return {
    ...real,
    spotHit: (...args: Parameters<typeof real.spotHit>) => {
      const before = atOnce.count
      const hit = real.spotHit(...args)
      atOnce.count = before
      return hit
    },
  }
})
isTrials.of = (work) => work instanceof roughTrialSteps
afterEach(() => vi.restoreAllMocks())

interface Finding {
  readonly rule: string
  readonly severity: string
}
interface Answer {
  readonly warnings: readonly Finding[]
}

/** The answer as kept, how many checks it ran, and the same one with nothing kept. */
function asked(ask: () => unknown) {
  atOnce.count = 0
  const answer = ask() as Answer
  const ran = atOnce.count
  keptAnswers.on = false
  try {
    expect(answer).toEqual(ask())
  } finally {
    keptAnswers.on = true
  }
  return { ran, rules: answer.warnings.map((w) => w.rule), answer }
}

/** Runs `then` in place of the lane's answer to `plan.check` (each, or the first). */
function onCheck(
  workers: WorkerPort,
  then: (real: () => Promise<unknown>) => Promise<unknown>,
): { count: number } {
  const seen = { count: 0 }
  const run = workers.run.bind(workers) as (...a: unknown[]) => Promise<unknown>
  vi.spyOn(workers, 'run').mockImplementation(((task: { name: string }, ...rest: unknown[]) => {
    const real = () => run(task, ...rest)
    if (task.name !== 'plan.check') return real()
    seen.count++
    return then(real)
  }) as never)
  return seen
}

const SMALL = { pockets: 3, drills: 1, length: 200, width: 150 }

describe('the findings after Generate, from the lane', () => {
  it('a held plan with links, clamps and a holder', async () => {
    const p = await queryPlan(SMALL)
    const ask = () => p.query('plan.warning.list')
    ask()
    expect((await p.generate()).operations.every((o) => o.status === 'generated')).toBe(true)
    expect(asked(ask).ran).toBe(0)
    // low clamps in the way of the cuts
    await p.run('plan.workholding.set', {
      planId: p.planId,
      setupId: p.setupId,
      items: clamps('30', '75'),
    })
    await p.run('project.apply', {})
    await p.generate()
    const { ran, rules } = asked(ask)
    expect(ran).toBe(0)
    expect(rules.length).toBeGreaterThan(0)
  }, 120_000)

  it('a tiled setup: its floors with the range of the tool’s centre (DF1586)', async () => {
    const workers = createInProcessWorkers({ region2d: () => Ok(port), solids: loadManifold })
    const p = await queryPlan(SMALL, workers)
    const small = (await p.run('library.machine.add', {
      values: machineInput({ travel: { x: '130', y: '800', z: '150' } }),
    })) as { id: string }
    await p.run('plan.machine.set', { planId: p.planId, machineLibraryItemId: small.id })
    await p.run('plan.setup.update', {
      planId: p.planId,
      setupId: p.setupId,
      tiling: { axis: 'x', overlap: '40 mm', aids: 'holes' },
    })
    await p.run('project.apply', {})
    expect(p.d.doc.plans[p.planId]!.setups.length).toBeGreaterThan(1)
    const answers: AppResult<SetupCheckResult>[] = []
    onCheck(workers, async (real) => {
      const r = (await real()) as AppResult<SetupCheckResult>
      answers.push(r)
      return r
    })
    await p.generate()
    expect(answers).toHaveLength(p.d.doc.plans[p.planId]!.setups.length)
    for (const r of answers) expectOk(r)
  }, 120_000)

  it('several setups, one of them after a setup that failed (DF1317, DF1335)', async () => {
    const p = await planOf(
      [
        ['plane.set', { hinge: 'vMin', angle: '15°' }],
        pocket(8, rect(50, 20, 60, 30, 5)),
        pocket(3, rect(50, 20, 30, 12, 3), { on: 'stock.bottom' }),
        pocket(3, rect(50, 20, 30, 12, 3), { on: 'plane1' }),
      ],
      { mill: false, thickness: '30', tools: [{ ...flat6(), diameter: len('4') }] },
    )
    expect(p.d.doc.plans[p.planId]!.setups.length).toBeGreaterThan(2)
    const ask = () => p.query('plan.warning.list')
    await p.generate()
    const whole = asked(ask)
    expect(whole.ran).toBe(0)
    expect(whole.rules).not.toContain('earlierUnknown')

    const q = await planOf(
      [
        pocket(8, rect(50, 20, 60, 30, 5)),
        pocket(3, rect(50, 20, 30, 12, 3), { on: 'stock.bottom' }),
      ],
      { mill: false, thickness: '30', tools: [{ ...flat6(), diameter: len('4') }] },
    )
    const run = q.workers.run.bind(q.workers)
    vi.spyOn(q.workers, 'run').mockImplementation((task, input, ctl) =>
      task.name === 'toolpath.generate' && JSON.stringify(input).includes('"pocket2"')
        ? Promise.resolve(fail('geometry.evaluation', 'no rings'))
        : run(task, input, ctl),
    )
    expect((await q.generate()).some((o) => o.status === 'failed')).toBe(true)
    expect(asked(() => q.query('plan.warning.list')).rules).toContain('earlierUnknown')
  }, 120_000)

  it('a chamfer cut again after its run (DF1314), one for certain and one unsure', async () => {
    for (const [base, edge, w, tool, rule, evaluated] of [
      [step, 'profile1', ['2', '3.2'], '6', 'cutIntoMaterial'],
      // the part is not evaluated: no edges known
      [[rim], 'pocket1', ['1.5', '2.6'], '4', 'recutUnsure', false],
      [[rim], 'pocket1', ['2', '3.6'], '6', undefined],
    ] as [Features, string, [string, string], string, string | undefined, boolean?][]) {
      const { p } = await widened(base, [edge, {}], w, tool, { evaluated: evaluated ?? true })
      await p.generate()
      const { ran, rules } = asked(() => p.query('plan.warning.list'))
      expect(ran).toBe(0)
      const found = rules.filter((r) => r === 'cutIntoMaterial' || r === 'recutUnsure')
      expect(found).toEqual(rule === undefined ? [] : [rule])
    }
  }, 180_000)

  it('a Line cut again longer after its run (DF1315), and a changed run mark', async () => {
    const line = (x: string) => [{ segment: { start: ['20', '20'], end: [x, '30'] } }]
    const p = await planOf(
      [
        pocket(6, { kind: 'rectangle', center: ['30', '25'], length: '40', width: '30' }),
        [
          'line',
          {
            paths: line('40'),
            depth: '0.5',
            on: 'pocket1.floor',
          },
        ],
      ],
      { mill: false, tools: [flat6(), { ...mill('6'), angle: deg('60'), fluteLength: len('6') }] },
    )
    await p.program(true)
    const dispatch = async (name: string, args: object) =>
      expectOk(await p.d.dispatch(name, args, ui))
    const edit = async (values: object) => {
      await dispatch('design.line.update', {
        partId: p.partId,
        operationId: 'line1',
        ...values,
      })
      await dispatch('project.apply', {})
    }
    await dispatch('design.part.update', {
      partId: p.partId,
      alreadyCut: ['line1'],
      cutByRun: p.planId,
    })
    // longer, through the pocket's wall
    await edit({ paths: line('60') })
    const ask = () => p.query('plan.warning.list')
    await p.generate()
    const recut = asked(ask)
    expect(recut.ran).toBe(0)
    expect(recut.rules).toContain('cutIntoMaterial')
    // the mark changes while the lane checks: its answer is not for this plan
    const seen = onCheck(p.workers, async (real) => {
      const r = await real()
      await dispatch('design.part.update', { partId: p.partId, alreadyCut: [] })
      return r
    })
    await edit({ depth: '0.8' })
    await p.generate()
    expect(seen.count).toBeGreaterThan(0)
    asked(ask)
  }, 120_000)

  it('a chamfer before the cut that lowers its edge (DF1337)', async () => {
    const p = await planOf(
      [
        pocket(2, rect(50, 28, 80, 46, 3), { on: 'stock.top' }),
        pocket(8, rect(50, 25, 40, 20, 3)),
        chamfer('pocket2', {}, '0.8'),
      ],
      { mill: false, tools: [mill('8')] },
    )
    await vbitOnly(p)
    const ops = p.d.doc.plans[p.planId]!.setups[0]!.operations
    await p.run('plan.operation.move', {
      planOperationId: ops.find((o) => o.designOperationIds[0] === 'pocket1')!.id,
      toIndex: ops.length - 1,
    })
    await p.evaluate()
    await p.generate()
    const { ran, rules } = asked(() => p.query('plan.warning.list'))
    expect(ran).toBe(0)
    expect(rules).toContain('cutTooDeep')
  }, 120_000)

  it('a tilted setup under the truth of the earlier ones, with a holder and a laser', async () => {
    const p = await tiltedPlan({
      cover: true,
      inner: true,
      side: true,
      holder: { preset: 'er11' },
      laser: laserHead({ offset: { x: len('-30'), y: len('0') }, focusBelowNose: len('25') }),
    })
    const { jobId } = (await p.run('plan.toolpath.generate', { planId: p.planId })) as {
      jobId: string
    }
    expectOk(await p.d.job(jobId).unwrap().result)
    const ask = () => expectOk(p.d.query('plan.warning.list', { planId: p.planId }, p.ui)).value
    expect(asked(ask).ran).toBe(0)
  }, 120_000)
})

describe('an answer of the lane that does not fit', () => {
  it('another flatness of the stock while the lane checks, and its undo (DF1331)', async () => {
    const p = await planOf(
      [
        pocket(3, rect(20, 30, 20, 20, 3), { on: 'stock.top' }),
        pocket(3, rect(80, 30, 20, 20, 3), { on: 'stock.top' }),
      ],
      { mill: false, tools: [mill('4')] },
    )
    const flatness = async (f: string) => {
      const stock = { flatness: f }
      expectOk(await p.d.dispatch('design.part.update', { partId: p.partId, stock }, ui))
      expectOk(await p.d.dispatch('project.apply', {}, ui))
    }
    const setupId = p.d.doc.plans[p.planId]!.setups[0]!.id
    // 1.2 mm over the top: enough over a flat one, not over one 0.5 mm higher
    const heights = { retractHeight: '1 mm', clearanceHeight: '1.2 mm', clampHeight: '0 mm' }
    await p.run('plan.setup.update', { setupId, ...heights })
    await flatness('0.5')
    const ask = () => p.query('plan.warning.list')
    const seen = onCheck(p.workers, async (real) => {
      const r = await real()
      await flatness('0.1')
      return r
    })
    await p.generate()
    expect(seen.count).toBe(1)
    const flat = asked(ask)
    expect(flat.ran).toBeGreaterThan(0)
    expect(flat.rules).not.toContain('travelOverRawTop')
    for (let k = 0; k < 2; k++) expectOk(await p.d.dispatch('history.undo', {}, ui))
    const uneven = asked(ask)
    expect(uneven.ran).toBe(0)
    expect(uneven.rules).toContain('travelOverRawTop')
  }, 120_000)

  const start = async () => {
    const p = await queryPlan(SMALL)
    return { p, ask: () => p.query('plan.warning.list') }
  }

  it('is not used after an edit meanwhile, and used again after its undo', async () => {
    const { p, ask } = await start()
    const seen = onCheck(p.services.workers, async (real) => {
      const r = await real()
      await p.run('plan.workholding.set', {
        planId: p.planId,
        setupId: p.setupId,
        items: clamps('30', '75'),
      })
      return r
    })
    await p.generate()
    expect(seen.count).toBe(1)
    const edited = asked(ask)
    // a changed clamp raises the clearance: the toolpaths are to generate again
    await p.run('history.undo', {})
    const back = asked(ask)
    expect(back.ran).toBe(0)
    expect(back.answer).not.toEqual(edited.answer)
  }, 120_000)

  it.each([
    ['times out', () => Promise.resolve(fail('op.timeout', 'too long'))],
    ['crashes', () => Promise.resolve(fail('internal.unexpected', 'the worker died'))],
  ])(
    'a task that %s is logged; the findings compute what is missing',
    async (_, broken) => {
      const { p, ask } = await start()
      const seen = onCheck(p.services.workers, broken)
      const { operations } = await p.generate()
      expect(operations.every((o) => o.status === 'generated')).toBe(true)
      expect(seen.count).toBe(1)
      expect(p.log.at('warn')).toHaveLength(1)
      expect(asked(ask).ran).toBeGreaterThan(0)
    },
    120_000,
  )

  it('an aborted job keeps nothing of it', async () => {
    const { p, ask } = await start()
    onCheck(p.services.workers, async (real) => {
      const r = await real()
      await p.run('job.abort', { jobId: await started })
      return r
    })
    const started = p
      .run('plan.toolpath.generate', { planId: p.planId })
      .then((r) => (r as { jobId: string }).jobId)
    expectErrCode(await p.d.job(await started).unwrap().result, 'op.aborted')
    expect(asked(ask).ran).toBeGreaterThan(0)
  }, 120_000)

  it('the export checks by itself, whatever the lane said', async () => {
    const p = await planOf(
      [
        pocket(2, rect(50, 28, 80, 46, 3), { on: 'stock.top' }),
        pocket(8, rect(50, 25, 40, 20, 3)),
        chamfer('pocket2', {}, '0.8'),
      ],
      { mill: false, tools: [mill('8')] },
    )
    await vbitOnly(p)
    const ops = p.d.doc.plans[p.planId]!.setups[0]!.operations
    await p.run('plan.operation.move', {
      planOperationId: ops.find((o) => o.designOperationIds[0] === 'pocket1')!.id,
      toIndex: ops.length - 1,
    })
    await p.evaluate()
    const seen = onCheck(p.workers, async (real) =>
      ((await real()) as AppResult<SetupCheckResult>).map((r) => ({
        ...r,
        material: { ok: true as const, value: { hits: [], engagements: [], standing: [] } },
      })),
    )
    await p.generate()
    expect(seen.count).toBe(1)
    expect((await p.exported()).unwrapErr().issues[0]).toMatchObject({ rule: 'cutTooDeep' })
  }, 120_000)
})
