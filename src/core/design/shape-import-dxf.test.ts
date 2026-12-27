// design.shape.import of a DXF (IM2): the `dxf.import` worker task reads and decodes the file, one
// shape per layer lands in one undo step with the layer as its source element, the result lists
// the layers with their shape ids, and the DXF's own refusals. Doc: docs/modes/import.md#dxf-import
import { describe, expect, it } from 'vitest'
import { expectErrCode, expectOk } from '../../shared/testing/result'
import { createInProcessWorkers, memoryFiles } from '../commands/jobs'
import { uiSource } from '../commands/testing'
import { nodeRegion2d } from '../geometry/2d/testing/node-wasm'
import { DXF_FIXTURES, parts } from '../import/dxf/testing/fixtures'
import { circleE, lineE, polylineE, roundedRect, writeDxf } from '../import/dxf/testing/write'
import { designSetup, testStock, type DesignSetup } from './design.fixture'
import type { DxfLayerRow } from './dxf-layers'
import type { ShapeDTO } from './shape.dto'

const region2d = nodeRegion2d()
const ui = uiSource()
const enc = (s: string) => new TextEncoder().encode(s)

const TRAY = '/drawings/tray-top.dxf'
const BOTTOM = '/drawings/tray-bottom.dxf'
const PARTS = '/drawings/parts.dxf'
const PARTS_INFO = '/drawings/parts-info.dxf'
const INCH = 'C:\\drawings\\inch.DXF'
const SMALL = '/drawings/small.dxf'
const FILES = new Map<string, Uint8Array>([
  [TRAY, enc(DXF_FIXTURES['tray-top']!)],
  [BOTTOM, enc(DXF_FIXTURES['tray-bottom']!)],
  [PARTS, enc(DXF_FIXTURES['parts']!)],
  // the sheet with a round-over path over the back divider's outline and a dimension line (DF190)
  [
    PARTS_INFO,
    enc(
      writeDxf({
        ...parts,
        layers: [
          ...parts.layers,
          { name: 'REDONDEAR_R2_00_AMBAS_CARAS', color: 4 },
          { name: 'INFO_COTAS', color: 5 },
        ],
        entities: [
          ...parts.entities,
          polylineE(
            'REDONDEAR_R2_00_AMBAS_CARAS',
            roundedRect([0, 0], 180, 40, 0.001, 1, [false, false, false, false]),
            true,
          ),
          lineE('INFO_COTAS', [-90, 30], [90, 30]),
        ],
      }),
    ),
  ],
  [INCH, enc(DXF_FIXTURES['inch']!)],
  // a unitless Ø2 circle: 2 mm on the 100 × 60 test stock, 50.8 mm if it is in inches
  [SMALL, enc(writeDxf({ version: 'R12', layers: [], entities: [circleE('0', [0, 0], 1)] }))],
  ['/drawings/model.dwg', enc('AC1032')],
])

const setup = () =>
  designSetup({
    units: 'mm',
    services: { region2d, workers: createInProcessWorkers({ files: memoryFiles(FILES) }) },
  })

interface Imported {
  shapeIds: string[]
  report: {
    unit: string
    unitAssumed: boolean
    loops: number
    openPaths: number
    maxDeviation: number
    warnings: { rule: string }[]
    dxf: { release: string; polylines: { segmentsIn: number; elementsOut: number } }
  }
  layers: DxfLayerRow[]
}
const importDxf = async (s: DesignSetup, args: object) =>
  (await s.run('design.shape.import', { partId: s.partId, ...args })) as Imported
const shapes = (s: DesignSetup): ShapeDTO[] => s.part().shapes ?? []

