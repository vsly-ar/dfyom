// Picking the placement from the bed's holes (hardening DF198 BH3): the three pick rules on the
// doc's worked example (BQ1 open: a fixture, not the user's bed), the stand-off, the match
// readout within 0.05 mm, the nearest whole-pitch placement, the `fixAt` fixes with a pattern and
// `plan.get`'s `bedMatch`.
// Spec: docs/modes/bed-hole-pattern.md#3-pick-the-placement-from-the-holes, #tests
import { describe, expect, it } from 'vitest'
import { nodeRegion2d } from '../geometry/2d/testing/node-wasm'
import { bedHolesMm, bedLineLabels, bedPitch } from '../library/bed'
import { exampleBedValues, len, libraryInput, machineValues } from '../library/library.fixture'
import type { PlanWarning } from './checks'
import { axisPlacementFindings } from './placement'
import {
  bedMatch,
  bedMatchText,
  CORNER_EDGES,
  defaultStandOff,
  edgePlacement,
  holeOverPlacement,
  wholePitchPlacement,
} from './placement-pick'
import { planSetup } from './plan.fixture'
import { BOX_STOCK } from './tiling-box.testing'

/** The worked example: 20 × 20 grid, 15 × 10 holes, the first at X 16.8, Y 10. */
const pattern = { grids: [{ at: [16.8, 10], pitch: [20, 20], count: [15, 10] }] } as const
const holes = bedHolesMm(pattern)
const hole = (label: string) => holes.find((h) => h.label === label)!
/** The DF198 board turned 90°: 288 across X, 200 along Y. */
const board = [288, 200] as const
const standOff = defaultStandOff({ headDiameter: 10 })

describe('pick rules', () => {
  it('stock hole over a bed hole: the stock point (14, 13) over B2 places the stock at 22.8, 17', () => {
    expect(holeOverPlacement(hole('B2'), [14, 13])).toEqual({ x: 22.8, y: 17 })
    // its other bolt column (260 mm right) then sits over column O
    expect(hole('O2').x - 22.8).toBeCloseTo(274, 9)
  })

  it('edge against a bolt line: the bolt radius from the line on each side', () => {
    expect(standOff).toBe(5)
    expect(edgePlacement('left', hole('A1').x, standOff, board)).toBe(21.8)
    expect(edgePlacement('right', hole('O1').x, standOff, board)).toBe(3.8)
    expect(edgePlacement('front', hole('A1').y, standOff, board)).toBe(15)
    expect(edgePlacement('back', hole('A10').y, standOff, board)).toBe(-15)
    // an edited stand-off (the shank radius under a fence)
    expect(edgePlacement('left', 16.8, 3, board)).toBe(19.8)
  })

  it('corner into two bolts: its X edge, then its Y edge', () => {
    const [ex, ey] = CORNER_EDGES.backRight
    expect([ex, ey]).toEqual(['right', 'back'])
    expect([edgePlacement(ex, 296.8, 5, board), edgePlacement(ey, 190, 5, board)]).toEqual([
      3.8, -15,
    ])
  })

  it('bolt lines and pitch: 15 lettered columns and 10 rows; 20 mm on both axes', () => {
    const { columns, rows } = bedLineLabels(holes)
    expect(columns.map((c) => c.label).join('')).toBe('ABCDEFGHIJKLMNO')
    expect(columns[1]).toEqual({ label: 'B', at: 36.8 })
    expect(rows.at(-1)).toEqual({ label: '10', at: 190 })
    expect([bedPitch(pattern, 0), bedPitch(pattern, 1)]).toEqual([20, 20])
    // a single row has no pitch along Y; the smaller of two grids' pitches wins
    expect(bedPitch({ grids: [{ at: [0, 0], pitch: [40, 20], count: [5, 1] }] }, 1)).toBeUndefined()
    expect(
      bedPitch(
        {
          grids: [
            { at: [0, 0], pitch: [40, 20], count: [5, 3] },
            { at: [20, 0], pitch: [30, 20], count: [2, 3] },
          ],
        },
        0,
      ),
    ).toBe(30)
  })
})

describe('bedMatch (the readout)', () => {
  const input = (placement: { x?: number; y?: number }, points: [number, number][] = []) => ({
    holes,
    placement,
    stock: board,
    standOffs: [standOff],
    points,
  })

  it('names the stock point over a bed hole, within 0.05 mm', () => {
    const m = bedMatch(input({ x: 22.8, y: 17 }, [[14, 13]]))
    expect(m).toEqual({ hole: { u: 14, v: 13, label: 'B2' } })
    expect(bedMatchText(m!)).toBe('stock point 14, 13 mm over B2')
    expect(bedMatch(input({ x: 22.84, y: 17 }, [[14, 13]]))?.hole?.label).toBe('B2')
    expect(bedMatch(input({ x: 22.86, y: 17 }, [[14, 13]]))).toBeUndefined()
  })

  it('else an edge against a bolt line per placed axis; one axis alone', () => {
    const m = bedMatch(input({ x: 21.8, y: 15 }))
    expect(m).toEqual({
      x: { edge: 'left', line: 'A', standOff: 5 },
      y: { edge: 'front', line: '1', standOff: 5 },
    })
    expect(bedMatchText(m!)).toBe('left edge 5 mm from column A; front edge 5 mm from row 1')
    expect(bedMatch(input({ x: 3.8 }))).toEqual({ x: { edge: 'right', line: 'O', standOff: 5 } })
    // a stand-off the pick used, given after the default
    expect(bedMatch({ ...input({ y: 13 }), standOffs: [5, 3] })).toEqual({
      y: { edge: 'front', line: '1', standOff: 3 },
    })
  })

  it('nothing for an unplaced setup or a placement off the holes', () => {
    expect(bedMatch(input({}))).toBeUndefined()
    expect(bedMatch(input({ x: 22.8, y: 17 }))).toBeUndefined()
  })
})

