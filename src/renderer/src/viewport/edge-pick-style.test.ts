// DF648 (EB3d review): a hovered single side of a cut loop stands out from its whole loop.
// Spec: docs/conventions/ui.md#pick-edges-eb3
import { describe, expect, it } from 'vitest'
import { loopStyle } from './edge-pick-style'

describe('loopStyle', () => {
  it('a hovered single side: the selection colour, wider than a hovered loop, on top', () => {
    const side = loopStyle({ state: 'free', narrow: true }, true)
    const loop = loopStyle({ state: 'free' }, true)
    expect(side.colour).toBe('selected')
    expect(loop.colour).toBe('aid')
    expect(side.width).toBeGreaterThan(loop.width + 1)
    expect(side.renderOrder).toBeGreaterThan(loop.renderOrder)
  })

  it('loops keep their look: free neutral, picked in the selection colour, dimmed thin', () => {
    expect(loopStyle({ state: 'free' }, false)).toEqual({
      colour: 'aid',
      width: 1.5,
      opacity: 0.9,
      renderOrder: 3,
    })
    expect(loopStyle({ state: 'picked', narrow: true }, false).colour).toBe('selected')
    expect(loopStyle({ state: 'dimmed' }, false)).toMatchObject({ colour: 'edge', width: 1.25 })
    expect(loopStyle({ state: 'taken', narrow: true }, true).colour).toBe('edge')
  })
})
