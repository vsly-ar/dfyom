// @module-tag heavy
// Tiling T3's exit (DF184, docs/modes/tiling.md#slices): the simulated cut of every tile's
// toolpaths, each put back from its WCS into the setup frame by its work zero, equals the untiled
// setup's cut (heightmap within tolerance): the clips leave no ridge at a boundary and cut nothing
// the untiled setup does not. The tile marks (aids) are left out: they are the tiles' own.
// Doc: docs/modes/tiling.md#testing
import { describe, expect, it } from 'vitest'
import { planSetup } from './plan.fixture'
import {
  addMachine,
  addVBit,
  compare,
  region2d,
  setCutting,
  sweepSetups,
} from './tiling-oracle.testing'

describe('tiling: the tiles cut what the untiled setup cuts', () => {
  // heavy: plans, generates and exports every tile (≈ 4–5 s alone, past 15 s under load)
  it('the test part on 70 mm of X travel, 2 tiles: heightmaps within 0.05 mm', async () => {
    const s = await planSetup({ services: { region2d } })
    await addVBit(s)
    const reference = await s.create({
      machineLibraryItemId: await addMachine(s, { x: '800', y: '800' }),
    })
    const tiled = await s.create({
      machineLibraryItemId: await addMachine(s, { x: '70', y: '800' }),
    })
    const setupId = s.plan(tiled).setups[0]!.id
    await s.run('plan.setup.update', { planId: tiled, setupId, tiling: { overlap: '20' } })
    await setCutting(s, [reference, tiled])
    const setups = s.plan(tiled).setups
    expect(setups.map((x) => x.tile?.index)).toEqual([0, 1])

    const cell = 0.2
    const size: [number, number] = [100, 60]
    const whole = (await sweepSetups(s, reference, s.plan(reference).setups, size, cell)).hm
    const tiles = (await sweepSetups(s, tiled, setups, size, cell)).hm
    const slim = (await sweepSetups(s, tiled, setups, size, cell, 0.02)).hm
    // the untiled setup faces the whole top; the tiles leave no ridge and gouge nothing
    expect(compare(tiles, whole, 0.05)).toMatchObject({ higher: 0 })
    expect(compare(slim, whole, 0.05)).toMatchObject({ deeper: 0 })
    expect(compare(tiles, whole, 0.05).cut).toBeGreaterThan(whole.z.length / 2)
  })
})
