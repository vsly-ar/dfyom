// @module-tag heavy
// OP5 (DF1177): auto mode clears a flat pocket with the stepdown and stepover that are soonest at
// the rated force, proven on generated toolpaths; entered values and presets stay.
// Spec: docs/plans/proposal-optimal-paths.md#flat-pockets-by-time-df1177
import { describe, expect, it } from 'vitest'
import { Ok } from '../../../shared/result'
import { expectOk } from '../../../shared/testing/result'
import { createInProcessWorkers } from '../../commands/jobs'
import { equalForceStepdown } from '../../feeds-speeds/formulas'
import { createToolpathCache } from '../../toolpath/cache'
import { evaluateOperation } from '../evaluate'
import { loadPlanDTO } from '../plan'
import { slopeTrials } from '../slope-suggestion'
import { port, sloped } from './slope.fixture'

interface Field {
  readonly value: number
  readonly source: string
}
type Material = 'aluminum' | 'hardwood'

/** One flat pocket in an 80 × 50 stock, cleared adaptively in auto mode. */
async function pocket(
  shape: { length: string; width: string; depth: string; center?: [string, string] },
  material: Material = 'aluminum',
) {
  const x = await sloped(
    [{ center: ['40', '25'], ...shape }],
    [],
    undefined,
    {
      region2d: port,
      toolpaths: createToolpathCache(undefined, () => false),
      workers: createInProcessWorkers({ region2d: () => Ok(port) }),
    },
    { name: 'Test', class: material },
  )
  const id = x.ops().at(-1)!.id
  const clear = (feeds: object, params: object = {}) =>
    x.update(id, {
      passes: [{ type: 'clear', params: { clearing: 'adaptive', ...params }, feeds }],
    })
  await clear({ auto: true })
  const feeds = () =>
    (
      x.s.query('plan.operation.list', { planId: x.planId }) as {
        operations: { id: string; feeds: Record<'stepdown' | 'stepover' | 'feedRate', Field> }[]
      }
    ).operations.find((o) => o.id === id)!.feeds
  const evaluated = () => {
    const plan = expectOk(loadPlanDTO(x.s.plan(x.planId), 'mm', 'test'))
    return evaluateOperation(
      plan,
      plan.operations.find((o) => o.id === id)!,
    )
  }
  const choice = () => evaluated().feedsInput.unwrap().slopePair
  const rival = () => evaluated().slopeRival
  const seconds = () => x.toolpath(id).stats.estimatedSeconds
  return { ...x, id, clear, feeds, choice, rival, seconds }
}

describe('a flat pocket’s pair by time (DF1177)', () => {
  it.each([
    [{ length: '40', width: '30', depth: '6' }, 'aluminum'],
    [{ length: '14', width: '14', depth: '4' }, 'aluminum'],
    // open at the stock's edge
    [{ length: '40', width: '30', depth: '6', center: ['40', '12'] }, 'aluminum'],
    [{ length: '40', width: '30', depth: '12' }, 'hardwood'],
  ] as const)(
    '%o in %s is generated quicker than at the calculator’s own pair',
    async (s, m) => {
      const x = await pocket(s as never, m)
      const chosen = x.choice()
      expect(chosen?.flat).toBe(true)
      const { stepdown, stepover } = x.feeds()
      expect(stepover.source).toBe('calculator')
      const now = x.seconds()
      const own = x.rival()!
      expect(own.kind).toBe('own')
      // the same mean force at most
      const force = (ap: number, ae: number) => ap / equalForceStepdown(1, ae / 6)
      expect(force(stepdown.value, stepover.value)).toBeLessThanOrEqual(
        force(own.values.stepdown! + 0.001, own.values.stepover!) * 1.001,
      )
      await x.clear({
        overrides: {
          stepdown: String(own.values.stepdown),
          stepover: String(own.values.stepover),
        },
      })
      expect(x.choice()).toBeUndefined()
      expect(now).toBeLessThan(x.seconds())
    },
    120_000,
  )

  it('entered values stay, and passes both ways keep the calculator’s pair', async () => {
    const x = await pocket({ length: '40', width: '30', depth: '6' })
    await x.clear({ auto: true, overrides: { stepover: '0.7' } })
    expect(x.feeds().stepover).toMatchObject({ value: 0.7, source: 'override' })
    expect(x.choice()).toBeUndefined()
    await x.clear({ auto: true, overrides: { feedRate: '700' } })
    expect(x.choice()).toBeUndefined()
    await x.clear({ auto: true }, { clearing: null })
    expect(x.choice()).toBeUndefined()
  }, 120_000)

  it('a proven preset’s pair stays; the quicker one is said only after both are generated', async () => {
    const x = await pocket({ length: '40', width: '30', depth: '6' })
    const { id: preset } = (await x.s.run('library.cuttingPreset.add', {
      values: {
        name: 'Mine',
        passType: 'clear',
        provenance: 'proven',
        toolType: 'flatEndMill',
        diameter: '6 mm',
        fluteCount: 2,
        materialClass: 'aluminum',
        vc: 280,
        fz: 0.006,
        plunge: 0.25,
        ap: 0.3,
        ae: 0.09,
      },
    })) as { id: string }
    await x.clear({ preset })
    expect(x.feeds().stepover).toMatchObject({ value: 0.54, source: 'preset' })
    expect(x.choice()).toBeUndefined()
    const notes = () => x.warnings().filter((w) => w.rule === 'pairFaster')
    expect(notes()).toEqual([])
    expect(slopeTrials(x.s.d.doc, x.planId)).toMatchObject([{ flat: true, planOperationId: x.id }])
    const { jobId } = (await x.s.run('plan.toolpath.generate', { planId: x.planId })) as {
      jobId: string
    }
    expectOk(await x.s.d.job(jobId).unwrap().result)
    const [note] = notes()
    const p = note!.params as Record<string, number>
    expect(p['stepover']).toBeGreaterThan(0.54)
    expect(p['seconds']).toBeLessThanOrEqual(0.9 * p['before']! + 1)
    expect(note!.message).not.toContain('slope')
  }, 120_000)
})
