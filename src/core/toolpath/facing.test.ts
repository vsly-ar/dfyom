import { describe, expect, it } from 'vitest'
import { FACING_SIDE_CLEAR, facingRowInset, generateFacing, rowPositions } from './facing'
import { bullNose, endMill, facingInput } from './testing/fixtures'
import { Heightmap, steps } from './testing/oracles'
import { expectToolpathGolden } from './testing/golden'
import { cuttingLevels, stepsWithin, violations } from './testing/rules'
import { materialCheck, materialField } from './material-check'
import type { FacingInput } from './model'
import { expectOk } from '../../shared/testing/result'

const stock = { length: 30, width: 20, thickness: 10 }

describe('generateFacing', () => {
  it('golden: zigzag along X, climb, one level', async () => {
    const tp = generateFacing(facingInput(stock, endMill(10))).unwrap()
    await expectToolpathGolden(tp, '__golden__/facing-zigzag.txt')
  })

  it('golden: one-way along Y, conventional, two levels', async () => {
    const input = facingInput(stock, endMill(10), {
      strategy: { pattern: 'oneWay', axis: 'y', overshoot: 1, direction: 'conventional' },
      operation: { kind: 'facing', id: 'facing1', depth: 1 },
    })
    await expectToolpathGolden(generateFacing(input).unwrap(), '__golden__/facing-oneway.txt')
  })

  it('golden (PW6): a floor pass, its one level below the material left by the facing', async () => {
    const input = facingInput(stock, endMill(10), {
      strategy: {
        pattern: 'zigzag',
        axis: 'x',
        overshoot: 1,
        direction: 'climb',
        floorPass: true,
      },
      cutting: { spindleSpeed: 18000, feedRate: 800, plungeRate: 300, stepdown: 0.2, stepover: 6 },
      material: { top: -0.3 },
    })
    const tp = generateFacing(input).unwrap()
    await expectToolpathGolden(tp, '__golden__/facing-floor.txt')
    expect(tp.passes.every((p) => p.kind === 'floor')).toBe(true)
    const zs = tp.passes.flatMap((p) =>
      p.moves.flatMap((m) => (m.kind === 'drill' ? [] : [m.to[2]])),
    )
    expect(Math.min(...zs)).toBe(-0.5)
  })

  for (const pattern of ['zigzag', 'oneWay'] as const)
    for (const axis of ['x', 'y'] as const)
      it(`${pattern} along ${axis}: levels, stepover, coverage and safety`, () => {
        const tool = endMill(8)
        const input = facingInput(stock, tool, {
          strategy: { pattern, axis, overshoot: 1, direction: 'climb' },
          operation: { kind: 'facing', id: 'facing1', depth: 1.3 },
        })
        const tp = generateFacing(input).unwrap()
        expect(
          violations(tp, {
            feedRate: input.cutting.feedRate,
            plungeRate: input.cutting.plungeRate,
            retractZ: 2,
            clearanceZ: 10,
            rampAngle: 3,
            targetZ: -1.3,
            contains: (p) => p[2] >= -1.3 - 1e-9,
            // DF1003: One way rows go back low, 1 mm over the level's top
            ...(pattern === 'oneWay' ? { lowRapids: true } : {}),
          }),
        ).toEqual([])
        const zs = cuttingLevels(tp)
        expect(zs.at(-1)).toBeCloseTo(-1.3, 12)
        expect(stepsWithin(zs, 0, input.cutting.stepdown)).toBe(true)
        // rows step by at most the stepover
        const across = new Set<number>()
        for (const s of steps(tp))
          if (s.move.kind === 'line' && s.move.to[2] === -1.3)
            across.add(Math.round((axis === 'x' ? s.move.to[1] : s.move.to[0]) * 1e9) / 1e9)
        const rows = [...across].sort((a, b) => a - b)
        for (let i = 1; i < rows.length; i++)
          expect(rows[i]! - rows[i - 1]!).toBeLessThanOrEqual(input.cutting.stepover + 1e-9)
        // the whole stock top comes down to the facing depth
        const map = new Heightmap(stock.length, stock.width, 0.25)
        map.sweep(tool, tp)
        expect(Math.max(...map.z)).toBeCloseTo(-1.3, 9)
        // DF176: the cut reaches `overshoot` past the stock, no further: the tool centre stays
        // `facingRowInset` inside the ends of the rows; it enters over the stock by a 3° ramp
        // (`violations`), a vertical move only into what the level above cleared. DF1003: One way
        // rows start and end beside the stock, R + 1.5 mm past it
        const e =
          pattern === 'oneWay'
            ? -(4 + FACING_SIDE_CLEAR)
            : facingRowInset(1, 4, input.cutting.stepover)
        const us = steps(tp).map((s) => (axis === 'x' ? s.move.to[0] : s.move.to[1]))
        const along = axis === 'x' ? 30 : 20
        expect(Math.min(...us)).toBeCloseTo(e, 9)
        expect(Math.max(...us)).toBeCloseTo(along - e, 9)
        let floor = 0
        for (const s of steps(tp)) {
          if (s.move.kind !== 'line') continue
          const run = Math.hypot(s.move.to[0] - s.from[0], s.move.to[1] - s.from[1])
          if (run === 0 && s.move.to[2] < s.from[2])
            expect(s.move.to[2], `plunge at ${s.move.to.join(', ')}`).toBeGreaterThanOrEqual(
              floor - 1e-9,
            )
          if (run > 0 && s.move.to[2] === s.from[2]) floor = Math.min(floor, s.move.to[2])
        }
      })

  it('climb rows run −X along X and +Y along Y (M3, material on the right)', () => {
    const first = (axis: 'x' | 'y', direction: 'climb' | 'conventional') => {
      const tp = generateFacing(
        facingInput(stock, endMill(10), {
          strategy: { pattern: 'oneWay', axis, overshoot: 1, direction },
        }),
      ).unwrap()
      // the first row (past its entry ramp, which runs back and forth along it)
      const cut = steps(tp).find(
        (s) =>
          s.move.kind === 'line' &&
          s.move.to[2] === s.from[2] &&
          Math.hypot(s.move.to[0] - s.from[0], s.move.to[1] - s.from[1]) > 15,
      )!
      return axis === 'x'
        ? Math.sign(cut.move.to[0] - cut.from[0])
        : Math.sign(cut.move.to[1] - cut.from[1])
    }
    expect(first('x', 'climb')).toBe(-1)
    expect(first('x', 'conventional')).toBe(1)
    expect(first('y', 'climb')).toBe(1)
    expect(first('y', 'conventional')).toBe(-1)
  })

  it('DF176: an overshoot of the tool diameter keeps the side entry, the tool clear of the stock', () => {
    const tool = endMill(8)
    const tp = generateFacing(
      facingInput(stock, tool, {
        strategy: { pattern: 'oneWay', axis: 'x', overshoot: 8, direction: 'climb' },
      }),
    ).unwrap()
    for (const s of steps(tp))
      if (s.move.kind === 'line' && s.move.to[2] < s.from[2]) {
        expect(s.move.to[0] === s.from[0] && s.move.to[1] === s.from[1]).toBe(true)
        expect(s.move.to[0] < -4 || s.move.to[0] > 34).toBe(true)
      }
  })

  it('DF176: row ends cover the stock edge between rows and at the corners', () => {
    // the cut reaches `overshoot` past the edge between neighbouring rows: h = √(r² − (s/2)²)
    expect(facingRowInset(1, 3.11, 4.665)).toBeCloseTo(Math.sqrt(3.11 ** 2 - 2.3325 ** 2) - 1, 12)
    // a small overshoot: the outer row (flat edge `overshoot` past the stock) covers the corner
    expect(facingRowInset(0.2, 3, 4.5)).toBeCloseTo(Math.sqrt(0.2 * 5.8), 12)
    expect(facingRowInset(0, 3, 4.5)).toBe(0)
    // past the edge for a large overshoot
    expect(facingRowInset(5, 3, 6)).toBeCloseTo(-5, 12)
    // the whole stock comes down for overshoots across both branches
    for (const overshoot of [0, 0.3, 1, 2.5, 6]) {
      const tool = endMill(6)
      const tp = generateFacing(
        facingInput(stock, tool, {
          strategy: { pattern: 'zigzag', axis: 'x', overshoot, direction: 'climb' },
        }),
      ).unwrap()
      const map = new Heightmap(stock.length, stock.width, 0.1)
      map.sweep(tool, tp)
      expect(Math.max(...map.z), `overshoot ${overshoot}`).toBeCloseTo(-0.5, 9)
    }
  })

  it('a bull nose steps by at most its flat diameter', () => {
    const tool = bullNose(10, 3)
    const tp = generateFacing(facingInput(stock, tool)).unwrap()
    const map = new Heightmap(stock.length, stock.width, 0.25)
    map.sweep(tool, tp)
    expect(Math.max(...map.z)).toBeCloseTo(-0.5, 9)
  })

  it('rejects invalid values and a tool without a flat', () => {
    const bad = generateFacing(
      facingInput(stock, endMill(10), { operation: { kind: 'facing', id: 'f', depth: 0 } }),
    )
    expect(bad.unwrapErr().code).toBe('model.invariant')
    expect(bad.unwrapErr().issues[0]!.path).toEqual(['operation', 'depth'])
    const ball = generateFacing(facingInput(stock, { ...endMill(10), cornerRadius: 5 }))
    expect(ball.unwrapErr().code).toBe('plan.check')
  })
})

