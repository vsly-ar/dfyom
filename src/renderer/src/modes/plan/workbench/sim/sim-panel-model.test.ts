// The Simulation panel's rows (SV3): Now and Next change at unit boundaries only; a unit's pass
// type from its stored pass or its own-tool operation.
// Doc: docs/plans/proposal-plan-simulation.md#the-panel
import { describe, expect, it } from 'vitest'
import { nextChange, nextPass, nextUnit, nowUnit, passOf, unitPassType } from './sim-panel-model'

const units = [
  { inScope: false, start: 0 },
  { inScope: true, start: 0 },
  { inScope: true, start: 0 },
  { inScope: true, start: 40 },
  { inScope: false, start: 60 },
  { inScope: true, start: 60 },
]

describe('sim panel rows (SV3)', () => {
  it('Now: the last scope unit started; Next: the next that starts later', () => {
    expect(nowUnit(units, 0)).toBe(2)
    expect(nextUnit(units, 2)).toBe(3)
    expect(nowUnit(units, 39.9)).toBe(2)
    expect(nowUnit(units, 40)).toBe(3)
    expect(nextUnit(units, 3)).toBe(5)
    expect(nowUnit(units, 99)).toBe(5)
    expect(nextUnit(units, 5)).toBeUndefined()
    expect(nowUnit([units[0]!], 1)).toBeUndefined()
    expect(nextUnit(units, undefined)).toBeUndefined()
  })

  it('a pass is its consecutive units of one operation and pass (its levels)', () => {
    const u = (op: string, pass: string, start: number, end: number, inScope = true) => ({
      planOperationId: op,
      passId: pass,
      start,
      end,
      inScope,
    })
    const levels = [
      u('a_rough', 'r', 0, 10),
      u('a_rough', 'r', 10, 20),
      u('a', 'walls', 20, 20), // no time
      u('b', 'x', 20, 20, false),
      u('a', 'floor', 20, 30),
      u('a', 'floor', 30, 35),
    ]
    expect(passOf(levels, 1)).toEqual({ from: 0, to: 1, start: 0, end: 20 })
    expect(nextPass(levels, passOf(levels, 0))).toEqual({ from: 4, to: 5, start: 20, end: 35 })
    expect(nextPass(levels, passOf(levels, 4))).toBeUndefined()
    expect(passOf(levels, undefined)).toBeUndefined()
  })

  it('the next tool change after the playhead', () => {
    const changes = [
      { at: 10, unit: 2, toolId: 'b', toolNumber: 2 },
      { at: 30, unit: 4, toolId: 'a', toolNumber: 1 },
    ]
    expect(nextChange(changes, 0)?.at).toBe(10)
    expect(nextChange(changes, 10)?.at).toBe(30)
    expect(nextChange(changes, 30)).toBeUndefined()
  })

  it('a unit’s pass type: stored, else its own-tool operation’s', () => {
    const plan = { setups: [{ passes: [{ id: 'p1', type: 'walls' }] }] } as never
    expect(unitPassType(plan, { planOperationId: 'op1', passId: 'p1' })).toBe('walls')
    expect(unitPassType(plan, { planOperationId: 'op1_rough', passId: 'op1_rough.x' })).toBe(
      'rough',
    )
    expect(unitPassType(plan, { planOperationId: 'op1_texture' })).toBe('texture')
    expect(unitPassType(plan, { planOperationId: 'op1', passId: 'op1.chamfer' })).toBe('chamfer')
    expect(unitPassType(plan, { planOperationId: 'op1' })).toBeUndefined()
  })
})
