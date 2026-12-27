// What cannot be split yet: refused with its reason, at the split and at an edit of a split part.
// Spec: docs/modes/split-parts.md#what-cannot-be-split-yet
import { describe, expect, it } from 'vitest'
import { nodeRegion2d } from '../../geometry/2d/testing/node-wasm'
import type { ProjectDoc } from '../../project/document'
import { designSetup, type DesignSetup } from '../design.fixture'
import type { PartDTO } from '../part.dto'
import { PANEL_LINE, PANEL_STOCK, panelCommands } from './split.fixture'

const region2d = nodeRegion2d()
const split = { lines: [PANEL_LINE] }

async function panel(): Promise<DesignSetup> {
  const s = await designSetup({ stock: PANEL_STOCK, services: { region2d } })
  for (const [name, args] of panelCommands(s.partId)) await s.run(name, args)
  return s
}

const pieces = (doc: ProjectDoc): PartDTO[] =>
  Object.values(doc.parts).filter((p) => p.derivedFrom !== undefined)

describe('a part with cuts on a slope (SL4, SP13)', () => {
  const plane = { hinge: 'uMin', angle: '1°' }
  const pocket = {
    shape: {
      kind: 'rectangle',
      center: ['450', '205'],
      length: '60',
      width: '40',
      cornerRadius: '5',
    },
    depth: '4',
  }

  async function sloped(cut: object): Promise<DesignSetup> {
    const s = await panel()
    await s.run('design.plane.set', { partId: s.partId, ...plane })
    // the plane alone is no cut
    await s.run('design.split.set', { partId: s.partId, split })
    await s.run('design.split.set', { partId: s.partId, split: null })
    await s.run('design.pocket.add', { partId: s.partId, ...pocket, ...cut })
    return s
  }

  it.each([
    ['a sloped floor', { slope: 'plane1' }],
    ['a pocket on the plane', { on: 'plane1' }],
  ])('%s is not split; disabled it is', async (_name, cut) => {
    const s = await sloped(cut)
    const e = await s.fail('design.split.set', { partId: s.partId, split }, 'model.invariant')
    expect(e.issues).toMatchObject([
      { path: ['split'], rule: 'splitSlope', params: { operationIds: ['pocket2'] } },
    ])
    await s.run('design.part.update', { partId: s.partId, disabled: ['pocket2'] })
    await s.run('design.split.set', { partId: s.partId, split })
    expect(pieces(s.d.doc)).toHaveLength(2)
    // switching it on again would leave it out of the pieces: refused too
    const on = await s.fail(
      'design.part.update',
      { partId: s.partId, disabled: [] },
      'model.invariant',
    )
    expect(on.issues).toMatchObject([{ rule: 'splitSlope', params: { split: true } }])
  })

  it('a split part takes no slope', async () => {
    const s = await panel()
    await s.run('design.plane.set', { partId: s.partId, ...plane })
    await s.run('design.split.set', { partId: s.partId, split })
    const before = s.d.doc
    const e = await s.fail(
      'design.pocket.add',
      { partId: s.partId, ...pocket, slope: 'plane1' },
      'model.invariant',
    )
    expect(e.issues).toMatchObject([{ rule: 'splitSlope', params: { split: true } }])
    expect(s.d.doc).toBe(before)
  })
})
