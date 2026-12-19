// @module-tag heavy
// DF912: the Reference model on a framed part (stock and part PF1). The reference is placed on the
// stock; what its tools read (sections, `placeAt`, holes and their suggestions) is in the part
// frame's face frame, where operations store positions, so an operation made from the reference
// lands on it; the default fit centres it on the frame. Without a frame nothing changes.
// Doc: docs/modes/reference-tools.md#faces-and-frames, docs/plans/proposal-stock-and-part.md
import { describe, expect, it } from 'vitest'
import { expectOk } from '../../shared/testing/result'
import { compareSetup, SOURCES } from './reference-compare.testing'
import { EXIT_STOCK } from './enclosure-exit.testing'
import { enclosureStl } from './stl.testing'

const ui = { kind: 'ui', id: 'w' } as const
const STL = '/models/enclosure-wood-base.stl'

/** An off-centre frame on the 250 × 200 stock: x 3…248, y 6…192. */
const FRAME = { size: ['245', '186'], at: ['3', '6'] }
/** Its face shifts: the top `(x, y)`, the bottom `(x, W − y − width)` (its v runs to the front). */
const TOP: [number, number] = [3, 6]
const BOTTOM: [number, number] = [3, 200 - 6 - 186]

type Box3 = { min: { x: number; y: number; z: number }; max: { x: number; y: number; z: number } }
interface Imported {
  referenceId: string
  placed: Box3
}
interface Holes {
  groups: { holes: [number, number][] }[]
}
interface Section {
  loops: { role: string; bounds: [[number, number], [number, number]] }[]
}
interface ShapeImport {
  shapeIds: string[]
  section: { shapes: { placeAt: { center: [number, number]; anchor: unknown } }[] }
}
interface Added {
  placed: { box: { min: [number, number, number]; max: [number, number, number] } }
}

/** A part on the exit stock with the enclosure base imported; `frame` set first when given. */
async function part(frame?: object, position?: Box3['min']) {
  SOURCES[STL] ??= enclosureStl()
  const s = await compareSetup(EXIT_STOCK)
  if (frame !== undefined) await s.run('design.part.update', { partId: s.partId, frame })
  const imported = (await s.run('design.reference.import', {
    partId: s.partId,
    path: STL,
    sourceUnit: 'mm',
  })) as Imported
  if (position !== undefined)
    await s.run('design.reference.update', {
      partId: s.partId,
      referenceId: imported.referenceId,
      position: { x: String(position.x), y: String(position.y), z: String(position.z) },
    })
  const find = async <T>(args: object) =>
    expectOk(await s.d.queryAsync('design.reference.find', { partId: s.partId, ...args }, ui))
      .value as T
  return { s, imported, find }
}

const near = (a: readonly number[], b: readonly number[], d: readonly number[] = [0, 0]) =>
  a.forEach((v, i) => expect(v).toBeCloseTo(b[i]! - d[i]!, 6))

describe('DF912: the Reference model in the part frame', () => {
  it('reads in the part frame: holes, sections and placeAt land where the stock has them', async () => {
    const plain = await part()
    // the same reference placement on the stock, framed
    const framed = await part(FRAME, plain.imported.placed.min)

    // holes from the bottom: their centres (and the suggestion's) in the bottom's part face frame
    const a = await plain.find<Holes>({ kind: 'holes', face: 'stock.bottom' })
    const b = await framed.find<Holes>({ kind: 'holes', face: 'stock.bottom' })
    expect(b.groups).toHaveLength(a.groups.length)
    expect(a.groups[0]!.holes.length).toBeGreaterThan(0)
    a.groups.forEach((g, i) => g.holes.forEach((c, k) => near(b.groups[i]!.holes[k]!, c, BOTTOM)))

    // a section from the top: its loops' bounds in the top's part face frame
    const sa = await plain.find<Section>({ kind: 'section', depth: '10' })
    const sb = await framed.find<Section>({ kind: 'section', depth: '10' })
    expect(sb.loops).toHaveLength(sa.loops.length)
    sa.loops.forEach((l, i) => {
      near(sb.loops[i]!.bounds[0], l.bounds[0], TOP)
      near(sb.loops[i]!.bounds[1], l.bounds[1], TOP)
    })

    // a pocket made from a section "as drawn" (placeAt) cuts the same place of the stock: its
    // placed box (part frame) is the unframed one less the frame's corner
    const cavity = async (p: Awaited<ReturnType<typeof part>>) => {
      const r = (await p.s.run('design.shape.import', {
        partId: p.s.partId,
        from: { depth: '10', loops: 'holes' },
      })) as ShapeImport
      const at = r.section.shapes[0]!.placeAt
      const added = (await p.s.run('design.pocket.add', {
        partId: p.s.partId,
        shape: { kind: 'named', shapeId: r.shapeIds[0], center: at.center.map(String) },
        anchor: at.anchor,
        depth: '20',
      })) as Added
      return { at: at.center, box: added.placed.box }
    }
    const ca = await cavity(plain)
    const cb = await cavity(framed)
    near(cb.at, ca.at, TOP)
    near(cb.box.min, ca.box.min, [...TOP, 0])
    near(cb.box.max, ca.box.max, [...TOP, 0])
  }, 120_000)

  it('the default fit centres the reference on the frame', async () => {
    const { imported } = await part(FRAME)
    const c = (k: 'x' | 'y') => (imported.placed.min[k] + imported.placed.max[k]) / 2
    expect(c('x')).toBeCloseTo(3 + 245 / 2, 6)
    expect(c('y')).toBeCloseTo(6 + 186 / 2, 6)
    // without a frame: centred on the stock, as before
    const plain = await part()
    expect((plain.imported.placed.min.x + plain.imported.placed.max.x) / 2).toBeCloseTo(125, 6)
    expect((plain.imported.placed.min.y + plain.imported.placed.max.y) / 2).toBeCloseTo(100, 6)
  }, 120_000)
})
