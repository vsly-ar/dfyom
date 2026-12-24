// @module-tag heavy
// DF1279: the note on an adaptive pass over twice as slow as the plain passes: both times as
// generated, what its fix gives, and that an edit computes nothing for it.
// Spec: docs/plans/proposal-adaptive-clearing.md#slower-than-the-plain-passes-df1279
import { describe, expect, it } from 'vitest'
import { Ok } from '../../shared/result'
import { expectOk } from '../../shared/testing/result'
import { createInProcessWorkers } from '../commands/jobs'
import { nodeRegion2d } from '../geometry/2d/testing/node-wasm'
import { createToolpathCache } from '../toolpath/cache'
import type { Toolpath } from '../toolpath/model'
import type { PlanWarning } from './checks'
import { planOperationInputs } from './inputs'
import { loadPlan } from './plan'
import { addRoughPass, opsOf, planSetup } from './plan.fixture'
import { plainTrials } from './slow-adaptive'

const port = nodeRegion2d()

type Setup = Awaited<ReturnType<typeof planSetup>>

/** A plan of what `draw` adds to a 120 × 90 × 12 board (walnut unless said), and its jobs. */
async function board(
  draw: (s: Setup) => Promise<void>,
  material: 'hardwood' | 'aluminum' = 'hardwood',
) {
  const cache = createToolpathCache()
  const s = await planSetup({
    part: false,
    services: {
      region2d: port,
      toolpaths: cache,
      workers: createInProcessWorkers({ region2d: () => Ok(port) }),
    },
    stock: {
      name: 'Walnut',
      shape: 'block' as const,
      length: '120',
      width: '90',
      thickness: '12',
      material: { name: material, class: material },
    },
  })
  await draw(s)
  await s.run('project.apply', {})
  const planId = await s.create({ machineLibraryItemId: s.machineId })
  const inputs = () => expectOk(planOperationInputs(s.d.doc, planId, undefined, port))
  return {
    s,
    planId,
    cache,
    inputs,
    ops: () => opsOf(s.plan(planId)),
    update: (planOperationId: string, passes: object[]) =>
      s.run('plan.operation.update', { planId, planOperationId, passes }),
    generate: async () => {
      const { jobId } = (await s.run('plan.toolpath.generate', { planId })) as { jobId: string }
      expectOk(await s.d.job(jobId).unwrap().result)
    },
    /** The generated time of a machining-view operation. */
    seconds: (planOperationId: string) =>
      (s.query('plan.toolpath.get', { planId, planOperationId }) as { toolpath: Toolpath }).toolpath
        .stats.estimatedSeconds,
    notes: () =>
      (s.query('plan.warning.list', { planId }) as { warnings: PlanWarning[] }).warnings.filter(
        (w) => w.rule === 'adaptiveSlower',
      ),
  }
}

const profile = async (s: Setup) => {
  await s.run('design.profile.add', {
    partId: s.partId,
    shape: {
      kind: 'rectangle',
      center: ['60', '45'],
      length: '40',
      width: '25',
      cornerRadius: '4',
    },
    side: 'outside',
    slotWidth: '7',
  })
}
const pocket =
  (x: string, depth = '6') =>
  (s: Setup) =>
    s.run('design.pocket.add', {
      partId: s.partId,
      shape: {
        kind: 'rectangle',
        center: [x, '45'],
        length: '40',
        width: '30',
        cornerRadius: '4',
      },
      depth,
    })

/** What the note's fix sends (`finding-fixes.ts`). */
const back = (type: string) => ({
  type,
  params: { clearing: null },
  feeds: { overrides: { stepdown: null, stepover: null, feedRate: null } },
})

