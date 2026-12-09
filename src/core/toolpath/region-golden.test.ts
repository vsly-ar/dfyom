// @module-tag heavy
// Golden files of the region generators (v0.3 T3, docs/modes/plan-v0.3.md#tests): pockets of S4's
// corpus (two islands, a neck that splits, the 30° triangle, the 8 × 60 slot with its ramp entry)
// and profiles (the spike's bracket outside with free tabs, inside, `on` closed and open). Each
// case also passes the generic rules. Update with `npx vitest run src/core/toolpath/region-golden -u`
// after an intended generator change and review the diff (docs/conventions/testing.md).
import { describe, expect, it } from 'vitest'
import type { Vec3 } from '../geometry/model'
import type { Loop, Region } from '../geometry/2d/model'
import { dumbbell, rect } from '../geometry/2d/testing/fixtures'
import { nodeRegion2d } from '../geometry/2d/testing/node-wasm'
import type { PocketStrategy, Toolpath } from './model'
import { generateRegionPocket, type RegionPocketInput } from './region-pocket'
import {
  generateRegionProfile,
  type RegionProfileInput,
  type RegionProfileOperation,
} from './region-profile'
import { cutting, endMill, HEIGHTS, RATES } from './testing/fixtures'
import { expectToolpathGolden } from './testing/golden'
import { placeLoops, pocketDeepCuts, pocketRapids } from './testing/region-coverage'
import { bracket, hook, slot, svgBracket, triangle, twoIslands } from './testing/region-fixtures'
import { violations } from './testing/rules'

const port = nodeRegion2d()
const D6 = endMill(6)

const pocketStrategy = (over: Partial<PocketStrategy> = {}): PocketStrategy => ({
  entry: 'helix',
  helixDiameter: 0.8 * 6,
  rampAngle: 3,
  finishAllowance: 0.2,
  finishStepdown: 4,
  direction: 'climb',
  ...over,
})

function pocketInput(
  loops: Loop[],
  depth: number,
  over: Partial<PocketStrategy> = {},
): RegionPocketInput {
  const region = port.normalise(placeLoops(loops).loops).unwrap()
  return {
    planOperationId: 'op-pocket',
    tool: D6,
    cutting: cutting(D6, { stepdown: 2 }),
    heights: HEIGHTS,
    stock: { length: 300, width: 300, thickness: 20 },
    operation: { region, onZ: 0, depth },
    strategy: pocketStrategy({ finishStepdown: depth, ...over }),
    maxFeedRate: RATES,
  }
}

function profileInput(
  chain: Loop,
  op: Partial<Omit<RegionProfileOperation, 'chain'>>,
): RegionProfileInput {
  return {
    planOperationId: 'op-profile',
    tool: D6,
    cutting: cutting(D6, { stepdown: 2 }),
    heights: HEIGHTS,
    stock: { length: 300, width: 300, thickness: 6 },
    operation: {
      chain: placeLoops([chain], 15).loops[0]!,
      closed: true,
      side: 'outside',
      slotWidth: 6,
      onZ: 0,
      depth: 6,
      through: true,
      tabs: { positions: [], width: 6, thickness: 2 },
      ...op,
    },
    strategy: {
      entry: 'ramp',
      rampAngle: 3,
      breakthrough: 0.5,
      finishAllowance: 0.2,
      direction: 'climb',
      leadRadius: 3,
    },
    maxFeedRate: RATES,
  }
}

/** The common rules: feeds, plunge rate, ramp angle, retract and clearance planes, target depth. */
function rules(
  tp: Toolpath,
  i: {
    cutting: { feedRate: number; plungeRate: number }
    heights: { clearanceHeight: number; retractHeight: number }
  },
  onZ: number,
  floor: number,
  rampAngle: number,
  contains: (p: Vec3) => boolean,
  lowRapids = false,
  linkFeedRate?: number,
): string[] {
  return violations(tp, {
    feedRate: i.cutting.feedRate,
    ...(linkFeedRate === undefined ? {} : { linkFeedRate }),
    plungeRate: i.cutting.plungeRate,
    rampAngle,
    retractZ: onZ + i.heights.retractHeight,
    lowRapids,
    clearanceZ: i.heights.clearanceHeight,
    targetZ: floor,
    contains,
  })
}

const inRegion = (region: Region, onZ: number, floor: number) => (p: Vec3) =>
  p[2] > onZ + 1e-9 || (p[2] >= floor - 1e-9 && port.contains(region, [p[0], p[1]]))

