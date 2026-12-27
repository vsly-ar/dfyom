// @module-tag heavy
// TP5: the note that separate regions cut level by level take longer than one after the other:
// both times as generated, what its fix gives, and no word where the walls are thin or nothing
// holds them. Spec: docs/modes/rough-suggestion.md#region-by-region-tp5
import { describe, expect, it } from 'vitest'
import { Ok } from '../../shared/result'
import { expectOk } from '../../shared/testing/result'
import { createInProcessWorkers } from '../commands/jobs'
import { nodeRegion2d } from '../geometry/2d/testing/node-wasm'
import { createToolpathCache } from '../toolpath/cache'
import type { Toolpath } from '../toolpath/model'
import type { PlanWarning } from './checks'
import { planOperationInputs } from './inputs'
import { opsOf, planSetup } from './plan.fixture'
import { regionTrials } from './region-order'

const port = nodeRegion2d()

/** A honeycomb of 12 mm cells `gap` apart on an 80 × 50 × 12 aluminium plate, planned. */
async function honeycomb(gap: string, how: { depth: string } | { through: true }) {
  const cache = createToolpathCache()
  const s = await planSetup({
    part: false,
    services: {
      region2d: port,
      toolpaths: cache,
      workers: createInProcessWorkers({ region2d: () => Ok(port) }),
    },
    stock: {
      name: 'Plate',
      shape: 'block' as const,
      length: '80',
      width: '50',
      thickness: '12',
      material: { name: 'aluminum', class: 'aluminum' as const },
    },
  })
  await s.run('design.pattern.add', {
    partId: s.partId,
    name: 'Honeycomb',
    lattice: 'hex',
    cell: {
      kind: 'polygon',
      sides: '6',
      diameter: '12',
      across: 'flats',
      cornerRadius: '3.5',
      rotation: '30',
    },
    spacing: { gap },
    margin: '5',
    ...how,
  })
  await s.run('project.apply', {})
  const planId = await s.create({ machineLibraryItemId: s.machineId })
  const id = opsOf(s.plan(planId))[0]!.id
  const inputs = () => expectOk(planOperationInputs(s.d.doc, planId, undefined, port))
  return {
    s,
    planId,
    id,
    generate: async () => {
      const { jobId } = (await s.run('plan.toolpath.generate', { planId })) as { jobId: string }
      expectOk(await s.d.job(jobId).unwrap().result)
    },
    update: (passes: object[]) =>
      s.run('plan.operation.update', { planId, planOperationId: id, passes }),
    seconds: () =>
      (s.query('plan.toolpath.get', { planId, planOperationId: id }) as { toolpath: Toolpath })
        .toolpath.stats.estimatedSeconds,
    trials: () => regionTrials(s.d.doc, planId, cache, inputs(), port),
    notes: () =>
      (s.query('plan.warning.list', { planId }) as { warnings: PlanWarning[] }).warnings.filter(
        (w) => w.rule === 'regionFaster',
      ),
  }
}

describe('regionFaster (TP5)', () => {
  it('thick walls: both generated times, and the fix gives the one promised', async () => {
    const x = await honeycomb('3', { depth: '4' })
    // many levels, as the calculator has them in aluminium: many ways between the cells
    await x.update([{ type: 'clear', feeds: { overrides: { stepdown: '0.25' } } }])
    expect(x.notes()).toEqual([]) // nothing generated yet
    await x.generate()
    const [note, ...more] = x.notes()
    expect(more).toEqual([])
    expect(note).toMatchObject({ severity: 'info', planOperationId: x.id, field: 'order' })
    const p = note!.params as Record<string, number>
    expect(p['before']).toBe(Math.round(x.seconds()))
    expect(p['seconds']! / p['before']!).toBeLessThan(0.9)
    // the trial is no plan of the document, and the plan keeps its order until the user says so
    expect(Object.keys(x.s.d.doc.plans)).toEqual([x.planId])
    // compared once: an edit only looks it up
    expect(x.trials()).toEqual([])
    await x.update([{ type: 'clear', params: { order: 'region' } }])
    await x.generate()
    expect(Math.round(x.seconds())).toBe(p['seconds'])
    expect(x.notes()).toEqual([])
  }, 120_000)

  it('no word where a wall is thin for its height, or the cells go through', async () => {
    for (const x of [
      await honeycomb('0.9', { depth: '4' }), // 1:4.4
      await honeycomb('3', { through: true }),
    ]) {
      await x.update([{ type: 'clear', feeds: { overrides: { stepdown: '0.25' } } }])
      await x.generate()
      expect(x.seconds()).toBeGreaterThan(30)
      expect(x.trials()).toEqual([])
      expect(x.notes()).toEqual([])
    }
  }, 120_000)
})
