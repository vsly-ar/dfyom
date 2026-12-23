// EB5 Clones: an edge break on a Clones source's edge bevels the source and every copy (EBQ6),
// one owned chamfer per copy equal to a hand-made chamfer of that copy; the copies follow the
// Clones (an added copy gets its bevel, a skipped one loses it, removing the Clones leaves the
// source's); a mirrored copy's groove keeps the mirror image of its wall; a copy already broken
// refuses the source's edge, and the other way round.
// Spec: docs/plans/proposal-edge-finishes.md#clones
import { describe, expect, it } from 'vitest'
import { expectOk } from '../../shared/testing/result'
import { uiSource } from '../commands/testing'
import { isFullCircle } from '../geometry/2d/model'
import { chainLength, chainPointAt } from '../geometry/2d/measure'
import { nodeRegion2d } from '../geometry/2d/testing/node-wasm'
import type { DfmWarning, LoopChamferGeometry } from '../geometry/model'
import { loopChamferEdgeLoops } from '../geometry/outline'
import { parseProjectDoc } from '../project/document'
import { designSetup, type DesignSetup } from './design.fixture'
import { toGeometryInput } from './geometry-input'
import { loadPart } from './load'
import type { OperationDTO } from './part.dto'

const ui = uiSource()
const region2d = nodeRegion2d()
const setup = () => designSetup({ services: { region2d } })
const warnings = (s: DesignSetup) =>
  (
    expectOk(s.d.query('design.warning.list', { partId: s.partId }, ui)).value as {
      warnings: DfmWarning[]
    }
  ).warnings

/** A counterbored M4 hole at (20, 20), cloned along u: 3 instances 25 mm apart. */
async function clonedHole(s: DesignSetup, count = 2, skip?: number[]) {
  await s.run('design.hole.add', {
    partId: s.partId,
    center: ['20', '20'],
    fastener: 'M4',
    type: 'counterbore',
  })
  await s.run('design.clones.add', {
    partId: s.partId,
    source: { featureId: 'hole1' },
    rows: [{ kind: 'offset', count, du: '25', dv: '0', ...(skip ? { skip } : {}) }],
  })
}

const topChamfers = (s: DesignSetup, targets: object[]) =>
  s.run('design.edgeBreak.add', {
    partId: s.partId,
    name: 'Top chamfers',
    width: '0.5',
    targets,
  }) as Promise<{ featureId: string; operationIds: string[] }>

type ChamferDTO = Extract<OperationDTO, { kind: 'chamfer' }>
const owned = (s: DesignSetup, featureId = 'edgeBreak1') =>
  s
    .part()
    .operations.filter((o): o is ChamferDTO => o.kind === 'chamfer' && o.featureId === featureId)

/** An operation without what names it (id, name, owning feature): what it cuts. */
const cutOf = (op: OperationDTO) => {
  const {
    id: _id,
    name: _name,
    featureId: _f,
    featureRole: _r,
    ...rest
  } = op as OperationDTO & { featureId?: string; featureRole?: string }
  return rest
}

