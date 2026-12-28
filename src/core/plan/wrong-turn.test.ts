// Spec: docs/modes/alignment.md#marks-that-show-a-wrong-turn-df1603
import { describe, expect, it } from 'vitest'
import { expectOk } from '../../shared/testing/result'
import { applyPlacement, unapplyPlacement, type Vec2, type Vec3 } from '../geometry/model'
import type { StockSize } from '../geometry/face'
import { fieldContext } from '../design/operation'
import { Quantity } from '../quantity/quantity'
import { setupFrame } from '../toolpath/wcs'
import { flipAxis, setupMap, setupXY, suggestHoles, suggestMarks } from './aids'
import { alignmentFindings } from './alignment'
import { loadPlan, type LoadedPlan } from './plan'
import type { SetupDTO } from './plan.dto'
import { planSetup, roomForHoles } from './plan.fixture'
import { setupDirection, setupRotation } from './setups'

type Dir = '+x' | '-x' | '+y' | '-y' | '+z' | '-z'
const ROTATIONS = [0, 90, 180, 270] as const
const setup = (direction: Dir, rotation: 0 | 90 | 180 | 270 = 0): SetupDTO =>
  ({
    id: `${direction}${rotation}`,
    name: direction,
    workOffset: 'G54',
    direction,
    rotation,
    operations: [],
  }) as unknown as SetupDTO

const mm = (v: number) => expectOk(Quantity.parse(`${v} mm`, fieldContext('length', 'mm')))

/** A plan of a bare stock block (nothing designed: no place is clearer than another). */
const bare = ({ length, width, thickness }: StockSize) =>
  ({
    stock: {
      length: mm(length),
      width: mm(width),
      thickness: mm(thickness),
    },
    part: { operations: [] },
    setups: [],
    operations: [],
  }) as unknown as LoadedPlan

const FLIPS: [Dir, Dir][] = [
  ['+z', '-z'],
  ['-z', '+z'],
  ['+x', '-x'],
  ['-y', '+y'],
]

/**
 * What the operator sees, worked out without the code under test: the stock put down in every
 * orientation a setup can have that fills the same outline, against the right one. The most any
 * expected point lies off its nearest mark, in the orientation that shows least.
 */
function seenShift(a: SetupDTO, b: SetupDTO, stock: StockSize, marks: Vec2[], flipped = false) {
  const inPart = marks.map((m) =>
    applyPlacement(setupFrame(setupDirection(a), setupRotation(a), stock), [m[0], m[1], 0]),
  )
  const seen = (s: SetupDTO) =>
    inPart.map((p: Vec3) =>
      unapplyPlacement(setupFrame(setupDirection(s), setupRotation(s), stock), p),
    )
  const [L, W] = setupXY(b, stock)
  const right = seen(b)
  let least = Infinity
  for (const d of ['+x', '-x', '+y', '-y', '+z', '-z'] as const)
    for (const r of ROTATIONS) {
      const s = setup(d, r)
      if (d === setupDirection(b) && r === setupRotation(b)) continue
      if (flipped && d !== setupDirection(b)) continue
      const [l, w] = setupXY(s, stock)
      if (Math.abs(l - L) > 1 || Math.abs(w - W) > 1) continue
      const wrong = seen(s)
      const off = Math.max(
        ...right.map((p) => Math.min(...wrong.map((q) => Math.hypot(p[0] - q[0], p[1] - q[1])))),
      )
      least = Math.min(least, off)
    }
  return least
}

const SIZES: [number, number, number][] = [
  [200, 110, 18],
  [110, 200, 18],
  [300, 300, 12],
  [100, 100, 20],
  [60, 60, 10],
  [40, 40, 6],
  [30, 30, 5],
  [26, 26, 5],
  [30, 12, 5],
  [12, 30, 5],
  [120, 40, 40],
  [60, 60, 60],
  [1200, 400, 18],
  [101, 97, 19],
]

