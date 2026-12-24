// Through depths after earlier setups (hardening DF50, drillings DF61): opposite facings and
// pockets that clear a through profile's whole slot or a through hole reduce the material it cuts;
// material bands (DF61): what earlier cuts left over a later cut's region.
// Spec: docs/modes/plan-v0.2.md#material-removed-by-earlier-setups,
// docs/modes/plan-v0.2.md#material-left-for-later-cuts-df61
import { describe, expect, it } from 'vitest'
import { regionArea } from './2d/model'
import { hole, rect } from './2d/testing/fixtures'
import { nodeRegion2d } from './2d/testing/node-wasm'
import { tabHeight, tabHeightAt, type OperationGeometry, type StockGeometry } from './model'
import { profileOutlines } from './outline'
import { reachDepth } from './tool-fit'
import { materialBands, tabLifts, throughDepths, withThroughDepths } from './through-depth'

const port = nodeRegion2d()
// the enclosure test's stock and outline, scaled to round numbers
const STOCK: StockGeometry = { length: 250, width: 100, thickness: 40 }

/** Outside profile 135 × 96 centred on the stock: slot X 50.5…199.5, Y −5…105 (0…100 in stock). */
const outline: OperationGeometry = {
  kind: 'profile',
  id: 'profile1',
  shape: {
    center: [125, 50],
    contour: { kind: 'rectangle', length: 135, width: 96, cornerRadius: 4 },
  },
  side: 'outside',
  slotWidth: 7,
  tabs: { count: 4, width: 8, thickness: 2 },
}

/** A bottom (−z) pocket of a rectangle; the −z face frame mirrors v (v = 100 − y). */
const bottomPocket = (
  id: string,
  length: number,
  width: number,
  extra: { onZ?: number; depth?: number; floorRadius?: number; center?: [number, number] } = {},
): OperationGeometry => ({
  kind: 'pocket',
  id,
  direction: '-z',
  onZ: extra.onZ ?? 0,
  shape: {
    center: extra.center ?? [125, 50],
    contour: { kind: 'rectangle', length, width, cornerRadius: 4 },
  },
  depth: extra.depth ?? 7,
  floorRadius: extra.floorRadius ?? 0,
})

/** A ring pocket on the relief's floor: 152 × 108 less a 120 × 80 island (the part's step). */
const stepPocket: OperationGeometry = {
  kind: 'pocket',
  id: 'pocket2',
  direction: '-z',
  onZ: -7,
  shape: {
    center: [125, 50],
    contour: {
      kind: 'region',
      region: {
        pieces: [{ outer: rect(-76, -54, 152, 108), holes: [hole(rect(-60, -40, 120, 80))] }],
      },
    },
  },
  depth: 2.5,
  floorRadius: 0,
}

const depths = (ops: OperationGeometry[]) => throughDepths(ops, STOCK, port)
const portless = (ops: OperationGeometry[]) => throughDepths(ops, STOCK, undefined)