describe('wholePitchPlacement (fixAt with a pattern)', () => {
  it('the smallest whole number of pitches that lands in the interval', () => {
    // DF198: placed at 22.8, the fit is [0, 12]: one hole left, X 2.8
    expect(wholePitchPlacement(22.8, 0, 12, 20)).toEqual({ at: 2.8, holes: -1 })
    expect(wholePitchPlacement(-30, 0, 12, 20)).toEqual({ at: 10, holes: 2 })
    expect(wholePitchPlacement(50, 0, 12, 20)).toEqual({ at: 10, holes: -2 })
  })

  it('none inside already, when a pitch skips the interval, or without a pitch', () => {
    expect(wholePitchPlacement(5, 0, 12, 20)).toBeUndefined()
    expect(wholePitchPlacement(40, 0, 12, 25)).toBeUndefined()
    expect(wholePitchPlacement(22.8, 0, 12, 0)).toBeUndefined()
  })

  it('axisPlacementFindings offers it next to the exact fixAt', () => {
    const base = {
      setupId: 's1',
      setupName: 'Top',
      axis: 'x' as const,
      placement: 22.8,
      range: [0, 300] as const,
      stock: 288,
      cut: [0, 288] as const,
      zero: 0,
    }
    const with20 = axisPlacementFindings({ ...base, pitch: 20 })
    expect(with20[0]!.params).toMatchObject({ fixAt: 12, fixPitchAt: 2.8, fixHoles: -1 })
    // without a pattern the params are today's
    const none = axisPlacementFindings(base)
    expect(none[0]!.params['fixPitchAt']).toBeUndefined()
    // the zero's fix too: the corner out of reach at X −30
    const zero = axisPlacementFindings({ ...base, placement: -30, cut: [30, 200], pitch: 20 })
    const z = zero.find((w) => w.rule === 'zeroOutsideReach')!
    expect(z.params).toMatchObject({ fixAt: 0, fixPitchAt: 10, fixHoles: 2 })
  })
})

describe('in a plan: fixes and plan.get bedMatch', () => {
  const region2d = nodeRegion2d()
  async function boardPlan() {
    const s = await planSetup({ part: false, stock: BOX_STOCK, services: { region2d } })
    await s.run('design.facing.add', { partId: s.partId, depth: '0.5' })
    await s.run('project.apply', {})
    const values = libraryInput({
      ...machineValues(),
      travel: { x: len('300'), y: len('200'), z: len('80') },
      bed: exampleBedValues(),
    })
    const { kind: _k, ...m } = values as { kind?: string }
    const machine = (await s.run('library.machine.add', { values: m })) as { id: string }
    const planId = await s.create({ machineLibraryItemId: machine.id })
    const setupId = s.plan(planId).setups.at(-1)!.id
    await s.run('plan.setup.update', { planId, setupId, rotation: 90 })
    return { s, planId, setupId }
  }

  it('outsideReach offers one hole left next to the exact move', async () => {
    const { s, planId, setupId } = await boardPlan()
    await s.run('plan.setup.update', { planId, setupId, placement: { x: '22.8' } })
    const list = (s.query('plan.warning.list', { planId }) as { warnings: PlanWarning[] }).warnings
    const w = list.find((x) => x.rule === 'outsideReach')!
    expect(w.params).toMatchObject({ fixAt: 12, fixPitchAt: 2.8, fixHoles: -1 })
  })

  it('plan.get names the bolt lines the placement is set against', async () => {
    const { s, planId, setupId } = await boardPlan()
    await s.run('plan.setup.update', { planId, setupId, placement: { x: '21.8', y: '15' } })
    const got = s.query('plan.get', { planId }) as { reach: unknown[] }
    expect(got.reach).toEqual([
      {
        setupId,
        x: [-21.8, 278.2],
        y: [-15, 185],
        bedMatch: 'left edge 5 mm from column A; front edge 5 mm from row 1',
      },
    ])
    // off the holes: the reach alone
    await s.run('plan.setup.update', { planId, setupId, placement: { x: '22.8', y: '17' } })
    const off = s.query('plan.get', { planId }) as { reach: object[] }
    expect(off.reach[0]).not.toHaveProperty('bedMatch')
  })
})
