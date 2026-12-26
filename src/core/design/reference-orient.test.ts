// Orientation of STEP bodies (v0.6 IM7): flat faces, the six axes, lay flat, Z turns; and
// design.reference.import { orientation, turnZ, asParts, thickness } on the fixtures.
// Spec: docs/modes/import.md#bodies-parts-and-orientation
import { describe, expect, it } from 'vitest'
import type { ProjectDoc } from '../project/document'
import { stepPath } from '../import/step/step.testing'
import { placedExtent, rotationMatrix } from './reference'
import {
  flatSize,
  largestFlatFace,
  layFlatFace,
  orient,
  type Orientation,
} from './reference-orient'
import type { ReferenceDTO } from './reference.dto'
import { importStep, stepSetup } from './reference-step.testing'

/** A box mesh min..max with one B-rep face per side (two triangles each), outward normals. */
function boxMesh(x: number, y: number, z: number) {
  const p = [
    [0, 0, 0],
    [x, 0, 0],
    [x, y, 0],
    [0, y, 0],
    [0, 0, z],
    [x, 0, z],
    [x, y, z],
    [0, y, z],
  ]
  const quads = [
    [0, 3, 2, 1], // bottom (−Z)
    [4, 5, 6, 7], // top
    [0, 1, 5, 4], // −Y
    [2, 3, 7, 6], // +Y
    [1, 2, 6, 5], // +X
    [3, 0, 4, 7], // −X
  ]
  const positions: number[] = []
  const indices: number[] = []
  const faces: number[] = []
  for (const [k, q] of quads.entries()) {
    const base = positions.length / 3
    for (const v of q) positions.push(...p[v]!)
    indices.push(base, base + 1, base + 2, base, base + 2, base + 3)
    faces.push(2 * k, 2 * k + 1)
  }
  return {
    positions: new Float32Array(positions),
    indices: new Uint32Array(indices),
    faces: new Uint32Array(faces),
    bounds: { min: { x: 0, y: 0, z: 0 }, max: { x, y, z } },
  }
}

const apply = (r: { x: number; y: number; z: number }, v: number[]) => {
  const m = rotationMatrix(r)
  return [0, 1, 2].map((i) => m[3 * i]! * v[0]! + m[3 * i + 1]! * v[1]! + m[3 * i + 2]! * v[2]!)
}

