import { describe, expect, it } from 'vitest'
import { overTurnedArc } from './arc-turns'

describe('overTurnedArc', () => {
  const at = (...lines: string[]) => overTurnedArc(['G0 X10 Y0', ...lines], 'mm')

  it('lets half circles pass, both ways and as modal lines', () => {
    expect(at('G2 X-10 I-10 J0 F500', '(X1 Y1)', 'X10 I10 J0', 'G3 X-10 I-10 J0')).toBeUndefined()
  })

  it('finds a full circle, a wrong direction and inch arcs', () => {
    expect(at('G1 Z-1 F100', 'G2 X10 Y0 I-100 J0')).toMatchObject({
      path: ['lines', 2],
      rule: 'arcSweep',
    })
    expect(at('G2 X0 Y10 I-10 J0')).toMatchObject({ rule: 'arcSweep' })
    expect(at('G3 X0 Y10 I-10 J0')).toBeUndefined()
    expect(overTurnedArc(['G0 X1 Y0', 'G3 X1 Y0 I-1 J0'], 'in')).toBeDefined()
  })
})