// DF1003: One way rows come down beside the stock, enter it at depth and go back low.
// Doc: docs/modes/plan-v0.1.md#one-way-rows-enter-beside-the-stock-df1003
describe('One way rows beside the stock (DF1003)', () => {
  const tool = endMill(6)
  const oneWay = (over: Partial<FacingInput['strategy']> = {}, depth = 1) =>
    facingInput(stock, tool, {
      strategy: { pattern: 'oneWay', axis: 'x', overshoot: 1, direction: 'climb', ...over },
      operation: { kind: 'facing', id: 'facing1', depth },
      cutting: { spindleSpeed: 18000, feedRate: 800, plungeRate: 200, stepdown: 0.4, stepover: 4 },
    })
  /** The distance from (x, y) to the stock's rectangle (0 on or over it). */
  const off = (x: number, y: number) =>
    Math.hypot(x - Math.min(30, Math.max(0, x)), y - Math.min(20, Math.max(0, y)))

  it('no ramp over the stock: every descent below its top is beside it, 1 mm clear of its side', () => {
    const tp = generateFacing(oneWay()).unwrap()
    const all = steps(tp)
    expect(all.some((s) => s.move.kind !== 'rapid' && s.move.role === 'ramp')).toBe(false)
    const descents = all.filter((s) => s.move.to[2] < s.from[2] - 1e-9 && s.move.to[2] < 0)
    // one per row and level: 3 levels of 5 rows
    expect(descents).toHaveLength(15)
    for (const s of descents) {
      const [x, y] = s.move.to
      expect(s.move.to[0]).toBe(s.from[0])
      expect(s.move.to[1]).toBe(s.from[1])
      expect(off(x, y) - 3, `descent at ${s.move.to.join(', ')}`).toBeGreaterThanOrEqual(1)
      expect(s.move.kind).toBe('rapid')
    }
    // rows run from beside one end to beside the other at depth, one cut each
    const cuts = all.filter((s) => s.move.kind === 'line')
    expect(cuts).toHaveLength(15)
    for (const s of cuts) {
      expect(s.move.to[2]).toBe(s.from[2])
      expect(Math.abs(s.move.to[0] - s.from[0])).toBeCloseTo(30 + 2 * (3 + FACING_SIDE_CLEAR), 9)
    }
  })

  it('goes back 1 mm over the level’s top: never through material, the whole top comes down', () => {
    const tp = generateFacing(oneWay()).unwrap()
    const levels = cuttingLevels(tp)
    expect(levels).toHaveLength(3)
    // a traverse between rows: 1 mm over its level's top (the stock top, then the level above)
    const lows = [0, ...levels.slice(0, -1)].map((top) => top + 1)
    for (const s of steps(tp))
      if (s.move.kind === 'rapid' && s.move.to[2] === s.from[2] && s.move.to[2] < 2) {
        const z = s.move.to[2]
        expect(
          lows.some((h) => Math.abs(z - h) < 1e-9),
          `traverse at ${z}`,
        ).toBe(true)
      }
    const field = materialField([30, 20], [0, 0], [tp], 10)
    const check = expectOk(materialCheck(field, [{ tool, toolpath: tp }]))
    expect(check.hits).toEqual([])
    const map = new Heightmap(stock.length, stock.width, 0.1)
    map.sweep(tool, tp)
    expect(Math.max(...map.z)).toBeCloseTo(-1, 9)
    // and the rules of every toolpath, its rapids low on purpose
    const rules = {
      feedRate: 800,
      plungeRate: 200,
      retractZ: 2,
      clearanceZ: 10,
      targetZ: -1,
      contains: () => true,
      lowRapids: true,
    } as const
    expect(violations(tp, rules)).toEqual([])
  })

  it('a row end outside the reach or the clip window keeps today’s ramps', () => {
    const ramps = (over: Partial<FacingInput['strategy']>) =>
      steps(generateFacing(oneWay(over)).unwrap()).filter(
        (s) => s.move.kind !== 'rapid' && s.move.role === 'ramp',
      ).length
    expect(ramps({})).toBe(0)
    // the far end 2 mm short of where it would start
    expect(ramps({ reach: { u: [-10, 30 + 3 + FACING_SIDE_CLEAR - 2] } })).toBeGreaterThan(0)
    expect(ramps({ reach: { u: [-10, 40] } })).toBe(0)
    // across the rows the reach does not matter
    expect(ramps({ reach: { v: [-1, 21] } })).toBe(0)
    expect(ramps({ window: { u: [-2, 40] } })).toBeGreaterThan(0)
  })

  it('zigzag rows are as before', () => {
    const zig = generateFacing(oneWay({ pattern: 'zigzag' })).unwrap()
    expect(steps(zig).some((s) => s.move.kind !== 'rapid' && s.move.role === 'ramp')).toBe(true)
  })
})

describe('rowPositions', () => {
  it('spreads rows evenly with at most the step between them', () => {
    expect(rowPositions(0, 10, 4)).toEqual([0, 10 / 3, 20 / 3, 10])
    expect(rowPositions(0, 8, 4)).toEqual([0, 4, 8])
    expect(rowPositions(5, 3, 4)).toEqual([4])
  })
})
