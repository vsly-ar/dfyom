// Hover preview geometry (hardening DF218): guides through the target and the arrow from the tool.
// Spec: docs/modes/run-goto.md#hover-preview-df218
import { describe, expect, it } from 'vitest'
import { ARROW_HEAD, GUIDE_REACH_MM, hoverGuides } from './hover-target'

describe('hoverGuides (DF218)', () => {
  it('guides through the target along X, Y and Z, across the travel box', () => {
    const g = hoverGuides([10, 20, 5], null, { min: [-100, -50, -30], max: [200, 150, 40] })
    expect(g.axes).toEqual([
      [
        [-100, 20, 5],
        [200, 20, 5],
      ],
      [
        [10, -50, 5],
        [10, 150, 5],
      ],
      [
        [10, 20, -30],
        [10, 20, 40],
      ],
    ])
    expect(g.arrow).toBeUndefined()
  })

  it('without a box the guides reach a fixed distance; a target outside the box is still crossed', () => {
    const free = hoverGuides([0, 0, 0], null)
    expect(free.axes[0]).toEqual([
      [-GUIDE_REACH_MM, 0, 0],
      [GUIDE_REACH_MM, 0, 0],
    ])
    const out = hoverGuides([300, 0, 0], null, { min: [0, 0, 0], max: [100, 100, 100] })
    expect(out.axes[0]).toEqual([
      [0, 0, 0],
      [305, 0, 0],
    ])
  })

  it('the arrow runs from the tool to the head base, pointing at the target', () => {
    const g = hoverGuides([100, 0, 0], [0, 0, 0])
    expect(g.arrow).toEqual({
      from: [0, 0, 0],
      base: [100 - ARROW_HEAD.length, 0, 0],
      dir: [1, 0, 0],
      headLength: ARROW_HEAD.length,
    })
    // a short arrow: the head is half of it; at the target: none
    expect(hoverGuides([4, 0, 0], [0, 0, 0]).arrow?.headLength).toBe(2)
    expect(hoverGuides([0.1, 0, 0], [0, 0, 0]).arrow).toBeUndefined()
  })
})