describe('throughDepths', () => {
  it('no opposite cuts: the profile keeps the stock thickness', () => {
    expect(depths([outline])).toEqual(new Map())
  })

  it('an opposite facing clears the whole face (also without the 2D port)', () => {
    const facing: OperationGeometry = { kind: 'facing', id: 'facing1', direction: '-z', depth: 1 }
    expect(depths([facing, outline])).toEqual(new Map([['profile1', 39]]))
    expect(portless([facing, outline])).toEqual(new Map([['profile1', 39]]))
  })

  it('a bottom pocket covering the whole slot', () => {
    const ops = [bottomPocket('pocket1', 158, 108), outline]
    expect(depths(ops)).toEqual(new Map([['profile1', 33]]))
    // without the port pockets are not counted (the cut keeps the full thickness)
    expect(portless(ops)).toEqual(new Map())
  })

  it('stacked pockets add up: the step on the relief floor', () => {
    const ops = [bottomPocket('pocket1', 158, 108), stepPocket, outline]
    expect(depths(ops).get('profile1')).toBeCloseTo(30.5, 9)
  })

  it('a pocket on a level not yet cleared counts nothing', () => {
    // the step alone: its `on` level (7 mm up) is still material under the slot
    expect(depths([stepPocket, outline])).toEqual(new Map())
  })

  it('partial coverage counts nothing (the slot is cut through where material is left)', () => {
    expect(depths([bottomPocket('pocket1', 140, 108), outline])).toEqual(new Map())
    // v 0…60 of the bottom face frame is y 40…100: the front of the slot keeps its material
    const shifted = bottomPocket('pocket1', 158, 60, { center: [125, 30] })
    expect(depths([shifted, outline])).toEqual(new Map())
  })

  it('a floor fillet counts only the flat floor inside it', () => {
    // 152 long: the slot (X 50.5…199.5) is 1.5 inside the walls
    expect(depths([bottomPocket('pocket1', 152, 108, { floorRadius: 1 }), outline])).toEqual(
      new Map([['profile1', 33]]),
    )
    expect(depths([bottomPocket('pocket1', 152, 108, { floorRadius: 2 }), outline])).toEqual(
      new Map(),
    )
  })

  it('only cuts of an earlier setup: the default order runs the bottom first', () => {
    const top = { ...outline, direction: '-z' as const }
    const topPocket: OperationGeometry = { ...bottomPocket('pocket1', 158, 108), direction: '+z' }
    // a bottom profile with a top pocket: the top runs later, nothing is cleared yet
    expect(depths([topPocket, top])).toEqual(new Map())
    // a plan that runs the top first: the bottom pocket comes later
    const ops = [bottomPocket('pocket1', 158, 108), outline]
    expect(throughDepths(ops, STOCK, port, () => false)).toEqual(new Map())
  })

  it('opposite cuts through the whole stock leave the full extent', () => {
    expect(depths([bottomPocket('pocket1', 158, 108, { depth: 40 }), outline])).toEqual(new Map())
  })

  it('tool reach and the profile geometry read it', () => {
    const ops = withThroughDepths(
      [bottomPocket('pocket1', 158, 108), outline],
      depths([bottomPocket('pocket1', 158, 108), outline]),
    )
    const profile = ops[1]!
    expect(profile).toMatchObject({ throughDepth: 33 })
    expect(
      reachDepth(
        profile as Exclude<OperationGeometry, { kind: 'facing' | 'mark' | 'surfaceFinish' }>,
        STOCK,
      ),
    ).toEqual([33, 'on'])
    // cleared again when the depth no longer applies
    expect(withThroughDepths(ops, new Map())[1]).not.toHaveProperty('throughDepth')
  })
})

/** A top (+z) through drilling of Ø`d` at `[x, y]`. */
const throughHole = (
  id: string,
  x: number,
  y: number,
  d = 5,
): Extract<OperationGeometry, { kind: 'drilling' }> => ({
  kind: 'drilling',
  id,
  onZ: 0,
  center: [x, y],
  diameter: d,
  bottom: { kind: 'through' },
})

describe('throughDepths of through drillings (DF61)', () => {
  it('a hole over the bottom relief cuts the material left; partly covered: the full extent', () => {
    const relief = bottomPocket('pocket1', 158, 108)
    const inside = throughHole('drill1', 100, 50)
    // the relief spans X 46…204: a hole at X 45 overlaps its wall
    const edge = throughHole('drill2', 45, 50)
    expect(depths([relief, inside, edge])).toEqual(new Map([['drill1', 33]]))
    // blind holes are not through cuts
    const blind: OperationGeometry = { ...inside, bottom: { kind: 'flat', depth: 5 } }
    expect(depths([relief, blind])).toEqual(new Map())
  })

  it('tool reach and the geometry read it', () => {
    const ops = [bottomPocket('pocket1', 158, 108), throughHole('drill1', 100, 50)]
    const hole1 = withThroughDepths(ops, depths(ops))[1]!
    expect(hole1).toMatchObject({ throughDepth: 33 })
    expect(
      reachDepth(
        hole1 as Exclude<OperationGeometry, { kind: 'facing' | 'mark' | 'surfaceFinish' }>,
        STOCK,
      ),
    ).toEqual([33, 'on'])
  })
})

