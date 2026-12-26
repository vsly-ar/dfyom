// Shared stock PF5: the `workpieces` record, `design.part.add { onStockOf }`, the workpiece's
// geometry (two parts on one sheet = both parts at their frames), the findings `partsOverlap` and
// `cutsOtherPart`, a stock change for every part on it, removal, files and a free spot.
// Spec: docs/plans/proposal-stock-and-part.md#implementation-pf5
import { describe, expect, it } from 'vitest'
import { nodeRegion2d } from '../geometry/2d/testing/node-wasm'
import type { DfmWarning } from '../geometry/model'
import { docToFiles, loadProjectFiles } from '../project/layout'
import { designSetup, type DesignSetup } from './design.fixture'
import { freeSpot, neighboursOf } from './shared-stock'
import { loadPart } from './load'
import { workpieceGeometry } from './workpiece-geometry'

const region2d = nodeRegion2d()

/**
 * The 100 × 60 × 20 test block shared by two parts: Bracket (40 × 40 at [5, 10]) and Lid
 * (40 × 40 at [55, 10]); 10 mm of waste between them.
 */
async function sheet(): Promise<DesignSetup & { lid: string }> {
  const s = await designSetup({ services: { region2d } })
  await s.run('design.part.update', {
    partId: s.partId,
    frame: { size: ['40', '40'], at: ['5', '10'] },
  })
  const { partId: lid } = (await s.run('design.part.add', {
    name: 'Lid',
    onStockOf: s.partId,
    frame: { size: ['40', '40'], at: ['55', '10'] },
  })) as { partId: string }
  return Object.assign(s, { lid })
}

const warningsOf = async (s: DesignSetup, partId: string) =>
  (
    s.d.query('design.warning.list', { partId }, { kind: 'ui' } as never).unwrap().value as {
      warnings: DfmWarning[]
    }
  ).warnings

const codes = (ws: readonly DfmWarning[], code: string) =>
  ws.filter((w) => w.code === code).map((w) => [w.operation, w.params['part']])

/** Geometry without what names it: ids, names and the part. */
const bare = (ops: readonly object[]) =>
  ops.map((o) => {
    const { id: _id, name: _name, part: _part, ...rest } = o as Record<string, unknown>
    return rest
  })

