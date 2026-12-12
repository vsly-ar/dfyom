// DF614: the tool's half-section for the 3D view, per type: the tip at height 0, the flutes' radius
// and length, the shank up to the stickout, the nut stub. Doc: docs/conventions/ui.md#tool-shape-df614-df615
import { describe, expect, it } from 'vitest'
import { parseWith } from '../../shared/parse'
import { expectOk } from '../../shared/testing/result'
import { deg, flatEndMillValues, len } from './library.fixture'
import { Tool } from './tool'
import { ToolValuesDtoSchema } from './tool.dto'
import { toolShape, toolShapeOf, type ProfilePoint, type ToolShapeInput } from './tool-shape'

const base: ToolShapeInput = { type: 'flatEndMill', diameter: 6, fluteLength: 20, stickout: 30 }
const maxR = (ps: readonly ProfilePoint[]) => Math.max(...ps.map((p) => p[0]))
const minZ = (ps: readonly ProfilePoint[]) => Math.min(...ps.map((p) => p[1]))
const maxZ = (ps: readonly ProfilePoint[]) => Math.max(...ps.map((p) => p[1]))
/** Heights never fall along the profile (a revolved profile from the tip up). */
const rising = (ps: readonly ProfilePoint[]) =>
  ps.every((p, i) => i === 0 || p[1] >= ps[i - 1]![1] - 1e-9)
/** The radius at height z on the outside of the flutes (the last point at or below z). */
const radiusAt = (ps: readonly ProfilePoint[], z: number) => {
  for (let i = 1; i < ps.length; i++) {
    const a = ps[i - 1]!
    const b = ps[i]!
    if (b[1] >= z && a[1] <= z && b[1] > a[1])
      return a[0] + ((b[0] - a[0]) * (z - a[1])) / (b[1] - a[1])
  }
  return NaN
}

