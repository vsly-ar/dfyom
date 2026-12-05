// Bed bolts in Plan (hardening DF198 BH4): a `screw` with `hole` is the existing screw prism at the
// hole less the placement, its top derived (on the stock / on the spoilboard), `bedUnplaced` and
// `noBedHole` instead of a silent "clear", the labels following a machine copy update, the agent's
// `hole` (schema and errors) and the hole Add › Bolt in a bed hole picks. The bed is the doc's
// worked example (BQ1 open: a fixture, not the user's bed).
// Spec: docs/modes/bed-hole-pattern.md#bed-bolt-a-screw-on-a-hole, #4-bolts-on-the-holes-as-obstacles, #tests
import { describe, expect, it } from 'vitest'
import { nodeRegion2d } from '../../geometry/2d/testing/node-wasm'
import { bedHolesMm } from '../../library/bed'
import { exampleBedValues, len, libraryInput, machineValues } from '../../library/library.fixture'
import type { PlanWarning } from '../checks'
import { loadPlanDTO } from '../plan'
import { planSetup } from '../plan.fixture'
import { BOX_STOCK } from '../tiling-box.testing'
import { freeBedHole } from './bed-bolts'
import { bedBoltTop, itemSummary, screwIssues } from './items'
import { setupWorkholding } from './setup'

const region2d = nodeRegion2d()
const near = (v: number) => expect.closeTo(v, 9)

/** The DF198 board (400 × 288 × 18, turned 90°: 288 across X) on a 3020 with the example bed. */
async function boardPlan(placement?: { x?: string; y?: string }) {
  const s = await planSetup({ part: false, stock: BOX_STOCK, services: { region2d } })
  await s.run('design.facing.add', { partId: s.partId, depth: '0.5' })
  await s.run('project.apply', {})
  const withBed = (bed: object) => {
    const values = libraryInput({
      ...machineValues(),
      travel: { x: len('300'), y: len('200'), z: len('80') },
      bed,
    })
    const { kind: _k, ...m } = values as { kind?: string }
    return m
  }
  const m = withBed(exampleBedValues())
  const machine = (await s.run('library.machine.add', { values: m })) as {
    id: string
    revision: number
  }
  const planId = await s.create({ machineLibraryItemId: machine.id })
  const setupId = s.plan(planId).setups.at(-1)!.id
  await s.run('plan.setup.update', {
    planId,
    setupId,
    rotation: 90,
    placement: placement ?? { x: '22.8', y: '17' },
  })
  const holding = () => {
    const loaded = loadPlanDTO(s.plan(planId), 'mm', 'test').unwrap()
    return setupWorkholding(
      loaded.setups.find((x) => x.id === setupId)!,
      loaded,
    )
  }
  const warnings = () =>
    (s.query('plan.warning.list', { planId }) as { warnings: PlanWarning[] }).warnings
  return { s, planId, setupId, machine, withBed, holding, warnings }
}

