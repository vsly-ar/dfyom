// "Zero at stock corner" (hardening DF227 SM4b): the work coordinates sent and the at-corner test.
// Doc: docs/modes/run-simulation.md#implementation-sm4b
import { describe, expect, it } from 'vitest'
import {
  AT_CORNER_TOLERANCE,
  ON_STOCK_TOLERANCE,
  atCorner,
  cornerValues,
  simFrameKey,
  zeroOnStock,
} from './sim-zero'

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

  it('DF638: the framing key changes with each new zero off the corner, not with float dust', () => {
    const c = [-280, -190, -40] as const
    expect(simFrameKey(c, c)).toBe('corner')
    const a = simFrameKey([-10, -180, -40], c)
    expect(a).not.toBe('corner')
    expect(simFrameKey([-270, -180, -40], c)).not.toBe(a)
    expect(simFrameKey([-10 + 1e-7, -180, -40], c)).toBe(a)
    expect(simFrameKey([-10, -180, -40], undefined)).toBe(a)
  })

  it('DF584: G54 on the laid stock: inside its box, faces included; the home corner is off it', () => {
    const stock = { length: 120, width: 80, thickness: 22 }
    // top up, laid with its corner at MPos (-280, -190, -62): s = p - t
    const top = [1, 0, 0, -280, 0, 1, 0, -190, 0, 0, 1, -62]
    expect(zeroOnStock([-280, -190, -40], stock, top)).toBe(true) // the top's front-left corner
    expect(zeroOnStock([-220, -150, -50], stock, top)).toBe(true) // inside
    expect(zeroOnStock([-280 - ON_STOCK_TOLERANCE / 2, -190, -40], stock, top)).toBe(true)
    expect(zeroOnStock([-1, -1, -1], stock, top)).toBe(false) // the home corner (L16)
    expect(zeroOnStock([-280, -190, -30], stock, top)).toBe(false) // Z0 8 mm above the top
    expect(zeroOnStock([-150, -190, -40], stock, top)).toBe(false) // X past the stock
    // bottom up (turned about X): s = Rᵀ (p − t) with R = diag(1, −1, −1), t at the far top edge
    const bottom = [1, 0, 0, -280, 0, -1, 0, -110, 0, 0, -1, -40]
    expect(zeroOnStock([-280, -190, -40], stock, bottom)).toBe(true)
    expect(zeroOnStock([-280, -100, -40], stock, bottom)).toBe(false)
  })
})