describe('edge breaks on Clones (EB5)', () => {
  it('a cloned counterbored hole chamfered once by "Top chamfers": every copy is bevelled', async () => {
    const s = await setup()
    await clonedHole(s)
    const out = await topChamfers(s, [{ edgeOf: 'hole1_counterbore' }])
    expect(out.operationIds).toEqual([
      'edgeBreak1_edge1',
      'edgeBreak1_edge1_clones1n2',
      'edgeBreak1_edge1_clones1n3',
    ])
    expect(owned(s).map((o) => [o.kind, o.edgeOf, o.on])).toEqual([
      ['chamfer', 'hole1_counterbore', 'stock.top'],
      ['chamfer', 'clones1_2_hole1_counterbore', 'stock.top'],
      ['chamfer', 'clones1_3_hole1_counterbore', 'stock.top'],
    ])
    // the edge break sits after the whole Clones block; the record keeps one target
    expect(s.part().operations.at(-4)!.id).toBe('clones1_3_hole1_drill')
    const f = s.part().features!.find((x) => x.id === 'edgeBreak1')!
    expect(f).toMatchObject({ targets: [{ n: 1, edgeOf: 'hole1_counterbore' }] })
    expect(warnings(s).filter((w) => w.code.startsWith('dfm.edgeBreak'))).toEqual([])
    // a copy’s chamfer is named by its edge and copy number (DF641), never the Clones ids
    expect(s.op('edgeBreak1_edge1_clones1n3').name).toBe(
      'Top chamfers · Bolt hole 1 · counterbore · copy 3',
    )

    // each copy's chamfer is what a hand-made chamfer of that copy cuts
    const hand = await setup()
    await clonedHole(hand)
    for (const edgeOf of [
      'hole1_counterbore',
      'clones1_2_hole1_counterbore',
      'clones1_3_hole1_counterbore',
    ])
      await hand.run('design.chamfer.add', { partId: hand.partId, edgeOf, width: '0.5' })
    expect(owned(s).map(cutOf)).toEqual(
      ['chamfer1', 'chamfer2', 'chamfer3'].map((id) => cutOf(hand.op(id))),
    )

    await s.undo()
    expect(s.part().operations.some((o) => o.kind === 'chamfer')).toBe(false)
  })

  it('follows the Clones: an added copy gets its bevel, a skipped one loses it; one undo step each', async () => {
    const s = await setup()
    await clonedHole(s)
    await topChamfers(s, [{ edgeOf: 'hole1_counterbore' }])
    const rows = (count: number, skip?: number[]) =>
      s.run('design.clones.update', {
        partId: s.partId,
        featureId: 'clones1',
        rows: [{ kind: 'offset', count, du: '25', dv: '0', ...(skip ? { skip } : {}) }],
      })
    await rows(3)
    expect(owned(s).map((o) => o.edgeOf)).toEqual([
      'hole1_counterbore',
      'clones1_2_hole1_counterbore',
      'clones1_3_hole1_counterbore',
      'clones1_4_hole1_counterbore',
    ])
    await rows(3, [1])
    expect(owned(s).map((o) => o.id)).toEqual([
      'edgeBreak1_edge1',
      'edgeBreak1_edge1_clones1n2',
      'edgeBreak1_edge1_clones1n4',
    ])
    await s.undo()
    expect(owned(s)).toHaveLength(4)
    // spacing: the copies' bevels move with them (they are the copies' own edges)
    await rows(3, [])
    expect(owned(s)).toHaveLength(4)
    // removing the Clones keeps the source and its bevel
    await s.run('design.feature.remove', { partId: s.partId, featureId: 'clones1' })
    expect(owned(s).map((o) => o.id)).toEqual(['edgeBreak1_edge1'])
    await s.undo()
    expect(owned(s)).toHaveLength(4)
  })

  it("a copy's own edge is that copy only; refused against the source's, either way round", async () => {
    const s = await setup()
    await clonedHole(s)
    const copy = await topChamfers(s, [{ edgeOf: 'clones1_2_hole1_counterbore' }])
    expect(copy.operationIds).toEqual(['edgeBreak1_edge1'])
    // a second edge break on the source would break copy 2 twice
    await s.fail(
      'design.edgeBreak.add',
      { partId: s.partId, targets: [{ edgeOf: 'hole1_counterbore' }] },
      'model.invariant',
    )
    // within one edge break: the source and one of its copies
    await s.fail(
      'design.edgeBreak.update',
      {
        partId: s.partId,
        featureId: 'edgeBreak1',
        targets: [{ edgeOf: 'clones1_2_hole1_counterbore' }, { edgeOf: 'hole1_counterbore' }],
      },
      'model.invariant',
    )
    // the copy's edge break gives way: the source's breaks every copy
    await s.run('design.edgeBreak.update', {
      partId: s.partId,
      featureId: 'edgeBreak1',
      targets: [{ edgeOf: 'hole1_counterbore' }],
    })
    expect(owned(s)).toHaveLength(3)
    // and a copy's own chamfer is now refused as already broken
    await s.fail(
      'design.edgeBreak.add',
      { partId: s.partId, targets: [{ edgeOf: 'clones1_3_hole1_counterbore' }] },
      'model.invariant',
    )
  })

  it("mirror Clones: a copy's groove keeps the mirror image of its wall (a half turn keeps it)", async () => {
    const s = await setup()
    await s.run('design.line.add', {
      partId: s.partId,
      paths: [{ segment: { start: ['10', '15'], end: ['60', '15'] } }],
      depth: '3',
    })
    await s.run('design.clones.add', {
      partId: s.partId,
      source: { operationIds: ['line1'] },
      rows: [
        { kind: 'mirror', flip: 'v', at: '30' },
        { kind: 'mirror', flip: 'u', at: '50' },
      ],
    })
    await topChamfers(s, [{ edgeOf: 'line1', edgeSide: 'left' }])
    const side = (id: string) => (s.op(id) as unknown as { edgeSide: string }).edgeSide
    expect(owned(s).map((o) => o.edgeOf)).toEqual([
      'line1',
      'clones1_2_line1',
      'clones1_3_line1',
      'clones1_4_line1',
    ])
    expect(owned(s).map((o) => side(o.id))).toEqual(['left', 'right', 'right', 'left'])
    // the same as the Clones' own one-sided chamfer (DF147 SL4) gives
    const plain = await setup()
    await plain.run('design.line.add', {
      partId: plain.partId,
      paths: [{ segment: { start: ['10', '15'], end: ['60', '15'] } }],
      depth: '3',
    })
    await plain.run('design.chamfer.add', {
      partId: plain.partId,
      edgeOf: 'line1',
      edgeSide: 'left',
      width: '0.5',
    })
    await plain.run('design.clones.add', {
      partId: plain.partId,
      source: { operationIds: ['line1', 'chamfer1'] },
      rows: [
        { kind: 'mirror', flip: 'v', at: '30' },
        { kind: 'mirror', flip: 'u', at: '50' },
      ],
    })
    for (const n of [2, 3, 4])
      expect(side(`edgeBreak1_edge1_clones1n${n}`)).toBe(
        (plain.op(`clones1_${n}_chamfer1`) as unknown as { edgeSide: string }).edgeSide,
      )
  })

  it('nested Clones (G2): copies of copies are bevelled too', async () => {
    const s = await setup()
    await clonedHole(s, 1)
    await s.run('design.clones.add', {
      partId: s.partId,
      source: { featureIds: ['clones1'] },
      rows: [{ kind: 'offset', count: 1, du: '0', dv: '25' }],
    })
    await topChamfers(s, [{ edgeOf: 'hole1_counterbore' }])
    expect(owned(s).map((o) => o.edgeOf)).toEqual([
      'hole1_counterbore',
      'clones1_2_hole1_counterbore',
      'clones2_2_hole1_counterbore',
      'clones2_2_clones1_2_hole1_counterbore',
    ])
    expect(owned(s).at(-1)!.id).toBe('edgeBreak1_edge1_clones2n2_clones1n2')
  })
  it('DF684: an edge break inside a Clones source stays editable; every copy follows', async () => {
    const s = await setup()
    await s.run('design.hole.add', {
      partId: s.partId,
      center: ['20', '20'],
      fastener: 'M4',
      type: 'counterbore',
    })
    await topChamfers(s, [{ edgeOf: 'hole1_counterbore' }])
    await s.run('design.clones.add', {
      partId: s.partId,
      source: { featureIds: ['hole1', 'edgeBreak1'] },
      rows: [{ kind: 'offset', count: 2, du: '25', dv: '0' }],
    })
    const ids = s.part().operations.map((o) => o.id)
    await s.run('design.edgeBreak.update', {
      partId: s.partId,
      featureId: 'edgeBreak1',
      width: '0.8',
    })
    // the edge break stays in the source (not moved after the copies), the copies follow
    expect(s.part().operations.map((o) => o.id)).toEqual(ids)
    const widths = s
      .part()
      .operations.filter((o): o is ChamferDTO => o.kind === 'chamfer')
      .map((o) => [o.id, o.width.source])
    expect(widths).toEqual([
      ['edgeBreak1_edge1', '0.8'],
      ['clones1_2_edgeBreak1_edge1', '0.8'],
      ['clones1_3_edgeBreak1_edge1', '0.8'],
    ])
    await s.undo()
    expect(s.op('clones1_3_edgeBreak1_edge1')).toMatchObject({ width: { source: '0.5' } })

    // an edge after the Clones would take the edge break out of the source: refused by name
    await s.run('design.hole.add', {
      partId: s.partId,
      center: ['20', '60'],
      fastener: 'M4',
      type: 'counterbore',
    })
    const r = await s.d.dispatch(
      'design.edgeBreak.update',
      {
        partId: s.partId,
        featureId: 'edgeBreak1',
        targets: [{ edgeOf: 'hole1_counterbore' }, { edgeOf: 'hole2_counterbore' }],
      },
      ui,
    )
    expect(r.isErr() && r.unwrapErr().issues[0]).toMatchObject({
      rule: 'edgeBreakInClones',
      path: ['targets', 1, 'edgeOf'],
      params: { clonesId: 'clones1' },
    })
  })

  it('DF1127: single sides of a pocket with a mirrored copy: the part loads, applies and reopens', async () => {
    const s = await setup()
    const { partId } = s
    await s.run('design.pocket.add', {
      partId,
      depth: '5',
      shape: { kind: 'rectangle', center: ['25', '30'], length: '20', width: '20' },
    })
    await s.run('design.clones.add', {
      partId,
      source: { operationIds: ['pocket1'] },
      rows: [{ kind: 'mirror', flip: 'u', at: '50' }],
    })
    await topChamfers(s, [{ edgeOf: 'pocket1', sides: [1], sideCount: 8 }])
    const both = ['edgeBreak1_edge1', 'edgeBreak1_edge1_clones1n2']
    expect(owned(s).map((o) => o.id)).toEqual(both)
    expectOk(loadPart(s.d.doc, partId, 'test'))
    // a file saved before DF1134 has no bevel on the mirrored copy: it opens, and the next edit of
    // the part adds it
    const saved = JSON.parse(JSON.stringify(s.d.doc)) as {
      parts: Record<string, { operations: { id: string }[] }>
    }
    const ops = saved.parts[partId]!.operations
    ops.splice(
      ops.findIndex((o) => o.id === both[1]),
      1,
    )
    const old = expectOk(parseProjectDoc(saved, 'test'))
    expect(expectOk(loadPart(old, partId, 'test')).part.operations.map((o) => o.id)).not.toContain(
      both[1],
    )
    await s.run('project.apply', {})
    // widened with the mirror in place, and the mirror row turned into a plain copy and back
    await s.run('design.edgeBreak.update', { partId, featureId: 'edgeBreak1', width: '1' })
    const rows = (r: object) =>
      s.run('design.clones.update', { partId, featureId: 'clones1', rows: [r] })
    await rows({ kind: 'offset', count: 1, du: '50', dv: '0' })
    expect(owned(s).map((o) => o.id)).toEqual(both)
    expect(s.op(both[1]!)).toMatchObject({ sides: [1] })
    expectOk(loadPart(s.d.doc, partId, 'test'))
    await rows({ kind: 'mirror', flip: 'u', at: '50' })
    expect(owned(s).map((o) => o.id)).toEqual(both)
    expect(s.op(both[1]!)).not.toMatchObject({ sides: [1] })
    await s.run('project.apply', {})
    expectOk(loadPart(s.d.doc, partId, 'test'))
  })
})

