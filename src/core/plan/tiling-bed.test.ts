// Tiling on a bed with holes (hardening DF198 BH6): the push rounded down to whole hole pitches
// (`stepToPitch`, the overlap grows, an added tile said; `stepUnderPitch`), tile copies' bed bolts
// on the same stock spot (the label shifted by the push; off the bed `noBedHole` on that tile
// only), an unplaced plan or a machine without a pattern tiled as before. The bed is the doc's
// worked example (BQ1 open: a fixture, not the user's bed).
// Spec: docs/modes/bed-hole-pattern.md#5-tile-pushes-in-whole-pitches, #tests
import { describe, expect, it } from 'vitest'
import { nodeRegion2d } from '../geometry/2d/testing/node-wasm'
import { bedHolesMm, type BedPatternMm } from '../library/bed'
import { exampleBedValues, len, libraryInput, machineValues } from '../library/library.fixture'
import type { PlanWarning } from './checks'
import { simulatedStockCorner } from '../run/sim/plan-setup'
import { loadPlanDTO } from './plan'
import { planSetup } from './plan.fixture'
import { pitchLayout, tileLayout } from './tiling'
import { BOX_STOCK } from './tiling-box.testing'
import { offBedSide, shiftedBedHole } from './workholding/bed-bolts'
import { setupWorkholding } from './workholding/setup'

const region2d = nodeRegion2d()

/** The example bed: 15 × 10 holes at 20 mm from (16.8, 10): columns A–O, rows 1–10. */
const EXAMPLE: BedPatternMm = { grids: [{ at: [16.8, 10], pitch: [20, 20], count: [15, 10] }] }
const holes = bedHolesMm(EXAMPLE)

describe('pitchLayout (bed-hole-pattern.md § 5 Step)', () => {
  const layout = (length: number, travel: number, overlap: number, margin = 5) => {
    const l = tileLayout(length, travel, overlap, margin)
    if (typeof l === 'string') throw new Error(l)
    return l
  }

  it('the DF184 layer on the 200 mm Y travel, overlap 45: step 145 → 140, overlap 50', () => {
    expect(pitchLayout(400, layout(400, 200, 45), 20)).toEqual({
      window: 190,
      step: 140,
      count: 3,
      overlap: 50,
      asked: 45,
    })
  })

  it("the 3020's 300 mm X travel, overlap 50: step 240 is 12 holes, unchanged", () => {
    expect(pitchLayout(500, layout(500, 300, 50), 20)).toEqual({
      window: 290,
      step: 240,
      count: 2,
      overlap: 50,
    })
  })

  it('a rounding that adds a tile', () => {
    const plain = layout(333, 200, 45)
    expect(plain.count).toBe(2)
    expect(pitchLayout(333, plain, 20)).toMatchObject({ step: 140, count: 3, asked: 45 })
  })

  it('a step under one pitch, or no pitch: unchanged', () => {
    expect(pitchLayout(400, layout(400, 110, 50), 60)).toEqual({
      window: 100,
      step: 50,
      count: 7,
      overlap: 50,
    })
    expect(pitchLayout(400, layout(400, 200, 45), undefined)).toMatchObject({ step: 145 })
    expect(pitchLayout(400, layout(400, 200, 45), undefined)).not.toHaveProperty('asked')
  })

  it('more than 20 tiles after the rounding: tooMany', () => {
    // window 190, overlap 95: step 95 → 80; 1800 mm takes 18 tiles of 95, 22 of 80
    expect(layout(1800, 200, 95).count).toBe(18)
    expect(pitchLayout(1800, layout(1800, 200, 95), 20)).toBe('tooMany')
  })
})

describe('shiftedBedHole (bed-hole-pattern.md § 5 Tile copies’ bolts)', () => {
  it('the same stock spot: O10 → O3 after a 140 mm push along Y', () => {
    expect(shiftedBedHole(holes, 'O10', 'y', 140, 20)).toBe('O3')
    expect(shiftedBedHole(holes, 'O10', 'x', 140, 20)).toBe('H10')
  })

  it('past the front or left end: rows 0, −1, …, columns −A, −B, …', () => {
    // B2 at Y 30 less 140 = Y −110, six rows in front of row 1 (Y 10): row −5
    expect(shiftedBedHole(holes, 'B2', 'y', 140, 20)).toBe('B-5')
    expect(shiftedBedHole(holes, 'B2', 'y', 40, 20)).toBe('B0')
    expect(shiftedBedHole(holes, 'B2', 'x', 40, 20)).toBe('-A2')
    expect(shiftedBedHole(holes, 'B2', 'x', 60, 20)).toBe('-B2')
    expect(['B-5', 'B0', '-A2', 'O3'].map(offBedSide)).toEqual([
      'front',
      'front',
      'left',
      undefined,
    ])
  })

  it('a left-out hole keeps its label (noBedHole); between holes the bolt stays (undefined)', () => {
    const left = bedHolesMm({ ...EXAMPLE, omit: ['O3'] })
    expect(shiftedBedHole(left, 'O10', 'y', 140, 20)).toBe('O3')
    expect(shiftedBedHole(holes, 'O10', 'y', 145, 20)).toBeUndefined()
    expect(shiftedBedHole(holes, 'B2', 'y', 145, 20)).toBeUndefined()
    expect(shiftedBedHole(holes, 'Z9', 'y', 140, 20)).toBeUndefined()
  })
})