describe('orientation', () => {
  it('finds the largest flat face, ties going to the face pointing down', () => {
    const tall = boxMesh(100, 6, 40)
    const f = largestFlatFace(tall.positions, tall.indices, tall.faces)!
    expect(f.area).toBeCloseTo(4000, 6)
    expect(Math.abs(f.normal[1])).toBeCloseTo(1, 9)
    const cube = boxMesh(10, 10, 10)
    expect(largestFlatFace(cube.positions, cube.indices, cube.faces)!.normal).toEqual([0, 0, -1])
    expect(largestFlatFace(new Float32Array(), new Uint32Array(), new Uint32Array())).toBe(
      undefined,
    )
  })

  it.each<[Orientation, number[]]>([
    ['file', [0, 0, 1]],
    ['+z', [0, 0, 1]],
    ['-z', [0, 0, -1]],
    ['+x', [1, 0, 0]],
    ['-x', [-1, 0, 0]],
    ['+y', [0, 1, 0]],
    ['-y', [0, -1, 0]],
  ])('%s turns that body direction up, in whole degrees', (o, up) => {
    const { rotation } = orient(o, undefined, boxMesh(1, 2, 3))
    for (const a of [rotation.x, rotation.y, rotation.z]) expect(Number.isInteger(a)).toBe(true)
    const v = apply(rotation, up)
    expect(v[0]).toBeCloseTo(0, 9)
    expect(v[1]).toBeCloseTo(0, 9)
    expect(v[2]).toBeCloseTo(1, 9)
  })

  it('lays a standing plate flat, its length along X; turnZ overrides', () => {
    const plate = boxMesh(6, 100, 40) // thin along X, long along Y
    const o = orient('layFlat', undefined, plate)
    const e = placedExtent(plate.bounds, { sourceUnit: 'mm', scale: 1, rotation: o.rotation })
    expect([e.x, e.y, e.z].map((v) => Number(v.toFixed(6)))).toEqual([100, 40, 6])
    const turned = orient('layFlat', 90, plate).rotation
    const t = placedExtent(plate.bounds, { sourceUnit: 'mm', scale: 1, rotation: turned })
    expect(t.z).toBeCloseTo(6, 6)
    expect(orient('file', 270, plate).rotation).toEqual({ x: 0, y: 0, z: -90 })
  })

  it('flatSize: a standing plate reports its size laid flat (DF194)', () => {
    expect(flatSize(boxMesh(6, 100, 40)).map((v) => Number(v.toFixed(6)))).toEqual([100, 40, 6])
    expect(flatSize(boxMesh(60, 100, 20)).map((v) => Number(v.toFixed(6)))).toEqual([100, 60, 20])
  })

  it('lays a wedge on its triangle, not on its larger slope (the walls stay vertical)', () => {
    // a right triangle 30 × 30 extruded 40 along Z: the slope (1697 mm²) is the largest face
    const p = [
      [0, 0, 0],
      [30, 0, 0],
      [0, 30, 0],
      [0, 0, 40],
      [30, 0, 40],
      [0, 30, 40],
    ]
    const polys = [
      [0, 2, 1], // −Z end
      [3, 4, 5], // +Z end
      [0, 1, 4, 3], // −Y leg
      [0, 3, 5, 2], // −X leg
      [1, 2, 5, 4], // slope
    ]
    const positions: number[] = []
    const indices: number[] = []
    const faces: number[] = []
    for (const q of polys) {
      const base = positions.length / 3
      const t0 = indices.length / 3
      for (const v of q) positions.push(...p[v]!)
      for (let k = 1; k + 1 < q.length; k++) indices.push(base, base + k, base + k + 1)
      faces.push(t0, indices.length / 3 - 1)
    }
    const wedge = {
      positions: new Float32Array(positions),
      indices: new Uint32Array(indices),
      faces: new Uint32Array(faces),
      bounds: { min: { x: 0, y: 0, z: 0 }, max: { x: 30, y: 30, z: 40 } },
    }
    const big = largestFlatFace(wedge.positions, wedge.indices, wedge.faces)!
    expect(big.normal[0]).toBeCloseTo(Math.SQRT1_2, 6)
    expect(layFlatFace(wedge.positions, wedge.indices, wedge.faces)!.normal).toEqual([0, 0, -1])
    expect(orient('layFlat', undefined, wedge).rotation).toEqual({ x: 0, y: 0, z: 0 })
  })

  it("keeps the file's Z up when the largest flat face is parallel to it, facing up or down", () => {
    // a frustum: the top 100 × 60 (+Z) outweighs the bottom 80 × 40, as the example's tray's
    // cavity floor outweighs its recessed bottom; lay flat used to turn it over
    const p = [
      [10, 10, 0],
      [90, 10, 0],
      [90, 50, 0],
      [10, 50, 0],
      [0, 0, 10],
      [100, 0, 10],
      [100, 60, 10],
      [0, 60, 10],
    ]
    const quads = [
      [0, 3, 2, 1],
      [4, 5, 6, 7],
      [0, 1, 5, 4],
      [2, 3, 7, 6],
      [1, 2, 6, 5],
      [3, 0, 4, 7],
    ]
    const positions: number[] = []
    const indices: number[] = []
    const faces: number[] = []
    for (const [k, q] of quads.entries()) {
      const base = positions.length / 3
      for (const v of q) positions.push(...p[v]!)
      indices.push(base, base + 1, base + 2, base, base + 2, base + 3)
      faces.push(2 * k, 2 * k + 1)
    }
    const frustum = {
      positions: new Float32Array(positions),
      indices: new Uint32Array(indices),
      faces: new Uint32Array(faces),
      bounds: { min: { x: 0, y: 0, z: 0 }, max: { x: 100, y: 60, z: 10 } },
    }
    expect(layFlatFace(frustum.positions, frustum.indices, frustum.faces)!.normal).toEqual([
      0, 0, 1,
    ])
    expect(orient('layFlat', undefined, frustum).rotation).toEqual({ x: 0, y: 0, z: 0 })
    // a body standing on its side still lies down (a face across the file's Z turns it)
    expect(orient('layFlat', undefined, boxMesh(6, 100, 40)).rotation).not.toEqual({
      x: 0,
      y: 0,
      z: 0,
    })
  })

  it('a free face normal gives free angles that still put it down', () => {
    const s = Math.SQRT1_2
    // one flat triangle with normal (s, 0, −s) and a big area
    const m = {
      positions: new Float32Array([0, 0, 0, 0, 100, 0, 100, 0, 100]),
      indices: new Uint32Array([0, 1, 2]),
      faces: new Uint32Array([0, 0]),
      bounds: { min: { x: 0, y: 0, z: 0 }, max: { x: 100, y: 100, z: 100 } },
    }
    const f = largestFlatFace(m.positions, m.indices, m.faces)!
    expect(f.normal.map((v) => Math.abs(v))).toEqual([
      expect.closeTo(s, 6),
      expect.closeTo(0, 6),
      expect.closeTo(s, 6),
    ])
    const r = orient('layFlat', 0, m).rotation
    const d = apply(r, [...f.normal])
    expect(d[2]).toBeCloseTo(-1, 6)
  })
})

