// DF257: a toolpath's numbers for the Passes tab (docs/plans/proposal-plan-workbench.md#pass-stats-df257)
import { describe, expect, it } from 'vitest'
import { generateFacing } from './facing'
import { toolpathInfo } from './info'
import type { Toolpath } from './model'
import { toolpathStats } from './stats'
import { endMill, facingInput } from './testing/fixtures'

const stock = { length: 30, width: 20, thickness: 10 }

describe('toolpathInfo', () => {
  const tp = generateFacing(
    facingInput(stock, endMill(10), {
      strategy: { pattern: 'oneWay', axis: 'x', overshoot: 1, direction: 'climb' },
      operation: { kind: 'facing', id: 'facing1', depth: 1 },
    }),
  ).unwrap()

  it('the whole toolpath: its stats, levels, entries, retracts and extent', () => {
    const i = toolpathInfo(tp)!
    expect(i.cutLength).toBe(tp.stats.cutLength)
    expect(i.rapidLength).toBe(tp.stats.rapidLength)
    expect(i.seconds).toBe(tp.stats.estimatedSeconds)
    expect(i.starvedSeconds).toBe(tp.stats.starvedSeconds)
    // stepdown 0.5 to a depth of 1: two levels
    expect(i.levels).toBe(2)
    const moves = tp.passes.flatMap((p) => p.moves).flatMap((m) => (m.kind === 'drill' ? [] : [m]))
    expect(i.retracts).toBe(moves.filter((m) => m.role === 'retract').length)
    expect(i.plunges + i.ramps).toBe(
      moves.filter((m) => m.role === 'plunge' || m.role === 'ramp').length,
    )
    expect(i.retracts).toBeGreaterThan(0)
    expect(i.holes).toBe(0)
    expect(i.lo[2]).toBeCloseTo(-1, 9)
    expect(i.hi[2]).toBe(10)
    const xs = moves.map((m) => m.to[0])
    expect(i.lo[0]).toBe(Math.min(...xs))
    expect(i.hi[0]).toBe(Math.max(...xs))
  })

  it('a pass type: its passes alone, untyped ones following the pass before; none: undefined', () => {
    const [first, ...rest] = tp.passes
    const tagged: Toolpath = {
      ...tp,
      passes: [{ ...first!, passId: 'clear' }, ...rest.map((p) => ({ ...p, passId: 'walls' }))],
    }
    const clear = toolpathInfo(tagged, 'clear')!
    expect(clear.cutLength).toBeCloseTo(toolpathStats([first!]).cutLength, 9)
    const walls = toolpathInfo(tagged, 'walls')
    if (rest.length > 0) expect(walls!.cutLength).toBeGreaterThan(0)
    expect(toolpathInfo(tagged, 'drill')).toBeUndefined()
    // DF1043: the serial wait is the whole toolpath's only
    if (rest.length > 0) expect(clear.starvedSeconds).toBeUndefined()
    // the shares add up to the toolpath's time
    expect(clear.seconds + (walls?.seconds ?? 0)).toBeCloseTo(tp.stats.estimatedSeconds, 6)
  })
})
