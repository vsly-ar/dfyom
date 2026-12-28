// Hardening DF227 SM7: the simulated stock's colour rules (the shader does the same per vertex):
// deviation colours (over-cut, on size, material left), the design texture's sentinels, and the
// Tool colours per plan-wide tool index, in turn. Doc: docs/modes/run-simulation.md#implementation-sm7
import { describe, expect, it } from 'vitest'
import {
  DESIGN_BAND,
  DESIGN_EMPTY,
  DESIGN_OUTSIDE,
} from '../../../core/design/reference-compare-sim'
import { paletteFrom } from './colours'
import {
  designCell,
  emptyDeviation,
  deviationColour,
  simDesignTexture,
  SIM_DEVIATION_THRESHOLD,
  toolColour,
  toolToken,
} from './sim-colours'

const palette = paletteFrom({
  '--vp-stock': '#808080',
  '--vp-dev-neutral': '#b4bbb9',
  '--danger': '#c9363a',
  '--info': '#2f6fc0',
  ...Object.fromEntries(
    ['#4e79a7', '#f28e2b', '#59a14f', '#b07aa1', '#edc948', '#76b7b2', '#ff9da7', '#9c755f'].map(
      (c, i) => [`--vp-cut-tool-${i + 1}`, c],
    ),
  ),
})

describe('the simulated stock colours (DF227 SM7)', () => {
  it('colours deviation: on size neutral, over-cut toward danger, material left toward info', () => {
    const t = SIM_DEVIATION_THRESHOLD
    expect(deviationColour(0, t, palette)).toEqual(palette.devNeutral)
    expect(deviationColour(0.09, t, palette)).toEqual(palette.devNeutral)
    expect(deviationColour(-0.09, t, palette)).toEqual(palette.devNeutral)
    // full at 1 mm and beyond
    expect(deviationColour(-1, t, palette)).toEqual(palette.danger)
    expect(deviationColour(-3, t, palette)).toEqual(palette.danger)
    expect(deviationColour(1, t, palette)).toEqual(palette.info)
    // just past the threshold: visibly off neutral, short of full, on its own side
    const over = deviationColour(-0.15, t, palette)
    const left = deviationColour(0.15, t, palette)
    expect(over[0]).toBeGreaterThan(palette.devNeutral[0] - 0.01)
    expect(over[2]).toBeLessThan(palette.devNeutral[2])
    expect(left[2]).toBeGreaterThan(left[0])
    expect(over).not.toEqual(palette.danger)
  })

  it('reads the design texture sentinels', () => {
    expect(designCell(DESIGN_OUTSIDE)).toBe('outside')
    expect(designCell(DESIGN_BAND)).toBe('band')
    expect(designCell(DESIGN_EMPTY - 2)).toBe('empty')
    expect(designCell(0)).toBe('compared')
    expect(designCell(-12)).toBe('compared')
  })

  it('DF1608: a tab as high as planned is no deviation, a wall left standing is one', () => {
    expect(emptyDeviation(DESIGN_EMPTY - 2, 2, 0.1)).toBe(0)
    expect(emptyDeviation(DESIGN_EMPTY - 2, 18, 0.1)).toBe(18)
    // no tabs planned
    expect(emptyDeviation(DESIGN_EMPTY, 2, 0.1)).toBe(2)
    expect(emptyDeviation(DESIGN_EMPTY, 0, 0.1)).toBe(0)
  })

  it('colours each plan-wide tool index in turn; raw keeps the Material look', () => {
    expect(toolColour(0, palette)).toBeUndefined()
    expect(toolColour(1, palette)).toEqual(palette.cutTool1)
    expect(toolColour(2, palette)).toEqual(palette.cutTool2)
    expect(toolColour(8, palette)).toEqual(palette.cutTool8)
    // a ninth tool takes the first colour again
    expect(toolColour(9, palette)).toEqual(palette.cutTool1)
    expect(toolToken(1)).toBe('--vp-cut-tool-1')
    expect(toolToken(10)).toBe('--vp-cut-tool-2')
    expect(palette.cutTool1).not.toEqual(palette.cutTool2)
  })

  it('maps the plan part on the stock grid only when the grids agree', () => {
    // one quad over the whole 10 × 10 stock at z −2 (top) and −5 (bottom)
    const positions = Float32Array.from([
      0, 0, -2, 10, 0, -2, 10, 10, -2, 0, 10, -2, 0, 0, -5, 10, 0, -5, 10, 10, -5, 0, 10, -5,
    ])
    const indices = Uint32Array.from([0, 1, 2, 0, 2, 3, 4, 5, 6, 4, 6, 7])
    const stock = { length: 10, width: 10, thickness: 6 }
    const t = simDesignTexture({ positions, indices }, { stock, cell: 1, nu: 10, nv: 10 })!
    expect(t).toHaveLength(200)
    const c = 5 * 10 + 5
    expect(t[2 * c]).toBeCloseTo(4, 5) // top 2 mm under the stock's top (stock frame)
    expect(t[2 * c + 1]).toBeCloseTo(-1, 5) // −bottom: 1 mm above the stock's bottom
    expect(simDesignTexture({ positions, indices }, { stock, cell: 1, nu: 20, nv: 10 })).toBe(
      undefined,
    )
  })
})