/** The DF198 board (400 × 288 × 18, turned 90°) on a 3020 with the example bed, a top facing. */
async function board(o: { bed?: false | object; placement?: { x?: string; y?: string } } = {}) {
  const s = await planSetup({ part: false, stock: BOX_STOCK, services: { region2d } })
  await s.run('design.facing.add', { partId: s.partId, depth: '0.5' })
  await s.run('project.apply', {})
  const values = libraryInput({
    ...machineValues(),
    travel: { x: len('300'), y: len('200'), z: len('80') },
    ...(o.bed === false ? {} : { bed: o.bed ?? exampleBedValues() }),
  })
  const { kind: _k, ...m } = values as { kind?: string }
  const machine = (await s.run('library.machine.add', { values: m })) as { id: string }
  const planId = await s.create({ machineLibraryItemId: machine.id })
  const setupId = s.plan(planId).setups.at(-1)!.id
  await s.run('plan.setup.update', { planId, setupId, rotation: 90 })
  if (o.placement !== undefined)
    await s.run('plan.setup.update', { planId, setupId, placement: o.placement })
  const warnings = () =>
    (s.query('plan.warning.list', { planId }) as { warnings: PlanWarning[] }).warnings
  const tiles = () => s.plan(planId).setups.filter((x) => x.tile !== undefined)
  const holding = (id: string) => {
    const loaded = loadPlanDTO(s.plan(planId), 'mm', 'test').unwrap()
    return setupWorkholding(
      loaded.setups.find((x) => x.id === id)!,
      loaded,
    )
  }
  return { s, planId, setupId, warnings, tiles, holding }
}

