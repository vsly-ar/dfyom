// DF890: where Design draws a plane. The 40_clamp case built through the commands (a 100 × 40 ×
// 10.1 block, the bottom faced 0.4 mm, Plane 1 on the bottom hinged on the part's front at 45°, the
// 70 × 13 "Slope" pocket 1 mm in from the back on that floor): the plane is drawn through the
// bevel, its start line the floor's shallowest line; without the slope it is drawn from its hinge.
// Doc: docs/plans/proposal-plane-placement.md#slices
import { describe, expect, it } from 'vitest'
import { faceFrame } from '../../../../core/geometry/face'
import { applyPlacement, type Vec3 } from '../../../../core/geometry/model'
import { designDispatcher } from '../../test/bridge'
import { designPart } from './model'
import { MAX_SHEETS, shownSheets, slopeSheets, type SlopeSheet } from './plane-sheets'
import { planeOverlays } from './plane-view'

const ui = { kind: 'ui', id: 'test' } as const
const stock = { length: 100, width: 40, thickness: 10.1 }

async function clamp(sloped = true) {
  const d = await designDispatcher('Clamp', 'mm')
  const run = async (name: string, args: object) => {
    const r = await d.dispatch(name, args, ui)
    if (r.isErr()) throw new Error(JSON.stringify(r.unwrapErr()))
    return r.unwrap().value
  }
  const s = (await run('library.stock.add', {
    values: {
      name: 'Alu',
      shape: 'block',
      length: '100',
      width: '40',
      thickness: '10.1',
      material: { name: '6061-T6', class: 'aluminum' },
    },
  })) as { id: string }
  const { partId } = (await run('design.part.add', {
    name: 'Clamp',
    stockLibraryItemId: s.id,
  })) as { partId: string }
  await run('design.facing.add', { partId, on: 'stock.bottom', depth: '0.4' })
  await run('design.plane.set', { partId, face: '-z', hinge: 'vMax', angle: '45°' })
  await run('design.pocket.add', {
    partId,
    on: 'facing1.floor',
    depth: sloped ? '0' : '1',
    shape: { kind: 'rectangle', center: ['37.5', '1'], length: '70', width: '13' },
    ...(sloped ? { slope: 'plane1' } : {}),
  })
  return designPart(d.doc)!
}

const dist = (p: Vec3, a: Vec3, b: Vec3) => {
  const e = [b[0] - a[0], b[1] - a[1], b[2] - a[2]]
  const n = Math.hypot(e[0]!, e[1]!, e[2]!)
  const w = [p[0] - a[0], p[1] - a[1], p[2] - a[2]]
  const c = [
    w[1]! * e[2]! - w[2]! * e[1]!,
    w[2]! * e[0]! - w[0]! * e[2]!,
    w[0]! * e[1]! - w[1]! * e[0]!,
  ]
  return Math.hypot(c[0]!, c[1]!, c[2]!) / n
}

