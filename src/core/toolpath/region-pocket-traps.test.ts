// DF630 (D-df630): a 2D-library trap during a region pocket's generation never changes it. The
// low links' corridor (`lowLink`: an offset error kept every link on the retract plane) and a
// rest level's air point (`airOf`: an error meant "plunge on the ring") caught a trap as a
// geometric failure; now the generation fails with it. Two traps in a row at every library call
// of a multi-level dumbbell pocket (its low links) and of a rest pass after a roughing: an error
// with rule `trap` (the dumbbell gave a different Ok toolpath before the fix).
// Doc: docs/architecture/shapes.md#traps-of-the-library
import { describe, expect, it } from 'vitest'
import { expectErrCode, expectOk } from '../../shared/testing/result'
import type { Region } from '../geometry/2d/model'
import { dumbbell, rect } from '../geometry/2d/testing/fixtures'
import { trappingRegion2d } from '../geometry/2d/testing/trapping'
import { isRegion2dTrap } from '../geometry/2d/traps'
import type { ToolpathTool } from './model'
import { generateRegionPocket, type RegionPocketInput } from './region-pocket'
import { cutting, endMill, HEIGHTS, RATES } from './testing/fixtures'
import { placeLoops } from './testing/region-coverage'

const t = trappingRegion2d()

function input(
  region: Region,
  tool: ToolpathTool,
  depth: number,
  extra: object = {},
): RegionPocketInput {
  return {
    planOperationId: 'op-pocket-traps',
    tool,
    cutting: cutting(tool, { stepdown: 2 }),
    heights: HEIGHTS,
    stock: { length: 300, width: 300, thickness: 20 },
    operation: { region, onZ: 0, depth, ...extra },
    strategy: {
      entry: 'helix',
      helixDiameter: 0.8 * tool.diameter,
      rampAngle: 3,
      finishAllowance: 0.2,
      finishStepdown: depth,
      direction: 'climb',
    },
    maxFeedRate: RATES,
  }
}

/** Every window of two trapping calls over the generation: never another Ok toolpath. */
function sweep(inp: RegionPocketInput): number {
  t.reset()
  expectOk(generateRegionPocket(inp, t.port))
  const calls = t.calls()
  for (let at = 0; at < calls; at++) {
    t.reset()
    t.trapIf((c) => c === at || c === at + 1)
    const out = generateRegionPocket(inp, t.port)
    t.reset()
    const err = expectErrCode(out, 'geometry.evaluation')
    expect(isRegion2dTrap(err), `traps at ${at}: ${err.message}`).toBe(true)
  }
  return calls
}

describe('DF630: 2D-library traps in a region pocket', () => {
  it('a multi-level dumbbell pocket (low links): every window an error with rule trap', () => {
    const region = t.port.normalise([dumbbell(5)]).unwrap()
    expect(sweep(input(region, endMill(6), 6))).toBeGreaterThan(0)
  })

  it('a rest pass after a roughing: every window an error with rule trap', () => {
    const { loops } = placeLoops([rect(0, 0, 30, 20, 1), rect(36, 0, 4, 4, 1)])
    const region = t.port.normalise(loops).unwrap()
    const rough = { radius: 3, cornerRadius: 0, wall: 0.2, floorDepth: 2 }
    expect(sweep(input(region, endMill(2), 2, { restAfter: rough }))).toBeGreaterThan(0)
  })
})