describe('design.shape.import (DXF)', () => {
  it('imports the tray: one shape per layer, the layer rows, one undo step', async () => {
    const s = await setup()
    const r = await importDxf(s, { path: TRAY })
    expect(r.shapeIds).toEqual(['shape1', 'shape2', 'shape3', 'shape4', 'shape5'])
    expect(r.report).toMatchObject({ unit: 'mm', unitAssumed: true, loops: 4, openPaths: 1 })
    expect(r.report.dxf.release).toBe('R12')
    expect(r.report.dxf.polylines.elementsOut).toBeLessThan(r.report.dxf.polylines.segmentsIn / 10)
    expect(r.report.maxDeviation).toBeLessThanOrEqual(0.01)
    expect(r.layers.map((l) => [l.name, l.shapeIds])).toEqual([
      ['CONTORNO_EXTERIOR', ['shape1']],
      ['PROF_17_00', ['shape2']],
      ['PASANTE', ['shape3']],
      ['MUESCA_EJE_FRESA_PROF_3_00', ['shape4']],
      ['CARA_SUPERIOR', ['shape5']],
    ])
    expect(shapes(s)[0]).toMatchObject({
      name: 'CONTORNO_EXTERIOR',
      source: { path: TRAY, format: 'dxf', group: { element: 'CONTORNO_EXTERIOR' } },
    })
    const resolved = expectOk(
      s.d.query('design.shape.get', { partId: s.partId, shapeId: 'shape1' }, ui),
    ).value as { resolved?: { kind: string; bounds: { min: number[]; max: number[] } } }
    expect(resolved.resolved?.kind).toBe('region')
    const b = resolved.resolved!.bounds
    expect(b.max[0]! - b.min[0]!).toBeCloseTo(120, 6)
    expect(s.d.history.undoable.at(-1)?.title).toBe('Import DXF')
    await s.undo()
    expect(shapes(s)).toEqual([])
  })

  it('takes the file split, a layer filter and the fit switch', async () => {
    const s = await setup()
    const file = await importDxf(s, { path: TRAY, split: 'file' })
    expect(file.shapeIds).toHaveLength(2)
    const one = await importDxf(s, {
      path: TRAY,
      layers: ['PASANTE'],
      fitPolylines: false,
      split: 'element',
    })
    expect(one.shapeIds).toEqual(['shape3'])
    const hole = shapes(s).at(-1)!
    const item = hole.items[0]!
    expect(item.kind === 'path' && item.segments.length).toBe(72)
  })

  it('reads $INSUNITS inches and hints inches for a tiny unitless drawing', async () => {
    const s = await setup()
    const inch = await importDxf(s, { path: INCH })
    expect(inch.report).toMatchObject({ unit: 'in', unitAssumed: false })
    const small = await importDxf(s, { path: SMALL })
    expect(small.report.warnings.map((w) => w.rule)).toContain('unitInch')
  })

  it('suggests operations per layer (IM3): sent as is they cut the tray centred on the stock', async () => {
    const s = await designSetup({
      units: 'mm',
      stock: { ...testStock('25'), length: '200', width: '150' },
      services: { region2d, workers: createInProcessWorkers({ files: memoryFiles(FILES) }) },
    })
    const r = await importDxf(s, { path: TRAY })
    const row = (n: string) => r.layers.find((l) => l.name === n)!
    // the outline centred on the stock: its centre (0, 0) at (100, 75)
    expect(row('CONTORNO_EXTERIOR').suggest).toEqual({
      command: 'design.profile.add',
      args: {
        shape: { kind: 'named', shapeId: 'shape1', center: ['100 mm', '75 mm'] },
        side: 'outside',
      },
    })
    // the cavity keeps its offset (centre (10, 0) in the file)
    expect(row('PROF_17_00')).toMatchObject({
      hint: { role: 'pocket', depth: 17, from: 'name' },
      checked: true,
      suggest: {
        command: 'design.pocket.add',
        args: { shape: { shapeId: 'shape2', center: ['110 mm', '75 mm'] }, depth: '17 mm' },
      },
    })
    expect(row('PASANTE').suggest).toEqual({
      command: 'design.drilling.add',
      args: { center: ['65 mm', '75 mm'], diameter: '20 mm' },
    })
    expect(row('MUESCA_EJE_FRESA_PROF_3_00').suggest).toEqual({
      command: 'design.line.add',
      args: { paths: [{ shapeId: 'shape4', center: ['100 mm', '35 mm'] }], depth: '3 mm' },
    })
    expect(row('CARA_SUPERIOR')).toMatchObject({ checked: false, unchecked: 'noDepth' })
    expect(row('CARA_SUPERIOR').suggest?.args).not.toHaveProperty('depth')
    // nothing was added by the import
    expect(s.part().operations).toEqual([])
    // the checked rows, sent as is, are valid operations
    for (const l of r.layers.filter((x) => x.checked))
      await s.run(l.suggest!.command, { partId: s.partId, ...l.suggest!.args })
    expect(s.part().operations.map((o) => o.kind)).toEqual([
      'profile',
      'pocket',
      'drilling',
      'line',
    ])
  })

  it('refuses a DWG and px units for a DXF', async () => {
    const s = await setup()
    const dwg = expectErrCode(
      await s.d.dispatch(
        'design.shape.import',
        { partId: s.partId, path: '/drawings/model.dwg' },
        ui,
      ),
      'input.malformed',
    )
    expect(dwg.issues?.[0]?.rule).toBe('dxfDwg')
    const px = expectErrCode(
      await s.d.dispatch('design.shape.import', { partId: s.partId, path: TRAY, unit: 'px96' }, ui),
      'input.malformed',
    )
    expect(px.issues?.[0]?.rule).toBe('dxfUnit')
    expect(shapes(s)).toEqual([])
  })
})

