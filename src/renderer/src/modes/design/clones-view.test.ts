// Clones view helpers (v0.4 task U3): the draft's first row (footprint + the source tool's
// diameter, at least 3 mm / 1/8"), Source options, new rows, the read-out with the 100-instance
// limit (D36), skip toggling and instance ids, on parts built through the real commands.
// Doc: docs/conventions/ui.md#clones
import { describe, expect, it } from 'vitest'
import type { Dispatcher } from '../../../../core/commands/dispatcher'
import { designDispatcher } from '../../test/bridge'
import {
  draftSource,
  draftSourceOptions,
  featurePathData,
  firstRowGap,
  insertIndex,
  instanceOfOperation,
  mirrorAbout,
  mirrorReadout,
  mirrorRefs,
  mirrorRefText,
  mirrorsLast,
  newRow,
  parseInstanceId,
  readoutOf,
  rowArgsOf,
  skippedNumbers,
  toggleSkip,
} from './clones-view'
import { cloneInstances, clonesSource } from './feature-view'
import { designPart } from './model'

const ui = { kind: 'ui', id: 'test' } as const

async function part(build: (d: Dispatcher, partId: string) => Promise<void>) {
  const d = await designDispatcher()
  const stock = await d.dispatch(
    'library.stock.add',
    {
      values: {
        name: 'Block',
        shape: 'block',
        length: '100',
        width: '60',
        thickness: '20',
        material: { name: '6061-T6', class: 'aluminum' },
      },
    },
    ui,
  )
  await d.dispatch(
    'design.part.add',
    { name: 'Bracket', stockLibraryItemId: (stock.unwrap().value as { id: string }).id },
    ui,
  )
  const partId = Object.keys(d.doc.parts)[0]!
  await build(d, partId)
  return designPart(d.doc)!
}

const ok = async (d: Dispatcher, name: string, args: object) => {
  ;(await d.dispatch(name, args, ui)).unwrap()
}

const pocket = (partId: string, center: string[], extra: object = {}) => ({
  partId,
  shape: { kind: 'circle', center, diameter: '10' },
  depth: '5',
  ...extra,
})

const clone = { at: [0, 0] as const, kind: 'clone' as const }