describe('plan.setup.update tiling on a bed with holes', () => {
  it('rounds the push to 7 holes, says so on tile 1, and a re-tile keeps the entered overlap', async () => {
    const { s, planId, setupId, warnings, tiles } = await board({
      placement: { x: '22.8', y: '17' },
    })
    await s.run('plan.setup.update', { planId, setupId, tiling: { overlap: '45' } })
    const [t1, t2] = tiles()
    expect(t1!.tile).toMatchObject({ axis: 'y', window: 190, overlap: 50, asked: 45, count: 3 })
    expect(t2!.placement).toEqual({ x: 22.8, y: -123 })
    const info = warnings().filter((w) => w.rule === 'stepToPitch')
    expect(info).toHaveLength(1)
    expect(info[0]).toMatchObject({
      code: 'plan.tiling',
      severity: 'info',
      params: { setupId: t1!.id, step: 140, holes: 7, pitch: 20, asked: 145, overlap: 50 },
    })
    expect(info[0]!.message).toContain(
      "push 140 mm (7 holes of 20 mm) instead of 145 mm, so the stock's holes land on the bed's holes again; overlap 50 mm",
    )
    expect(info[0]!.message).not.toContain('tiles instead')
    // a re-tile without an overlap starts from 45 again, not from 50
    await s.run('plan.setup.update', { planId, setupId, tiling: {} })
    expect(tiles()[0]!.tile).toMatchObject({ overlap: 50, asked: 45 })
    // an overlap that is already a whole pitch: no info
    await s.run('plan.setup.update', { planId, setupId, tiling: { overlap: '50' } })
    expect(tiles()[0]!.tile).not.toHaveProperty('asked')
    expect(warnings().filter((w) => w.rule === 'stepToPitch')).toEqual([])
  })

  // docs/modes/run-simulation.md#setup-changes-carry-the-stock (alpha UXR8)
  it('a simulation lays the stock with the tile within the travel, not the longer stock centred', async () => {
    const { s, planId, setupId, tiles } = await board({ bed: false })
    await s.run('plan.setup.update', { planId, setupId, tiling: { overlap: '50' } })
    const plan = loadPlanDTO(s.plan(planId), 'mm', 'test').unwrap()
    const machine = plan.machine.unwrap()
    for (const { id, tile } of tiles()) {
      const setup = plan.setups.find((x) => x.id === id)!
      const corner = simulatedStockCorner(plan, machine, setup)
      const from = corner[1] + tile!.start + tile!.index * (tile!.window - tile!.overlap)
      expect(from).toBeGreaterThanOrEqual(-200)
      expect(from + tile!.window).toBeLessThanOrEqual(0)
    }
  })

  it('stepUnderPitch: a push under one pitch keeps its step, with a warning', async () => {
    // a coarse bed: 3 × 2 holes at 100 mm
    const coarse = {
      ...exampleBedValues(),
      grids: [{ at: [len('50'), len('50')], pitch: [len('100'), len('100')], count: [3, 2] }],
    }
    const { s, planId, setupId, warnings, tiles } = await board({
      bed: coarse,
      placement: { y: '0' },
    })
    // window 190, overlap 95: push 95 mm, under the 100 mm pitch
    await s.run('plan.setup.update', { planId, setupId, tiling: { overlap: '95' } })
    expect(tiles()[0]!.tile).toMatchObject({ window: 190, overlap: 95, count: 4 })
    expect(tiles()[0]!.tile).not.toHaveProperty('asked')
    const w = warnings().filter((x) => x.rule === 'stepUnderPitch')
    expect(w).toHaveLength(1)
    expect(w[0]).toMatchObject({
      severity: 'warning',
      params: { setupId: tiles()[0]!.id, step: 95, pitch: 100 },
    })
    expect(w[0]!.message).toContain("the tile copies' bed bolts stay in their holes")
    // the rounding may grow the overlap past half the window: overlap 40 → push 150 → 100
    await s.run('plan.setup.update', { planId, setupId, tiling: { overlap: '40' } })
    expect(tiles()[0]!.tile).toMatchObject({ overlap: 90, asked: 40, count: 4 })
    expect(warnings().filter((x) => x.rule === 'stepUnderPitch')).toEqual([])
  })

  it("tile copies' bolts on the same stock spot: O10 → O3; B2 off the bed warns on tile 2 only", async () => {
    const { s, planId, setupId, warnings, tiles, holding } = await board({
      placement: { x: '22.8', y: '17' },
    })
    await s.run('plan.workholding.set', {
      planId,
      setupId,
      items: [
        { kind: 'screw', hole: 'B2' },
        { kind: 'screw', hole: 'O10' },
        { kind: 'toeClamp', edge: 'uMin' },
      ],
    })
    await s.run('plan.setup.update', { planId, setupId, tiling: { overlap: '45' } })
    const [t1, t2, t3] = tiles()
    const holesOf = (id: string) =>
      s
        .plan(planId)
        .setups.find((x) => x.id === id)!
        .workholding!.map((i) => (i.kind === 'screw' ? i.hole : i.kind))
    expect(holesOf(t1!.id)).toEqual(['B2', 'O10', 'toeClamp'])
    expect(holesOf(t2!.id)).toEqual(['B-5', 'O3', 'toeClamp'])
    expect(holesOf(t3!.id)).toEqual(['B-12', 'O-4', 'toeClamp'])
    // the same spot on the stock (setup frame): O10 on tile 1 = O3 on tile 2
    const at = (id: string, n: number) => holding(id).items[n] as { center?: readonly number[] }
    expect(at(t2!.id, 1).center?.map((v) => Math.round(v * 1e6) / 1e6)).toEqual([274, 173])
    expect(at(t1!.id, 1).center?.map((v) => Math.round(v * 1e6) / 1e6)).toEqual([274, 173])
    expect(at(t2!.id, 0).center).toBeUndefined()
    const off = warnings().filter((w) => w.code === 'plan.workholding.noBedHole')
    expect(off.map((w) => [w.params['setupId'], w.params['hole']])).toEqual([
      [t2!.id, 'B-5'],
      [t3!.id, 'B-12'],
      [t3!.id, 'O-4'],
    ])
    expect(off[0]!.message).toContain(
      'Screw 1 would sit in front of the bed after the push (B-5): it is not checked; move it to another stock hole (hole) or remove it',
    )
    // a copy's bolt is that tile's own (TL-K): moved there, tile 1 keeps its own
    await s.run('plan.workholding.set', {
      planId,
      setupId: t2!.id,
      items: [{ id: 'wh1', kind: 'screw', hole: 'B9' }],
    })
    expect(holesOf(t2!.id)).toEqual(['B9'])
    expect(holesOf(t1!.id)).toEqual(['B2', 'O10', 'toeClamp'])
  })

  it('an unplaced plan or a machine without a pattern tiles as before', async () => {
    const cases: Parameters<typeof board>[0][] = [
      {},
      { bed: false, placement: { x: '22.8', y: '17' } },
    ]
    for (const o of cases) {
      const { s, planId, setupId, warnings, tiles } = await board(o)
      await s.run('plan.setup.update', { planId, setupId, tiling: { overlap: '45' } })
      expect(tiles()[0]!.tile).toMatchObject({ overlap: 45, count: 3 })
      expect(tiles()[0]!.tile).not.toHaveProperty('asked')
      expect(warnings().filter((w) => /Pitch$/.test(w.rule ?? ''))).toEqual([])
    }
  })
})
