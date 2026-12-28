// DF1594: a text without `on` lies on what is seen at its centre.
// Doc: docs/modes/design.md#where-a-new-item-goes-df1191
import { describe, expect, it } from 'vitest'
import { nodeRegion2d } from '../../geometry/2d/testing/node-wasm'
import { designSetup, type DesignSetup } from '../design.fixture'

const setup = () => designSetup({ services: { region2d: nodeRegion2d() } })
const pocket = (s: DesignSetup, extra: object = {}) =>
  s.run('design.pocket.add', {
    partId: s.partId,
    shape: { kind: 'rectangle', center: ['50', '30'], length: '70', width: '40' },
    depth: '4',
    ...extra,
  })
const text = async (s: DesignSetup, extra: object = {}) => {
  const { featureId } = (await s.run('design.text.set', {
    partId: s.partId,
    text: 'Text',
    ...extra,
  })) as { featureId: string }
  return s.part().features!.find((f) => f.id === featureId)!.on
}

describe('the default face of a new text (DF1594)', () => {
  it('a pocket in the middle: its floor', async () => {
    const s = await setup()
    await pocket(s)
    expect(await text(s)).toBe('pocket1.floor')
  })

  it('a centre beside the pocket: the top; a given face stays', async () => {
    const s = await setup()
    await pocket(s)
    expect(await text(s, { center: ['50', '5'], height: '4' })).toBe('stock.top')
    expect(await text(s, { on: 'stock.top' })).toBe('stock.top')
  })

  it('the deepest of two pockets, and not one that is switched off', async () => {
    const s = await setup()
    await pocket(s)
    await pocket(s, {
      on: 'pocket1.floor',
      shape: { kind: 'rectangle', center: ['50', '30'], length: '50', width: '25' },
    })
    expect(await text(s)).toBe('pocket2.floor')
    await s.run('design.part.update', { partId: s.partId, disabled: ['pocket2'] })
    expect(await text(s)).toBe('pocket1.floor')
  })

  it('a facing deeper than the pocket: the facing', async () => {
    const s = await setup()
    await pocket(s, { on: 'stock.top', depth: '1' })
    await s.run('design.facing.add', { partId: s.partId, depth: '2' })
    expect(await text(s)).toBe('facing1.floor')
  })

  it('the cells of a pattern are no floor', async () => {
    const s = await setup()
    // one cell in the middle of the face
    await s.run('design.pattern.add', {
      partId: s.partId,
      cell: { kind: 'circle', diameter: '40' },
      depth: '2',
    })
    const cells = s.part().operations.find((o) => o.kind === 'pocket')!
    expect(cells).toBeDefined()
    expect(await text(s)).toBe('stock.top')
  })

  it('in a framed part the centre is read in the part', async () => {
    const s = await setup()
    await s.run('design.part.update', {
      partId: s.partId,
      frame: { size: ['50', '40'], at: ['40', '10'] },
    })
    await pocket(s, {
      shape: { kind: 'rectangle', center: ['25', '20'], length: '34', width: '16' },
    })
    expect(await text(s)).toBe('pocket1.floor')
  })
})