/** A top (+z) through pocket (patterns P4) of a 100 × 40 rectangle on `onZ`. */
const throughPocket = (onZ = 0): Extract<OperationGeometry, { kind: 'pocket' }> => ({
  kind: 'pocket',
  id: 'pattern1_pocket',
  onZ,
  shape: {
    center: [125, 50],
    contour: { kind: 'rectangle', length: 100, width: 40, cornerRadius: 2 },
  },
  depth: 40 + onZ,
  floorRadius: 0,
  through: true,
})

describe('throughDepths of through pockets (patterns P4 follow-up)', () => {
  it('a through pocket over the bottom relief cuts the material left; partly covered: the full extent', () => {
    const relief = bottomPocket('pocket1', 158, 108)
    expect(depths([relief, throughPocket()])).toEqual(new Map([['pattern1_pocket', 33]]))
    // a relief narrower than the pocket leaves material under part of it
    expect(depths([bottomPocket('pocket1', 90, 108), throughPocket()])).toEqual(new Map())
    // a blind pocket is not a through cut
    const { through: _, ...blind } = throughPocket()
    expect(depths([relief, { ...blind, depth: 5 }])).toEqual(new Map())
  })

  it('a stacked through pocket (on a floor 3 below the face) keeps its depth below the face', () => {
    expect(depths([bottomPocket('pocket1', 158, 108), throughPocket(-3)])).toEqual(
      new Map([['pattern1_pocket', 33]]),
    )
    // the relief reaching above its `on` level leaves nothing to cut: the full extent
    expect(depths([bottomPocket('pocket1', 158, 108, { depth: 38 }), throughPocket(-3)])).toEqual(
      new Map(),
    )
  })

  it('tool reach and the geometry read it; no bottom band of its own', () => {
    const ops = [bottomPocket('pocket1', 158, 108), throughPocket()]
    const pocket = withThroughDepths(ops, depths(ops))[1]!
    expect(pocket).toMatchObject({ throughDepth: 33, depth: 40 })
    expect(
      reachDepth(
        pocket as Exclude<OperationGeometry, { kind: 'facing' | 'mark' | 'surfaceFinish' }>,
        STOCK,
      ),
    ).toEqual([33, 'depth'])
    expect(materialBands(ops, STOCK, port, () => true).get('pattern1_pocket')).toBeUndefined()
  })
})

describe('throughDepths with blind profiles as removals (DF61)', () => {
  it('a bottom step whose slot covers the outline slot clears its depth', () => {
    // the step along the same loop, a wider slot: from the bottom face 9.5 deep
    const step: OperationGeometry = {
      ...outline,
      id: 'profile2',
      direction: '-z',
      slotWidth: 9,
      depth: 9.5,
    }
    expect(depths([step, outline]).get('profile1')).toBeCloseTo(30.5, 9)
    // a narrower step leaves part of the slot: nothing counts
    expect(depths([{ ...step, slotWidth: 5 }, outline])).toEqual(new Map())
  })
})

