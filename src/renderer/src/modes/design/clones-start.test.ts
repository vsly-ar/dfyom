// Make Clones ▸ (QoL 2026-12-12 Q4, hardening DF661): the draft opens with the chosen start's rows;
// Corners puts the source in the stock face's four corners with two mirror rows about the stock
// centre, which follow a stock change; a grid's first steps mirror the source's inset.
// Doc: docs/modes/features.md#clones-ux-hardening-df240, docs/conventions/ui.md#clones
import { describe, expect, it } from 'vitest'
import { designSetup, testStock } from '../../../../core/design/design.fixture'
import { draftState, startRows } from './clones-view'
import { clonesSource } from './feature-view'
import { designPart } from './model'

/** A 100 × 60 stock with an M4 counterbored hole at (15, 12). */
async function lid() {
  const s = await designSetup()
  await s.run('design.hole.add', {
    partId: s.partId,
    center: ['15', '12'],
    type: 'counterbore',
    fastener: 'M4',
  })
  const part = () => designPart(s.d.doc, s.partId)!
  const choice = clonesSource(part(), 'hole1')
  if (!choice.ok) throw new Error(choice.reason)
  return { s, part, choice }
}

const centres = (s: Awaited<ReturnType<typeof lid>>['s']) =>
  s
    .part()
    .operations.filter((o) => o.kind === 'drilling')
    .map((o) => {
      const c = (o as { center: { exact: { num: string; den: string } }[] }).center
      return c.map((q) => Number(q.exact.num) / Number(q.exact.den))
    })
    .sort((a, b) => a[0]! - b[0]! || a[1]! - b[1]!)

describe('Make Clones ▸ (Q4)', () => {
  it('Corners: two mirror rows about the part’s centre; the four corners follow the stock size', async () => {
    const { s, part, choice } = await lid()
    const draft = draftState(part(), choice, 'hole1', 'corners')
    expect(draft.rows).toEqual([
      { kind: 'mirror', flip: 'u' },
      { kind: 'mirror', flip: 'v' },
    ])
    await s.run('design.clones.add', {
      partId: s.partId,
      source: { featureId: 'hole1' },
      rows: draft.rows,
    })
    expect(centres(s)).toEqual([
      [15, 12],
      [15, 48],
      [85, 12],
      [85, 48],
    ])
    // a bigger stock: the clones stay in its corners
    await s.run('design.part.update', {
      partId: s.partId,
      stock: { ...testStock(), length: '200', width: '150' },
    })
    expect(centres(s)).toEqual([
      [15, 12],
      [15, 138],
      [185, 12],
      [185, 138],
    ])
  })

  it('Grid: 2 × 2 steps mirror the source’s inset, not the footprint width', async () => {
    const { part, choice } = await lid()
    const draft = draftState(part(), choice, 'hole1', 'grid')
    expect(draft.rows).toEqual([{ kind: 'grid', cols: 2, rows: 2, du: '70 mm', dv: '36 mm' }])
    // the empty draft keeps them for Add row › Grid
    expect(draftState(part(), choice, 'hole1').firstGrid).toEqual([70, 36])
    expect(draftState(part(), choice, 'hole1').rows).toEqual([])
  })

  it('a source near the middle steps its footprint plus a gap instead', () => {
    expect(startRows('grid', 14, [14, -20], 'mm', [])).toEqual([
      { kind: 'grid', cols: 2, rows: 2, du: '14 mm', dv: '-20 mm' },
    ])
    expect(startRows('offset', 14, undefined, 'mm', [])).toEqual([
      { kind: 'offset', count: 1, du: '14 mm', dv: '0 mm' },
    ])
  })
})