describe('witness marks show a wrong turn (DF1603)', () => {
  // one test per flip: together they come near the time limit on a busy computer
  it.each(FLIPS)(
    'no orientation but the right one fits: %s to %s, each rotation and stock',
    (a, b) => {
      for (const [length, width, thickness] of SIZES)
        for (const ra of ROTATIONS)
          for (const rb of ROTATIONS) {
            const stock = { length, width, thickness }
            const [A, B] = [setup(a, ra), setup(b, rb)]
            const [L, W] = setupXY(A, stock)
            if (Math.max(L, W) < 26) continue
            const marks = suggestMarks(bare(stock), A, 1, undefined, { later: B })
            // (a face under 10 mm wide: only the turns that keep the face up can be told by place)
            // the points: where the lines cross the edge
            const at = marks.map((m): Vec2 => [
              Math.min(L, Math.max(0, m.to[0])),
              Math.min(W, Math.max(0, m.to[1])),
            ])
            expect(
              seenShift(A, B, stock, at, Math.min(L, W) < 10),
              `${length} x ${width} x ${thickness}, ${a}${ra} to ${b}${rb}: ${JSON.stringify(at)}`,
            ).toBeGreaterThanOrEqual(9.99)
          }
    },
  )

  it('the tray: X20 at the front, X170 at the back, no longer X180', () => {
    const plan = bare({ length: 200, width: 110, thickness: 18 })
    const marks = suggestMarks(plan, setup('-z'), 1, undefined, { later: setup('+z') })
    expect(marks.map((m) => m.to)).toEqual([
      [20, -2],
      [170, 112],
    ])
    // the places before the fix fit half a turn
    const before: Vec2[] = [
      [20, 0],
      [180, 110],
    ]
    const stock = { length: 200, width: 110, thickness: 18 }
    expect(seenShift(setup('-z'), setup('+z'), stock, before)).toBeCloseTo(0, 6)
  })

  it('holes on the flip axis: a half turn shifts the stock where the waste has room', () => {
    for (const [length, width, thickness] of SIZES)
      for (const [a, b] of FLIPS)
        for (const rb of ROTATIONS) {
          const stock = { length, width, thickness }
          const [A, B] = [setup(a), setup(b, rb)]
          const axis = flipAxis(A, B, stock)!
          const run = Math.hypot(axis.to[0] - axis.from[0], axis.to[1] - axis.from[1])
          if (run < 50 || Math.min(...setupXY(A, stock)) < 14) continue
          const holes = suggestHoles(bare(stock), A, 6, undefined, axis, { later: B })!
          expect(seenShift(A, B, stock, holes, true), JSON.stringify(holes)).toBeGreaterThanOrEqual(
            9.99,
          )
          // and they still land on their dowels: each keeps its place along one common shift
          const map = setupMap(A, B, stock)
          const [s1, s2] = holes.map((h) => [map(h)[0] - h[0], map(h)[1] - h[1]])
          expect(Math.hypot(s1![0]! - s2![0]!, s1![1]! - s2![1]!)).toBeLessThan(0.01)
        }
  })

  it('corner holes for a turned setup differ too', () => {
    const stock = { length: 200, width: 110, thickness: 18 }
    const [A, B] = [setup('+z'), setup('+z', 180)]
    const holes = suggestHoles(bare(stock), A, 6, undefined, undefined, { later: B })!
    expect(seenShift(A, B, stock, holes)).toBeGreaterThanOrEqual(9.99)
  })
})

describe('the note on points that fit a wrong turn (DF1603)', () => {
  const plan = async (at: [string, string][]) => {
    const s = await planSetup()
    await roomForHoles(s)
    await s.run('design.facing.add', { partId: s.partId, on: 'stock.bottom', depth: '0.5' })
    const planId = await s.create({ machineLibraryItemId: s.machineId })
    const top = s.plan(planId).setups.find((x) => x.name === 'Top')!
    await s.run('plan.setup.move', { planId, setupId: top.id, toIndex: 0 })
    const later = s.plan(planId).setups[1]!
    for (const [x, y] of at)
      await s.run('plan.aid.set', {
        planId,
        setupId: top.id,
        forSetupId: later.id,
        aid: {
          kind: 'witnessMark',
          from: [x, y === '0' ? '4' : '56'],
          to: [x, y === '0' ? '-2' : '62'],
        },
      })
    return alignmentFindings(expectOk(loadPlan(s.d.doc, planId, 'test'))).filter(
      (f) => f.rule === 'fitsWrongTurn',
    )
  }

  it('is an info for a symmetric pair and silent for one that tells', async () => {
    const same = await plan([
      ['10', '0'],
      ['90', '60'],
    ])
    expect(same.map((f) => [f.severity, f.params['shift']])).toEqual([['info', 0]])
    expect(
      await plan([
        ['10', '0'],
        ['75', '60'],
      ]),
    ).toEqual([])
  })
})