describe('materialBands (DF61)', () => {
  const inOrder = (a: OperationGeometry, b: OperationGeometry, ops: OperationGeometry[]) =>
    ops.indexOf(a) < ops.indexOf(b)
  const bands = (ops: OperationGeometry[], p: typeof port | undefined = port) =>
    materialBands(ops, STOCK, p, (a, b) => inOrder(a, b, ops))
  const facing = (depth: number, direction: '+z' | '-z' = '+z'): OperationGeometry => ({
    kind: 'facing',
    id: `facing${direction}`,
    direction,
    depth,
  })
  const topPocket = (
    onZ: number,
    depth: number,
  ): Extract<OperationGeometry, { kind: 'pocket' }> => ({
    kind: 'pocket',
    id: 'pocket9',
    onZ,
    shape: {
      center: [125, 50],
      contour: { kind: 'rectangle', length: 60, width: 40, cornerRadius: 0 },
    },
    depth,
    floorRadius: 0,
  })

  it('an earlier facing above a pocket starting on the stock face: top at its floor', () => {
    const ops = [facing(2), topPocket(0, 5)]
    expect(bands(ops)).toEqual(new Map([['pocket9', { top: -2 }]]))
    // also without the port (a facing covers the whole face)
    expect(bands(ops, undefined)).toEqual(new Map([['pocket9', { top: -2 }]]))
    // on the facing floor already: nothing to skip
    expect(bands([facing(2), topPocket(-2, 3)])).toEqual(new Map())
    // the facing runs later: nothing
    expect(bands([topPocket(0, 5), facing(2)])).toEqual(new Map())
  })

  it('a step below an earlier facing, and a second facing', () => {
    const step: OperationGeometry = { ...outline, id: 'profile2', depth: 6 }
    const f1 = facing(1.5)
    const f2: OperationGeometry = { ...facing(2), id: 'facing2' }
    expect(bands([f1, step, f2])).toEqual(
      new Map([
        ['profile2', { top: -1.5 }],
        ['facing2', { top: -1.5 }],
      ]),
    )
  })

  it('a through profile under a facing gets a top, never a bottom', () => {
    expect(bands([facing(1), facing(5, '-z'), outline])).toEqual(
      new Map([['profile1', { top: -1 }]]),
    )
  })

  it('an earlier pocket covers a later one only over its whole region', () => {
    const big: OperationGeometry = { ...topPocket(0, 4), id: 'pocket8' }
    const wide: OperationGeometry = {
      ...topPocket(0, 3),
      id: 'pocket8',
      shape: {
        center: [125, 50],
        contour: { kind: 'rectangle', length: 80, width: 50, cornerRadius: 0 },
      },
    }
    expect(bands([wide, topPocket(0, 6)])).toEqual(new Map([['pocket9', { top: -3 }]]))
    // the same size: covers (shared walls); a smaller one does not
    expect(bands([big, topPocket(0, 6)])).toEqual(new Map([['pocket9', { top: -4 }]]))
    const small: OperationGeometry = {
      ...wide,
      shape: {
        center: [125, 50],
        contour: { kind: 'rectangle', length: 50, width: 30, cornerRadius: 0 },
      },
    }
    // partial coverage (follow-up): no top, the covered part as `partial`
    const partly = bands([small, topPocket(0, 6)]).get('pocket9')!
    expect(partly.top).toBeUndefined()
    expect(partly.partial?.level).toBe(-3)
    expect(regionArea(partly.partial!.region)).toBeCloseTo(1500, 6)
  })

  it('partial coverage: stacked pockets chain, the level saving most volume wins', () => {
    // pocket7 (20 × 20, 2 deep) inside the target; pocket6 on its floor, 2 deeper but wider
    // than pocket7: it clears only where pocket7 cleared first
    const square = (id: string, onZ: number, depth: number, size: number): OperationGeometry => ({
      ...topPocket(onZ, depth),
      id,
      shape: {
        center: [125, 50],
        contour: { kind: 'rectangle', length: size, width: size, cornerRadius: 0 },
      },
    })
    const p7 = square('pocket7', 0, 2, 20)
    const p6 = square('pocket6', -2, 2, 30)
    const partly = bands([p7, p6, topPocket(0, 6)]).get('pocket9')!
    // level 4 over 400 mm² (1600) beats level 2 over the same 400 mm² (800)
    expect(partly.partial?.level).toBe(-4)
    expect(regionArea(partly.partial!.region)).toBeCloseTo(400, 6)
    // a level at or above the target's own top is no partial coverage
    expect(bands([p7, topPocket(-2, 6)]).get('pocket9')).toBeUndefined()
    // facings and profiles get no partial coverage (their generators cannot split by area)
    const step: OperationGeometry = { ...outline, id: 'profile2', depth: 6 }
    expect(bands([p7, step]).get('profile2')).toBeUndefined()
  })

  it('a hole below a cleared level: its top, no bottom', () => {
    const hole: OperationGeometry = { ...throughHole('drill1', 125, 50), direction: '+z' }
    const blind: OperationGeometry = { ...hole, bottom: { kind: 'flat', depth: 8 } }
    expect(bands([topPocket(0, 3), blind, facing(5, '-z')])).toEqual(
      new Map([['drill1', { top: -3 }]]),
    )
    // partly over the pocket (its wall at X 95): none
    expect(bands([topPocket(0, 3), { ...blind, center: [95, 50] }])).toEqual(new Map())
  })

  it('openings of an earlier setup clear their loop through the stock (follow-up)', () => {
    // an inside through profile round the target pocket, from the bottom, in an earlier setup
    const opening: OperationGeometry = {
      ...outline,
      id: 'profile3',
      direction: '-z',
      side: 'inside',
      shape: {
        center: [125, 50],
        contour: { kind: 'rectangle', length: 70, width: 50, cornerRadius: 5 },
      },
      tabs: { count: 0, width: 0, thickness: 0 },
    }
    const target = topPocket(0, 6)
    const setups = (a: OperationGeometry, b: OperationGeometry) =>
      a.direction === '-z' && b.direction !== '-z'
    const cut = materialBands([opening, target], STOCK, port, () => true, setups)
    expect(cut.get('pocket9')).toEqual({ top: -40 })
    // the same setup: the slug may still sit in its slot
    expect(
      materialBands(
        [opening, target],
        STOCK,
        port,
        () => true,
        () => false,
      ),
    ).toEqual(new Map())
    // with tabs the slug stays
    const tabbed = { ...opening, tabs: { count: 2, width: 5, thickness: 2 } }
    expect(materialBands([tabbed, target], STOCK, port, () => true, setups)).toEqual(new Map())
    // the outer release profile does not count
    const release = { ...opening, side: 'outside' as const }
    expect(materialBands([release, target], STOCK, port, () => true, setups)).toEqual(new Map())
  })

  it('opposite cuts below a blind pocket: bottom where the material ends', () => {
    // a 36 deep top pocket over the bottom relief (7 deep): material from 0 down to −33
    const relief = bottomPocket('pocket1', 158, 108)
    expect(bands([relief, topPocket(0, 36)])).toEqual(new Map([['pocket9', { bottom: -33 }]]))
    // a floor above the relief: nothing
    expect(bands([relief, topPocket(0, 30)])).toEqual(new Map())
  })
})

