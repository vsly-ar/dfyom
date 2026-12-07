// Feeds levels through the plan's commands (v0.7 PW11): a cutting pass's own level, the machine's
// default, clearing back to it, the finishing passes' refusal, the listed level chart and Why, and
// unchanged input hashes while no level is set.
// Spec: docs/plans/proposal-plan-workbench.md#implementation-pw11
import { describe, expect, it } from 'vitest'
import { expectOk } from '../../../shared/testing/result'
import { nodeRegion2d } from '../../geometry/2d/testing/node-wasm'
import { libraryInput, machineValues } from '../../library/library.fixture'
import { planOperationInputs } from '../inputs'
import { planSetup } from '../plan.fixture'

const port = nodeRegion2d()

interface Listed {
  id: string
  kind: string
  feeds: Record<string, { value: number; source: string } | null>
  level: { value: string; source: string; held?: true } | null
  levels: { level: string; stepdown: number | null; rate: number | null }[]
  why: { factor: string; effect: string }[]
  spindleLoad: number | null
}

async function setup() {
  const s = await planSetup()
  const { kind: _, ...m } = machineValues()
  const gentle = (
    (await s.run('library.machine.add', {
      values: libraryInput({ ...m, name: 'Gentle', feedsLevel: 'conservative' }),
    })) as { id: string }
  ).id
  const listed = (planId: string) =>
    (s.query('plan.operation.list', { planId }) as { operations: Listed[] }).operations
  const pocketOf = (planId: string) => listed(planId).find((o) => o.kind === 'pocket')!
  /** The drillings' feeds entered (no calculator data for drills), then every input hash. */
  const hashes = (planId: string) =>
    expectOk(planOperationInputs(s.d.doc, planId, undefined, port)).map((i) => i.inputHash)
  const enterDrills = async (planId: string) => {
    for (const o of listed(planId).filter((x) => x.kind === 'drilling'))
      await s.run('plan.operation.update', {
        planId,
        planOperationId: o.id,
        passes: [
          { feeds: { overrides: { spindleSpeed: '3000', feedRate: '150', plungeRate: '150' } } },
        ],
      })
  }
  return { s, gentle, listed, pocketOf, hashes, enterDrills }
}

describe('feeds levels through plan.operation.update (PW11)', () => {
  it('a pass level wins; null returns to the machine’s; hashes unchanged while unset', async () => {
    const { s, pocketOf, hashes, enterDrills } = await setup()
    const planId = await s.create({ machineLibraryItemId: s.machineId })
    await enterDrills(planId)
    const before = hashes(planId)
    const pocket = pocketOf(planId)
    expect(pocket.level).toEqual({ value: 'normal', source: 'default' })
    expect(pocket.levels.map((r) => r.level)).toEqual([
      'conservative',
      'semiConservative',
      'normal',
      'slightlyAggressive',
    ])
    const normalStepdown = pocket.feeds['stepdown']!.value
    await s.run('plan.operation.update', {
      planId,
      planOperationId: pocket.id,
      passes: [{ feeds: { auto: true } }],
    })
    const auto = pocketOf(planId)
    const autoHashes = hashes(planId)
    await s.run('plan.operation.update', {
      planId,
      planOperationId: pocket.id,
      passes: [{ feeds: { level: 'conservative' } }],
    })
    const cons = pocketOf(planId)
    expect(cons.level).toEqual({ value: 'conservative', source: 'pass' })
    expect(cons.feeds['stepdown']!.value).toBeLessThan(auto.feeds['stepdown']!.value)
    expect(cons.why[0]!.factor).toBe('Level conservative')
    expect(hashes(planId)).not.toEqual(autoHashes)
    // stored on the cutting pass only
    expect(JSON.stringify(s.plan(planId).setups[0]!.passes)).toContain('"level":"conservative"')
    await s.run('plan.operation.update', {
      planId,
      planOperationId: pocket.id,
      passes: [{ feeds: { level: null } }],
    })
    expect(pocketOf(planId).level).toEqual({ value: 'normal', source: 'default' })
    expect(hashes(planId)).toEqual(autoHashes)
    expect(before.length).toBeGreaterThan(0)
    expect(normalStepdown).toBeGreaterThan(0)
  })

  it('the machine’s default applies to every pass without its own', async () => {
    const { s, gentle, pocketOf } = await setup()
    const planId = await s.create({ machineLibraryItemId: gentle })
    const pocket = pocketOf(planId)
    // its bull nose at a shallower a_p thins the chip at the preset's feed: held at normal (rule 1)
    expect(pocket.level).toMatchObject({ value: 'conservative', source: 'machine', held: true })
    expect(pocket.why[0]).toEqual({
      factor: 'Level conservative (machine)',
      effect: 'held at normal: it would thin the chip',
    })
    await s.run('plan.operation.update', {
      planId,
      planOperationId: pocket.id,
      passes: [{ feeds: { level: 'normal' } }],
    })
    expect(pocketOf(planId).level).toEqual({ value: 'normal', source: 'pass' })
  })

  it('AC3: a load is stored snapped, listed with its nearest level, cleared by a level', async () => {
    const { s, pocketOf } = await setup()
    const planId = await s.create({ machineLibraryItemId: s.machineId })
    const pocket = pocketOf(planId)
    const set = (feeds: object) =>
      s.run('plan.operation.update', { planId, planOperationId: pocket.id, passes: [{ feeds }] })
    await set({ auto: true })
    const auto = pocketOf(planId)
    await set({ load: 47 })
    const low = pocketOf(planId)
    expect(low.level).toMatchObject({ value: 'conservative', source: 'pass', load: 45 })
    expect(low.feeds['stepdown']!.value).toBeLessThan(auto.feeds['stepdown']!.value)
    expect(low.why[0]!.factor).toBe('Load 45 %')
    expect(JSON.stringify(s.plan(planId).setups[0]!.passes)).toContain('"load":45')
    await set({ level: 'normal' })
    expect(JSON.stringify(s.plan(planId).setups[0]!.passes)).not.toContain('"load"')
    await set({ load: 60 })
    await set({ load: null })
    // the stored level stays
    expect(pocketOf(planId).level).toEqual({ value: 'normal', source: 'pass' })
  })

  it('AC3: an adaptive pocket lists its feeds’ reasons', async () => {
    const { s, pocketOf } = await setup()
    const planId = await s.create({ machineLibraryItemId: s.machineId })
    const pocket = pocketOf(planId)
    await s.run('plan.operation.update', {
      planId,
      planOperationId: pocket.id,
      passes: [
        { id: `${pocket.id}.clear`, params: { clearing: 'adaptive' }, feeds: { auto: true } },
      ],
    })
    // aluminium without an applied preset: adaptive starts at 50 % (ACQ1)
    expect(pocketOf(planId).level).toMatchObject({ source: 'adaptiveStart', load: 50 })
    const why = pocketOf(planId).why.map((w) => w.factor)
    expect(why).toEqual(expect.arrayContaining(['Adaptive', 'Equal force']))
  })

  it('a finishing pass follows its cutting pass: its own level is refused', async () => {
    const { s, pocketOf } = await setup()
    const planId = await s.create({ machineLibraryItemId: s.machineId })
    const pocket = pocketOf(planId)
    const refused = await s.failWith(
      'plan.operation.update',
      {
        planId,
        planOperationId: pocket.id,
        passes: [{ id: `${pocket.id}.walls`, feeds: { level: 'conservative' } }],
      },
      'plan.pass',
    )
    expect(refused.issues?.[0]).toMatchObject({
      rule: 'noFeeds',
      path: ['passes', 0, 'feeds', 'level'],
    })
  })
})
