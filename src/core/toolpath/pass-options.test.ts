// PW13 advanced strategies (docs/plans/proposal-plan-workbench.md#implementation-pw13): the walls
// pass's own direction, its lead-in/out options and lead radius, a pocket clearing's order by
// region and the entry helix's own angle. Each option changes only what it names (the rest of the
// toolpath equal to the default's), keeps the generic rules, and has a golden; by region is
// measured with the SM-11 path metrics (fewer retracts, less rapid travel).
// Update the goldens with `npx vitest run src/core/toolpath/pass-options -u` and review the diff.
import { describe, expect, it } from 'vitest'
import type { Vec3 } from '../geometry/model'
import type { Loop, Region } from '../geometry/2d/model'
import { rect as rect2d } from '../geometry/2d/testing/fixtures'
import { nodeRegion2d } from '../geometry/2d/testing/node-wasm'
import type { Move, PocketStrategy, Toolpath } from './model'
import { pathMetrics } from './metrics'
import { generatePocket } from './pocket'
import { generateProfile } from './profile'
import { generateRegionPocket, type RegionPocketInput } from './region-pocket'
import { generateRegionProfile, type RegionProfileInput } from './region-profile'
import { cutting, endMill, HEIGHTS, pocketInput, profileInput, RATES } from './testing/fixtures'
import { expectToolpathGolden } from './testing/golden'
import { placeLoops, pocketDeepCuts, pocketRapids } from './testing/region-coverage'
import { svgBracket } from './testing/region-fixtures'
import { violations } from './testing/rules'

const port = nodeRegion2d()
const D6 = endMill(6)

const movesOf = (tp: Toolpath, kind: 'rough' | 'finish'): Move[] =>
  tp.passes.filter((p) => p.kind === kind).flatMap((p) => p.moves)
const roleMoves = (tp: Toolpath, role: string): Move[] =>
  tp.passes.flatMap((p) => p.moves).filter((m) => m.kind !== 'drill' && m.role === role)
/** The finishing ring's arcs turn clockwise (`cw`) or not; undefined without arcs. */
const ringTurns = (tp: Toolpath): boolean[] =>
  movesOf(tp, 'finish').flatMap((m) => (m.kind === 'arc' && m.role === 'cut' ? [m.cw] : []))

function rules(
  tp: Toolpath,
  i: { cutting: { feedRate: number; plungeRate: number } },
  targetZ: number,
  contains: (p: Vec3) => boolean = () => true,
): string[] {
  return violations(tp, {
    feedRate: i.cutting.feedRate,
    plungeRate: i.cutting.plungeRate,
    rampAngle: 3,
    retractZ: HEIGHTS.retractHeight,
    lowRapids: true,
    clearanceZ: HEIGHTS.clearanceHeight,
    targetZ,
    contains,
  })
}

