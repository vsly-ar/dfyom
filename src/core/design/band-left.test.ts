// DF814 (FR9) `dfm.profileBandLeft`: a step (a blind outside profile) whose slot leaves stock
// outside it that nothing else removes. The typical-parts lid: a lip made as an outside profile on
// the bottom, R 6.5 corners 3 mm in from the edge, a 1/8" slot, 5 deep: four corner horns of
// 17.2 mm², 5 mm high, stay in the finished part. A wider slot, a pocket over the corners, a
// through outline that cuts them off, or a frame wider than two slots (a moat on purpose) leave
// no finding.
// Spec: docs/plans/proposal-fits-and-repeats.md#6-the-four-bugs,
// docs/modes/design-v0.3.md#steps-blind-side-profiles-df53
import { describe, expect, it } from 'vitest'
import { expectOk } from '../../shared/testing/result'
import { uiSource } from '../commands/testing'
import { nodeRegion2d } from '../geometry/2d/testing/node-wasm'
import type { DfmWarning } from '../geometry/model'
import { designSetup } from './design.fixture'

const ui = uiSource()
const region2d = nodeRegion2d()

const LID = {
  name: 'Lid',
  shape: 'block',
  length: '140',
  width: '100',
  thickness: '15',
  material: { name: 'Oak', class: 'hardwood' },
}

/** A 1/8" lip step round the lid's bottom: the loop `inset` mm in, R `radius` corners. */
async function lid(opts: { inset?: number; radius?: string; slotWidth?: string } = {}) {
  const s = await designSetup({ stock: LID, services: { region2d } })
  const inset = opts.inset ?? 3
  await s.run('design.profile.add', {
    partId: s.partId,
    shape: {
      kind: 'rectangle',
      center: ['70', '50'],
      length: String(140 - 2 * inset),
      width: String(100 - 2 * inset),
      cornerRadius: opts.radius ?? '6.5',
    },
    on: 'stock.bottom',
    side: 'outside',
    slotWidth: opts.slotWidth ?? '3.175',
    depth: '5',
  })
  const warnings = () =>
    (
      expectOk(s.d.query('design.warning.list', { partId: s.partId }, ui)).value as {
        warnings: DfmWarning[]
      }
    ).warnings
  const left = () => warnings().filter((w) => w.code === 'dfm.profileBandLeft')
  return { s, warnings, left }
}

describe('stock left outside a step (DF814)', () => {
  it('the lid lip reports its four corner horns: 17.2 mm² each, 5 mm high', async () => {
    const { left } = await lid()
    expect(left()).toHaveLength(1)
    const w = left()[0]!
    expect(w).toMatchObject({ operation: 'profile1', parameter: 'slotWidth' })
    expect(w.params['pieces']).toBe(4)
    expect(w.params['largest']).toBeCloseTo(17.16, 1)
    expect(w.params['height']).toBeCloseTo(5, 6)
    expect(w.message).toContain('4 places')
    expect(w.message).toContain('17.2 mm²')
    expect(w.message).toContain('5 mm high')
    // the four markers near the corners (face frame of the bottom)
    const points = w.params['points'] as readonly number[]
    expect(points).toHaveLength(8)
    for (let i = 0; i < 8; i += 2) {
      const [u, v] = [points[i]!, points[i + 1]!]
      expect(Math.min(u, 140 - u)).toBeLessThan(5)
      expect(Math.min(v, 100 - v)).toBeLessThan(5)
    }
    // the slot that clears them: from the loop to the stock corner, 9.5 √2 − 6.5
    expect(w.suggestion).toMatchObject({ relation: 'atLeast' })
    expect(w.suggestion!.value).toBeCloseTo(9.5 * Math.SQRT2 - 6.5, 2)
  })

  it('a slot that reaches the corners leaves nothing', async () => {
    const { left } = await lid({ slotWidth: '7' })
    expect(left()).toEqual([])
  })

  it('a pocket over the corners at the step depth clears them', async () => {
    const { s, left } = await lid()
    for (const [x, y] of [
      ['5', '5'],
      ['135', '5'],
      ['135', '95'],
      ['5', '95'],
    ])
      await s.run('design.pocket.add', {
        partId: s.partId,
        on: 'stock.bottom',
        shape: { kind: 'rectangle', center: [x, y], length: '12', width: '12', cornerRadius: '0' },
        depth: '5',
      })
    expect(left()).toEqual([])
  })

  it('a shallower pocket over the corners lowers them: the height left', async () => {
    const { s, left } = await lid()
    await s.run('design.facing.add', { partId: s.partId, on: 'stock.bottom', depth: '1' })
    expect(left()[0]!.params['height']).toBeCloseTo(4, 6)
  })

  it('a thin skin all round is one piece; a frame wider than two slots is a moat: silent', async () => {
    const skin = await lid({ inset: 3.5, radius: '0', slotWidth: '3' })
    const w = skin.left()
    expect(w).toHaveLength(1)
    expect(w[0]!.params['pieces']).toBe(1)
    const moat = await lid({ inset: 10, radius: '0', slotWidth: '3' })
    expect(moat.left()).toEqual([])
  })

  it('stock outside a through outline is waste: no finding', async () => {
    const { s, left } = await lid({ inset: 6 })
    await s.run('design.profile.add', {
      partId: s.partId,
      shape: {
        kind: 'rectangle',
        center: ['70', '50'],
        length: '132',
        width: '92',
        cornerRadius: '8',
      },
      slotWidth: '6',
      tabs: { count: '4', width: '8', thickness: '3' },
    })
    expect(left()).toEqual([])
  })
})
