// Spec: docs/architecture/persistence.md#open (PW4 scoped plan reset): a plan of an earlier version
// fails the load alone with plan.incompatible; with resetPlans only that plan is reset (rebuilt
// with default passes, else recreated from its part, else removed), the design and the other
// plans load unchanged.
import { describe, expect, it } from 'vitest'
import { expectErrCode, expectOk } from '../../shared/testing/result'
import { planSetup } from '../plan/plan.fixture'
import { PlanDtoSchema } from '../plan/plan.dto'
import {
  docToFiles,
  isIncompatibleProject,
  loadProjectFiles,
  loadProjectFilesReset,
} from './layout'

async function project(o: { asBefore?: boolean } = {}) {
  const s = await planSetup()
  const keep = await s.create({ name: 'Keep' })
  const old = await s.create({ name: 'Old' })
  // DF988: a reset plan gets the default passes of a plan it already was, not a new plan's facing
  // finish (docs/modes/plan-v0.1.md#a-face-that-stays-df988): the test part's facing as before it
  if (o.asBefore === true)
    for (const setup of s.plan(old).setups)
      for (const floor of setup.passes.filter((p) => p.type === 'floor'))
        await s.run('plan.operation.update', {
          planId: old,
          planOperationId: floor.targets[0]!.op,
          passes: [
            { type: 'clear', params: { pattern: null } },
            { type: 'floor', remove: true },
          ],
        })
  const files = new Map(expectOk(docToFiles(s.d.doc)))
  return { s, keep, old, files }
}

/** The plan file as an earlier version wrote it: flat strategy, no setup passes. */
function oldShape(text: string): string {
  const plan = JSON.parse(text) as {
    setups: { passes?: unknown; operations: Record<string, unknown>[] }[]
  }
  for (const setup of plan.setups) {
    delete setup.passes
    for (const op of setup.operations) {
      op['strategy'] = { direction: 'conventional' }
      op['overrides'] = {}
    }
  }
  return JSON.stringify(plan)
}

describe('scoped plan reset', () => {
  it('a plan of an earlier version fails alone (plan.incompatible), naming it', async () => {
    const { old, files } = await project()
    files.set(`plans/${old}.json`, oldShape(files.get(`plans/${old}.json`)!))
    const e = expectErrCode(loadProjectFiles(files), 'plan.incompatible')
    expect(isIncompatibleProject(e)).toBe(false)
    expect(e.frames.find((f) => f.data?.['plans'] !== undefined)?.data?.['plans']).toEqual([
      { planId: old, name: 'Old' },
    ])
  })

  it('with resetPlans only that plan is rebuilt with default passes; the rest is unchanged', async () => {
    const { s, keep, old, files } = await project({ asBefore: true })
    const before = s.d.doc
    files.set(`plans/${old}.json`, oldShape(files.get(`plans/${old}.json`)!))
    const { doc, reset } = expectOk(loadProjectFilesReset(files, undefined, { resetPlans: true }))
    expect(reset).toEqual([{ planId: old, name: 'Old', outcome: 'rebuilt' }])
    expect(doc.parts).toEqual(before.parts)
    expect(doc.plans[keep]).toEqual(before.plans[keep])
    // the rebuilt plan: its setups and operations as they were, default passes
    expect(doc.plans[old]).toEqual(before.plans[old])
    expect(PlanDtoSchema.safeParse(doc.plans[old]).success).toBe(true)
  })

  it('a plan that doesn’t parse otherwise is recreated from its part, same id and name', async () => {
    const { s, old, files } = await project()
    files.set(
      `plans/${old}.json`,
      JSON.stringify({ id: old, name: 'Old', design: { partId: s.partId }, setups: 'broken' }),
    )
    const { doc, reset } = expectOk(loadProjectFilesReset(files, undefined, { resetPlans: true }))
    expect(reset).toEqual([{ planId: old, name: 'Old', outcome: 'recreated' }])
    const plan = doc.plans[old]!
    expect(plan.id).toBe(old)
    expect(plan.name).toBe('Old')
    expect(plan.setups.flatMap((x) => x.passes).length).toBeGreaterThan(0)
  })

  it('a plan whose part is gone is removed', async () => {
    const { old, files } = await project()
    files.set(
      `plans/${old}.json`,
      JSON.stringify({ id: old, name: 'Old', design: { partId: 'x' } }),
    )
    const { doc, reset } = expectOk(loadProjectFilesReset(files, undefined, { resetPlans: true }))
    expect(reset).toEqual([{ planId: old, name: 'Old', outcome: 'removed' }])
    expect(doc.plans[old]).toBeUndefined()
  })

  it('a project that doesn’t load stays project.incompatible (the whole-file reset)', async () => {
    const { files } = await project()
    files.set('project.json', JSON.stringify({ name: 'P', unitSystem: 'furlong' }))
    const e = expectErrCode(
      loadProjectFiles(files, undefined, { resetPlans: true }),
      'input.malformed',
    )
    expect(isIncompatibleProject(e)).toBe(true)
  })
})
