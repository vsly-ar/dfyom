// @module-tag heavy
// DF1143: the note on a slow entered stepdown: its scaled time against the generated one.
// Spec: docs/modes/plan-v0.1.md#a-slow-stepdown-df1143
import { describe, expect, it } from 'vitest'
import { Ok } from '../../shared/result'
import { expectOk } from '../../shared/testing/result'
import { createInProcessWorkers } from '../commands/jobs'
import { createToolpathCache } from '../toolpath/cache'
import { port, sloped, vbit } from './passes/slope.fixture'

type Pocket = Parameters<typeof sloped>[0][number]
type Material = 'aluminum' | 'hardwood'

/** The last pocket's clearing with its automatic stepdown, through the app's own job and cache. */
async function pocket(pockets: readonly Pocket[], material: Material, clearing: string | null) {
  const x = await sloped(
    [...pockets],
    [vbit('6', '90°')],
    undefined,
    {
      region2d: port,
      toolpaths: createToolpathCache(undefined, () => false),
      workers: createInProcessWorkers({ region2d: () => Ok(port) }),
    },
    { name: 'Test', class: material },
  )
  const id = x.ops().at(-1)!.id
  const set = (stepdown?: number) =>
    x.update(id, {
      passes: [
        {
          type: 'clear',
          params: { clearing },
          feeds: {
            auto: true,
            ...(stepdown === undefined ? {} : { overrides: { stepdown: String(stepdown) } }),
          },
        },
      ],
    })
  const generate = async () => {
    const args = { planId: x.planId }
    const { jobId } = (await x.s.run('plan.toolpath.generate', args)) as { jobId: string }
    expectOk(await x.s.d.job(jobId).unwrap().result)
  }
  /** The generated time (s), each operation after the ones before it. */
  const seconds = () => x.chain(true).find((o) => o.id === id)!.tp.stats.estimatedSeconds
  const notes = () => x.warnings().filter((w) => w.rule === 'slowStepdown')
  await set()
  const list = x.s.query('plan.operation.list', { planId: x.planId }) as {
    operations: { id: string; feeds: Record<string, { value: number }> }[]
  }
  const auto = list.operations.find((o) => o.id === id)!.feeds['stepdown']!.value
  return { id, tool: x.ids[0]!, update: x.update, set, generate, seconds, notes, auto }
}

const FLAT: Pocket = { center: ['40', '25'], length: '40', width: '30', depth: '6' }
const SLOPE: Pocket = { ...FLAT, length: '50', width: '12', depth: '0.5', angle: '30°' }
const AFTER: readonly Pocket[] = [
  { center: ['40', '36'], length: '90', width: '12.02', depth: '14' },
  { center: ['40', '26'], length: '90', width: '8', depth: '0.5', angle: '45°' },
]

describe('slowStepdown (DF1143)', () => {
  it.each([
    ['flat, offset', [FLAT], 'aluminum', null],
    ['flat, adaptive', [FLAT], 'aluminum', 'adaptive'],
    ['flat, offset', [FLAT], 'hardwood', null],
    ['flat, adaptive', [FLAT], 'hardwood', 'adaptive'],
    ['sloped, offset', [SLOPE], 'aluminum', null],
    ['sloped, adaptive', [SLOPE], 'aluminum', 'adaptive'],
    ['sloped, beside a deeper pocket', AFTER, 'aluminum', null],
  ] as const)(
    '%s %o %s %s: both times near the generated ones',
    async (_name, pockets, material, clearing) => {
      const x = await pocket(pockets, material, clearing)
      const auto = x.seconds()
      await x.set(Math.round((x.auto / 4) * 1000) / 1000)
      expect(x.notes()).toEqual([]) // nothing generated yet: no time to compare
      await x.generate()
      const [note, ...more] = x.notes()
      expect(more).toEqual([])
      expect(note).toMatchObject({ severity: 'info', field: 'stepdown', planOperationId: x.id })
      const p = note!.params as { stepdown: number; seconds: number; before: number }
      expect(p.stepdown).toBeCloseTo(x.auto, 2)
      const now = x.seconds()
      expect(Math.abs(p.before - now) / now).toBeLessThan(0.1)
      expect(p.seconds / auto).toBeGreaterThan(0.75)
      // rather too long than too short: an adaptive pass over a slope counts its slot values
      expect(p.seconds / auto).toBeLessThan(clearing === 'adaptive' ? 1.7 : 1.5)
    },
    120_000,
  )

  // OP4 (DF1153): the automatic cut takes this slope in one deep layer, then up in fine steps
  it('a slope the automatic cut takes from its low end up: never promises too short a time', async () => {
    const x = await pocket(
      [
        { center: ['40', '36'], length: '90', width: '12.02', depth: '3.92' },
        { center: ['40', '26'], length: '90', width: '8', depth: '0.5', angle: '20°' },
      ],
      'hardwood',
      'adaptive',
    )
    expect(x.auto).toBeGreaterThan(2) // the layer, not the fine step
    const auto = x.seconds()
    await x.set(0.1)
    await x.generate()
    const [note] = x.notes()
    const p = note!.params as { stepdown: number; seconds: number }
    expect(p.stepdown).toBeCloseTo(x.auto, 2)
    expect(p.seconds / auto).toBeGreaterThan(0.75)
  }, 120_000)

  it('names the pass with its own tool that has the entry', async () => {
    const x = await pocket([FLAT], 'aluminum', null)
    const rough = (overrides: object) =>
      x.update(x.id, {
        passes: [{ type: 'rough', tool: x.tool, feeds: { auto: true, overrides } }],
      })
    await rough({ stepdown: '0.05' })
    await x.generate()
    expect(x.notes()).toMatchObject([
      { planOperationId: x.id, field: 'passes.rough.stepdown', severity: 'info' },
    ])
    // the fix (`finding-fixes.ts`): the entry reset
    await rough({ stepdown: null })
    await x.generate()
    expect(x.notes()).toEqual([])
  }, 120_000)

  it('says nothing for an automatic, a nearly as fast or a deeper stepdown, nor for a short pass', async () => {
    const x = await pocket([FLAT], 'aluminum', null)
    for (const k of [undefined, 0.75, 1.5]) {
      await x.set(k === undefined ? undefined : Math.round(x.auto * k * 1000) / 1000)
      await x.generate()
      expect(x.notes(), String(k)).toEqual([])
    }
    const small = await pocket(
      [{ ...FLAT, length: '10', width: '10', depth: '2' }],
      'hardwood',
      null,
    )
    await small.set(Math.round((small.auto / 4) * 1000) / 1000)
    await small.generate()
    expect(small.notes()).toEqual([])
  }, 120_000)
})
