// UXD-02: a profile's default tabs on thin stock are thinner than the stock, so a thin part gets
// its outline, also from the suggestions of a model. Doc: docs/modes/design.md#profile-with-tabs
import { describe, expect, it } from 'vitest'
import { expectErrCode, expectOk } from '../../shared/testing/result'
import { uiSource } from '../commands/testing'
import { nodeRegion2d } from '../geometry/2d/testing/node-wasm'
import { designSetup, testStock } from './design.fixture'
import { defaultTabThickness } from './operation'
import { compareSetup, importAt, SOURCES } from './reference-compare.testing'
import type { RecognisedOperation } from './reference-operations'
import { recreateOperations } from './reference-suggest'
import { binaryStl, boxSoup } from './stl.testing'

const RECT = { kind: 'rectangle', center: ['50', '30'], length: '80', width: '40' }

/** The tab thickness source of a new outline in stock of `thickness`. */
async function tabs(thickness: string, args: object = {}, units: 'mm' | 'inch' = 'mm') {
  const s = await designSetup({ stock: testStock(thickness), units })
  await s.run('design.profile.add', { partId: s.partId, shape: RECT, ...args })
  const op = s.d.doc.parts[s.partId]!.operations[0] as {
    tabs: { thickness: { source: string } }
  }
  return op.tabs.thickness.source
}

describe('default tabs on thin stock (UXD-02)', () => {
  it.each([
    ['20', '2 mm'],
    ['3', '2 mm'],
    ['2.5', '1.6 mm'],
    ['2', '1.3 mm'],
    ['1', '0.6 mm'],
  ])('stock %s mm: %s', async (thickness, expected) => {
    expect(await tabs(thickness)).toBe(expected)
  })

  it('the stock along the cut counts: from the side of a thin plate', async () => {
    const shape = { ...RECT, center: ['30', '1'], length: '10', width: '1' }
    expect(await tabs('2', { on: 'stock.side[0]', shape })).toBe('2 mm')
  })

  it('inch, and stock thinner than a step', async () => {
    expect(await tabs('1"', {}, 'inch')).toBe('1/16"')
    expect(await tabs('1/16"', {}, 'inch')).toBe('5/128"')
    expect(defaultTabThickness('mm', 0.1)).toBe(0.0667)
  })

  it('a thickness that was given is kept, or refused', async () => {
    expect(await tabs('2', { tabs: { thickness: '1' } })).toBe('1')
    const s = await designSetup({ stock: testStock('2') })
    const r = await s.d.dispatch(
      'design.profile.add',
      { partId: s.partId, shape: RECT, tabs: { thickness: '2' } },
      uiSource(),
    )
    expectErrCode(r, 'model.invariant')
  })

  it('a Line cut through', async () => {
    const s = await designSetup({ stock: testStock('2'), services: { region2d: nodeRegion2d() } })
    await s.run('design.shape.add', {
      partId: s.partId,
      items: [{ kind: 'rectangle', center: ['0', '0'], length: '40', width: '30' }],
    })
    const shapeId = s.d.doc.parts[s.partId]!.shapes![0]!.id
    await s.run('design.line.add', {
      partId: s.partId,
      paths: [{ shapeId, center: ['50', '30'] }],
      depth: 'through',
      tabs: {},
    })
    const op = s.d.doc.parts[s.partId]!.operations[0] as {
      tabs?: { thickness: { source: string } }
    }
    expect(op.tabs?.thickness.source).toBe('1.3 mm')
  })

  it('a 2 mm plate is recreated from its model', async () => {
    SOURCES['/models/thin.stl'] = binaryStl(boxSoup(80, 40, 2))
    const s = await compareSetup(testStock('2'))
    const referenceId = await importAt(s, '/models/thin.stl', [10, 10, -2])
    const found = expectOk(
      await s.d.queryAsync(
        'design.reference.find',
        { partId: s.partId, referenceId, kind: 'operations' },
        uiSource(),
      ),
    ).value as { operations: RecognisedOperation[] }
    expect(found.operations.map((o) => o.role)).toEqual(['outline'])
    const r = await recreateOperations(found.operations, new Set([0]), s.partId, async (c, a) =>
      (await s.d.dispatch(c, a, uiSource())).map((o) => o.value),
    )
    expect(expectOk(r)).toBe(1)
  })
})