// Spec: docs/modes/plan-v0.2.md#material-removed-by-earlier-setups (tabs over a bottom cut up)
describe('tabLifts (DF953)', () => {
  // a smaller outline with stock all round it: 135 × 60, its slot Y 13 … 87
  const inner: OperationGeometry = {
    ...outline,
    shape: {
      center: [125, 50],
      contour: { kind: 'rectangle', length: 135, width: 60, cornerRadius: 4 },
    },
  }
  const lifts = (ops: OperationGeometry[]) =>
    tabLifts(ops, STOCK, port, throughDepths(ops, STOCK, port))

  it('a pocket ending at the outline lifts the tabs, not the through depth', () => {
    // cut to the part's edge only: the slot and the waste keep the raw bottom
    const ops = [bottomPocket('pocket1', 135, 60, { depth: 0.5 }), inner]
    expect(depths(ops)).toEqual(new Map())
    expect(lifts(ops).get('profile1')?.lift).toBeCloseTo(0.5, 9)
    const [, profile] = withThroughDepths(ops, depths(ops), lifts(ops))
    expect(profile).toMatchObject({ tabs: { thickness: 2, lift: 0.5 } })
    // and back without it: no field left
    expect(withThroughDepths([profile!], new Map())[0]).toEqual(inner)
  })

  it('material cleared under the whole slot is the through depth’s, not counted twice', () => {
    const ops = [bottomPocket('pocket1', 152, 108, { depth: 7 }), inner]
    expect(depths(ops).get('profile1')).toBe(33)
    expect(lifts(ops)).toEqual(new Map())
    // a deeper one inside it, up to the outline: what it adds
    const deeper = bottomPocket('pocket3', 135, 60, { onZ: -7, depth: 1.5 })
    expect(lifts([...ops, deeper]).get('profile1')?.lift).toBeCloseTo(1.5, 9)
  })

  it('none from a pocket clear of the tabs, a later setup, or with no room for the tab', () => {
    expect(lifts([bottomPocket('pocket1', 80, 20, { depth: 5 }), inner])).toEqual(new Map())
    const later: OperationGeometry = { ...bottomPocket('pocket1', 135, 60), direction: '+z' }
    expect(lifts([later, { ...inner, direction: '-z' }])).toEqual(new Map())
    expect(lifts([bottomPocket('pocket1', 135, 60, { depth: 38.5 }), inner])).toEqual(new Map())
  })

  // DF965: in the order the tabs resolve (front, right, back, left of this rectangle)
  it('each tab its own lift where the bottom at them differs', () => {
    const left = bottomPocket('pocket1', 20, 20, { depth: 1, center: [55, 50] })
    const right = bottomPocket('pocket2', 20, 20, { depth: 0.5, center: [195, 50] })
    const ops = [left, right, inner]
    const lift = lifts(ops).get('profile1')!
    expect(lift.lift).toBeCloseTo(1, 9)
    expect(lift.tabs).toHaveLength(4)
    lift.tabs!.forEach((l, i) => expect(l).toBeCloseTo([0, 0.5, 0, 1][i]!, 9))
    const [, , profile] = withThroughDepths(ops, depths(ops), lifts(ops))
    expect(profile).toMatchObject({ tabs: { thickness: 2, lift: 1, lifts: lift.tabs } })
    // the tabs' heights (`tabHeightAt`) and the highest (`tabHeight`)
    const p = profile as Extract<OperationGeometry, { kind: 'profile' }>
    expect([0, 1, 2, 3].map((i) => +tabHeightAt(p, i).toFixed(9))).toEqual([2, 2.5, 2, 3])
    expect(tabHeight(p)).toBeCloseTo(3, 9)
    // one lift under all of them: no list (inputs as before)
    const both = [bottomPocket('pocket1', 135, 60, { depth: 0.5 }), inner]
    expect(lifts(both).get('profile1')).toEqual({ lift: expect.closeTo(0.5, 9) as number })
    // and back without it: no field left
    expect(withThroughDepths([profile!], new Map())[0]).toEqual(inner)
  })

  it('a profile of several outlines: each outline its own tabs’ lifts (FR6)', () => {
    const square = (x: number) => ({ outer: rect(x, 30, 40, 40), holes: [] })
    const two = {
      ...outline,
      shape: {
        center: [0, 0],
        contour: { kind: 'region', region: { pieces: [square(40), square(150)] } },
      },
      tabs: { count: 2, width: 8, thickness: 2, lift: 4, lifts: [1, 2, 3, 4] },
    } as unknown as Extract<OperationGeometry, { kind: 'profile' }>
    const views = profileOutlines(two)
    expect(views.map((v) => v.tabs.lifts)).toEqual([
      [1, 2],
      [3, 4],
    ])
    // entered positions: as many as lie on each outline
    const at = { ...two, tabs: { ...two.tabs, positions: [10, 150, 200], lifts: [1, 2, 3] } }
    expect(profileOutlines(at).map((v) => v.tabs.lifts)).toEqual([[1, 2], [3]])
  })

  it('none without the 2D port or without tabs (never a guess)', () => {
    const pocket = bottomPocket('pocket1', 135, 60, { depth: 0.5 })
    expect(tabLifts([pocket, inner], STOCK, undefined, new Map())).toEqual(new Map())
    const bare = { ...inner, tabs: { count: 0, width: 8, thickness: 2 } } as OperationGeometry
    expect(lifts([pocket, bare])).toEqual(new Map())
  })
})

