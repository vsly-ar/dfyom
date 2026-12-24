// @module-tag heavy
// DF1325: `plan.adaptiveUnused` on a profile set to adaptive clearing and cut by its offset passes:
// the reason, the slot width with room to turn (true: a slot that wide is cut adaptively, one just
// under it is not), and the way back.
// Spec: docs/plans/proposal-adaptive-clearing.md#slots-that-fall-back-whole-df1325
import { describe, expect, it } from 'vitest'
import { Ok } from '../../shared/result'
import { expectOk } from '../../shared/testing/result'
import { createInProcessWorkers } from '../commands/jobs'
import { nodeRegion2d } from '../geometry/2d/testing/node-wasm'
import { libraryInput } from '../library/library.fixture'
import { createToolpathCache } from '../toolpath/cache'
import type { PlanWarning } from './checks'
import { planOperationInputs } from './inputs'
import { addRoughPass, flat6, opsOf, planSetup } from './plan.fixture'

const port = nodeRegion2d()

const rect = (length: string, width: string, cornerRadius = '4') => ({
  kind: 'rectangle',
  center: ['60', '45'],
  length,
  width,
  cornerRadius,
})
const line = { kind: 'named', shapeId: 'shape1', center: ['60', '45'] }

/** One profile on an aluminium board, set to adaptive (its roughing, with `rough`), generated. */
async function made(profile: object, o: { rough?: true; owner?: true } = {}) {
  const cache = createToolpathCache()
  const s = await planSetup({
    part: false,
    services: {
      region2d: port,
      toolpaths: cache,
      workers: createInProcessWorkers({ region2d: () => Ok(port) }),
    },
    stock: {
      name: 'Aluminium',
      shape: 'block' as const,
      length: '120',
      width: '90',
      thickness: '12',
      material: { name: '6061', class: 'aluminum' as const },
    },
  })
  const { id: tool } = (await s.run('library.tool.add', {
    values: libraryInput({ ...flat6(), name: 'Plain 6', presets: [] }),
  })) as { id: string }
  await s.run('design.shape.add', {
    partId: s.partId,
    items: [
      {
        kind: 'path',
        closed: false,
        start: ['0', '0'],
        segments: [{ kind: 'line', to: ['60', '0'] }],
      },
    ],
  })
  await s.run('design.profile.add', {
    partId: s.partId,
    depth: '3',
    tool: { kind: 'specific', toolLibraryItemId: tool },
    ...profile,
  })
  await s.run('project.apply', {})
  const planId = await s.create({ machineLibraryItemId: s.machineId })
  const id = opsOf(s.plan(planId))[0]!.id
  const update = (passes: object[]) =>
    s.run('plan.operation.update', { planId, planOperationId: id, passes })
  const rough = o.rough === true ? await addRoughPass(s, planId, [id], true) : undefined
  await update([
    {
      ...(rough === undefined || o.owner === true ? { type: 'profile' } : { id: rough }),
      params: { clearing: 'adaptive' },
    },
  ])
  const generate = async () => {
    const { jobId } = (await s.run('plan.toolpath.generate', { planId })) as { jobId: string }
    expectOk(await s.d.job(jobId).unwrap().result)
  }
  await generate()
  const warnings = () =>
    (s.query('plan.warning.list', { planId }) as { warnings: PlanWarning[] }).warnings
  return {
    id,
    update,
    generate,
    notes: () => warnings().filter((w) => w.code === 'plan.adaptiveUnused'),
    codes: () => warnings().map((w) => w.code),
    toolpaths: () =>
      expectOk(planOperationInputs(s.d.doc, planId, undefined, port)).map((i) =>
        cache.get(i.inputHash)!,
      ),
  }
}

describe('a profile set to adaptive, cut by offset passes (DF1325)', () => {
  it.each([
    ['outside', { shape: rect('40', '30'), side: 'outside' }],
    ['inside', { shape: rect('60', '50'), side: 'inside' }],
    ['on', { shape: rect('50', '40', '10'), side: 'on' }],
    ['open', { shape: line, side: 'on' }],
  ])(
    'too narrow, %s: named with a width that is cut adaptively',
    async (_name, profile) => {
      const narrow = await made({ ...profile, slotWidth: '9' })
      const [note, ...more] = narrow.notes()
      expect(more).toEqual([])
      const slot = note!.params['slot'] as number
      expect(note).toMatchObject({
        severity: 'info',
        planOperationId: narrow.id,
        field: 'clearing',
        rule: 'narrow',
        params: { pass: 'profile' },
      })
      expect(note!.message).toContain('is set to adaptive clearing but cut by offset passes')
      expect(note!.message).toContain(`a slot ${slot} mm wide has room`)
      expect(slot).toBeGreaterThan(12)
      expect(slot).toBeLessThan(13.5)
      const wide = await made({ ...profile, slotWidth: String(slot) })
      expect(wide.toolpaths()[0]!.adaptiveFallbacks).toBeUndefined()
      expect(wide.notes()).toEqual([])
      // the way back: the offset passes, and no note
      await narrow.update([{ type: 'profile', params: { clearing: null } }])
      expect(narrow.notes()).toEqual([])
      await narrow.generate()
      expect(narrow.notes()).toEqual([])
    },
    240_000,
  )

  it('a straight slot just under that width still falls back', async () => {
    const x = await made({ shape: line, side: 'on', slotWidth: '9' })
    const slot = x.notes()[0]!.params['slot'] as number
    const under = await made({ shape: line, side: 'on', slotWidth: String(slot - 0.2) })
    expect(under.notes()).toMatchObject([{ rule: 'narrow', params: { slot } }])
  }, 120_000)

  it('an opening too small for any slot: no width', async () => {
    const x = await made({ shape: rect('30', '11', '4'), side: 'inside', slotWidth: '9' })
    expect(x.notes()).toMatchObject([{ rule: 'narrow' }])
    expect(x.notes()[0]!.params).not.toHaveProperty('slot')
  }, 120_000)

  it('a roughing slot not widened is noted on its pass; the profile finishing after it, as cleared', async () => {
    const step = { shape: rect('40', '30'), side: 'outside', slotWidth: '9', depth: '3' }
    const rough = await made(step, { rough: true })
    expect(rough.notes()).toMatchObject([
      { rule: 'narrow', planOperationId: rough.id, field: 'passes.rough.clearing' },
    ])
    const owner = await made(step, { rough: true, owner: true })
    expect(owner.notes()).toMatchObject([{ rule: 'cleared', field: 'clearing' }])
  }, 240_000)
})