describe('plane sheets (DF890)', () => {
  it("the clamp's plane is drawn through the bevel's shallowest line", async () => {
    const part = await clamp()
    const sheets = slopeSheets(part, undefined)
    expect(sheets.get('plane1')?.map((s) => s.operation)).toEqual(['pocket1'])
    const [o, ...more] = planeOverlays(part.dto.planes![0]!, stock, true, sheets.get('plane1'))
    expect(more).toEqual([])
    expect(o!.through).toBe('slope')
    // the shallowest line: v = 7.5 (1 + 13 / 2) in the bottom face's frame, 0.4 mm in
    const f = faceFrame('-z', stock)
    const line = [applyPlacement(f, [0, 7.5, -0.4]), applyPlacement(f, [100, 7.5, -0.4])] as const
    for (const p of o!.hinge) expect(dist(p, line[0], line[1])).toBeLessThan(1e-6)
    // across the whole part, along x
    expect(Math.abs(o!.hinge[1][0] - o!.hinge[0][0])).toBeCloseTo(100, 6)
    // the sheet holds the floor's breakout corner at the back edge (v = 0, 7.5 mm deeper)
    const deep = applyPlacement(f, [50, 0, -7.9])
    const normal = o!.normal
    const w = (p: Vec3) => p[0] * normal[0] + p[1] * normal[1] + p[2] * normal[2]
    expect(w(deep)).toBeCloseTo(w(o!.hinge[0]), 6)
    // the fall arrow starts on the start line and points down the plane
    const [a, b] = o!.fall.shaft
    expect(Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2])).toBeGreaterThan(1)
    expect(dist(a, line[0], line[1])).toBeLessThan(1e-6)
  })

  it('keeps the sheets over a plan edit, not over another change (DF1212)', async () => {
    const part = await clamp()
    const sheets = slopeSheets(part, undefined)
    const planned = { ...part, doc: { ...part.doc, plans: {} } }
    expect(slopeSheets(planned, undefined)).toBe(sheets)
    const other = { ...part, doc: { ...part.doc, snapshots: { ...part.doc.snapshots } } }
    expect(slopeSheets(other, undefined)).not.toBe(sheets)
  })

  it('without a sloped floor the plane is drawn from its hinge, as before', async () => {
    const part = await clamp(false)
    expect(slopeSheets(part, undefined).size).toBe(0)
    const [o] = planeOverlays(part.dto.planes![0]!, stock, true, [])
    expect(o!.through).toBe('hinge')
    expect(o!.outline).toHaveLength(4)
  })

  it('DF1194: a mirrored clone’s sheet falls from the opposite edge; the plane shows both', async () => {
    const d = await designDispatcher('Pair', 'mm')
    const run = async (name: string, args: object) => {
      const r = await d.dispatch(name, args, ui)
      if (r.isErr()) throw new Error(JSON.stringify(r.unwrapErr()))
      return r.unwrap().value
    }
    const s = (await run('library.stock.add', {
      values: {
        name: 'Alu',
        shape: 'block',
        length: '100',
        width: '40',
        thickness: '10.1',
        material: { name: '6061-T6', class: 'aluminum' },
      },
    })) as { id: string }
    const { partId } = (await run('design.part.add', {
      name: 'Pair',
      stockLibraryItemId: s.id,
    })) as { partId: string }
    await run('design.plane.set', { partId, hinge: 'uMin', angle: '15°' })
    await run('design.pocket.add', {
      partId,
      depth: '1',
      shape: { kind: 'rectangle', center: ['20', '20'], length: '20', width: '20' },
      slope: 'plane1',
    })
    await run('design.clones.add', {
      partId,
      source: { operationIds: ['pocket1'] },
      rows: [{ kind: 'mirror', flip: 'u' }],
    })
    const part = designPart(d.doc)!
    const sheets = shownSheets(slopeSheets(part, undefined).get('plane1')!, null, true)
    expect(sheets.map((x) => x.hinge)).toEqual([undefined, 'uMax'])
    const [a, b, ...more] = planeOverlays(part.dto.planes![0]!, stock, true, sheets)
    expect(more).toEqual([])
    expect(a!.key).not.toBe(b!.key)
    // start lines at the shallow edges (u 10 and 90, 1 mm deep), falling toward each other
    for (const [o, u, way] of [
      [a!, 10, 1],
      [b!, 90, -1],
    ] as const) {
      for (const p of o.hinge) expect(p[0]).toBeCloseTo(u, 6)
      for (const p of o.hinge) expect(p[2]).toBeCloseTo(-1, 6)
      expect(Math.sign(o.fall.shaft[1][0] - o.fall.shaft[0][0])).toBe(way)
    }
  })

  it('shows the selected operation’s sheet, all of the selected plane’s up to 4, else the first', () => {
    const s = (operation: string, offset: number): SlopeSheet => ({
      operation,
      offset,
      start: [0, 0],
    })
    const list = [s('a', -1), s('b', -2), s('c', -1)]
    expect(shownSheets([], 'a', true)).toEqual([])
    expect(shownSheets(list, 'b', false).map((x) => x.operation)).toEqual(['b'])
    expect(shownSheets(list, null, false).map((x) => x.operation)).toEqual(['a'])
    expect(shownSheets(list, null, true).map((x) => x.operation)).toEqual(['a', 'b'])
    const many = Array.from({ length: MAX_SHEETS + 1 }, (_, i) => s(`p${i}`, -i))
    expect(shownSheets(many, null, true).map((x) => x.operation)).toEqual(['p0'])
  })
})
