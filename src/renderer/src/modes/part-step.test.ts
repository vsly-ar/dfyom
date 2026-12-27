// Spec: docs/conventions/ui.md#selecting-in-a-large-plan-df1501
import { describe, expect, it } from 'vitest'
import type { ViewportMesh } from '../viewport'
import { keptMesh } from './part-step'

const mesh = (x: number, surface = 'a.floor'): ViewportMesh => ({
  positions: new Float32Array([0, 0, 0, x, 0, 0, 0, 1, 0]),
  indices: new Uint32Array([0, 1, 2]),
  triangleSurface: new Uint32Array([0]),
  surfaces: [surface],
})

describe('keptMesh (DF1501)', () => {
  it('gives the mesh object drawn before for an equal answer, and only for an equal one', () => {
    const kept: ViewportMesh[] = []
    const first = mesh(1)
    expect(keptMesh(kept, first)).toBe(first)
    const second = mesh(2)
    expect(keptMesh(kept, second)).toBe(second)
    expect(keptMesh(kept, mesh(1))).toBe(first)
    const named = mesh(1, 'b.floor')
    expect(keptMesh(kept, named)).toBe(named)
    const turned = { ...mesh(1), indices: new Uint32Array([1, 2, 0]) }
    expect(keptMesh(kept, turned)).toBe(turned)
  })

  it('keeps eight, the last drawn', () => {
    const kept: ViewportMesh[] = []
    const first = keptMesh(kept, mesh(0))
    const second = keptMesh(kept, mesh(1))
    for (let i = 2; i < 8; i++) keptMesh(kept, mesh(i))
    expect(keptMesh(kept, mesh(0))).toBe(first)
    keptMesh(kept, mesh(8))
    expect(kept).toHaveLength(8)
    expect(keptMesh(kept, mesh(1))).not.toBe(second)
    expect(keptMesh(kept, mesh(0))).toBe(first)
  })
})
