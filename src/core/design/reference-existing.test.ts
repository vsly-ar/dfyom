// @module-tag heavy
// Recreating on a part that has operations already (hardening DF1612): the tester's plate, made
// from version 1 and recreated from version 2 (the slot 3 mm on, the holes 6 instead of 5 mm).
// Doc: docs/modes/import.md#operations-the-part-has-already-df1612
import { describe, expect, it } from 'vitest'
import { expectOk } from '../../shared/testing/result'
import type { DesignSetup } from './design.fixture'
import type { RecognisedOperation } from './reference-operations'
import { board, plate, plateModel } from './model-match.testing'
import { compareSetup, importAt } from './reference-compare.testing'
import { importStep, stepSetup } from './reference-step.testing'
import { recreateOperations } from './reference-suggest'

const src = { kind: 'ui', id: 'w' } as const

async function rowsOf(s: DesignSetup, referenceId: string) {
  const r = await s.d.queryAsync(
    'design.reference.find',
    { partId: s.partId, referenceId, kind: 'operations' },
    src,
  )
  return (expectOk(r).value as { operations: RecognisedOperation[] }).operations
}

const recreate = async (s: DesignSetup, rows: RecognisedOperation[], chosen: Iterable<number>) =>
  expectOk(
    await recreateOperations(rows, new Set(chosen), s.partId, async (c, a) =>
      (await s.d.dispatch(c, a, src)).map((o) => o.value),
    ),
  )

const said = (rows: RecognisedOperation[]) =>
  rows.map((r) => `${r.role} ${r.existing?.status ?? 'new'} ${r.existing?.replace ?? ''}`.trim())

describe('recreating on a part that has operations (DF1612)', () => {
  it('the tray: every row is there already after recreating', async () => {
    const s = await stepSetup()
    const { referenceId } = await importStep(s, 'tray')
    const first = await rowsOf(s, referenceId)
    expect(said(first)).toEqual(['outline new', 'holes new', 'pocket new', 'pocket new'])
    await recreate(s, first, first.keys())
    const again = await rowsOf(s, referenceId)
    expect(said(again)).toEqual(['outline same', 'holes same', 'pocket same', 'pocket same'])
    const doc = JSON.stringify(s.d.doc.parts[s.partId])
    await recreate(s, again, [])
    expect(JSON.stringify(s.d.doc.parts[s.partId])).toBe(doc)
  })

  it('the changed plate: the slot and the holes replace theirs, ids and names stay', async () => {
    const before = await plateModel('before')
    const after = await plateModel('after', { slot: '43', hole: '6' })
    const s = await compareSetup(board('12'))
    const one = await importAt(s, before.path, before.min)
    const first = await rowsOf(s, one)
    await recreate(s, first, first.keys())
    const part = () => s.d.doc.parts[s.partId]!
    const slot = part().operations.find((o) => o.kind === 'pocket')!
    await s.run('design.pocket.update', {
      partId: s.partId,
      operationId: slot.id,
      name: 'Cable slot',
    })
    const had = part().operations.map((o) => [o.id, o.name])
    await s.run('design.reference.remove', { partId: s.partId, referenceId: one })
    const two = await importAt(s, after.path, after.min)
    const rows = await rowsOf(s, two)
    expect(said(rows).sort()).toEqual([
      'holes changed update',
      'outline same',
      'pocket changed update',
    ])
    await recreate(
      s,
      rows,
      [...rows.keys()].filter((i) => rows[i]!.existing?.status !== 'same'),
    )
    expect(part().operations.map((o) => [o.id, o.name])).toEqual(had)
    // no second shape is left behind
    expect(part().shapes).toHaveLength(2)
    expect(said(await rowsOf(s, two))).toEqual(rows.map((r) => `${r.role} same`))
  }, 60_000)

  it('operations drawn by hand are recognised as well; another kind is made anew', async () => {
    const model = await plateModel('hand', { hole: '6' })
    const s = await compareSetup(board('12'))
    await plate(s)
    const ref = await importAt(s, model.path, model.min)
    const rows = await rowsOf(s, ref)
    // the model file is the whole stock, so its outline is another one
    expect(said(rows).sort()).toEqual([
      'holes changed remake',
      'outline changed update',
      'pocket same',
    ])
    await recreate(s, rows, [rows.findIndex((r) => r.role === 'holes')])
    expect(said(await rowsOf(s, ref)).sort()).toEqual([
      'holes same',
      'outline changed update',
      'pocket same',
    ])
    expect(s.d.doc.parts[s.partId]!.operations.filter((o) => o.kind === 'drilling')).toHaveLength(2)
  }, 60_000)
})