describe('adaptiveSlower (DF1279)', () => {
  it('a widened roughing profile: both generated times, and the fix gives the one promised', async () => {
    const x = await board(profile)
    const id = x.ops()[0]!.id
    const rough = await addRoughPass(x.s, x.planId, [id], true)
    // an entered stepdown fit for the bounded engagement goes with it
    await x.update(id, [
      {
        id: rough,
        params: { clearing: 'adaptive' },
        feeds: { overrides: { stepdown: '3', stepover: '1' } },
      },
    ])
    expect(x.notes()).toEqual([]) // nothing generated yet
    await x.generate()
    const [note, ...more] = x.notes()
    expect(more).toEqual([])
    expect(note).toMatchObject({
      severity: 'info',
      planOperationId: id,
      field: 'passes.rough.clearing',
      params: { width: 1, depth: 3, diameter: 6 },
    })
    const p = note!.params as Record<string, number>
    expect(p['before']).toBe(Math.round(x.seconds(`${id}_rough`)))
    expect(p['before']! / p['seconds']!).toBeGreaterThan(2)
    // the trial is no plan of the document
    expect(Object.keys(x.s.d.doc.plans)).toEqual([x.planId])
    await x.update(id, [back('rough')])
    expect(x.notes()).toEqual([])
    await x.generate()
    expect(Math.round(x.seconds(`${id}_rough`))).toBe(p['seconds'])
    const plain = x.inputs().find((i) => i.planOperationId === `${id}_rough`)!
    expect(plain.feeds.fields.stepdown.unwrap().value).toBeCloseTo(p['stepdown']!, 3)
    expect(x.notes()).toEqual([])
  }, 240_000)

  it('a pocket nearly as fast says nothing; at a small load entered by hand it does', async () => {
    const x = await board(async (s) => void (await pocket('60')(s)))
    const id = x.ops()[0]!.id
    const set = (overrides: object) =>
      x.update(id, [{ type: 'clear', params: { clearing: 'adaptive' }, feeds: { overrides } }])
    await set({})
    await x.generate()
    expect(x.notes()).toEqual([])
    await set({ stepover: '0.4', stepdown: '1' })
    await x.generate()
    const [note] = x.notes()
    expect(note).toMatchObject({
      planOperationId: id,
      field: 'clearing',
      params: { pass: 'clear' },
    })
    await x.update(id, [back('clear')])
    await x.generate()
    expect(Math.round(x.seconds(id))).toBe(note!.params['seconds'])
  }, 240_000)

  it.each([
    ['dogbones', 'aluminum', { clearance: '0.3' }],
    ['T-bones', 'hardwood', { kind: 'tbone', clearance: '0.9' }],
  ] as const)(
    'a pocket relieved by %s, in %s: noted, and the fix gives the time promised',
    async (_name, material, reliefs) => {
      const x = await board(
        async (s) =>
          void (await s.run('design.pocket.add', {
            partId: s.partId,
            shape: {
              kind: 'rectangle',
              center: ['60', '45'],
              length: '25',
              width: '20',
              cornerRadius: '0',
            },
            depth: '6',
            reliefs,
          })),
        material,
      )
      const id = x.ops()[0]!.id
      await x.update(id, [{ type: 'clear', params: { clearing: 'adaptive' } }])
      await x.generate()
      // cut adaptively, its reliefs by the offset run (DF1322)
      expect(x.cache.get(x.inputs()[0]!.inputHash)!.adaptiveUnused).toBeUndefined()
      const [note, ...more] = x.notes()
      expect(more).toEqual([])
      expect(note).toMatchObject({ planOperationId: id, field: 'clearing' })
      expect(note!.params['before']).toBe(Math.round(x.seconds(id)))
      await x.update(id, [back('clear')])
      await x.generate()
      expect(Math.round(x.seconds(id))).toBe(note!.params['seconds'])
      expect(x.notes()).toEqual([])
    },
    240_000,
  )

  it('in a shared pass only the operation compared is cut plain, what is cut before it stays', async () => {
    const x = await board(async (s) => {
      await pocket('30')(s)
      await pocket('88')(s)
    })
    const [a, b] = x.ops().map((o) => o.id) as [string, string]
    const pass = () =>
      x.s
        .plan(x.planId)
        .setups.flatMap((s) => s.passes)
        .find((p) => p.type === 'clear')!
    if (pass().targets.length === 1) await x.update(b, [{ type: 'clear', join: pass().id }])
    expect(pass().targets).toHaveLength(2)
    await x.update(a, [{ type: 'clear', params: { clearing: 'adaptive' } }])
    await x.s.run('plan.toolpath.generate', { planId: x.planId, planOperationIds: [a] })
    await x.generate()
    // compared already with the job: made again on a cache without it
    const cache = createToolpathCache()
    const inputs = x.inputs()
    for (const i of inputs)
      cache.set(x.planId, i.planOperationId, i.inputHash, { ...x.cache.get(i.inputHash)! })
    const trials = plainTrials(x.s.d.doc, x.planId, cache, inputs, undefined)
    expect(trials.map((t) => t.planOperationId)).toEqual([a, b])
    const t = trials[1]!
    const plan = expectOk(loadPlan(t.doc, t.trialPlanId, 'test'))
    expect(plan.operations.map((o) => o.id)).toEqual([a, b])
    const trial = expectOk(planOperationInputs(t.doc, t.trialPlanId, undefined, port))
    expect(trial[0]!.inputHash).toBe(inputs[0]!.inputHash)
    expect(trial[1]!.strategy).not.toMatchObject({ clearing: 'adaptive' })
  }, 240_000)
})
