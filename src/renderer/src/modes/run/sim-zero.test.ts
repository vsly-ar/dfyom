// "Zero at stock corner" (hardening DF227 SM4b): the work coordinates sent and the at-corner test.
// Doc: docs/modes/run-simulation.md#implementation-sm4b
import { describe, expect, it } from 'vitest'
import { AT_CORNER_TOLERANCE, atCorner, cornerValues } from './sim-zero'

describe('Zero at stock corner', () => {
  it('sends the work coordinates that put G54 on the target (MPos − target)', () => {
    expect(cornerValues([-100, -50, -10], [-280, -190, -40])).toEqual([180, 140, 30])
  })

  it('counts G54 as on the corner within the tolerance on every axis', () => {
    const c = [-280, -190, -40] as const
    expect(atCorner(c, c)).toBe(true)
    expect(atCorner([-280 + AT_CORNER_TOLERANCE / 2, -190, -40], c)).toBe(true)
    expect(atCorner([-280, -190, -39.9], c)).toBe(false)
    expect(atCorner([0, 0, 0], c)).toBe(false)
  })
})
