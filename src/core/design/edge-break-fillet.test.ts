// The fillet edge break (EB6): `form: 'fillet'` with a radius expands into owned chamfers with
// `radius` and a bounding 90° bevel of width R (one record for chamfers and rounds), refuses an
// edge a round cannot follow (a drilling's mouth), switches back to a chamfer on update, and its
// findings are the fillet codes.
// Spec: docs/plans/proposal-edge-finishes.md#implementation-eb6
import { describe, expect, it } from 'vitest'
import { expectOk } from '../../shared/testing/result'
import { uiSource } from '../commands/testing'
import type { DfmWarning } from '../geometry/model'
import { designSetup, type DesignSetup } from './design.fixture'

const ui = uiSource()
const warnings = (s: DesignSetup) =>
  (
    expectOk(s.d.query('design.warning.list', { partId: s.partId }, ui)).value as {
      warnings: DfmWarning[]
    }
  ).warnings

async function pockets(s: DesignSetup) {
  await s.run('design.pocket.add', {
    partId: s.partId,
    shape: { kind: 'rectangle', center: ['30', '30'], length: '20', width: '12' },
    depth: '4',
  })
  await s.run('design.pocket.add', {
    partId: s.partId,
    shape: { kind: 'circle', center: ['70', '30'], diameter: '16' },
    depth: '3',
  })
}

describe('design.edgeBreak.add / update with a fillet (EB6)', () => {
  it('expands into chamfers with a radius and a 90° bevel R wide', async () => {
    const s = await designSetup()
    await pockets(s)
    const out = (await s.run('design.edgeBreak.add', {
      partId: s.partId,
      form: 'fillet',
      radius: '1.5',
      targets: [{ edgeOf: 'pocket1' }, { edgeOf: 'pocket2' }],
    })) as { featureId: string; operationIds: string[] }
    expect(out.operationIds).toEqual(['edgeBreak1_edge1', 'edgeBreak1_edge2'])
    const f = s.part().features!.find((x) => x.id === out.featureId)!
    expect(f).toMatchObject({ kind: 'edgeBreak', form: 'fillet', radius: { source: '1.5' } })
    for (const id of out.operationIds) {
      const op = s.op(id) as unknown as Record<string, { canonical?: number } | string>
      expect(op['kind']).toBe('chamfer')
      expect(op['radius']).toMatchObject({ source: '1.5' })
      expect(op['width']).toMatchObject({ source: '1.5' })
      expect(op['angle']).toMatchObject({ source: '90°' })
    }
    expect(warnings(s).filter((w) => w.code.startsWith('dfm.edgeBreak'))).toEqual([])
  })

  it('the default radius; refuses a drilling’s mouth; back to a chamfer on update', async () => {
    const s = await designSetup()
    await pockets(s)
    await s.run('design.drilling.add', { partId: s.partId, center: ['90', '50'], diameter: '6' })
    const e = await s.fail(
      'design.edgeBreak.add',
      { partId: s.partId, form: 'fillet', targets: [{ edgeOf: 'drill1' }] },
      'model.invariant',
    )
    expect(e.issues.map((i) => i.rule)).toEqual(['filletEdge'])
    await s.run('design.edgeBreak.add', {
      partId: s.partId,
      form: 'fillet',
      targets: [{ edgeOf: 'pocket1' }],
    })
    expect(s.op('edgeBreak1_edge1')).toMatchObject({ radius: { source: '1 mm' } })
    await s.run('design.edgeBreak.update', {
      partId: s.partId,
      featureId: 'edgeBreak1',
      form: 'chamfer',
      width: '0.5',
    })
    const op = s.op('edgeBreak1_edge1') as unknown as Record<string, unknown>
    expect(op['radius']).toBeUndefined()
    expect(op['width']).toMatchObject({ source: '0.5' })
  })

  it('a radius deeper than the pocket is dfm.filletTooDeep', async () => {
    const s = await designSetup()
    await pockets(s)
    await s.run('design.edgeBreak.add', {
      partId: s.partId,
      form: 'fillet',
      radius: '3.5',
      targets: [{ edgeOf: 'pocket2' }],
    })
    const deep = warnings(s).filter((w) => w.code === 'dfm.filletTooDeep')
    expect(deep).toHaveLength(1)
    expect(deep[0]).toMatchObject({ parameter: 'radius', params: { edgeDepth: 3 } })
    expect(warnings(s).filter((w) => w.code === 'dfm.chamferTooDeep')).toEqual([])
  })
})

describe('a fillet’s name (EB7)', () => {
  const name = (s: DesignSetup, id: string) => s.part().features!.find((f) => f.id === id)?.name

  it('"Fillet n" on add; a form switch renames a default name, not a given one', async () => {
    const s = await designSetup()
    await pockets(s)
    await s.run('design.edgeBreak.add', { partId: s.partId, targets: [{ edgeOf: 'pocket1' }] })
    await s.run('design.edgeBreak.add', {
      partId: s.partId,
      form: 'fillet',
      targets: [{ edgeOf: 'pocket2' }],
    })
    expect([name(s, 'edgeBreak1'), name(s, 'edgeBreak2')]).toEqual(['Chamfer 1', 'Fillet 1'])
    await s.run('design.edgeBreak.update', {
      partId: s.partId,
      featureId: 'edgeBreak1',
      form: 'fillet',
    })
    expect(name(s, 'edgeBreak1')).toBe('Fillet 2')
    await s.run('design.edgeBreak.update', {
      partId: s.partId,
      featureId: 'edgeBreak1',
      form: 'chamfer',
    })
    expect(name(s, 'edgeBreak1')).toBe('Chamfer 1')
    await s.run('design.edgeBreak.update', {
      partId: s.partId,
      featureId: 'edgeBreak2',
      name: 'Top rounds',
    })
    await s.run('design.edgeBreak.update', {
      partId: s.partId,
      featureId: 'edgeBreak2',
      form: 'chamfer',
    })
    expect(name(s, 'edgeBreak2')).toBe('Top rounds')
  })
})

describe('a fillet without a rounding tool (DF642)', () => {
  it('is a warning, as Plan cannot cut it without a library tool', async () => {
    const s = await designSetup()
    await s.run('library.tool.add', {
      values: {
        name: 'Flat 6',
        type: 'flatEndMill',
        diameter: '6',
        fluteLength: '25',
        overallLength: '60',
        fluteCount: '2',
      },
    })
    await pockets(s)
    await s.run('design.edgeBreak.add', {
      partId: s.partId,
      form: 'fillet',
      radius: '1',
      targets: [{ edgeOf: 'pocket1' }],
    })
    const w = warnings(s).filter((x) => x.code === 'dfm.filletNoTool')
    expect(w).toHaveLength(1)
    expect(w[0]).toMatchObject({ severity: 'warning', params: { radius: 1 } })
  })
})
