// Linked sources (IM5): an import records its file (path, fingerprint, group, read options), the
// sources list says when the file changed or went missing, "Update from file" shows a diff and
// writes it in one undo step keeping the shape ids (an operation's centre follows its shape's
// anchor), Locate is an update with the moved file's path, Forget drops the link.
// Doc: docs/modes/import.md#source-record, docs/modes/import.md#change-detection-and-update
import { describe, expect, it } from 'vitest'
import { expectErrCode, expectOk } from '../../shared/testing/result'
import { createInProcessWorkers, memoryFiles } from '../commands/jobs'
import { uiSource } from '../commands/testing'
import { nodeRegion2d } from '../geometry/2d/testing/node-wasm'
import { DXF_FIXTURES, trayTop } from '../import/dxf/testing/fixtures'
import { polylineE, roundedRect, writeDxf } from '../import/dxf/testing/write'
import { designSetup, testStock, type DesignSetup } from './design.fixture'
import type { DxfLayerRow } from './dxf-layers'
import { linkedSource, sourceState } from './import-source'
import { ImportSourceSchema } from './import-source.dto'
import { memorySourceFiles } from './import-source.testing'
import type { SourceDiff } from './shape-source-update'
import type { SourceRow } from './source-commands'

const region2d = nodeRegion2d()
const ui = uiSource()
const enc = (s: string) => new TextEncoder().encode(s)

const TRAY = '/drawings/tray-top.dxf'
const MOVED = '/elsewhere/tray-top.dxf'

/** The tray revised: the cavity 10 mm wider to the right, the flat gone, a new 1 mm recess. */
const revised = enc(
  writeDxf({
    ...trayTop,
    layers: [
      ...trayTop.layers.filter((l) => l.name !== 'CARA_SUPERIOR'),
      { name: 'REBAJE_1_00', color: 4 },
    ],
    entities: [
      ...trayTop.entities.filter((e) => e.layer !== 'CARA_SUPERIOR' && e.layer !== 'PROF_17_00'),
      polylineE('PROF_17_00', roundedRect([15, 0], 90, 60, 8, 60), true),
      polylineE('REBAJE_1_00', roundedRect([-40, 25], 20, 10, 2, 8), true),
    ],
  }),
)

async function setup() {
  const files = new Map<string, Uint8Array>([[TRAY, enc(DXF_FIXTURES['tray-top']!)]])
  const s = await designSetup({
    units: 'mm',
    stock: { ...testStock('25'), length: '200', width: '150' },
    services: {
      region2d,
      workers: createInProcessWorkers({ files: memoryFiles(files) }),
      sourceFiles: memorySourceFiles(files),
    },
  })
  return { s, files }
}

const list = async (s: DesignSetup) =>
  (expectOk(await s.d.queryAsync('design.source.list', {}, ui)).value as { sources: SourceRow[] })
    .sources
const update = async (s: DesignSetup, args: object) =>
  (await s.run('design.shape.import', { partId: s.partId, ...args })) as {
    shapeIds: string[]
    diff: SourceDiff
  }
const shape = (s: DesignSetup, id: string) => s.part().shapes!.find((x) => x.id === id)!