/** The middle and length of each piece of edge a chamfer names, in the face frame. */
function bevelled(s: DesignSetup, id: string): string[] {
  const { part, stock } = expectOk(loadPart(s.d.doc, s.partId, 'test'))
  const g = expectOk(toGeometryInput(part, stock, region2d)).operations.find((o) => o.id === id)
  const say = (x: number) => (Math.round(x * 100) / 100 + 0).toFixed(2)
  return loopChamferEdgeLoops(g as LoopChamferGeometry)
    .flatMap((l) => (l.chosen ? l.loop.elements.filter((_, i) => l.elements?.[i] !== false) : []))
    .map((e) => {
      const chain = { elements: [e] }
      const length = chainLength(chain)
      // a full circle by its centre: it starts at its lowest point on every copy
      const [x, y] =
        e.kind === 'arc' && isFullCircle(e)
          ? e.centre
          : expectOk(chainPointAt(chain, length / 2, false)).point
      return `${say(x)} ${say(y)} ${say(length)}`
    })
    .sort()
}

describe('loops and single sides on mirrored copies (DF1134)', () => {
  const FLIPS = {
    u: ([x, y]: number[]) => [100 - x!, y!],
    v: ([x, y]: number[]) => [x!, 60 - y!],
    uv: ([x, y]: number[]) => [100 - x!, 60 - y!],
  }
  /** The pieces of `id` moved by a mirror at u = 50 and v = 30. */
  const imageOf = (s: DesignSetup, id: string, flip: keyof typeof FLIPS) =>
    bevelled(s, id)
      .map((t) => {
        const [x, y, l] = t.split(' ').map(Number)
        const at = FLIPS[flip]([x!, y!])
        return `${at.map((c) => (c + 0).toFixed(2)).join(' ')} ${l!.toFixed(2)}`
      })
      .sort()
  const mirrored = async (s: DesignSetup, source: object = { operationIds: ['profile1'] }) =>
    s.run('design.clones.add', {
      partId: s.partId,
      source,
      rows: [
        { kind: 'mirror', flip: 'u', at: '50' },
        { kind: 'mirror', flip: 'v', at: '30' },
      ],
    })
  const COPIES = [
    [2, 'u'],
    [3, 'v'],
    [4, 'uv'],
  ] as const
  const checkCopies = (s: DesignSetup, id: (n: number) => string, source = 'edgeBreak1_edge1') => {
    expect(bevelled(s, source)).not.toEqual([])
    for (const [n, flip] of COPIES) expect(bevelled(s, id(n))).toEqual(imageOf(s, source, flip))
  }
  const onCopy = (n: number) => `edgeBreak1_edge1_clones1n${n}`
  const rectangle = { kind: 'rectangle', center: ['25', '15'], length: '20', width: '16' }

  it('an outline with rounded corners: the right side is the left one of the copy', async () => {
    const s = await setup()
    await s.run('design.profile.add', {
      partId: s.partId,
      side: 'outside',
      shape: { ...rectangle, cornerRadius: '3' },
    })
    await mirrored(s)
    await topChamfers(s, [{ edgeOf: 'profile1', sides: [2], sideCount: 8 }])
    expect(bevelled(s, 'edgeBreak1_edge1')).toEqual(['35.00 15.00 10.00'])
    expect(bevelled(s, onCopy(2))).toEqual(['65.00 15.00 10.00'])
    checkCopies(s, onCopy)
  })

  it('a pocket, a side and its corner', async () => {
    const s = await setup()
    await s.run('design.pocket.add', {
      partId: s.partId,
      depth: '4',
      shape: { ...rectangle, cornerRadius: '3' },
    })
    await mirrored(s, { operationIds: ['pocket1'] })
    await topChamfers(s, [{ edgeOf: 'pocket1', sides: [2, 3], sideCount: 8 }])
    checkCopies(s, onCopy)
  })

  it('a chamfer inside the Clones source', async () => {
    const s = await setup()
    await s.run('design.pocket.add', {
      partId: s.partId,
      depth: '4',
      shape: { ...rectangle, cornerRadius: '3' },
    })
    await topChamfers(s, [{ edgeOf: 'pocket1', sides: [2, 3], sideCount: 8 }])
    await mirrored(s, { featureIds: ['edgeBreak1'], operationIds: ['pocket1'] })
    checkCopies(s, (n) => `clones1_${n}_edgeBreak1_edge1`)
  })

  it('a drawn shape with islands: its sides, and one of its loops', async () => {
    const s = await setup()
    // a triangle with a round corner and two islands of different size
    await s.run('design.shape.add', {
      partId: s.partId,
      name: 'Triangle',
      items: [
        {
          kind: 'path',
          op: 'add',
          start: ['0', '0'],
          segments: [
            { kind: 'line', to: ['30', '4'] },
            { kind: 'line', to: ['6', '22'] },
          ],
          closed: true,
          fillets: [{ vertex: 0, radius: '3' }],
        },
        { kind: 'circle', op: 'subtract', center: ['9', '8'], diameter: '3' },
        { kind: 'circle', op: 'subtract', center: ['16', '9'], diameter: '4' },
      ],
    })
    const shapeId = s.part().shapes![0]!.id
    await s.run('design.pocket.add', {
      partId: s.partId,
      depth: '4',
      shape: { kind: 'named', shapeId, center: ['25', '15'] },
    })
    await mirrored(s, { operationIds: ['pocket1'] })
    const update = (target: object) =>
      s.run('design.edgeBreak.update', {
        partId: s.partId,
        featureId: 'edgeBreak1',
        targets: [{ edgeOf: 'pocket1', ...target }],
      })
    await topChamfers(s, [{ edgeOf: 'pocket1', loops: [1] }])
    checkCopies(s, onCopy)
    for (const side of [1, 2, 3]) {
      await update({ loops: [0], sides: [side] })
      checkCopies(s, onCopy)
    }
    await update({ loops: [1, 2] })
    checkCopies(s, onCopy)
  })

  it('one picked run: its ends are the walls on the mirror image', async () => {
    const s = await setup()
    await s.run('design.pocket.add', {
      partId: s.partId,
      depth: '4',
      shape: { ...rectangle, cornerRadius: '3' },
    })
    await mirrored(s, { operationIds: ['pocket1'] })
    await topChamfers(s, [
      {
        edgeOf: 'pocket1',
        sides: [0],
        sideCount: 8,
        at: { face: 'stock.top', ends: ['pocket1.corner[1]', 'stock.front'] },
      },
    ])
    const ends = (id: string) =>
      (s.op(id) as unknown as { at: { ends: string[] } }).at.ends.join(' ')
    expect(ends(onCopy(2))).toBe('clones1_2_pocket1.corner[0] stock.front')
    expect(ends(onCopy(3))).toBe('clones1_3_pocket1.corner[2] stock.front')
    expect(ends(onCopy(4))).toBe('clones1_4_pocket1.corner[3] stock.front')
  })
})
