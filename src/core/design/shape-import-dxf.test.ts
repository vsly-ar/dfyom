// design.shape.import of a DXF (IM2): the `dxf.import` worker task reads and decodes the file, one
// shape per layer lands in one undo step with the layer as its source element, the result lists
// the layers with their shape ids, and the DXF's own refusals. Doc: docs/modes/import.md#dxf-import
import { describe, expect, it } from 'vitest'
import { expectErrCode, expectOk } from '../../shared/testing/result'
import { createInProcessWorkers, memoryFiles } from '../commands/jobs'
import { uiSource } from '../commands/testing'
import { nodeRegion2d } from '../geometry/2d/testing/node-wasm'
import { DXF_FIXTURES } from '../import/dxf/testing/fixtures'
import { circleE, writeDxf } from '../import/dxf/testing/write'
import { designSetup, testStock, type DesignSetup } from './design.fixture'
import type { DxfLayerRow } from './dxf-layers'
import type { ShapeDTO } from './shape.dto'

const region2d = nodeRegion2d()
const ui = uiSource()
const enc = (s: string) => new TextEncoder().encode(s)

const TRAY = '/drawings/tray-top.dxf'
const INCH = 'C:\\drawings\\inch.DXF'
const SMALL = '/drawings/small.dxf'
const FILES = new Map<string, Uint8Array>([
  [TRAY, enc(DXF_FIXTURES['tray-top']!)],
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
      source: { file: 'tray-top.dxf', element: 'CONTORNO_EXTERIOR' },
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
