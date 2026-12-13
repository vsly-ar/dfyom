// @module-tag heavy
// Feed by engagement in tiles (hardening DF692, docs/modes/tiling.md#re-entry-ramp-and-retrace):
// on the simulated stock no raised move of a tile passes its rated chip. Rows beyond the tile's
// range are not cut by it, and a re-entry cuts a slot: both were fed up to 1.5 times the rated chip.
import { afterEach, expect, it } from 'vitest'
import { block, built, overfed, ratios, rectangle, unrated } from './feed-oracle.testing'
import { airTrimFlag } from './flags'
import { addVBit } from './tiling-oracle.testing'

afterEach(() => {
  airTrimFlag.on = true
})

/** Two pockets on a board longer than the machine's travel, turned 90° and cut in tiles. */
const tiles = (rotation: number) =>
  built(
    block('300', '80', '18'),
    async (run, partId) => {
      await run('design.pocket.add', {
        partId,
        shape: rectangle('150', '40', '200', '30'),
        depth: '8',
      })
      await run('design.pocket.add', {
        partId,
        shape: rectangle('150', '40', '220', '50'),
        depth: '4',
      })
    },
    async (s, planId) => {
      await addVBit(s)
      const setupId = s.plan(planId).setups[0]!.id
      await s.run('plan.setup.update', { planId, setupId, rotation })
      await s.run('plan.setup.update', { planId, setupId, tiling: {} })
    },
    { travel: { x: '300', y: '200', z: '80' } },
  )

it.each([0, 90])(
  'turned %i°: no raised move of a tile passes its rated chip',
  async (rotation) => {
    // the trim splits moves by air, which the check cannot match to the unrated toolpath
    airTrimFlag.on = false
    const b = await tiles(rotation)
    await b.generate()
    const inputs = b.inputs()
    const before: {
      input: (typeof inputs)[number]
      toolpath: NonNullable<ReturnType<typeof b.toolpath>>
    }[] = []
    let raised = 0
    for (const input of inputs) {
      const tp = b.toolpath(input)!
      if (input.kind === 'pocket') {
        const { base, ratedOf } = unrated(input)
        const got = overfed(input, before, ratios(tp, base, ratedOf), tp)
        expect(got.broken).toEqual([])
        raised += got.raised
      }
      before.push({ input, toolpath: tp })
    }
    expect(raised).toBeGreaterThan(500)
  },
  120_000,
)