describe('a screw in a bed hole', () => {
  it('is the screw prism at the hole less the placement; the head and top from the bed bolt', async () => {
    const { s, planId, setupId, holding } = await boardPlan()
    const r = (await s.run('plan.workholding.set', {
      planId,
      setupId,
      items: [{ kind: 'screw', hole: 'B2' }],
    })) as { items: { summary: string; bounds: unknown; top: number }[] }
    // B2 (36.8, 30) less the placement (22.8, 17): (14, 13) on the stock, under it: top 8
    expect(r.items[0]).toMatchObject({
      summary: 'in B2 X14 Y13 head 10 top Z8',
      top: 8,
    })
    const [[x0, y0], [x1, y1]] = r.items[0]!.bounds as [[number, number], [number, number]]
    expect([x0, y0, x1, y1].map((v) => Math.round(v * 1e6) / 1e6)).toEqual([9, 8, 19, 18])
    const stored = s.plan(planId).setups.at(-1)!.workholding![0]!
    // only the hole is stored: the sizes follow the machine copy
    expect(stored).toEqual({ id: 'wh1', name: 'Screw 1', kind: 'screw', hole: 'B2' })
    const h = holding()
    expect(h.prisms).toEqual([
      {
        itemId: 'wh1',
        footprint: { kind: 'circle', center: [near(14), near(13)], radius: 5 },
        zMin: -Infinity,
        zMax: 8,
      },
    ])
    // the clearance height follows it as any item's top
    expect(h.clearance).toBeGreaterThanOrEqual(10)
  })

  it('beside the stock it stands on the spoilboard (head height − T); an explicit top overrides', async () => {
    const { s, planId, setupId, holding } = await boardPlan()
    await s.run('plan.workholding.set', {
      planId,
      setupId,
      items: [
        { kind: 'screw', hole: 'A1' },
        { kind: 'screw', hole: 'O10', top: '12', headDiameter: '12' },
      ],
    })
    const [a1, o10] = holding().items
    // A1 (16.8, 10) is (−6, −7): off the stock, 8 − 18 above Z0
    expect(a1).toMatchObject({ center: [near(-6), near(-7)], top: -10, bed: { onStock: false } })
    expect(o10).toMatchObject({ center: [near(274), near(173)], top: 12, headDiameter: 12 })
    expect(bedBoltTop([300, 10], 8, { length: 288, width: 400, thickness: 18 })).toEqual({
      top: -10,
      onStock: false,
    })
  })

  it('moves with the placement: the hole stays, the stock moves under it', async () => {
    const { s, planId, setupId, holding } = await boardPlan()
    await s.run('plan.workholding.set', { planId, setupId, items: [{ kind: 'screw', hole: 'B2' }] })
    await s.run('plan.setup.update', { planId, setupId, placement: { x: '2.8', y: '17' } })
    expect(holding().items[0]).toMatchObject({ center: [near(34), near(13)] })
  })

  it('bedUnplaced with one axis unplaced: no obstacle, a warning naming the axis', async () => {
    const { s, planId, setupId, holding, warnings } = await boardPlan({ x: '22.8' })
    await s.run('plan.workholding.set', { planId, setupId, items: [{ kind: 'screw', hole: 'C3' }] })
    expect(holding().prisms).toEqual([])
    expect(holding().items[0]).toMatchObject({
      center: undefined,
      bed: { state: 'unplaced', unplacedAxes: ['y'] },
    })
    const w = warnings().find((x) => x.code === 'plan.workholding.bedUnplaced')!
    expect(w).toMatchObject({
      severity: 'warning',
      message: expect.stringContaining(
        "Screw 1 sits in bed hole C3, but the stock's Y placement is not set: it is not checked",
      ),
      params: { setupId, itemId: 'wh1', hole: 'C3', axes: 'y' },
    })
    // the set result says so too
    const r = (await s.run('plan.workholding.set', { planId, setupId, margin: '2' })) as {
      findings: PlanWarning[]
      items: { summary: string; bounds: unknown }[]
    }
    expect(r.findings.map((f) => f.code)).toContain('plan.workholding.bedUnplaced')
    expect(r.items[0]).toMatchObject({ summary: 'in C3 (not placed) head 10', bounds: null })
  })

  it('noBedHole after a machine copy update removes the hole; labels follow an added column', async () => {
    const { s, planId, setupId, machine, withBed, holding, warnings } = await boardPlan()
    await s.run('plan.workholding.set', {
      planId,
      setupId,
      items: [
        { kind: 'screw', hole: 'B2' },
        { kind: 'screw', hole: 'C3' },
      ],
    })
    const update = async (bed: object, revision: number) => {
      const r = (await s.run('library.machine.update', {
        id: machine.id,
        revision,
        values: withBed(bed),
      })) as { revision: number }
      const copy = s.plan(planId).snapshots.find((x) => x.kind === 'machine')!
      await s.run('plan.libraryItem.update', { planId, snapshotId: copy.id })
      return r.revision
    }
    // an extra hole left of column A renames every column: the bolts stay on their holes
    const rev = await update(
      { ...exampleBedValues(), extra: [[len('6.8'), len('10')]] },
      machine.revision,
    )
    expect(
      s
        .plan(planId)
        .setups.at(-1)!
        .workholding!.map((i) => i.kind === 'screw' && i.hole),
    ).toEqual(['C2', 'D3'])
    expect(holding().items.map((i) => i.kind === 'screw' && i.center)).toEqual([
      [near(14), near(13)],
      [near(34), near(33)],
    ])
    // C2 left out (the bolt that was in B2): no such hole, no obstacle, a warning
    await update({ ...exampleBedValues(), extra: [[len('6.8'), len('10')]], omit: ['C2'] }, rev)
    expect(holding().prisms.map((p) => p.itemId)).toEqual(['wh2'])
    const w = warnings().find((x) => x.code === 'plan.workholding.noBedHole')!
    expect(w.message).toContain("Screw 1 names bed hole C2, which the machine's bed does not have")
    expect(w.params).toMatchObject({ itemId: 'wh1', hole: 'C2' })
  })

  it('keep-out and the collision check take the new prism: a facing leaves the bolt uncut', async () => {
    const { s, planId, setupId, warnings } = await boardPlan()
    await s.run('plan.workholding.set', {
      planId,
      setupId,
      items: [{ kind: 'screw', hole: 'H10' }],
    })
    await s.run('plan.toolpath.generate', { planId })
    const uncut = warnings().filter((w) => w.code === 'plan.workholding.unmachined')
    expect(uncut).toHaveLength(1)
    expect(uncut[0]!.message).toContain('Screw 1')
    expect(warnings().filter((w) => w.code === 'plan.workholding.collision')).toEqual([])
  })
})

