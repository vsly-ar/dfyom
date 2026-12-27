// The stock sized to a model (UX audit 3 H1, H2): the default margin, the size, the centred fit.
// Spec: docs/modes/reference-model.md#stock-to-model
import { describe, expect, it } from 'vitest'
import {
  centredFit,
  fitZFor,
  modelStockMargin,
  placedMargin,
  stockForModel,
  stockToPlaced,
} from './model-stock'

describe('stock to model', () => {
  it('margin: the rule of every part, wider for a wider smallest flat end mill (UXD-10)', () => {
    expect(modelStockMargin(undefined, 'mm')).toBe(9)
    expect(modelStockMargin(3.175, 'mm')).toBe(9)
    expect(modelStockMargin(6.35, 'mm')).toBe(9)
    expect(modelStockMargin(8, 'mm')).toBe(10)
    expect(modelStockMargin(undefined, 'inch') / 25.4).toBeCloseTo(0.35, 9)
  })

  it('size: the box + 2 × margin up to 0.1 mm; the model height unless a board is given', () => {
    expect(stockForModel({ x: 100, y: 60, z: 20 }, 10)).toEqual({
      length: 120,
      width: 80,
      thickness: 20,
    })
    expect(stockForModel({ x: 249.53, y: 177.1, z: 39 }, 5, 40)).toEqual({
      length: 259.6,
      width: 187.1,
      thickness: 40,
    })
  })

  it('a model exactly the stock size fits with margin 0; a larger one sticks out per axis', () => {
    const stock = { length: 100, width: 60, thickness: 20 }
    expect(centredFit({ x: 100, y: 60, z: 20 }, stock)).toEqual({
      fits: true,
      margin: 0,
      over: { x: 0, y: 0, z: 0 },
    })
    expect(centredFit({ x: 80, y: 50, z: 10 }, stock)).toMatchObject({ fits: true, margin: 5 })
    const out = centredFit({ x: 249.5, y: 50, z: 39 }, stock)
    expect(out.fits).toBe(false)
    expect(out.over).toEqual({ x: 149.5, y: 0, z: 19 })
  })

  it('Size stock to model (H2): the placed box + margin; a thicker board is kept', () => {
    const placed = { min: { x: -20, y: 5, z: -25 }, max: { x: 229.5, y: 55, z: 0 } }
    // a 20 mm board is too thin for the 25 mm model: the model's height, on the stock bottom
    expect(stockToPlaced(placed, 10, 20)).toEqual({
      stock: { length: 269.5, width: 70, thickness: 25 },
      z: 'bottom',
    })
    // a 30 mm board holds it: kept, the model's top at the stock top
    expect(stockToPlaced(placed, 0, 30)).toEqual({
      stock: { length: 249.5, width: 50, thickness: 30 },
      z: 'top',
    })
  })

  it('the free side of a placed box; the fitted height', () => {
    const stock = { length: 100, width: 60, thickness: 20 }
    expect(placedMargin({ min: { x: 0, y: 0, z: -20 }, max: { x: 100, y: 60, z: 0 } }, stock)).toBe(
      0,
    )
    expect(placedMargin({ min: { x: 5, y: 8, z: -5 }, max: { x: 90, y: 50, z: 0 } }, stock)).toBe(5)
    expect(fitZFor(20, 20)).toBe('bottom')
    expect(fitZFor(22, 20)).toBe('top')
  })
})
