// The chamfer edge break (EB1): one feature, one size, edges of one face. It expands into owned
// chamfers equal to hand-made ones, refuses a second face and an edge already broken, drops the
// edge of a removed operation (with the toast payload), keeps target numbers on update, and
// reports empty, ineligible and stale targets as findings.
// Spec: docs/plans/proposal-edge-finishes.md#the-edge-break-feature
import { describe, expect, it } from 'vitest'
import { expectOk } from '../../shared/testing/result'
import { uiSource } from '../commands/testing'
import type { DfmWarning } from '../geometry/model'
import { designSetup, type DesignSetup } from './design.fixture'
import type { OperationDTO } from './part.dto'

const ui = uiSource()
const warnings = (s: DesignSetup) =>
  (
    expectOk(s.d.query('design.warning.list', { partId: s.partId }, ui)).value as {
      warnings: DfmWarning[]
    }
  ).warnings

/** A drilling, a rectangle pocket and a circle pocket, all from the stock top. */
async function edges(s: DesignSetup) {
  await s.run('design.drilling.add', { partId: s.partId, center: ['20', '20'], diameter: '6' })
  await s.run('design.pocket.add', {
    partId: s.partId,
    shape: { kind: 'rectangle', center: ['60', '30'], length: '20', width: '12' },
    depth: '4',
  })
  await s.run('design.pocket.add', {
    partId: s.partId,
    shape: { kind: 'circle', center: ['85', '40'], diameter: '10' },
    depth: '3',
  })
}

const breakEdges = (s: DesignSetup, targets: object[], extra: object = {}) =>
  s.run('design.edgeBreak.add', { partId: s.partId, width: '1', targets, ...extra }) as Promise<{
    featureId: string
    operationIds: string[]
    warnings: DfmWarning[]
  }>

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