interface Placed {
  placed: { face: string; min: number[]; max: number[]; box: { min: number[]; max: number[] } }
}
interface PartsImport extends Imported {
  parts?: { partId: string; name: string; shapeIds: string[]; thickness: number }[]
  partsHint?: string
  placement?: { face: string; mirror: boolean; offset: number[] }
}

describe('design.shape.import (DXF) placement and parts (IM4)', () => {
  const tray = () =>
    designSetup({
      units: 'mm',
      stock: { ...testStock('25'), length: '200', width: '150' },
      services: { region2d, workers: createInProcessWorkers({ files: memoryFiles(FILES) }) },
    })
  const send = async (s: DesignSetup, row: DxfLayerRow) =>
    (await s.run(row.suggest!.command, {
      partId: row.partId ?? s.partId,
      ...row.suggest!.args,
    })) as Placed

  it('the two-face tray lines up: the bottom drawing is mirrored onto stock.bottom', async () => {
    const s = await tray()
    const top = (await importDxf(s, { path: TRAY })) as PartsImport
    expect(top.placement).toEqual({ face: 'stock.top', mirror: false, offset: [100, 75] })
    const outline = await send(s, top.layers[0]!)
    const bottom = (await importDxf(s, { path: BOTTOM, face: 'stock.bottom' })) as PartsImport
    expect(bottom.placement).toEqual({ face: 'stock.bottom', mirror: true, offset: [100, 75] })
    const row = (n: string) => bottom.layers.find((l) => l.name === n)!
    // the outline is cut from the top
    expect(row('CONTORNO_EXTERIOR')).toMatchObject({ checked: false, unchecked: 'face' })
    // the 6 mm recess under the front half: v flipped (mirror and a half turn) on the bottom
    expect(row('REBAJE_6_00').suggest).toEqual({
      command: 'design.pocket.add',
      args: {
        on: 'stock.bottom',
        shape: {
          kind: 'named',
          shapeId: 'shape8',
          center: ['100 mm', '89 mm'],
          mirror: true,
          rotation: '180°',
        },
        depth: '6 mm',
      },
    })
    const recess = await send(s, row('REBAJE_6_00'))
    const r2 = await send(s, row('REBAJE_2_00'))
    // part frame: the recess lies under the drawing's front half (y −28..0 about the outline centre)
    expect(recess.placed.box.min.slice(0, 2)).toEqual([55, 47])
    expect(recess.placed.box.max.slice(0, 2)).toEqual([145, 75])
    expect(recess.placed.box.min[2]).toBeCloseTo(-25, 6)
    expect(recess.placed.box.max[2]).toBeCloseTo(-19, 6)
    expect(r2.placed.box.min.slice(0, 2)).toEqual([48, 43])
    expect(r2.placed.box.max.slice(0, 2)).toEqual([152, 107])
    expect(outline.placed.min).toEqual([40, 35])
    expect(outline.placed.max).toEqual([160, 115])
  })

  it('a faced bottom: the bottom rows start from the facing floor, as the drawing measures (IM10)', async () => {
    const s = await tray()
    await s.run('design.facing.add', { partId: s.partId, on: 'stock.bottom', depth: '1' })
    const bottom = (await importDxf(s, { path: BOTTOM, face: 'stock.bottom' })) as PartsImport
    const row = bottom.layers.find((l) => l.name === 'REBAJE_6_00')!
    expect(row.suggest!.args).toMatchObject({ on: 'facing1.floor', depth: '6 mm' })
    const recess = await send(s, row)
    // 6 mm below the faced bottom (1 mm up from the stock's −25)
    expect(recess.placed.box.min[2]).toBeCloseTo(-24, 6)
    expect(recess.placed.box.max[2]).toBeCloseTo(-18, 6)
  })

  it('drawn as seen from the bottom: no mirror; origin, corner and offset placements', async () => {
    const s = await tray()
    const seen = (await importDxf(s, {
      path: BOTTOM,
      face: 'stock.bottom',
      seenFrom: 'bottom',
    })) as PartsImport
    expect(seen.placement?.mirror).toBe(false)
    const recess = seen.layers.find((l) => l.name === 'REBAJE_6_00')!
    expect(recess.suggest!.args).toMatchObject({
      on: 'stock.bottom',
      shape: { center: ['100 mm', '61 mm'] },
    })
    expect(recess.suggest!.args['shape']).not.toHaveProperty('mirror')
    const at = async (place: unknown) => (await importDxf(s, { path: TRAY, place })) as PartsImport
    // the outline's centre is the drawing origin
    const corner = await at('corner')
    expect(corner.placement?.offset).toEqual([0, 0])
    expect(corner.layers[0]!.suggest!.args).toMatchObject({ shape: { center: ['0 mm', '0 mm'] } })
    expect((await at([10, 20])).layers[0]!.suggest!.args).toMatchObject({
      shape: { center: ['10 mm', '20 mm'] },
    })
    expect((await at('origin')).placement?.offset).toEqual([100, 75])
    // an SVG takes none of them
    const svg = await s.d.dispatch(
      'design.shape.import',
      { partId: s.partId, path: '/drawings/a.svg', face: 'stock.bottom' },
      ui,
    )
    expect(expectErrCode(svg, 'input.malformed').issues?.[0]?.rule).toBe('dxfOnly')
  })

  it('a sheet of parts: one part per layer by the thickness hints, own stock, one undo step', async () => {
    const s = await tray()
    const one = (await importDxf(s, { path: PARTS })) as PartsImport
    expect(one.partsHint).toBe('layer')
    expect(one.parts).toBeUndefined()
    await s.undo()
    const r = (await importDxf(s, { path: PARTS, parts: 'auto' })) as PartsImport
    expect(r.shapeIds).toEqual([])
    // readable names from the layer names; the empty open part is the first (DF190)
    expect(r.parts!.map((p) => [p.name, p.shapeIds, p.thickness])).toEqual([
      // the undone import used shape1 to shape3 of the open part
      ['Division trasera', ['shape4'], 4],
      ['Division larga', ['shape1'], 4],
      ['Bloque esquina', ['shape1', 'shape2'], 40],
    ])
    expect(r.parts![0]!.partId).toBe(s.partId)
    expect(Object.keys(s.d.doc.parts)).toHaveLength(3)
    expect(s.part().name).toBe('Division trasera')
    expect(shapes(s).map((x) => x.id)).toEqual(['shape4'])
    // its old stock snapshot went with it (no other part used it)
    expect(Object.values(s.d.doc.snapshots).filter((x) => x.kind === 'stock')).toHaveLength(3)
    const stockOf = (partId: string) => {
      const snap = s.d.doc.snapshots[s.d.doc.parts[partId]!.stock]!
      const v = snap.values as unknown as Record<string, { source: string }>
      return ['length', 'width', 'thickness'].map((k) => v[k]!.source)
    }
    // the outlines' bounds + 2 × 10 mm, the thickness from the layer name
    expect(r.parts!.map((p) => stockOf(p.partId))).toEqual([
      ['200 mm', '60 mm', '4 mm'],
      ['110 mm', '60 mm', '4 mm'],
      ['50 mm', '110 mm', '40 mm'],
    ])
    // every outline row is checked and cuts its own part: two blocks, two profiles
    expect(r.layers.map((l) => [l.partId, l.checked])).toEqual(
      r.parts!.map((p) => [p.partId, true]),
    )
    expect(r.layers[2]!.suggest).toMatchObject({
      command: 'design.profile.add',
      args: { shape: { shapeId: 'shape1', center: ['25 mm', '85 mm'] }, side: 'outside' },
      also: [{ shape: { shapeId: 'shape2', center: ['25 mm', '25 mm'] }, side: 'outside' }],
    })
    for (const l of r.layers) {
      await send(s, l)
      for (const a of l.suggest!.also ?? [])
        await s.run(l.suggest!.command, { partId: l.partId, ...a })
    }
    expect(r.parts!.map((p) => s.d.doc.parts[p.partId]!.operations.length)).toEqual([1, 1, 2])
    // one part per outline: four parts, one undo step
    const per = (await importDxf(s, { path: PARTS, parts: 'outline' })) as PartsImport
    expect(per.parts!.map((p) => p.name)).toEqual([
      'Division trasera',
      'Division larga',
      'Bloque esquina 1',
      'Bloque esquina 2',
    ])
    // the open part has a shape and an operation now: kept, four new parts
    expect(per.parts!.map((p) => p.partId)).not.toContain(s.partId)
    expect(Object.keys(s.d.doc.parts)).toHaveLength(7)
    await s.undo()
    expect(Object.keys(s.d.doc.parts)).toHaveLength(3)
  })

  it('information layers stay out of the new parts, the report names them (DF190)', async () => {
    const s = await tray()
    const r = (await importDxf(s, { path: PARTS_INFO, parts: 'auto' })) as PartsImport
    expect(r.parts!.map((p) => [p.name, p.shapeIds])).toEqual([
      ['Division trasera', ['shape1']],
      ['Division larga', ['shape1']],
      ['Bloque esquina', ['shape1', 'shape2']],
    ])
    expect(r.layers.map((l) => l.name)).toEqual([
      'DIVISION_TRASERA_ESPESOR_4_00',
      'DIVISION_LARGA_ESPESOR_4_00',
      'BLOQUE_ESQUINA_ALTO_40_00',
    ])
    const elements = Object.values(s.d.doc.parts).flatMap((p) =>
      (p.shapes ?? []).map((x) => JSON.stringify(x.source)),
    )
    expect(elements.join()).not.toMatch(/REDONDEAR|INFO_COTAS/)
    expect(r.report.warnings).toContainEqual({
      rule: 'infoLayersLeftOut',
      message:
        'information layer(s) not cut and left out of the parts: REDONDEAR_R2_00_AMBAS_CARAS, INFO_COTAS',
    })
  })
})