describe('golden files: region pockets', () => {
  // DF220 A5: the 8 mm slot is entered by a smaller helix by default (`slot-helix`) and, with
  // entry `ramp`, by a ramp along its ring rounded (`slot-ramp`)
  const cases: [string, Loop[], number, Partial<PocketStrategy>?][] = [
    ['region-pocket-two-islands', twoIslands(), 4],
    ['region-pocket-neck-splits', [dumbbell(5)], 3],
    ['region-pocket-triangle-30', [triangle(30, 40)], 2],
    ['region-pocket-slot-ramp', slot(), 3, { entry: 'ramp' }],
    ['region-pocket-slot-helix', slot(), 3],
  ]
  for (const [name, loops, depth, over] of cases)
    it(name, async () => {
      const inp = pocketInput(loops, depth, over)
      const tp = generateRegionPocket(inp, port).unwrap()
      const wall = port.offset(inp.operation.region, 3 - 1e-4).unwrap()
      expect(rules(tp, inp, 0, -depth, 3, inRegion(wall, 0, -depth), true)).toEqual([])
      expect(pocketRapids(tp, inp)).toEqual([])
      // DF144: no feed move meets more than the stepdown of uncut material
      expect(pocketDeepCuts(tp, inp, { cell: 0.2 })).toEqual([])
      await expectToolpathGolden(tp, `__golden__/${name}.txt`)
    })

  // AC1: adaptive clearing at 0.1 D (docs/plans/proposal-adaptive-clearing.md#ac1-implementation-notes),
  // the engagement proofs in region-adaptive.test.ts
  // AC4b: both ways (proposal § AC4b implementation notes)
  const adaptive: [string, Loop[], number, boolean][] = [
    ['region-pocket-adaptive-rect-r4', [rect(0, 0, 40, 30, 4)], 2, false],
    ['region-pocket-adaptive-neck-splits', [dumbbell(5)], 2, false],
    ['region-pocket-adaptive-both-ways-rect-r4', [rect(0, 0, 40, 30, 4)], 2, true],
  ]
  for (const [name, loops, depth, bothWays] of adaptive)
    it(name, async () => {
      const base = pocketInput(loops, depth, {
        clearing: 'adaptive',
        ...(bothWays ? { bothWays: true as const } : {}),
      })
      const inp = { ...base, cutting: { ...base.cutting, stepover: 0.6 } }
      const tp = generateRegionPocket(inp, port).unwrap()
      const wall = port.offset(inp.operation.region, 3 - 1e-4).unwrap()
      expect(rules(tp, inp, 0, -depth, 3, inRegion(wall, 0, -depth), true, RATES[0])).toEqual([])
      expect(pocketRapids(tp, inp)).toEqual([])
      expect(pocketDeepCuts(tp, inp, { cell: 0.2 })).toEqual([])
      await expectToolpathGolden(tp, `__golden__/${name}.txt`)
    })

  it('the slot enters by a smaller helix, the pocket with islands by the full one (DF220 A5)', () => {
    const st = pocketInput(slot(), 3).strategy
    /**
     * Arc moves that change Z in the rough passes and have the helix's radius (DF220 A1: a ramp
     * along a rounded ring also changes Z on its corner arcs).
     */
    const helixArcs = (tp: Toolpath, radius = Math.min(st.helixDiameter, D6.diameter) / 2) =>
      tp.passes
        .filter((p) => p.kind === 'rough')
        .flatMap((p) =>
          p.moves.filter((m, k) => {
            const prev = p.moves[k - 1]
            return (
              m.kind === 'arc' &&
              prev !== undefined &&
              prev.kind !== 'drill' &&
              prev.to[2] !== m.to[2] &&
              Math.abs(Math.hypot(prev.to[0] - m.center[0], prev.to[1] - m.center[1]) - radius) <
                1e-6
            )
          }),
        )
    const slotTp = generateRegionPocket(pocketInput(slot(), 3), port).unwrap()
    expect(helixArcs(slotTp)).toEqual([])
    // the slot's tool-centre region is 8 − 6 − 2·0.2 = 1.6 wide: a helix of r 0.8
    expect(helixArcs(slotTp, 0.8).length).toBeGreaterThan(0)
    expect(
      helixArcs(generateRegionPocket(pocketInput(twoIslands(), 4), port).unwrap()).length,
    ).toBeGreaterThan(0)
  })
})

describe('golden files: region profiles', () => {
  const cases: [string, Loop, Partial<Omit<RegionProfileOperation, 'chain'>>][] = [
    [
      'region-profile-bracket-outside-tabs',
      svgBracket(),
      { side: 'outside', tabs: { positions: [25, 90, 160], width: 6, thickness: 2 } },
    ],
    ['region-profile-bracket-inside', svgBracket(), { side: 'inside' }],
    ['region-profile-on-closed', bracket(), { side: 'on', slotWidth: 8 }],
    [
      'region-profile-on-open-blind',
      hook(),
      { side: 'on', closed: false, slotWidth: 6, depth: 3, through: false },
    ],
  ]
  for (const [name, chain, op] of cases)
    it(name, async () => {
      const inp = profileInput(chain, op)
      const tp = generateRegionProfile(inp, port).unwrap()
      const { onZ, depth, through } = inp.operation
      const floor = onZ - depth - (through ? inp.strategy.breakthrough : 0)
      const zs = tp.passes.flatMap((p) =>
        p.moves.flatMap((m) => (m.kind === 'drill' ? [] : [m.to[2]])),
      )
      expect(Math.min(...zs)).toBeCloseTo(floor, 9)
      expect(rules(tp, inp, onZ, floor, inp.strategy.rampAngle, () => true)).toEqual([])
      await expectToolpathGolden(tp, `__golden__/${name}.txt`)
    })

  // AC7: a 14 mm slot round a rounded rectangle cleared adaptively at 0.1 D, then the wall's
  // finishing pass (the engagement proofs in region-profile-adaptive.test.ts)
  it('region-profile-adaptive-outside', async () => {
    const base = profileInput(rect(0, 0, 24, 18, 4), { slotWidth: 14, depth: 3, through: false })
    const inp: RegionProfileInput = {
      ...base,
      cutting: { ...base.cutting, stepover: 0.6 },
      strategy: { ...base.strategy, clearing: 'adaptive' },
    }
    const tp = generateRegionProfile(inp, port).unwrap()
    expect(tp.adaptiveFallbacks).toBeUndefined()
    const zs = tp.passes.flatMap((p) =>
      p.moves.flatMap((m) => (m.kind === 'drill' ? [] : [m.to[2]])),
    )
    expect(Math.min(...zs)).toBeCloseTo(-3, 9)
    expect(rules(tp, inp, 0, -3, inp.strategy.rampAngle, () => true, true, RATES[0])).toEqual([])
    await expectToolpathGolden(tp, `__golden__/region-profile-adaptive-outside.txt`)
  })
})