describe('v0.1 pocket (PW13)', () => {
  const stock = { length: 60, width: 40, thickness: 20 }
  const op = {
    kind: 'pocket' as const,
    id: 'pocket1',
    onZ: 0,
    shape: { center: [30, 20] as [number, number] },
    depth: 3,
    floorRadius: 0,
  }
  const rectPocket = {
    ...op,
    shape: {
      ...op.shape,
      contour: { kind: 'rectangle' as const, length: 24, width: 16, cornerRadius: 4 },
    },
  }
  const base = pocketInput(stock, rectPocket, D6)
  const withStrategy = (over: Partial<PocketStrategy>) => ({
    ...base,
    strategy: { ...base.strategy, ...over },
  })

  it('golden: the walls pass conventional with straight leads; the roughing unchanged', async () => {
    const plain = generatePocket(base).unwrap()
    const tp = generatePocket(
      withStrategy({ finishDirection: 'conventional', lead: 'line' }),
    ).unwrap()
    expect(movesOf(tp, 'rough')).toEqual(movesOf(plain, 'rough'))
    // climb pockets cut counter-clockwise; the conventional walls pass clockwise
    expect(ringTurns(plain).every((cw) => !cw)).toBe(true)
    expect(ringTurns(tp).length).toBeGreaterThan(0)
    expect(ringTurns(tp).every((cw) => cw)).toBe(true)
    // straight leads only
    const leads = [...roleMoves(tp, 'leadIn'), ...roleMoves(tp, 'leadOut')]
    expect(leads.length).toBeGreaterThan(0)
    expect(leads.every((m) => m.kind === 'line')).toBe(true)
    expect(rules(tp, base, -3)).toEqual([])
    await expectToolpathGolden(tp, '__golden__/pocket-rect-finish-conventional.txt')
  })

  it('lead none: down on the wall ring; a lead radius bounds the arcs', () => {
    const none = generatePocket(withStrategy({ lead: 'none' })).unwrap()
    expect(roleMoves(none, 'leadIn')).toEqual([])
    expect(roleMoves(none, 'leadOut')).toEqual([])
    const small = generatePocket(withStrategy({ leadRadius: 1.5 })).unwrap()
    const arcs = roleMoves(small, 'leadIn').filter((m) => m.kind === 'arc')
    expect(arcs.length).toBeGreaterThan(0)
    for (const m of arcs) {
      const r = Math.hypot(m.to[0] - m.center[0], m.to[1] - m.center[1])
      expect(r).toBeLessThanOrEqual(1.5 + 1e-9)
    }
    // the default arc radius is R (3 mm)
    const plain = roleMoves(generatePocket(base).unwrap(), 'leadIn')
    expect(plain.some((m) => m.kind === 'arc')).toBe(true)
  })

  it('golden: an entry helix at its own angle (more turns, the rest unchanged)', async () => {
    const circle = {
      ...op,
      shape: { ...op.shape, contour: { kind: 'circle' as const, radius: 8 } },
    }
    const b = pocketInput(stock, circle, D6)
    const plain = generatePocket(b).unwrap()
    const tp = generatePocket({ ...b, strategy: { ...b.strategy, helixAngle: 1.5 } }).unwrap()
    expect(roleMoves(tp, 'ramp').length).toBeGreaterThan(roleMoves(plain, 'ramp').length)
    expect(movesOf(tp, 'finish')).toEqual(movesOf(plain, 'finish'))
    expect(rules(tp, b, -3)).toEqual([])
    await expectToolpathGolden(tp, '__golden__/pocket-circle-helix-angle.txt')
  })
})

describe('v0.1 profile (PW13)', () => {
  it('golden: outside, the walls pass conventional with a smaller lead radius', async () => {
    const stock = { length: 40, width: 30, thickness: 3 }
    const operation = {
      kind: 'profile' as const,
      id: 'profile1',
      onZ: 0,
      shape: {
        center: [20, 15] as [number, number],
        contour: { kind: 'rectangle' as const, length: 20, width: 10, cornerRadius: 2 },
      },
      side: 'outside' as const,
      slotWidth: 3,
      tabs: { count: 0, width: 3, thickness: 1.5 },
    }
    const base = profileInput(stock, operation as never, endMill(3))
    const plain = generateProfile(base).unwrap()
    const tp = generateProfile({
      ...base,
      strategy: { ...base.strategy, finishDirection: 'conventional', leadRadius: 0.75 },
    }).unwrap()
    expect(movesOf(tp, 'rough')).toEqual(movesOf(plain, 'rough'))
    expect(ringTurns(tp)).toEqual(ringTurns(plain).map((cw) => !cw))
    for (const m of roleMoves(tp, 'leadIn'))
      if (m.kind === 'arc')
        expect(Math.hypot(m.to[0] - m.center[0], m.to[1] - m.center[1])).toBeLessThanOrEqual(
          0.75 + 1e-9,
        )
    await expectToolpathGolden(tp, '__golden__/profile-outside-finish-conventional.txt')
  })
})

