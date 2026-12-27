// @module-tag heavy
// SL11: a sloped floor across a tile boundary. The slope finish of a tile ends there with the round
// of its tool, which the next tile runs over: nothing to report.
// Doc: docs/modes/safe-links.md#standing-material-df1115
import { describe, expect, it } from 'vitest'
import { rect, skinSheet } from './skin.fixture'
import { addMachine, addVBit } from './tiling-oracle.testing'

describe('a slope across a tile boundary (SL11)', () => {
  it('no material is reported that the next tile cuts', async () => {
    const s = await skinSheet()
    await addVBit(s)
    await s.run('library.tool.add', {
      values: {
        name: 'Ball 6',
        type: 'ballEndMill',
        diameter: '6 mm',
        fluteLength: '20 mm',
        overallLength: '50 mm',
        fluteCount: '2',
      },
    })
    await s.run('design.plane.set', { partId: s.partId, hinge: 'vMin', angle: '2°' })
    await s.run('design.pocket.add', {
      partId: s.partId,
      shape: { ...rect([100, 60], 180, 80), cornerRadius: '4 mm' },
      // walls lower than the ball's radius: it leaves its round at their foot
      depth: '0.5 mm',
      slope: 'plane1',
    })
    await s.planIt({ machineLibraryItemId: await addMachine(s, { x: '120', y: '300' }) })
    const feeds = { overrides: { spindleSpeed: '18000', feedRate: '1200', plungeRate: '300' } }
    for (const o of s.plan(s.planId).setups.flatMap((x) => x.operations))
      await s.run('plan.operation.update', {
        planId: s.planId,
        planOperationId: o.id,
        passes: [{ feeds }, { type: 'slope', feeds }],
      })
    await s.run('plan.setup.update', {
      planId: s.planId,
      setupId: s.plan(s.planId).setups[0]!.id,
      tiling: { overlap: '50 mm' },
    })
    const setups = s.plan(s.planId).setups
    expect(setups.length).toBeGreaterThan(1)
    for (const { id } of setups) {
      const { warnings, lines } = (await s.program({ setupId: id })) as unknown as {
        warnings: { rule?: string; message: string }[]
        lines: string[]
      }
      // the pass is named in every tile, which store no passes of their own
      expect(lines.filter((l) => l === '(Pocket 1 - Slope finish)')).toHaveLength(1)
      expect(warnings.filter((w) => w.rule === 'floorStanding').map((w) => w.message)).toEqual([])
    }
  })
})