describe('design.edgeBreak.add / update (EB1)', () => {
  it('expands into chamfers that equal hand-made ones, after the targets, one undo step', async () => {
    const s = await designSetup()
    await edges(s)
    const out = await breakEdges(s, [
      { edgeOf: 'drill1' },
      { edgeOf: 'pocket1' },
      { edgeOf: 'pocket2' },
    ])
    expect(out.featureId).toBe('edgeBreak1')
    expect(out.operationIds).toEqual(['edgeBreak1_edge1', 'edgeBreak1_edge2', 'edgeBreak1_edge3'])
    const part = s.part()
    expect(part.operations.map((o) => o.id)).toEqual([
      'drill1',
      'pocket1',
      'pocket2',
      'edgeBreak1_edge1',
      'edgeBreak1_edge2',
      'edgeBreak1_edge3',
    ])
    const feature = part.features!.find((f) => f.id === 'edgeBreak1')!
    expect(feature).toMatchObject({ kind: 'edgeBreak', form: 'chamfer', on: 'stock.top' })

    const hand = await designSetup()
    await edges(hand)
    for (const edgeOf of ['drill1', 'pocket1', 'pocket2'])
      await hand.run('design.chamfer.add', { partId: hand.partId, edgeOf, width: '1' })
    for (const [k, id] of ['chamfer1', 'chamfer2', 'chamfer3'].entries())
      expect(cutOf(s.op(`edgeBreak1_edge${k + 1}`))).toEqual(cutOf(hand.op(id)))

    await s.undo()
    expect(s.part().operations.map((o) => o.id)).toEqual(['drill1', 'pocket1', 'pocket2'])
    expect(s.part().features ?? []).toEqual([])
  })

  it('EB1 exit: four pockets and the through outline chamfered 1 × 45° as "Top chamfers"', async () => {
    const s = await designSetup()
    for (const [x, y] of [
      ['25', '18'],
      ['75', '18'],
      ['25', '42'],
      ['75', '42'],
    ])
      await s.run('design.pocket.add', {
        partId: s.partId,
        shape: { kind: 'rectangle', center: [x, y], length: '16', width: '10' },
        depth: '3',
      })
    await s.run('design.profile.add', {
      partId: s.partId,
      shape: { kind: 'rectangle', center: ['50', '30'], length: '96', width: '56' },
    })
    const ids = ['pocket1', 'pocket2', 'pocket3', 'pocket4', 'profile1']
    const out = await breakEdges(
      s,
      ids.map((edgeOf) => ({ edgeOf })),
      { name: 'Top chamfers', width: '1', angle: '90' },
    )
    expect(out.operationIds).toHaveLength(5)
    const f = s.part().features!.find((x) => x.id === out.featureId)!
    expect(f).toMatchObject({ name: 'Top chamfers', on: 'stock.top' })
    for (const [k, edgeOf] of ids.entries())
      expect(s.op(`edgeBreak1_edge${k + 1}`)).toMatchObject({ kind: 'chamfer', edgeOf })
    expect(warnings(s).filter((w) => w.code.startsWith('dfm.edgeBreak'))).toEqual([])
  })

  it('an owned chamfer is the feature’s: its own update and remove are refused', async () => {
    const s = await designSetup()
    await edges(s)
    await breakEdges(s, [{ edgeOf: 'drill1' }])
    await s.fail(
      'design.chamfer.update',
      { partId: s.partId, operationId: 'edgeBreak1_edge1', width: '2' },
      'design.featureOwned',
    )
  })

  it('DF669: an edge on another face is cut from its own face (target on)', async () => {
    const s = await designSetup()
    await s.run('design.facing.add', { partId: s.partId, depth: '1' })
    await edges(s)
    await s.run('design.pocket.add', {
      partId: s.partId,
      on: 'pocket1.floor',
      shape: { kind: 'circle', center: ['60', '30'], diameter: '6' },
      depth: '2',
    })
    await breakEdges(s, [{ edgeOf: 'drill1' }, { edgeOf: 'pocket3' }])
    const f = s.part().features!.find((x) => x.id === 'edgeBreak1')!
    expect(f).toMatchObject({
      targets: [
        { n: 1, edgeOf: 'drill1' },
        { n: 2, edgeOf: 'pocket3', on: 'pocket1.floor' },
      ],
    })
    expect((f['targets'] as object[])[0]).not.toHaveProperty('on')
    expect(s.op('edgeBreak1_edge2')).toMatchObject({ on: 'pocket1.floor', edgeOf: 'pocket3' })
  })

  it('refuses an edge on another face than its own, an edge already broken and a target without an edge', async () => {
    const s = await designSetup()
    await s.run('design.facing.add', { partId: s.partId, depth: '1' })
    await edges(s)
    await s.run('design.pocket.add', {
      partId: s.partId,
      on: 'pocket1.floor',
      shape: { kind: 'circle', center: ['60', '30'], diameter: '6' },
      depth: '2',
    })
    // pocket3 sits on pocket1's floor; drill1 on the faced top
    // a face the edge is not on is refused
    const face = await s.fail(
      'design.edgeBreak.add',
      { partId: s.partId, targets: [{ edgeOf: 'drill1', on: 'pocket1.floor' }] },
      'model.invariant',
    )
    expect(face.issues.map((i) => i.rule)).toEqual(['edgeBreakFace'])
    expect(face.issues[0]!.path).toEqual(['targets', 0, 'on'])

    const notEdge = await s.fail(
      'design.edgeBreak.add',
      { partId: s.partId, targets: [{ edgeOf: 'facing1' }] },
      'model.invariant',
    )
    expect(notEdge.issues.map((i) => i.rule)).toEqual(['chamferEdge'])

    await s.run('design.chamfer.add', { partId: s.partId, edgeOf: 'drill1' })
    const finished = await s.fail(
      'design.edgeBreak.add',
      { partId: s.partId, targets: [{ edgeOf: 'pocket1' }, { edgeOf: 'drill1' }] },
      'model.invariant',
    )
    expect(finished.issues).toMatchObject([
      { rule: 'edgeFinished', path: ['targets', 1, 'edgeOf'] },
    ])
    expect(finished.issues[0]!.message).toContain('Chamfer 1')

    const twice = await s.fail(
      'design.edgeBreak.add',
      { partId: s.partId, targets: [{ edgeOf: 'pocket1' }, { edgeOf: 'pocket1' }] },
      'model.invariant',
    )
    expect(twice.issues.map((i) => i.rule)).toEqual(['edgeFinished'])
  })

  it('a second edge break may not break the same edge; another loop of it may', async () => {
    const s = await designSetup()
    await edges(s)
    await breakEdges(s, [{ edgeOf: 'pocket1' }])
    const e = await s.fail(
      'design.edgeBreak.add',
      { partId: s.partId, targets: [{ edgeOf: 'pocket1' }] },
      'model.invariant',
    )
    expect(e.issues[0]!.message).toContain('Chamfer 1')
  })

  it('update: a kept target keeps its number (owned id), a new one gets the next', async () => {
    const s = await designSetup()
    await edges(s)
    await breakEdges(s, [{ edgeOf: 'drill1' }, { edgeOf: 'pocket1' }])
    await s.run('design.edgeBreak.update', {
      partId: s.partId,
      featureId: 'edgeBreak1',
      width: '0.5',
      targets: [{ edgeOf: 'pocket1' }, { edgeOf: 'pocket2' }],
    })
    expect(s.part().operations.map((o) => o.id)).toEqual([
      'drill1',
      'pocket1',
      'pocket2',
      'edgeBreak1_edge2',
      'edgeBreak1_edge3',
    ])
    expect(s.op('edgeBreak1_edge3')).toMatchObject({ kind: 'chamfer', edgeOf: 'pocket2' })
  })

  it('a removed target drops its edge with a toast payload; the last one leaves it empty', async () => {
    const s = await designSetup()
    await edges(s)
    await breakEdges(s, [{ edgeOf: 'drill1' }, { edgeOf: 'pocket1' }])
    const out = (await s.run('design.operation.remove', {
      partId: s.partId,
      operationId: 'pocket1',
    })) as { dropped?: { featureId: string; edgeOf: string; message: string }[] }
    expect(out.dropped).toEqual([
      { featureId: 'edgeBreak1', edgeOf: 'pocket1', message: expect.stringContaining('Pocket 1') },
    ])
    expect(s.part().operations.map((o) => o.id)).toEqual(['drill1', 'pocket2', 'edgeBreak1_edge1'])
    await s.undo()
    expect(s.part().operations.map((o) => o.id)).toContain('edgeBreak1_edge2')
    await s.redo()

    await s.run('design.operation.remove', { partId: s.partId, operationId: 'drill1' })
    expect(s.part().operations.map((o) => o.id)).toEqual(['pocket2'])
    const f = s.part().features!.find((x) => x.id === 'edgeBreak1')!
    expect(f).toMatchObject({ kind: 'edgeBreak', targets: [] })
    expect(warnings(s).map((w) => w.code)).toContain('dfm.edgeBreakEmpty')
  })

  it('a target edited into another edge kind is kept, expands to nothing (finding), and returns', async () => {
    const s = await designSetup()
    await edges(s)
    await s.run('design.profile.add', {
      partId: s.partId,
      shape: { kind: 'rectangle', center: ['50', '30'], length: '90', width: '50' },
      depth: '2',
    })
    await breakEdges(s, [{ edgeOf: 'drill1' }, { edgeOf: 'profile1' }])
    // the move behind its break is refused, as for a plain chamfer (design.referenced)
    await s.fail(
      'design.operation.move',
      { partId: s.partId, operationId: 'profile1', toIndex: 5 },
      'design.referenced',
    )
    // a groove (side on) needs a side: the target stays, its chamfer goes (follow)
    await s.run('design.profile.update', { partId: s.partId, operationId: 'profile1', side: 'on' })
    expect(s.part().operations.map((o) => o.id)).toEqual([
      'drill1',
      'pocket1',
      'pocket2',
      'profile1',
      'edgeBreak1_edge1',
    ])
    expect(s.part().features!.find((f) => f.id === 'edgeBreak1')).toMatchObject({
      targets: [{ edgeOf: 'drill1' }, { edgeOf: 'profile1' }],
    })
    const why = warnings(s).filter((w) => w.code === 'dfm.edgeBreakTarget')
    expect(why).toHaveLength(1)
    expect(why[0]!.params).toMatchObject({ edgeOf: 'profile1', reason: 'side' })
    await s.run('design.profile.update', {
      partId: s.partId,
      operationId: 'profile1',
      side: 'outside',
    })
    expect(s.part().operations.map((o) => o.id)).toContain('edgeBreak1_edge2')
    expect(warnings(s).filter((w) => w.code === 'dfm.edgeBreakTarget')).toEqual([])
  })

  it('a loop that is gone is a stale finding, not a refusal', async () => {
    const s = await designSetup()
    await edges(s)
    await breakEdges(s, [{ edgeOf: 'pocket1', loops: [0, 3] }])
    const stale = warnings(s).filter((w) => w.code === 'dfm.edgeBreakStale')
    expect(stale).toHaveLength(1)
    // shown on the feature, at its target's loops
    expect(stale[0]).toMatchObject({ operation: 'edgeBreak1', parameter: 'targets.0.loops' })
  })

  it('a circle edge has one loop; a Line needs its side', async () => {
    const s = await designSetup()
    await edges(s)
    const loops = await s.fail(
      'design.edgeBreak.add',
      { partId: s.partId, targets: [{ edgeOf: 'drill1', loops: [0] }] },
      'model.invariant',
    )
    expect(loops.issues.map((i) => i.rule)).toEqual(['chamferLoops'])
  })

  it('a size written as an expression follows what it reads (re-evaluated, EB2)', async () => {
    const s = await designSetup()
    await edges(s)
    await breakEdges(s, [{ edgeOf: 'pocket2' }], { width: '-pocket1.floor.z / 4' })
    const exact = () =>
      (s.part().features!.find((f) => f.id === 'edgeBreak1')!['width'] as { exact: unknown }).exact
    const owned = () => (s.op('edgeBreak1_edge1') as unknown as { width: { exact: unknown } }).width
    expect(exact()).toEqual({ num: '1', den: '1' })
    const before = s.d.doc
    await s.run('design.pocket.update', { partId: s.partId, operationId: 'pocket1', depth: '6' })
    expect(exact()).toEqual({ num: '3', den: '2' })
    expect(owned().exact).toEqual({ num: '3', den: '2' })
    await s.undo()
    expect(s.d.doc).toEqual(before)
  })
})