describe('region generators (PW13)', () => {
  const pocketStrategy = (over: Partial<PocketStrategy> = {}): PocketStrategy => ({
    entry: 'helix',
    helixDiameter: 0.8 * 6,
    rampAngle: 3,
    finishAllowance: 0.2,
    finishStepdown: 6,
    direction: 'climb',
    ...over,
  })
  const regionPocket = (loops: Loop[], over: Partial<PocketStrategy> = {}): RegionPocketInput => ({
    planOperationId: 'op-pocket',
    tool: D6,
    cutting: cutting(D6, { stepdown: 2 }),
    heights: HEIGHTS,
    stock: { length: 300, width: 300, thickness: 20 },
    operation: { region: port.normalise(placeLoops(loops).loops).unwrap(), onZ: 0, depth: 6 },
    strategy: pocketStrategy(over),
    maxFeedRate: RATES,
  })
  // three separate pockets of one operation (a pattern's cells)
  const three = (): Loop[] => [
    rect2d(0, 0, 20, 16, 3),
    rect2d(40, 0, 20, 16, 3),
    rect2d(80, 0, 20, 16, 3),
  ]
  const inRegion = (region: Region) => (p: Vec3) =>
    p[2] > 1e-9 || (p[2] >= -6 - 1e-9 && port.contains(region, [p[0], p[1]]))

  it('golden: by region, each pocket to its floor first; fewer retracts and less rapid travel', async () => {
    const depthInput = regionPocket(three())
    const regionInput = regionPocket(three(), { order: 'region' })
    const byDepth = generateRegionPocket(depthInput, port).unwrap()
    const byRegion = generateRegionPocket(regionInput, port).unwrap()
    // the same rings at the same levels, in another order
    const cuts = (tp: Toolpath) =>
      roleMoves(tp, 'cut')
        .map((m) => JSON.stringify(m))
        .sort()
    expect(cuts(byRegion)).toEqual(cuts(byDepth))
    // each pocket down to its floor before the next: the deepest level is reached three times,
    // with the shallower levels of the next pocket after it
    const zs = movesOf(byRegion, 'rough').flatMap((m) =>
      m.kind !== 'drill' && m.role === 'cut' ? [m.to[2]] : [],
    )
    const runs = zs.filter((z, i) => i > 0 && z > zs[i - 1]! + 1e-9).length
    expect(runs).toBe(2)
    const a = pathMetrics(byDepth)
    const b = pathMetrics(byRegion)
    expect(b.continuity.retracts).toBeLessThan(a.continuity.retracts)
    expect(b.traverse).toBeLessThan(a.traverse)
    const wall = port.offset(regionInput.operation.region, 3 - 1e-4).unwrap()
    expect(rules(byRegion, regionInput, -6, inRegion(wall))).toEqual([])
    expect(pocketRapids(byRegion, regionInput)).toEqual([])
    expect(pocketDeepCuts(byRegion, regionInput, { cell: 0.2 })).toEqual([])
    await expectToolpathGolden(byRegion, '__golden__/region-pocket-by-region.txt')
  })

  it('by region on one region is the default toolpath', () => {
    const one = [rect2d(0, 0, 30, 20, 3)]
    expect(generateRegionPocket(regionPocket(one, { order: 'region' }), port).unwrap()).toEqual(
      generateRegionPocket(regionPocket(one), port).unwrap(),
    )
  })

  it('a region pocket: the walls pass conventional, no leads, its own helix angle', () => {
    const one = [rect2d(0, 0, 30, 20, 3)]
    const plain = generateRegionPocket(regionPocket(one), port).unwrap()
    const tp = generateRegionPocket(
      regionPocket(one, { finishDirection: 'conventional', lead: 'none', helixAngle: 1.5 }),
      port,
    ).unwrap()
    expect(ringTurns(tp)).toEqual(
      ringTurns(plain)
        .map((cw) => !cw)
        .reverse(),
    )
    expect(roleMoves(tp, 'leadIn')).toEqual([])
    expect(roleMoves(tp, 'ramp').length).toBeGreaterThan(roleMoves(plain, 'ramp').length)
    const inp = regionPocket(one)
    const wall = port.offset(inp.operation.region, 3 - 1e-4).unwrap()
    expect(rules(tp, inp, -6, inRegion(wall))).toEqual([])
    expect(pocketDeepCuts(tp, inp, { cell: 0.2 })).toEqual([])
  })

  it('golden: a region profile, the walls pass conventional with straight leads', async () => {
    const inp: RegionProfileInput = {
      planOperationId: 'op-profile',
      tool: D6,
      cutting: cutting(D6, { stepdown: 2 }),
      heights: HEIGHTS,
      stock: { length: 300, width: 300, thickness: 6 },
      operation: {
        chain: placeLoops([svgBracket()], 15).loops[0]!,
        closed: true,
        side: 'outside',
        slotWidth: 6,
        onZ: 0,
        depth: 6,
        through: true,
        tabs: { positions: [], width: 6, thickness: 2 },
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
    const plain = generateRegionProfile(inp, port).unwrap()
    const tp = generateRegionProfile(
      { ...inp, strategy: { ...inp.strategy, finishDirection: 'conventional', lead: 'line' } },
      port,
    ).unwrap()
    expect(movesOf(tp, 'rough')).toEqual(movesOf(plain, 'rough'))
    expect(ringTurns(tp).length).toBe(ringTurns(plain).length)
    expect(ringTurns(tp).filter((cw) => cw).length).toBe(
      ringTurns(plain).filter((cw) => !cw).length,
    )
    expect(
      [...roleMoves(tp, 'leadIn'), ...roleMoves(tp, 'leadOut')].every((m) => m.kind === 'line'),
    ).toBe(true)
    await expectToolpathGolden(tp, '__golden__/region-profile-bracket-finish-conventional.txt')
  })
})
