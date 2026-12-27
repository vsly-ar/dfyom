// Ids are never used twice (alpha C1, DIR2): after a delete, an undo, a redo, a reopened file and
// for copies; what a plan still names; the record itself. Doc: docs/modes/design.md#ids-are-never-used-twice
import { describe, expect, it } from 'vitest'
import { applyDocPatches } from '../commands/history'
import { uiSource } from '../commands/testing'
import { parseProjectDoc } from '../project/document'
import { expectOk } from '../../shared/testing/result'
import { designSetup, type DesignSetup } from './design.fixture'
import { keptLastIds, nextIdNumber } from './last-ids'

const ui = uiSource()
const pocket = (s: DesignSetup, x = '20') =>
  s.run('design.pocket.add', {
    partId: s.partId,
    shape: { kind: 'circle', center: [x, '30'], diameter: '10' },
    depth: '3',
  }) as Promise<{ operationId: string }>
const remove = (s: DesignSetup, operationId: string) =>
  s.run('design.operation.remove', { partId: s.partId, operationId })
const opIds = (s: DesignSetup) => s.part().operations.map((o) => o.id)
const last = (s: DesignSetup) => s.d.doc.lastIds?.[s.partId]

describe('ids are never used twice', () => {
  it('a new operation after a delete gets a new id; the record is written only then', async () => {
    const s = await designSetup()
    await pocket(s)
    await pocket(s, '50')
    expect(s.d.doc).not.toHaveProperty('lastIds')
    // not the highest: nothing to remember
    await remove(s, 'pocket1')
    expect(s.d.doc).not.toHaveProperty('lastIds')
    await remove(s, 'pocket2')
    expect(last(s)).toEqual({ pocket: 2 })
    expect(await pocket(s)).toMatchObject({ operationId: 'pocket3' })
    expect(s.op('pocket3').name).toBe('Pocket 3')
  })

  it('an undone add keeps its id for the redo, and a new add after the undo takes another', async () => {
    const s = await designSetup()
    await pocket(s)
    await pocket(s, '50')
    await s.undo()
    expect(opIds(s)).toEqual(['pocket1'])
    await s.redo()
    expect(opIds(s)).toEqual(['pocket1', 'pocket2'])
    await s.undo()
    expect(await pocket(s, '70')).toMatchObject({ operationId: 'pocket3' })
    await s.undo()
    await s.undo()
    expect(opIds(s)).toEqual([])
    expect(await pocket(s)).toMatchObject({ operationId: 'pocket4' })
  })

  it('an undone delete brings the item back under its id, and its number stays used', async () => {
    const s = await designSetup()
    await pocket(s)
    await remove(s, 'pocket1')
    await s.undo()
    expect(opIds(s)).toEqual(['pocket1'])
    await s.redo()
    expect(opIds(s)).toEqual([])
    expect(await pocket(s)).toMatchObject({ operationId: 'pocket2' })
  })

  it('holds in a reopened file', async () => {
    const s = await designSetup()
    await pocket(s)
    await remove(s, 'pocket1')
    const read = expectOk(parseProjectDoc(JSON.parse(JSON.stringify(s.d.doc)), 'file'))
    expect(nextIdNumber(read, s.partId, 'pocket')).toBe(2)
  })

  it('features, named shapes, planes and copies count the same way', async () => {
    const s = await designSetup()
    const { partId } = s
    const hole = { partId, center: ['20', '30'], diameter: '5' }
    await s.run('design.hole.add', hole)
    await s.run('design.feature.remove', { partId, featureId: 'hole1' })
    expect(await s.run('design.hole.add', hole)).toMatchObject({ featureId: 'hole2' })

    await s.run('design.plane.set', { partId })
    await s.run('design.plane.set', { partId, planeId: 'plane1', remove: true })
    expect(await s.run('design.plane.set', { partId })).toMatchObject({ planeId: 'plane2' })

    await pocket(s)
    await s.run('design.duplicate', { partId, id: 'pocket1' })
    await remove(s, 'pocket2')
    expect(await s.run('design.duplicate', { partId, id: 'pocket1' })).toMatchObject({
      id: 'pocket3',
    })
    expect(last(s)).toEqual({ hole: 1, plane: 1, pocket: 2 })
  })

  it('a cancelled preview gives its numbers back: nothing can have named them', async () => {
    const s = await designSetup()
    const shape = { kind: 'circle', center: ['20', '30'], diameter: '10' }
    const add = () =>
      s.d.dispatch('design.pocket.add', { partId: s.partId, shape, depth: '3' }, ui, {
        gesture: 'preview',
      })
    expectOk(await add())
    expectOk(await s.d.dispatch('history.undo', { gesture: 'preview' }, ui))
    expect(s.d.doc).not.toHaveProperty('lastIds')
    expect(await pocket(s)).toMatchObject({ operationId: 'pocket1' })
  })

  it('the patches of the log carry the record, so a replica counts the same', async () => {
    const s = await designSetup()
    let replica = s.d.doc
    s.d.log.subscribe({ withPatches: true }, (e) => {
      if ('patches' in e && e.patches !== undefined)
        replica = expectOk(applyDocPatches(replica, e.patches))
    })
    await pocket(s)
    await s.undo()
    expect(last(s)).toEqual({ pocket: 1 })
    expect(replica).toEqual(s.d.doc)
    await s.redo()
    await remove(s, 'pocket1')
    await s.undo()
    expect(replica).toEqual(s.d.doc)
  })

  it('any order of adds, deletes, undos, redos and parts: no id twice, the patches apply', async () => {
    // a small fixed generator: the runs repeat
    let seed = 7
    const pick = (n: number) => (seed = (seed * 48271) % 2147483647) % n
    for (let run = 0; run < 6; run++) {
      const s = await designSetup()
      const stockId = Object.values(s.d.doc.snapshots)[0]!.libraryItemId
      let replica = s.d.doc
      s.d.log.subscribe({ withPatches: true }, (e) => {
        if ('patches' in e && e.patches !== undefined)
          replica = expectOk(applyDocPatches(replica, e.patches))
      })
      const given = new Set<string>()
      const ok = async (name: string, args: object) =>
        expectOk(await s.d.dispatch(name, args, ui)).value as Record<string, string>
      for (let step = 0; step < 60; step++) {
        const parts = Object.keys(s.d.doc.parts)
        const partId = parts[pick(parts.length)]
        const ops = partId === undefined ? [] : s.d.doc.parts[partId]!.operations
        const what = pick(12)
        if (partId === undefined || what === 0) {
          await ok('design.part.add', { name: 'P', stockLibraryItemId: stockId })
        } else if (what === 1) await ok('design.part.remove', { partId })
        else if (what < 6) {
          const kind = pick(2) === 0 ? 'design.pocket.add' : 'design.drilling.add'
          const at = ['20', '30']
          const { operationId } = await ok(
            kind,
            kind === 'design.pocket.add'
              ? { partId, shape: { kind: 'circle', center: at, diameter: '9' }, depth: '3' }
              : { partId, center: at, diameter: '3' },
          )
          const id = `${partId}/${operationId}`
          expect(given.has(id), id).toBe(false)
          given.add(id)
        } else if (what < 8 && ops.length > 0)
          await ok('design.operation.remove', { partId, operationId: ops[pick(ops.length)]!.id })
        else await ok(what < 11 ? 'history.undo' : 'history.redo', {})
        expect(replica).toEqual(s.d.doc)
      }
    }
  })

  it('a removed part takes its record along; the undo of the removal brings both back', async () => {
    const s = await designSetup()
    await pocket(s)
    await remove(s, 'pocket1')
    await s.run('design.part.remove', { partId: s.partId })
    expect(s.d.doc).not.toHaveProperty('lastIds')
    await s.undo()
    expect(last(s)).toEqual({ pocket: 1 })
  })

  it('what an undo takes away is remembered, also of a part that goes with it', async () => {
    const s = await designSetup()
    await pocket(s)
    const before = s.d.doc
    const { [s.partId]: _, ...parts } = before.parts
    expect(keptLastIds(before, { ...before, parts })).toEqual({ [s.partId]: { pocket: 1 } })
    expect(keptLastIds(before, before)).toBeUndefined()
  })
})
