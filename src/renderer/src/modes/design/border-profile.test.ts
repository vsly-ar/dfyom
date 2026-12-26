// PFQ5 (stock and part PF5): a new Profile on a framed part is an outside profile on the part's
// border, which clears `notCutFree`; new operations take their room from the part, not the stock;
// the New part on this stock… dialog's start frame sits beside the parts on the stock.
// Doc: docs/plans/proposal-stock-and-part.md#implementation-pf5, docs/conventions/ui.md#part-frame-pf2
import { describe, expect, it } from 'vitest'
import { designSetup } from '../../../../core/design/design.fixture'
import type { DfmWarning } from '../../../../core/geometry/model'
import { nodeRegion2d } from '../../../../core/geometry/2d/testing/node-wasm'
import { designPart } from './model'
import { newFrameOnStock } from './SharedStockDialog'
import { borderProfileArgs, matchedOutline, stockDims } from './useAddOperation'

const warnings = (s: Awaited<ReturnType<typeof designSetup>>) =>
  (
    s.d.query('design.warning.list', { partId: s.partId }, { kind: 'ui' } as never).unwrap()
      .value as { warnings: DfmWarning[] }
  ).warnings.map((w) => w.code)

describe('the default Profile on the part border (PFQ5)', () => {
  it('none without a frame; the frame rectangle, outside, with one; it cuts the part free', async () => {
    const s = await designSetup({ services: { region2d: nodeRegion2d() } })
    expect(borderProfileArgs(designPart(s.d.doc, s.partId)!)).toBeUndefined()
    expect(stockDims(designPart(s.d.doc, s.partId)!)).toEqual({
      length: 100,
      width: 60,
      thickness: 20,
    })
    await s.run('design.part.update', {
      partId: s.partId,
      frame: { size: ['80', '40'], at: ['10', '10'] },
    })
    const part = designPart(s.d.doc, s.partId)!
    expect(stockDims(part)).toEqual({ length: 80, width: 40, thickness: 20 })
    const args = borderProfileArgs(part)
    expect(args).toEqual({
      shape: {
        kind: 'rectangle',
        center: ['40 mm', '20 mm'],
        length: '80 mm',
        width: '40 mm',
        cornerRadius: '0',
      },
      side: 'outside',
    })
    expect(warnings(s)).toContain('dfm.notCutFree')
    await s.run('design.profile.add', { partId: s.partId, ...args })
    expect(warnings(s)).not.toContain('dfm.notCutFree')
    expect(warnings(s)).not.toContain('dfm.outsidePart')
  })
})

describe('an outline that does not match the part (UXD-05)', () => {
  it('Match the part puts it on the border, keeps its corners, and clears the finding', async () => {
    const s = await designSetup({ services: { region2d: nodeRegion2d() } })
    await s.run('design.part.update', {
      partId: s.partId,
      frame: { size: ['80', '40'], at: ['10', '10'] },
    })
    await s.run('design.profile.add', {
      partId: s.partId,
      shape: {
        kind: 'rectangle',
        center: ['2', '3'],
        length: '70',
        width: '30',
        cornerRadius: '4',
      },
      anchor: { u: 'min', v: 'max' },
      side: 'outside',
    })
    expect(warnings(s)).toContain('dfm.outlineMismatch')
    const shape = matchedOutline(designPart(s.d.doc, s.partId)!, 'profile1')
    await s.run('design.profile.update', { partId: s.partId, operationId: 'profile1', shape })
    expect(warnings(s)).not.toContain('dfm.outlineMismatch')
    expect(s.op('profile1')).toMatchObject({ shape: { cornerRadius: { source: '4' } } })
    expect(matchedOutline(designPart(s.d.doc, s.partId)!, 'nothing')).toBeUndefined()
  })
})

describe('New part on this stock: the start frame (PF5)', () => {
  it('beside the shown part, its size; the margin corner when nothing fits', async () => {
    const s = await designSetup()
    await s.run('design.part.update', {
      partId: s.partId,
      frame: { size: ['35', '40'], at: ['5', '10'] },
    })
    expect(newFrameOnStock(designPart(s.d.doc, s.partId)!)).toEqual({
      size: [35, 40],
      at: [49, 10],
    })
    // a part with the whole stock: the stock less the margin at the margin corner (it overlaps)
    const t = await designSetup()
    expect(newFrameOnStock(designPart(t.d.doc, t.partId)!)).toEqual({
      size: [82, 42],
      at: [9, 9],
    })
  })
})