// Spec: docs/modes/onion-skin.md#geometry (the skin over a bottom cut up)
describe('an onion skin’s lift (DF964)', () => {
  const skinned = (pass: boolean): OperationGeometry => ({
    ...outline,
    shape: {
      center: [125, 50],
      contour: { kind: 'rectangle', length: 135, width: 60, cornerRadius: 4 },
    },
    tabs: { count: 0, width: 8, thickness: 2 },
    skin: { thickness: 0.3, pass, extent: 40 },
    ...(pass ? {} : { depth: 39.7 }),
  })
  const placed = (ops: OperationGeometry[]) => {
    const through = throughDepths(ops, STOCK, port)
    return withThroughDepths(ops, through, tabLifts(ops, STOCK, port, through))
  }

  it('a pocket up to the outline lifts the skin, and the cut that leaves it', () => {
    const pocket = bottomPocket('pocket1', 135, 60, { depth: 0.5 })
    const [, held] = placed([pocket, skinned(false)])
    expect(held).toMatchObject({ skin: { thickness: 0.3, lift: 0.5 } })
    expect((held as { depth: number }).depth).toBeCloseTo(39.2, 9)
    // a skin pass cuts it: the finished profile stays through
    const [, freed] = placed([pocket, skinned(true)])
    expect(freed).toMatchObject({ skin: { lift: 0.5 } })
    expect(freed).not.toHaveProperty('depth')
    // and back without the pocket: no field left
    expect(placed([held!])).toEqual([skinned(false)])
  })

  it('adds to what is cleared under the whole slot, never twice', () => {
    const whole = bottomPocket('pocket1', 152, 108, { depth: 7 })
    expect(placed([whole, skinned(false)])[1]).toEqual({
      ...skinned(false),
      throughDepth: 33,
      depth: 32.7,
    })
    const deeper = bottomPocket('pocket3', 135, 60, { onZ: -7, depth: 1.5 })
    const both = placed([whole, deeper, skinned(false)])[2] as { depth: number }
    expect(both.depth).toBeCloseTo(33 - 1.5 - 0.3, 9)
  })

  it('none from a pocket clear of the slot and wall, or with no room for the skin', () => {
    for (const pocket of [
      bottomPocket('pocket1', 80, 20, { depth: 5 }),
      bottomPocket('pocket1', 135, 60, { depth: 39.8 }),
    ])
      expect(placed([pocket, skinned(false)])[1]).toEqual(skinned(false))
  })

  it('a bevel on the edge keeps above the lifted skin', () => {
    const bevel = {
      kind: 'chamfer',
      id: 'chamfer1',
      onZ: 0,
      edgeOf: 'profile1',
      edge: {
        shape: (skinned(false) as { shape: unknown }).shape,
        side: 'outside',
        depth: 39.7,
      },
      width: 1,
      angle: 90,
    } as OperationGeometry
    const pocket = bottomPocket('pocket1', 135, 60, { depth: 0.5 })
    const out = placed([pocket, skinned(false), bevel])[2] as { edge: { depth: number } }
    expect(out.edge.depth).toBeCloseTo(39.2, 9)
  })
})
