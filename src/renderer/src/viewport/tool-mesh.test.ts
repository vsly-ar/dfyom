// DF614: the tool marker's meshes follow the tool (a V-bit, a ball and a flat end mill differ),
// sit with the tip at the origin, face outward, and are built once per shape.
// Doc: docs/conventions/ui.md#tool-shape-df614-df615
import { afterEach, describe, expect, it } from 'vitest'
import type { BufferGeometry } from 'three'
import { toolShape, type ToolShapeInput } from '../../../core/library/tool-shape'
import { clearToolMeshes, revolve, smoothRuns, toolMeshes } from './tool-mesh'

const flat: ToolShapeInput = { type: 'flatEndMill', diameter: 6, fluteLength: 20, stickout: 30 }
const ball: ToolShapeInput = { ...flat, type: 'ballEndMill' }
const vbit: ToolShapeInput = {
  type: 'chamferMill',
  diameter: 6,
  angle: 60,
  fluteLength: 6,
  stickout: 20,
}

const box = (g: BufferGeometry) => {
  g.computeBoundingBox()
  return g.boundingBox!
}

afterEach(() => clearToolMeshes())

describe('tool meshes (DF614)', () => {
  it('the tip at the origin, the flutes as wide as the tool, the shank up to the stickout', () => {
    const m = toolMeshes(toolShape(flat))
    const f = box(m.flutes)
    expect(f.min.z).toBeCloseTo(0, 6)
    expect(f.max.z).toBeCloseTo(20, 6)
    expect(f.max.x).toBeCloseTo(3, 4)
    expect(box(m.shank!).max.z).toBeCloseTo(30, 6)
    expect(m.nut).toBeNull()
  })

  it('changes with the tool: a V-bit, a ball and a flat end mill give different meshes', () => {
    const pos = (s: ToolShapeInput) =>
      Array.from(toolMeshes(toolShape(s)).flutes.getAttribute('position').array)
    const [a, b, c] = [pos(flat), pos(ball), pos(vbit)]
    expect(a).not.toEqual(b)
    expect(b).not.toEqual(c)
    expect(a).not.toEqual(c)
    // the V-bit's flutes narrow to a point: half way up its cone it is half as wide
    const v = toolMeshes(toolShape(vbit)).flutes.getAttribute('position')
    const coneTop = 3 / Math.tan(Math.PI / 6)
    for (let i = 0; i < v.count; i++) {
      const r = Math.hypot(v.getX(i), v.getY(i))
      if (v.getZ(i) < coneTop - 1e-6) expect(r).toBeCloseTo((3 * v.getZ(i)) / coneTop, 4)
    }
  })

  it('normals point outward (the side away from the axis, the flat end down)', () => {
    const g = revolve(toolShape(flat).flutes)
    const p = g.getAttribute('position')
    const n = g.getAttribute('normal')
    for (let i = 0; i < p.count; i++) {
      const r = Math.hypot(p.getX(i), p.getY(i))
      if (p.getZ(i) > 1e-6 && r > 2.999)
        expect(n.getX(i) * p.getX(i) + n.getY(i) * p.getY(i)).toBeGreaterThan(0)
      if (p.getZ(i) < 1e-6 && r < 2.9) expect(n.getZ(i)).toBeCloseTo(-1, 6)
    }
  })

  it('creases at sharp turns, smooth along an arc', () => {
    expect(smoothRuns(toolShape(flat).flutes)).toHaveLength(2)
    expect(smoothRuns(toolShape(ball).flutes)).toHaveLength(1)
  })

  it('built once per shape: the same shape again is the same geometry', () => {
    const a = toolMeshes(toolShape(ball))
    expect(toolMeshes(toolShape({ ...ball })).flutes).toBe(a.flutes)
    expect(toolMeshes(toolShape({ ...ball, stickout: 25 })).flutes).not.toBe(a.flutes)
  })

  it('the nut stub when the holder is known', () => {
    const m = toolMeshes(toolShape({ ...flat, nut: { diameter: 19, length: 12 } }))
    const n = box(m.nut!)
    expect(n.min.z).toBeCloseTo(30, 6)
    expect(n.max.z).toBeCloseTo(42, 6)
    expect(n.max.x).toBeCloseTo(9.5, 4)
  })
})