describe('plan.workholding.set hole', () => {
  it('hole with center is refused (oneOf); a bad label and hole on a clamp are malformed', async () => {
    const { s, planId, setupId } = await boardPlan()
    const both = await s.failWith(
      'plan.workholding.set',
      { planId, setupId, items: [{ kind: 'screw', hole: 'B2', center: ['1', '2'] }] },
      'model.invariant',
    )
    expect(both.issues[0]).toMatchObject({ path: ['items', 0, 'hole'], rule: 'oneOf' })
    const bad = await s.failWith(
      'plan.workholding.set',
      { planId, setupId, items: [{ kind: 'screw', hole: '2B' }] },
      'input.malformed',
    )
    expect(bad.issues[0]).toMatchObject({ path: ['items', 0, 'hole'], rule: 'label' })
    const clamp = await s.failWith(
      'plan.workholding.set',
      { planId, setupId, items: [{ kind: 'toeClamp', edge: 'vMin', hole: 'B2' }] },
      'input.malformed',
    )
    expect(clamp.issues[0]).toMatchObject({ path: ['items', 0, 'hole'], rule: 'notForKind' })
  })

  it('a label is upper-cased; an unknown one is a finding, not an error; centre and hole switch', async () => {
    const { s, planId, setupId, warnings } = await boardPlan()
    await s.run('plan.workholding.set', { planId, setupId, items: [{ kind: 'screw', hole: 'z9' }] })
    const item = () => s.plan(planId).setups.at(-1)!.workholding![0]!
    expect(item()).toMatchObject({ hole: 'Z9' })
    expect(warnings().map((w) => w.code)).toContain('plan.workholding.noBedHole')
    // a centre makes it an own screw with today's defaults; a hole makes it a bed bolt again
    await s.run('plan.workholding.set', {
      planId,
      setupId,
      items: [{ id: 'wh1', center: ['10', '20'] }],
    })
    expect(item()).not.toHaveProperty('hole')
    expect(item()).toMatchObject({ center: [{ source: '10' }, { source: '20' }] })
    await s.run('plan.workholding.set', { planId, setupId, items: [{ id: 'wh1', hole: 'B2' }] })
    expect(item()).not.toHaveProperty('center')
    expect(item()).toMatchObject({ hole: 'B2' })
  })

  it('screwIssues: neither centre nor hole, and a centre screw without its sizes', () => {
    const base = { id: 'wh1', name: 'Screw 1', kind: 'screw' as const }
    expect(screwIssues([base]).map((i) => i.rule)).toEqual(['required'])
    const c = {
      source: '1',
      defaultUnit: 'mm' as const,
      exact: { num: '1', den: '1' },
      kind: 'length' as const,
    }
    expect(screwIssues([{ ...base, center: [c, c] }]).map((i) => i.path.at(-1))).toEqual([
      'headDiameter',
      'top',
    ])
    expect(screwIssues([{ ...base, hole: 'B2' }])).toEqual([])
  })
})

describe('the hole Add › Bolt in a bed hole picks', () => {
  const holes = bedHolesMm({ grids: [{ at: [16.8, 10], pitch: [20, 20], count: [15, 10] }] })
  const stock = { length: 288, width: 400 }

  it('the free hole nearest the front-left corner inside the footprint', () => {
    expect(freeBedHole(holes, new Set(), [22.8, 17], stock)?.label).toBe('B2')
    expect(freeBedHole(holes, new Set(['B2']), [22.8, 17], stock)?.label).toMatch(/^(C2|B3)$/)
  })

  it('outside the footprint the nearest free hole; none when every hole is taken', () => {
    expect(freeBedHole(holes, new Set(), [400, 300], stock)?.label).toBe('O10')
    expect(freeBedHole(holes, new Set(holes.map((h) => h.label)), [0, 0], stock)).toBeUndefined()
  })
})

describe('summary', () => {
  it('names the hole, then the position and sizes; without a position the state', () => {
    const bolt = {
      id: 'wh1',
      name: 'Screw 1',
      kind: 'screw' as const,
      headDiameter: 10,
      top: 8,
    }
    const flags = { hole: 'B2', unplacedAxes: [], derivedDiameter: true, derivedTop: true }
    expect(
      itemSummary({ ...bolt, center: [14, 13], bed: { ...flags, state: 'placed' } }, 'mm'),
    ).toBe('in B2 X14 Y13 head 10 top Z8')
    expect(
      itemSummary({ ...bolt, center: undefined, bed: { ...flags, state: 'noHole' } }, 'mm'),
    ).toBe('in B2 (no such hole) head 10')
  })
})