describe('design.reference.import of STEP bodies as parts', () => {
  // UX audit 3 H2: the margin of a stock sized to a model, 9 mm per side without a flat end mill
  it('two bodies → two new parts, each stock = bounds + 9 mm per side and the body height, on the bottom', async () => {
    const s = await stepSetup()
    const r = await importStep(s, 'two-bodies', { asParts: true })
    expect(r.partIds).toHaveLength(2)
    const doc = s.d.doc as ProjectDoc
    const stocks = r.partIds!.map((id) => {
      const v = doc.snapshots[doc.parts[id]!.stock]!.values as unknown as Record<
        string,
        { source: string }
      >
      return ['length', 'width', 'thickness'].map((k) => v[k]!.source)
    })
    expect(stocks).toEqual([
      ['58 mm', '48 mm', '10 mm'],
      ['38 mm', '38 mm', '10 mm'],
    ])
    expect(r.partIds!.map((id) => doc.parts[id]!.name)).toEqual(['Body 1', 'Body 2'])
    const refs = r.referenceIds!.map((id) => doc.references[id] as ReferenceDTO)
    expect(refs.map((x) => x.partId)).toEqual(r.partIds)
    expect(r.warnings).toEqual([])
    // DF223: the empty open part is Body 1's part, no empty host left; the material kept
    expect(r.partIds![0]).toBe(s.partId)
    expect(Object.keys(doc.parts)).toHaveLength(2)
    expect(
      Object.values(doc.parts).every((p) =>
        Object.values(doc.references).some((x) => x.partId === p.id),
      ),
    ).toBe(true)
    const host = s.d.doc.parts[s.partId]!
    // one undo step: the open part back with its name and stock, the new one gone
    await s.undo()
    expect(Object.keys(s.d.doc.parts)).toEqual([s.partId])
    expect(s.d.doc.parts[s.partId]!.name).not.toBe('Body 1')
    expect(s.d.doc.parts[s.partId]!.stock).not.toBe(host.stock)
    expect(s.d.doc.snapshots[s.d.doc.parts[s.partId]!.stock]).toBeDefined()
    expect(Object.keys(s.d.doc.references)).toEqual([])
  })

  it('a part with something of its own stays: the bodies go into new parts (DF223)', async () => {
    const s = await stepSetup()
    await importStep(s, 'bevel')
    const r = await importStep(s, 'two-bodies', { asParts: true })
    expect(r.partIds).toHaveLength(2)
    expect(r.partIds).not.toContain(s.partId)
    expect(Object.keys(s.d.doc.parts)).toHaveLength(3)
  })

  it('lays the bevelled plate flat: 6 mm thick, 100 along X; thickness for the real board', async () => {
    const s = await stepSetup()
    const r = await importStep(s, 'bevel', { asParts: true, orientation: 'layFlat' })
    const doc = s.d.doc as ProjectDoc
    const v = doc.snapshots[doc.parts[r.partIds![0]!]!.stock]!.values as unknown as Record<
      string,
      { source: string }
    >
    expect([v['length']!.source, v['width']!.source, v['thickness']!.source]).toEqual([
      '118 mm',
      '58 mm',
      '6 mm',
    ])
    expect(r.warnings).toEqual([])
    const placedZ = (r as unknown as { placed: { min: { z: number }; max: { z: number } } }).placed
    expect([placedZ.min.z, placedZ.max.z]).toEqual([-6, 0])
    const thick = await importStep(s, 'bevel', {
      asParts: true,
      orientation: 'layFlat',
      thickness: '6.5',
    })
    const tv = doc.snapshots[s.d.doc.parts[thick.partIds![0]!]!.stock]
    expect(tv).toBeUndefined() // a new snapshot, not in the old doc
    const t = (s.d.doc as ProjectDoc).snapshots[s.d.doc.parts[thick.partIds![0]!]!.stock]!
      .values as unknown as Record<string, { source: string }>
    expect(t['thickness']!.source).toBe('6.5 mm')
    // the top of the body at the stock top when the board is thicker
    const p = (thick as unknown as { placed: { max: { z: number } } }).placed
    expect(p.max.z).toBe(0)
  })

  it('refuses orientation for an STL and thickness without asParts', async () => {
    const s = await stepSetup()
    const e = await s.fail(
      'design.reference.import',
      { partId: s.partId, path: '/models/x.stl', orientation: 'layFlat' },
      'input.malformed',
    )
    expect(e.issues[0]).toMatchObject({ path: ['orientation'], rule: 'stepOnly' })
    const t = await s.fail(
      'design.reference.import',
      { partId: s.partId, path: stepPath('bevel'), thickness: '6' },
      'input.malformed',
    )
    expect(t.issues[0]?.rule).toBe('asPartsOnly')
  })
})
