// DF672: the tool's projection on the work: which rings (cutting Ø, shank Ø when it differs) and
// their points. Doc: docs/conventions/ui.md#tool-projection-df672
import { describe, expect, it } from 'vitest'
import { toolShape, type ToolShapeInput } from '../../../core/library/tool-shape'
import {
  projectionRings,
  ringDash,
  ringPoints,
  RING_SEGMENTS,
  SHANK_DASHES,
} from './tool-projection'

const flat: ToolShapeInput = { type: 'flatEndMill', diameter: 6, fluteLength: 20, stickout: 30 }

describe('projectionRings (DF672)', () => {
  it('an unknown tool: no rings', () => {
    expect(projectionRings(undefined)).toEqual([])
  })

  it('no shank Ø in the library: the cutting ring alone', () => {
    expect(projectionRings(toolShape(flat))).toEqual([{ radius: 3, kind: 'cutting' }])
  })

  it('a shank Ø equal to the cutting Ø: one ring', () => {
    expect(projectionRings(toolShape({ ...flat, shankDiameter: 6 }))).toEqual([
      { radius: 3, kind: 'cutting' },
    ])
    // within a micron counts as equal
    expect(projectionRings(toolShape({ ...flat, shankDiameter: 6.001 }))).toHaveLength(1)
  })

  it('a wider shank: the cutting ring and the shank ring', () => {
    expect(projectionRings(toolShape({ ...flat, diameter: 3, shankDiameter: 6 }))).toEqual([
      { radius: 1.5, kind: 'cutting' },
      { radius: 3, kind: 'shank' },
    ])
  })

  it('a narrower shank (a reduced-shank cutter or a V-bit wider than its shank) too', () => {
    const v = toolShape({
      type: 'chamferMill',
      diameter: 12,
      angle: 90,
      fluteLength: 6,
      shankDiameter: 6,
      stickout: 25,
    })
    expect(projectionRings(v)).toEqual([
      { radius: 6, kind: 'cutting' },
      { radius: 3, kind: 'shank' },
    ])
  })
})

describe('ringPoints / ringDash (DF672)', () => {
  it('a closed circle of the radius in the XY plane', () => {
    const p = ringPoints(2.5)
    expect(p).toHaveLength(RING_SEGMENTS + 1)
    expect(p[0]).toEqual(p.at(-1))
    for (const [x, y, z] of p) {
      expect(Math.hypot(x, y)).toBeCloseTo(2.5, 9)
      expect(z).toBe(0)
    }
  })

  it('equal dashes and gaps around the ring', () => {
    const { dash, gap } = ringDash(4)
    expect(dash).toBeCloseTo(gap, 12)
    expect((dash + gap) * SHANK_DASHES).toBeCloseTo(2 * Math.PI * 4, 9)
  })
})