describe('linked sources (IM5)', () => {
  it('an import records the file, its fingerprint, the group and the read options', async () => {
    const { s } = await setup()
    await s.run('design.shape.import', { partId: s.partId, path: TRAY, fitTolerance: 0.02 })
    expect(shape(s, 'shape2').source).toEqual({
      path: TRAY,
      format: 'dxf',
      group: { element: 'PROF_17_00' },
      size: expect.any(Number),
      mtime: 0,
      sha256: expect.stringMatching(/^[0-9a-f]{64}$/),
      importedAt: Date.UTC(2026, 10, 17, 10),
      options: { split: 'layer', fitTolerance: 0.02 },
    })
    expect(await list(s)).toEqual([
      {
        path: TRAY,
        name: 'tray-top.dxf',
        format: 'dxf',
        state: 'current',
        shapes: [
          'CONTORNO_EXTERIOR',
          'PROF_17_00',
          'PASANTE',
          'MUESCA_EJE_FRESA_PROF_3_00',
          'CARA_SUPERIOR',
        ].map((name, i) => ({ partId: s.partId, shapeId: `shape${i + 1}`, name })),
        references: [],
      },
    ])
  })

  it('an SVG shape linked before IM5 reads as its file name and element', () => {
    const legacy = ImportSourceSchema.parse({ file: 'bracket.svg', element: 'outline' })
    expect(linkedSource(legacy)).toMatchObject({
      path: 'bracket.svg',
      name: 'bracket.svg',
      format: 'svg',
      group: { element: 'outline' },
      gone: false,
    })
    expect(sourceState([linkedSource(legacy)], undefined)).toBe('unknown')
    expect(ImportSourceSchema.safeParse({ element: 'outline' }).success).toBe(false)
  })

  it('a changed file: the diff first, then the update in place, the pocket kept on the drawing', async () => {
    const { s, files } = await setup()
    const r = (await s.run('design.shape.import', { partId: s.partId, path: TRAY })) as {
      shapeIds: string[]
      layers: DxfLayerRow[]
    }
    const pocketRow = r.layers.find((l) => l.name === 'PROF_17_00')!
    const { operationId } = (await s.run(pocketRow.suggest!.command, {
      partId: s.partId,
      ...pocketRow.suggest!.args,
    })) as { operationId: string }
    const centre = () =>
      (
        s.op(operationId) as unknown as { shape: { center: { source: string }[] } }
      ).shape.center.map((q) => q.source)
    expect(centre()).toEqual(['110 mm', '75 mm'])
    files.set(TRAY, revised)
    expect((await list(s))[0]!.state).toBe('changed')
    const history = s.d.history.undoable.length
    const before = JSON.stringify(s.part())
    const preview = await update(s, { update: { shapeIds: r.shapeIds, preview: true } })
    expect(JSON.stringify(s.part())).toBe(before)
    expect(s.d.history.undoable).toHaveLength(history)
    expect(preview.diff.shapes.map((x) => [x.name, x.change])).toEqual([
      ['CONTORNO_EXTERIOR', 'same'],
      ['PROF_17_00', 'changed'],
      ['PASANTE', 'same'],
      ['MUESCA_EJE_FRESA_PROF_3_00', 'same'],
      ['CARA_SUPERIOR', 'gone'],
    ])
    expect(preview.diff.shapes[1]).toMatchObject({
      before: { size: [80, 60] },
      after: { size: [90, 60] },
      moved: 5,
    })
    expect(preview.diff.added).toEqual([{ name: 'REBAJE_1_00' }])
    const applied = await update(s, { update: { shapeIds: r.shapeIds } })
    expect(s.d.history.undoable).toHaveLength(history + 1)
    expect(s.d.history.undoable.at(-1)?.title).toBe('Update from file')
    expect(applied.diff).toMatchObject({
      added: [{ name: 'REBAJE_1_00', shapeId: 'shape6' }],
      recentred: 1,
    })
    expect(applied.shapeIds).toEqual(['shape1', 'shape2', 'shape3', 'shape4', 'shape6'])
    // same ids, the pocket's centre moved with the cavity's centre
    expect(centre()).toEqual(['115 mm', '75 mm'])
    expect(shape(s, 'shape5').source?.gone).toBe(true)
    expect(shape(s, 'shape6')).toMatchObject({
      name: 'REBAJE_1_00',
      source: { group: { element: 'REBAJE_1_00' } },
    })
    const rows = await list(s)
    expect(rows[0]!.state).toBe('current')
    expect(rows[0]!.shapes.find((x) => x.shapeId === 'shape5')).toMatchObject({ gone: true })
    await s.undo()
    expect(centre()).toEqual(['110 mm', '75 mm'])
    expect(s.part().shapes!.map((x) => x.id)).toEqual([
      'shape1',
      'shape2',
      'shape3',
      'shape4',
      'shape5',
    ])
    expect((await list(s))[0]!.state).toBe('changed')
  })

  it('a missing file is located: the update reads the moved file and links to it', async () => {
    const { s, files } = await setup()
    const r = (await s.run('design.shape.import', { partId: s.partId, path: TRAY })) as {
      shapeIds: string[]
    }
    files.delete(TRAY)
    expect((await list(s))[0]!.state).toBe('missing')
    const gone = await s.d.dispatch(
      'design.shape.import',
      { partId: s.partId, update: { shapeIds: r.shapeIds } },
      ui,
    )
    expectErrCode(gone, 'input.malformed')
    files.set(MOVED, enc(DXF_FIXTURES['tray-top']!))
    const located = await update(s, { path: MOVED, update: { shapeIds: r.shapeIds } })
    expect(located.diff.shapes.every((x) => x.change === 'same')).toBe(true)
    expect(shape(s, 'shape1').source?.path).toBe(MOVED)
    expect((await list(s)).map((x) => [x.path, x.state])).toEqual([[MOVED, 'current']])
  })

  it('refuses shapes not linked or from two files; Forget drops the link, the geometry stays', async () => {
    const { s } = await setup()
    await s.run('design.shape.import', { partId: s.partId, path: TRAY })
    await s.run('design.shape.add', {
      partId: s.partId,
      items: [{ kind: 'circle', center: ['0', '0'], diameter: '10' }],
    })
    const e = await s.fail(
      'design.shape.import',
      { partId: s.partId, update: { shapeIds: ['shape1', 'shape6'] } },
      'input.malformed',
    )
    expect(e.issues?.[0]?.rule).toBe('notLinked')
    const items = JSON.stringify(shape(s, 'shape1').items)
    expect(await s.run('design.source.forget', { path: TRAY })).toEqual({
      shapes: 5,
      references: 0,
    })
    expect(shape(s, 'shape1').source).toBeUndefined()
    expect(JSON.stringify(shape(s, 'shape1').items)).toBe(items)
    expect(await list(s)).toEqual([])
    await s.fail('design.source.forget', { path: TRAY }, 'input.malformed')
  })
})