describe('toolShape (DF614)', () => {
  it('flat end mill: a flat end at the tip, DC/2 up to the flutes, the shank to the stickout', () => {
    const s = toolShape(base)
    expect(s.flutes.slice(0, 3)).toEqual([
      [0, 0],
      [3, 0],
      [3, 20],
    ])
    expect(s.shank.at(-2)).toEqual([3, 30])
    expect(s.shank.at(-1)).toEqual([0, 30])
    expect(s.length).toBe(30)
    expect(s.radius).toBe(3)
    expect(s.nut).toBeUndefined()
    expect(rising(s.flutes) && rising(s.shank)).toBe(true)
  })

  it('ball end mill: a half sphere of DC/2 from the tip, tangent to the side', () => {
    const s = toolShape({ ...base, type: 'ballEndMill' })
    expect(s.flutes[0]![0]).toBeCloseTo(0, 9)
    expect(s.flutes[0]![1]).toBeCloseTo(0, 9)
    // every arc point on the sphere about (0, R)
    const arc = s.flutes.filter((p) => p[1] <= 3 + 1e-9)
    for (const [r, z] of arc) expect(Math.hypot(r, z - 3)).toBeCloseTo(3, 9)
    expect(radiusAt(s.flutes, 3)).toBeCloseTo(3, 9)
    expect(maxR(s.flutes)).toBeCloseTo(3, 9)
    expect(maxZ(s.flutes)).toBe(20)
  })

  it('bull nose: flat to DC/2 − RE, then the corner arc of RE', () => {
    const s = toolShape({ ...base, type: 'bullNoseEndMill', cornerRadius: 1 })
    expect(s.flutes[1]![0]).toBeCloseTo(2, 9)
    expect(s.flutes[1]![1]).toBeCloseTo(0, 9)
    expect(radiusAt(s.flutes, 1)).toBeCloseTo(3, 9)
    expect(minZ(s.flutes)).toBeCloseTo(0, 9)
  })

  it('drill: the point cone of SIG', () => {
    const s = toolShape({ ...base, type: 'drill', pointAngle: 118 })
    const h = 3 / Math.tan((59 * Math.PI) / 180)
    expect(s.flutes[0]).toEqual([0, 0])
    expect(s.flutes[1]![0]).toBe(3)
    expect(s.flutes[1]![1]).toBeCloseTo(h, 9)
  })

  it('V-bit: pointed, the cone of the included angle reaches DC/2 at (R / tan(A/2))', () => {
    const v = toolShape({
      type: 'chamferMill',
      diameter: 6,
      angle: 60,
      fluteLength: 6,
      overallLength: 50,
      stickout: 20,
    })
    expect(v.flutes[0]).toEqual([0, 0])
    expect(v.flutes[1]![0]).toBe(3)
    expect(v.flutes[1]![1]).toBeCloseTo(3 / Math.tan(Math.PI / 6), 9) // 5.196
    expect(radiusAt(v.flutes, 2.598)).toBeCloseTo(1.5, 3)
    // a 90° chamfer mill with a 1 mm tip: the flat, then 45°
    const c = toolShape({ ...base, type: 'chamferMill', angle: 90, tipDiameter: 1 })
    expect(c.flutes.slice(0, 2)).toEqual([
      [0, 0],
      [0.5, 0],
    ])
    expect(c.flutes[2]![0]).toBe(3)
    expect(c.flutes[2]![1]).toBeCloseTo(2.5, 9)
  })

  it('a V-bit cone taller than its flute length: the flutes end where the cone reaches DC', () => {
    const v = toolShape({
      type: 'chamferMill',
      diameter: 12,
      angle: 60,
      fluteLength: 4,
      stickout: 25,
    })
    const coneTop = 6 / Math.tan(Math.PI / 6)
    expect(maxZ(v.flutes)).toBeCloseTo(coneTop, 9)
    expect(v.shank[0]![1]).toBeCloseTo(coneTop, 9)
  })

  it('tapered ball end mill: the ball, tangent to the cone, the cone to DC', () => {
    const s = toolShape({
      type: 'taperedBallEndMill',
      diameter: 3.175,
      tipDiameter: 0.5,
      taperAngle: 3.6,
      fluteLength: 25,
      stickout: 32,
    })
    const theta = (3.6 * Math.PI) / 180
    const tangent = 0.25 * (1 - Math.sin(theta))
    expect(radiusAt(s.flutes, tangent)).toBeCloseTo(0.25 * Math.cos(theta), 6)
    expect(s.flutes[0]![1]).toBeCloseTo(0, 9)
    expect(maxR(s.flutes)).toBeCloseTo(3.175 / 2, 9)
    expect(rising(s.flutes)).toBe(true)
  })

  it('shank: a 45° neck up to a wider one, a step in to a narrower one', () => {
    const wide = toolShape({ ...base, diameter: 2, fluteLength: 6, shankDiameter: 6 })
    expect(wide.shank.slice(0, 3)).toEqual([
      [1, 6],
      [3, 8],
      [3, 30],
    ])
    expect(wide.radius).toBe(3)
    const narrow = toolShape({ ...base, diameter: 12, fluteLength: 10, shankDiameter: 6.35 })
    expect(narrow.shank.slice(0, 3)).toEqual([
      [6, 10],
      [3.175, 10],
      [3.175, 30],
    ])
  })

  it('the stickout: capped at OAL; flutes longer than it are cut there and closed', () => {
    expect(toolShape({ ...base, stickout: 80, overallLength: 50 }).length).toBe(50)
    const s = toolShape({ ...base, stickout: 12 })
    expect(s.shank).toEqual([])
    expect(maxZ(s.flutes)).toBe(12)
    expect(s.flutes.at(-1)).toEqual([0, 12])
    // no stickout: the flute length
    const { stickout: _s, ...noStickout } = base
    expect(toolShape(noStickout).length).toBe(20)
  })

  it('the nut stub above the stickout, chamfered, closed on the axis', () => {
    const s = toolShape({ ...base, nut: { diameter: 19, length: 12 } })
    expect(s.nut![0]).toEqual([3, 30])
    expect(maxR(s.nut!)).toBe(9.5)
    expect(maxZ(s.nut!)).toBe(42)
    expect(s.nut!.at(-1)).toEqual([0, 42])
    expect(s.radius).toBe(3)
  })

  it('the key follows every size and only them', () => {
    const k = toolShape(base).key
    expect(toolShape({ ...base }).key).toBe(k)
    expect(toolShape({ ...base, stickout: 31 }).key).not.toBe(k)
    expect(toolShape({ ...base, type: 'ballEndMill' }).key).not.toBe(k)
    expect(toolShape({ ...base, nut: { diameter: 19, length: 12 } }).key).not.toBe(k)
  })

  it('a library tool: toolShapeOf reads its sizes (V-bit and bull nose)', () => {
    const load = (raw: unknown) =>
      expectOk(parseWith(ToolValuesDtoSchema, raw, 'test').andThen((dto) => Tool.fromDTO(dto)))
    const v = load({
      ...flatEndMillValues(),
      type: 'chamferMill',
      angle: deg('60'),
      fluteLength: len('6'),
      overallLength: len('50'),
      shankDiameter: len('6'),
    })
    const s = toolShapeOf(v, 20, { diameter: 19, length: 12 })
    expect(s.flutes[1]![1]).toBeCloseTo(3 / Math.tan(Math.PI / 6), 9)
    expect(s.length).toBe(20)
    expect(s.nut).toBeDefined()
    const bull = load({ ...flatEndMillValues(), type: 'bullNoseEndMill', cornerRadius: len('1') })
    const b = toolShapeOf(bull, 25)
    expect(b.flutes[1]![0]).toBeCloseTo(2, 9)
    expect(b.length).toBe(25)
    // DF672: the library's shank Ø reaches the shape; none given stays unknown
    expect(s.shankRadius).toBe(3)
    expect(b.shankRadius).toBeUndefined()
  })
})

describe('cutting and shank radius (DF672)', () => {
  it('the cutting radius is DC/2; the shank radius only when a shank Ø is given', () => {
    const s = toolShape(base)
    expect(s.cuttingRadius).toBe(3)
    expect(s.shankRadius).toBeUndefined()
    expect(toolShape({ ...base, shankDiameter: 8 }).shankRadius).toBe(4)
    expect(toolShape({ ...base, shankDiameter: 0 }).shankRadius).toBeUndefined()
  })

  it('a shank inside the collet (flutes up to the nut) still reports its radius', () => {
    const s = toolShape({ ...base, shankDiameter: 3.175, stickout: 12 })
    expect(s.shankRadius).toBeCloseTo(1.5875, 9)
  })
})