describe('shared stock PF5', () => {
  it('a part on another part’s stock: one workpiece record, one snapshot, both parts on it', async () => {
    const s = await sheet()
    const bracket = s.d.doc.parts[s.partId]!
    const lid = s.d.doc.parts[s.lid]!
    const workpieces = Object.values(s.d.doc.workpieces ?? {})
    expect(workpieces).toEqual([{ id: bracket.workpiece, stock: bracket.stock }])
    expect(lid.workpiece).toBe(bracket.workpiece)
    expect(lid.stock).toBe(bracket.stock)
    const l = loadPart(s.d.doc, s.lid, 'test').unwrap()
    expect(l.neighbours).toMatchObject([
      { id: s.partId, name: 'Bracket', rect: { x: 5, y: 10, length: 40, width: 40 } },
    ])
    expect(neighboursOf(s.d.doc, { id: 'x' }, l.stock)).toEqual([])
    // a third part joins the same workpiece; get names the neighbours
    await s.run('design.part.add', { name: 'Tray', onStockOf: s.lid })
    expect(Object.keys(s.d.doc.workpieces ?? {})).toHaveLength(1)
    const got = s.d
      .query('design.part.get', { partId: s.lid }, { kind: 'ui' } as never)
      .unwrap().value
    expect((got as { neighbours: { name: string }[] }).neighbours.map((n) => n.name)).toEqual([
      'Bracket',
      'Tray',
    ])
    // one undo step takes the new part, and the workpiece it made, back
    await s.undo()
    await s.undo()
    expect(s.d.doc.workpieces).toBeUndefined()
    expect(s.d.doc.parts[s.partId]!.workpiece).toBeUndefined()
  })

  it('two parts on one sheet: the workpiece’s geometry is both parts at their frames', async () => {
    const s = await sheet()
    await s.run('design.pocket.add', {
      partId: s.partId,
      shape: {
        kind: 'rectangle',
        center: ['20', '20'],
        length: '16',
        width: '12',
        cornerRadius: '2',
      },
      depth: '4',
    })
    await s.run('design.drilling.add', { partId: s.lid, center: ['10', '10'], diameter: '6' })
    const workpiece = s.d.doc.parts[s.partId]!.workpiece!
    const sheetGeometry = workpieceGeometry(s.d.doc, workpiece, region2d).unwrap()
    expect(sheetGeometry.operations.map((g) => [g.part, g.id])).toEqual([
      [s.partId, 'pocket1'],
      [s.lid, 'drill1'],
    ])
    // the same cuts drawn on one unframed part at their stock positions
    const r = await designSetup({ services: { region2d } })
    await r.run('design.pocket.add', {
      partId: r.partId,
      shape: {
        kind: 'rectangle',
        center: ['25', '30'],
        length: '16',
        width: '12',
        cornerRadius: '2',
      },
      depth: '4',
    })
    await r.run('design.drilling.add', { partId: r.partId, center: ['65', '20'], diameter: '6' })
    const l = loadPart(r.d.doc, r.partId, 'test').unwrap()
    const { toGeometryInput } = await import('./geometry-input')
    const one = toGeometryInput(l.part, l.stock, region2d).unwrap()
    expect(sheetGeometry.stock).toEqual(one.stock)
    expect(bare(sheetGeometry.operations)).toEqual(bare(one.operations))
  })

  it('findings: partsOverlap on both parts, cutsOtherPart by footprint, slot and side depth', async () => {
    const s = await sheet()
    expect(codes(await warningsOf(s, s.partId), 'dfm.partsOverlap')).toEqual([])
    // a pocket well inside Bracket and one touching its right side with a 6 mm tool (reach
    // 5.1 mm, the gap is 10): nothing reaches Lid
    await s.run('design.pocket.add', {
      partId: s.partId,
      shape: {
        kind: 'rectangle',
        center: ['20', '20'],
        length: '10',
        width: '8',
        cornerRadius: '1',
      },
      depth: '3',
    })
    await s.run('design.pocket.add', {
      partId: s.partId,
      shape: {
        kind: 'rectangle',
        center: ['37', '20'],
        length: '6',
        width: '8',
        cornerRadius: '1',
      },
      depth: '3',
      tool: { kind: 'generalized', type: 'flatEndMill', diameter: '6' },
    })
    expect(codes(await warningsOf(s, s.partId), 'dfm.cutsOtherPart')).toEqual([])
    // DF918: a 12 mm tool's reach band (10.2 mm past the side) is not counted: the plan keeps it
    // out of Lid's frame (PF6, DF917)
    await s.run('design.pocket.add', {
      partId: s.partId,
      shape: {
        kind: 'rectangle',
        center: ['37', '32'],
        length: '6',
        width: '6',
        cornerRadius: '1',
      },
      depth: '3',
      tool: { kind: 'generalized', type: 'flatEndMill', diameter: '12' },
    })
    expect(codes(await warningsOf(s, s.partId), 'dfm.cutsOtherPart')).toEqual([])
    // a round pocket by Lid's corner: its box enters Lid's frame, the disc does not (5 mm from the
    // corner, radius 4.5); at radius 5.5 it does
    await s.run('design.pocket.add', {
      partId: s.partId,
      shape: { kind: 'circle', center: ['46', '43'], diameter: '9' },
      depth: '3',
    })
    expect(codes(await warningsOf(s, s.partId), 'dfm.cutsOtherPart')).toEqual([])
    await s.run('design.pocket.update', {
      partId: s.partId,
      operationId: 'pocket4',
      shape: { kind: 'circle', center: ['46', '43'], diameter: '11' },
    })
    expect(codes(await warningsOf(s, s.partId), 'dfm.cutsOtherPart')).toEqual([['pocket4', s.lid]])
    await s.run('design.operation.remove', { partId: s.partId, operationId: 'pocket4' })
    // a hole into the left side: 30 mm deep stays in Bracket, 60 mm reaches Lid (from x = 55)
    await s.run('design.drilling.add', {
      partId: s.partId,
      on: 'stock.side[3]',
      center: ['30', '10'],
      diameter: '6',
      bottom: 'flat',
      depth: '30',
    })
    expect(codes(await warningsOf(s, s.partId), 'dfm.cutsOtherPart')).toEqual([])
    await s.run('design.drilling.update', { partId: s.partId, operationId: 'drill1', depth: '60' })
    expect(codes(await warningsOf(s, s.partId), 'dfm.cutsOtherPart')).toEqual([['drill1', s.lid]])
    await s.run('design.operation.remove', { partId: s.partId, operationId: 'drill1' })
    // a cut that runs into Lid's frame
    await s.run('design.pocket.update', {
      partId: s.partId,
      operationId: 'pocket3',
      shape: {
        kind: 'rectangle',
        center: ['50', '32'],
        length: '20',
        width: '6',
        cornerRadius: '1',
      },
    })
    expect(codes(await warningsOf(s, s.partId), 'dfm.cutsOtherPart')).toEqual([['pocket3', s.lid]])
    // (left there, that pocket would be Bracket's own place outside its frame, DIR1)
    await s.run('design.operation.remove', { partId: s.partId, operationId: 'pocket3' })
    // an outside profile on Lid's border: its 6 mm slot stays in the 10 mm of waste, a 12 mm one
    // reaches Bracket
    await s.run('design.profile.add', {
      partId: s.lid,
      shape: {
        kind: 'rectangle',
        center: ['20', '20'],
        length: '40',
        width: '40',
        cornerRadius: '0',
      },
      slotWidth: '6',
    })
    expect(codes(await warningsOf(s, s.lid), 'dfm.cutsOtherPart')).toEqual([])
    await s.run('design.profile.update', {
      partId: s.lid,
      operationId: 'profile1',
      slotWidth: '12',
    })
    expect(codes(await warningsOf(s, s.lid), 'dfm.cutsOtherPart')).toEqual([['profile1', s.partId]])
    // Lid moved onto Bracket: both parts overlap
    await s.run('design.part.update', { partId: s.lid, frame: { at: ['30', '10'] } })
    expect(codes(await warningsOf(s, s.lid), 'dfm.partsOverlap')).toEqual([[s.lid, s.partId]])
    expect(codes(await warningsOf(s, s.partId), 'dfm.partsOverlap')).toEqual([[s.partId, s.lid]])
  })

  it('a stock change is the shared stock’s: every part on it sees it', async () => {
    const s = await sheet()
    await s.run('design.part.update', { partId: s.lid, stock: { length: '120' } })
    const bracket = loadPart(s.d.doc, s.partId, 'test').unwrap()
    expect(bracket.stock.length.canonical).toBe(120)
    expect(s.d.doc.parts[s.lid]!.stock).toBe(s.d.doc.parts[s.partId]!.stock)
  })

  it('removing a part: the last one on the stock has its own stock again', async () => {
    const s = await sheet()
    const stock = s.d.doc.parts[s.partId]!.stock
    await s.run('design.part.remove', { partId: s.lid })
    expect(s.d.doc.workpieces).toBeUndefined()
    expect(s.d.doc.parts[s.partId]!.workpiece).toBeUndefined()
    // the shared snapshot stays: Bracket uses it
    expect(s.d.doc.snapshots[stock]).toBeDefined()
  })

  it('files: workpieces/<id>.json; a project without one has no such file and loads as before', async () => {
    const s = await sheet()
    const files = docToFiles(s.d.doc).unwrap()
    const w = s.d.doc.parts[s.partId]!.workpiece!
    expect(JSON.parse(files.get(`workpieces/${w}.json`)!)).toEqual({
      id: w,
      stock: s.d.doc.parts[s.partId]!.stock,
    })
    expect(loadProjectFiles(files).unwrap()).toEqual(s.d.doc)
    const own = await designSetup()
    const ownFiles = docToFiles(own.d.doc).unwrap()
    expect([...ownFiles.keys()].some((p) => p.startsWith('workpieces/'))).toBe(false)
    expect(loadProjectFiles(ownFiles).unwrap()).toEqual(own.d.doc)
  })

  it('refuses an unknown part and a split part’s stock', async () => {
    const s = await designSetup({ services: { region2d } })
    await s.fail('design.part.add', { name: 'X', onStockOf: 'nope' }, 'input.malformed')
    await s.fail(
      'design.part.add',
      { name: 'X', onStockOf: s.partId, stock: { length: '1' } },
      'input.malformed',
    )
    await s.run('design.split.set', {
      partId: s.partId,
      split: { lines: [], levels: ['-10'], margin: '5' },
    })
    await s.fail('design.part.add', { name: 'X', onStockOf: s.partId }, 'model.invariant')
  })

  it('freeSpot: right of a frame, else behind it, else the corner; none when nothing fits', () => {
    const a = { x: 5, y: 5, length: 40, width: 40 }
    expect(freeSpot(100, 60, [a], [40, 40], 5)).toEqual([50, 5])
    expect(freeSpot(60, 100, [a], [40, 40], 5)).toEqual([5, 50])
    expect(freeSpot(100, 60, [], [40, 40], 5)).toEqual([5, 5])
    expect(freeSpot(60, 60, [a], [40, 40], 5)).toBeUndefined()
  })

  it('a cut on a user plane counts by its region along the plane’s normal (DF918)', async () => {
    const s = await sheet()
    // a plane falling 10° from the stock's left edge towards Lid (its frame starts at x = 55)
    await s.run('design.plane.set', { partId: s.partId, hinge: 'uMin', angle: '10°' })
    const warned = async () => codes(await warningsOf(s, s.partId), 'dfm.cutsOtherPart')
    const pocket = (u: string, v = '30') => ({
      partId: s.partId,
      on: 'plane1',
      shape: {
        kind: 'rectangle',
        center: [u, v],
        length: '10',
        width: '8',
        cornerRadius: '1',
      },
      depth: '2',
    })
    // along the plane u = x / cos 10° at its surface: u 20…30 is over Bracket, 55…65 over Lid
    await s.run('design.pocket.add', pocket('25'))
    expect(await warned()).toEqual([])
    await s.run('design.pocket.add', pocket('60'))
    expect(await warned()).toEqual([['pocket2', s.lid]])
    // beside Lid's frame (y 10…50): in the waste in front of it
    await s.run('design.operation.remove', { partId: s.partId, operationId: 'pocket2' })
    await s.run('design.pocket.add', pocket('60', '4'))
    expect(await warned()).toEqual([])
    // a hole on the plane leans towards Lid with its depth: u 50 starts 5 mm left of the frame
    await s.run('design.drilling.add', {
      partId: s.partId,
      on: 'plane1',
      center: ['50', '30'],
      diameter: '4',
      bottom: 'flat',
      depth: '3',
    })
    expect(await warned()).toEqual([])
    // a Line on the plane, across the gap into Lid
    const { shapeId } = (await s.run('design.shape.add', {
      partId: s.partId,
      name: 'Scribe',
      items: [
        {
          kind: 'path',
          closed: false,
          start: ['0', '0'],
          segments: [{ kind: 'line', to: ['32', '0'] }],
        },
      ],
    })) as { shapeId: string }
    await s.run('design.line.add', {
      partId: s.partId,
      on: 'plane1',
      paths: [{ shapeId, center: ['46', '30'] }],
      depth: '0.5',
    })
    expect(await warned()).toEqual([['line1', s.lid]])
  })
})