describe('clones view', () => {
  it("the first row's gap is the source tool's diameter, never under 3 mm", async () => {
    const p = await part(async (d, partId) => {
      await ok(d, 'design.pocket.add', pocket(partId, ['20', '30']))
      await ok(
        d,
        'design.pocket.add',
        pocket(partId, ['60', '30'], {
          tool: { kind: 'generalized', type: 'flatEndMill', diameter: '6' },
        }),
      )
      await ok(
        d,
        'design.pocket.add',
        pocket(partId, ['80', '30'], {
          tool: { kind: 'generalized', type: 'flatEndMill', diameter: '2' },
        }),
      )
    })
    expect(firstRowGap(p, { operationIds: ['pocket1'] })).toBe(3)
    expect(firstRowGap(p, { operationIds: ['pocket2'] })).toBe(6)
    expect(firstRowGap(p, { operationIds: ['pocket3'] })).toBe(3)
    expect(firstRowGap({ ...p, units: 'inch' }, { operationIds: ['pocket3'] })).toBe(3.175)
  })

  it('offers what sits on the source, transitively; unchecking a host drops what is on it', async () => {
    const p = await part(async (d, partId) => {
      await ok(d, 'design.pocket.add', pocket(partId, ['20', '30']))
      await ok(d, 'design.pocket.add', {
        partId,
        shape: { kind: 'circle', center: ['20', '30'], diameter: '6' },
        depth: '2',
        on: 'pocket1.floor',
      })
      await ok(d, 'design.drilling.add', {
        partId,
        center: ['20', '30'],
        diameter: '2',
        on: 'pocket2.floor',
      })
      await ok(d, 'design.drilling.add', { partId, center: ['70', '30'], diameter: '2' })
    })
    const choice = clonesSource(p, 'pocket1')
    if (!choice.ok) throw new Error(choice.reason)
    const options = draftSourceOptions(p, choice)
    expect(options.map((o) => [o.id, o.fixed, o.host])).toEqual([
      ['pocket1', true, undefined],
      ['pocket2', false, 'pocket1'],
      ['drill1', false, 'pocket2'],
    ])
    expect(draftSource(options, new Set(), false)).toEqual({
      operationIds: ['pocket1', 'pocket2', 'drill1'],
    })
    expect(draftSource(options, new Set(['pocket2']), false)).toEqual({
      operationIds: ['pocket1'],
    })
  })

  it('new rows start a step from the reference point; along needs a path shape', () => {
    expect(newRow('grid', 10, 'mm', { u: 0, v: 0 }, [])).toEqual({
      kind: 'grid',
      cols: 2,
      rows: 2,
      du: '10 mm',
      dv: '10 mm',
    })
    expect(newRow('point', 10, 'mm', { u: 5, v: 7 }, [])).toEqual({
      kind: 'point',
      u: '15 mm',
      v: '7 mm',
    })
    expect(newRow('along', 10, 'mm', { u: 0, v: 0 }, [])).toBeUndefined()
  })

  it('the read-out, skip toggling, instance ids and the 100-instance limit', async () => {
    const p = await part(async (d, partId) => {
      await ok(d, 'design.pocket.add', pocket(partId, ['10', '10']))
      await ok(d, 'design.clones.add', {
        partId,
        source: { operationIds: ['pocket1'] },
        rows: [{ kind: 'grid', cols: 2, rows: 2, du: '15', dv: '15', skip: [1] }],
      })
    })
    const feature = p.dto.features![0]!
    const data = featurePathData(p, feature.id)!
    expect(readoutOf(data)).toEqual({
      instances: 3,
      clones: 2,
      skipped: 1,
      onLine: 0,
      mirrored: false,
    })
    expect(skippedNumbers(data, 0)).toEqual([3])
    const rows = rowArgsOf(feature)
    expect(toggleSkip(rows, data, 3)[0]).not.toHaveProperty('skip')
    expect(toggleSkip(rows, data, 2)[0]!.skip).toEqual([0, 1])
    expect(parseInstanceId(p, `${feature.id}_3`)).toEqual({ feature, n: 3 })
    expect(parseInstanceId(p, 'pocket1')).toBeUndefined()
    const op = p.dto.operations.find((o) => o.featureId === feature.id)!
    expect(instanceOfOperation(p, op.id)?.n).toBe(2)
    // over the limit: the row that crossed it and how many to remove
    const big = {
      instances: Array.from({ length: 104 }, (_, i) => ({ n: i + 1, at: [i, 0] as const })),
      rows: [
        { path: [], points: Array.from({ length: 50 }, () => clone) },
        { path: [], points: Array.from({ length: 53 }, () => clone) },
      ],
    }
    expect(readoutOf(big).over).toEqual({ actual: 104, excess: 4, row: 1 })
  })

  it('DF126 M2: mirror rows last, references by name, the read-outs count the line', async () => {
    const offset = { kind: 'offset', count: 1, du: '30 mm', dv: '0 mm' } as const
    const mirror = { kind: 'mirror', flip: 'u' } as const
    expect(insertIndex([offset, mirror], 'grid')).toBe(1)
    expect(insertIndex([offset, mirror], 'mirror')).toBe(2)
    expect(insertIndex([offset], 'point')).toBe(1)
    expect(mirrorsLast([offset, mirror, mirror])).toBe(true)
    expect(mirrorsLast([mirror, offset])).toBe(false)
    expect(mirrorAbout(mirror)).toBe('part')
    expect(mirrorAbout({ ...mirror, about: 'pocket2' })).toBe('feature')
    expect(mirrorAbout({ ...mirror, at: '40 mm' })).toBe('at')
    const p = await part(async (d, partId) => {
      await ok(d, 'design.pocket.add', pocket(partId, ['20', '30']))
      await ok(d, 'design.pocket.add', pocket(partId, ['70', '30']))
      await ok(d, 'design.facing.add', { partId, depth: '0.5' })
      await ok(d, 'design.pocket.add', { ...pocket(partId, ['50', '30']), on: 'stock.bottom' })
      await ok(d, 'design.clones.add', {
        partId,
        source: { operationIds: ['pocket1'] },
        rows: [offset, mirror],
      })
    })
    const clones = p.dto.features![0]!
    // not the facing, not the pocket on the bottom; the Clones' own source instead of its unit
    const { refs, owners } = mirrorRefs(p, clones.on!, clones.id)
    expect(refs.map((r) => r.label)).toEqual(['Pocket 1', 'Pocket 2'])
    expect(owners.get('pocket2')).toBe('pocket2')
    expect(mirrorRefs(p, 'stock.top', undefined).refs.map((r) => r.value)).toContain(clones.id)
    const text = { part: 'part centre', at: (l: string) => `at ${l}`, unknown: '?' }
    expect(mirrorRefText(mirror, refs, text)).toBe('part centre')
    expect(mirrorRefText({ ...mirror, about: 'pocket2' }, refs, text)).toBe('Pocket 2')
    expect(mirrorRefText({ ...mirror, at: '40 mm' }, refs, text)).toBe('at 40 mm')
    // the source at u 20 and its clone at u 50 mirrored about the part's centre (u 50): the clone's
    // mirror is on its own original (a circle, on the line), the source's lands at u 80
    const data = featurePathData(p, clones.id)!
    expect(data.rows[1]!.mirror).toEqual({ flip: 'u', c: 50 })
    expect(data.rows[1]!.points.map((x) => [x.at[0], x.kind, x.mirrored])).toEqual([
      [80, 'clone', { u: true }],
      [50, 'onLine', { u: true }],
    ])
    expect(readoutOf(data)).toMatchObject({ instances: 3, onLine: 1, mirrored: true })
    expect(mirrorReadout(data, 1)).toEqual({ mirrors: 1, onLine: 1 })
  })

  it('DF1206: the stored path of a part off-centre in its stock mirrors about the part’s centre', async () => {
    const p = await part(async (d, partId) => {
      await ok(d, 'design.part.update', { partId, frame: { size: ['60', '40'], at: ['10', '5'] } })
      await ok(d, 'design.pocket.add', pocket(partId, ['12', '10']))
      await ok(d, 'design.clones.add', {
        partId,
        source: { operationIds: ['pocket1'] },
        rows: [
          { kind: 'mirror', flip: 'u' },
          { kind: 'mirror', flip: 'v' },
        ],
      })
    })
    const data = featurePathData(p, 'clones1')!
    expect(data.rows.map((r) => r.mirror)).toEqual([
      { flip: 'u', c: 30 },
      { flip: 'v', c: 20 },
    ])
    expect(cloneInstances(p, 'clones1').map((i) => [i.at.u, i.at.v])).toEqual([
      [48, 10],
      [12, 30],
      [48, 30],
    ])
  })

  it('DF686 Clones in Clones: no Make Clones two levels down, no outer Clones as a mirror reference', async () => {
    const p = await part(async (d, partId) => {
      await ok(d, 'design.pocket.add', pocket(partId, ['20', '20']))
      await ok(d, 'design.pocket.add', pocket(partId, ['80', '45']))
      await ok(d, 'design.clones.add', {
        partId,
        source: { operationIds: ['pocket1'] },
        rows: [{ kind: 'offset', count: 1, du: '20', dv: '0' }],
      })
      await ok(d, 'design.clones.add', {
        partId,
        source: { featureIds: ['clones1'] },
        rows: [{ kind: 'offset', count: 1, du: '0', dv: '20' }],
      })
    })
    // the inner source's pocket is held by the inner Clones; the inner one by the outer
    expect(clonesSource(p, 'pocket1')).toEqual({
      ok: false,
      reason: 'Pocket 1 is already cloned by Pocket 1 clones.',
    })
    expect(clonesSource(p, 'clones1')).toEqual({
      ok: false,
      reason: 'Pocket 1 clones is already cloned by Pocket 1 clones 2.',
    })
    expect(clonesSource(p, 'clones2')).toMatchObject({ ok: true })
    // the inner Clones' mirror: its own source and the other items, never the outer Clones
    expect(mirrorRefs(p, 'stock.top', 'clones1').refs.map((r) => r.value)).toEqual([
      'pocket1',
      'pocket2',
    ])
    expect(mirrorRefs(p, 'stock.top', 'clones2').refs.map((r) => r.value)).toEqual([
      'clones1',
      'pocket2',
    ])
  })
})
