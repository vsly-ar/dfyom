// DF1285: what a tab bridges to. An L-shaped outline in a narrow bar (its slot runs off the bar's
// front and back) holds on the scrap inside the L, which stays joined to the bar's left end;
// loose scrap still holds nothing: cut off by another cut, joined by a sliver, or on stock that no
// whole side is left of. Counted tabs and entered ones read the same stretches.
// Doc: docs/modes/design-v0.4.md#what-a-tab-bridges-to-df1285
import { describe, expect, it } from 'vitest'
import { chainPointAt } from './2d/measure'
import { arc, line, type Loop } from './2d/model'
import { nodeRegion2d } from './2d/testing/node-wasm'
import { profileChain, profileOutlines } from './outline'
import type { OperationGeometry, StockGeometry, Vec2 } from './model'
import { resolveProfileTabs } from './tab-hold'
import { withHoldsOf, withTabHolds } from './tab-scrap'

type Profile = Extract<OperationGeometry, { kind: 'profile' }>

const port = nodeRegion2d()
const bar: StockGeometry = { length: 200, width: 40, thickness: 10 }

const loop = (...p: Vec2[]): Loop => ({
  elements: p.map((a, i) => line(a, p[(i + 1) % p.length]!)),
})
const box = (u0: number, v0: number, u1: number, v1: number): Loop =>
  loop([u0, v0], [u1, v0], [u1, v1], [u0, v1])

/**
 * An L in the bar: the foot stands across it at u 80–90, the leg runs along the back to u 30. From
 * the start point: foot's front 0–10, right side 10–48, back 48–108, leg's end 108–118, inside of
 * the leg 118–168 (v 29), inside of the foot 168–196. Slot 3.5 off the front and the back.
 */
const ell = loop([80, 1], [90, 1], [90, 39], [30, 39], [30, 29], [80, 29])

const profile = (loops: readonly Loop[], over: Partial<Profile> = {}): Profile => ({
  kind: 'profile',
  id: 'profile1',
  shape: {
    center: [0, 0],
    contour: { kind: 'region', region: { pieces: loops.map((outer) => ({ outer, holes: [] })) } },
  },
  side: 'outside',
  slotWidth: 3.5,
  tabs: { count: 0, width: 5, thickness: 2 },
  ...over,
})
const at = (...positions: number[]) => ({ count: 0, width: 5, thickness: 2, positions })

const first = (ops: readonly OperationGeometry[]): Profile => ops[0] as Profile
/** Indices of the entered tabs of the first operation that hold nothing. */
const loose = (ops: readonly OperationGeometry[], stock = bar) =>
  resolveProfileTabs(first(withTabHolds(ops, stock, port)), stock).unheld

const line1 = (a: Vec2, b: Vec2): OperationGeometry => ({
  kind: 'line',
  id: 'line1',
  onZ: 0,
  paths: [{ center: [0, 0], contour: { kind: 'path', path: { elements: [line(a, b)] } } }],
  depth: { start: 10, end: 10 },
  cutter: { kind: 'flat', diameter: 3 },
  through: true,
})

/** Inside the L: along the leg and along the foot. */
const inside = at(125, 143, 160, 175, 188)

describe('scrap inside an L', () => {
  it('holds the tabs that bridge to it, joined to the bar’s end', () => {
    const op = profile([ell], { tabs: inside })
    // the rectangle's rule alone: the rays from the leg leave through the front, a free side
    expect(resolveProfileTabs(op, bar).unheld).toEqual([0, 1, 2])
    expect(loose([op])).toEqual([])
    // the front and back of the L still have no stock beyond the slot
    expect(loose([profile([ell], { tabs: at(5, 25, 70, 113) })])).toEqual([0, 2])
  })

  it('leaves counted tabs there, and moves only those off the stock', () => {
    const op = profile([ell], { tabs: { count: 6, width: 5, thickness: 2 } })
    const plain = resolveProfileTabs(op, bar)
    const r = resolveProfileTabs(first(withTabHolds([op], bar, port)), bar)
    // 16.3, 49, 81.7 (back), 114.3, 147 (inside the leg), 179.7
    expect(plain.moved).toContain(4)
    expect(r.moved).toEqual([1, 2])
    expect(r.centres[4]).toBe(plain.nominal[4])
    expect(r.unheld).toEqual([])
  })

  it('reads the same on the opposite face, mirrored', () => {
    // the bottom's frame turns v round: the L as seen from below
    const flip = (l: Loop) =>
      loop(...[...l.elements].reverse().map((e): Vec2 => [e.a[0], 40 - e.a[1]]))
    const op = profile([flip(ell)], { direction: '-z', tabs: at(60, 90) })
    const chain = profileChain(op).chain
    const cut = (tabs: Profile['tabs']) => first(withTabHolds([{ ...op, tabs }], bar, port))
    const r = resolveProfileTabs(cut({ count: 12, width: 5, thickness: 2 }), bar)
    expect(r.unheld).toEqual([])
    for (const s of r.centres) {
      const [, v] = chainPointAt(chain, s, true).unwrap().point
      expect(v > 1.5 && v < 38.5).toBe(true)
    }
  })

  it('changes nothing where the rectangle’s rule is right', () => {
    const plain = profile([box(50, 10, 90, 30)], { tabs: { count: 4, width: 5, thickness: 2 } })
    expect(first(withTabHolds([plain], bar, port))).toBe(plain)
    const flush = profile([box(50, 1, 90, 39)], { tabs: { count: 4, width: 5, thickness: 2 } })
    expect(first(withTabHolds([flush], bar, port))).toBe(flush)
    // a strip exactly as wide as nothing still counts (D40)
    const tight = profile([box(50, 3.5, 90, 39)], { tabs: at(20) })
    expect(first(withTabHolds([tight], bar, port))).toBe(tight)
  })
})

describe('loose scrap still holds nothing', () => {
  const op = profile([ell], { tabs: inside })

  it('cut off by another through cut', () => {
    // a line across the scrap at u 60: right of it nothing holds, left of it the bar's end does
    expect(loose([op, line1([60, -5], [60, 27])])).toEqual([2, 3, 4])
    // along the leg's end the whole pocket goes
    expect(loose([op, line1([28, -5], [28, 41])])).toEqual([0, 1, 2, 3, 4])
    // a line that ends short of the slot leaves it joined
    expect(loose([op, line1([60, -5], [60, 15])])).toEqual([])
    // a blind groove cuts nothing off
    const { through: _, ...blind } = line1([60, -5], [60, 27]) as Extract<
      OperationGeometry,
      { kind: 'line' }
    >
    expect(loose([op, { ...blind, depth: { start: 5, end: 5 } }])).toEqual([])
    // the same line cut from the opposite face
    expect(loose([op, { ...line1([60, 45], [60, 13]), direction: '-z' }])).toEqual([2, 3, 4])
  })

  it('cut off by a row of holes and a through pocket', () => {
    const hole = (v: number): OperationGeometry => ({
      kind: 'drilling',
      id: `drilling${v}`,
      onZ: 0,
      center: [60, v],
      diameter: 6,
      bottom: { kind: 'through' },
    })
    const row = [0, 5.5, 11, 16.5, 22].map(hole)
    expect(loose([op, ...row])).toEqual([2, 3, 4])
    expect(loose([op, ...row.slice(0, 3)])).toEqual([])
    const pocket: OperationGeometry = {
      kind: 'pocket',
      id: 'pocket1',
      onZ: 0,
      shape: {
        center: [60, 13],
        contour: { kind: 'rectangle', length: 4, width: 26, cornerRadius: 0 },
      },
      depth: 10,
      floorRadius: 0,
      through: true,
    }
    expect(loose([op, pocket])).toEqual([2, 3, 4])
  })

  it('joined by less than the thinnest web, or by nothing', () => {
    /** A U whose mouth, `gap` wide between its lips, opens to the left. */
    const mouth = (gap: number) =>
      loop(
        [40, 2],
        [90, 2],
        [90, 38],
        [40, 38],
        [40, 20 + gap / 2],
        [44, 20 + gap / 2],
        [44, 32],
        [80, 32],
        [80, 8],
        [44, 8],
        [44, 20 - gap / 2],
        [40, 20 - gap / 2],
      )
    const tab = (gap: number) => {
      const lip = 20 - gap / 2
      const before = 50 + 36 + 50 + (18 - gap / 2) + 4 + (32 - 20 - gap / 2) + 36
      return { tabs: at(before + 12), lip }
    }
    const run = (gap: number) => loose([profile([mouth(gap)], { tabs: tab(gap).tabs })])
    // the slots leave gap − 7 of stock in the mouth; the web asked for is 1.75
    expect(run(12)).toEqual([])
    expect(run(8)).toEqual([0])
    // the slots meet: a slug
    expect(run(6)).toEqual([0])
  })

  it('where the slot runs off every side', () => {
    const stock = { length: 64, width: 40, thickness: 10 }
    const small = loop([52, 1], [62, 1], [62, 39], [2, 39], [2, 29], [52, 29])
    const tabs = at(125, 143, 160, 188)
    expect(loose([profile([small], { tabs })], stock)).toEqual([0, 1, 2, 3])
    const counted = profile([small], { tabs: { count: 4, width: 5, thickness: 2 } })
    const r = resolveProfileTabs(first(withTabHolds([counted], stock, port)), stock)
    expect(r.anyHeld).toBe(false)
    expect(r.moved).toEqual([])
  })
})

describe('other outlines', () => {
  /** Three plates across the bar, one slot between neighbours; the middle one is asked. */
  const row = (gap: number, tabs: Profile['tabs'], ends = tabs) => {
    const w = 20
    const plate = (i: number) => box(60 + i * (w + gap), 1, 80 + i * (w + gap), 39)
    return [
      profile([plate(1)], { id: 'middle', tabs }),
      profile([plate(0)], { id: 'left', tabs: ends }),
      profile([plate(2)], { id: 'right', tabs: ends }),
    ]
  }
  // the middles of the right and the left side
  const sides = at(39, 97)

  it('hold through a neighbour’s own tabs, and not without them', () => {
    // one shared slot; and 10 mm between the plates, 3 mm of scrap left between two slots
    for (const gap of [3.5, 10]) {
      expect(loose(row(gap, sides))).toEqual([])
      expect(loose(row(gap, sides, at()))).toEqual([0, 1])
      // only the left neighbour is tabbed
      const [m, l, r] = row(gap, sides) as [Profile, Profile, Profile]
      expect(loose([m, l, { ...r, tabs: at() }])).toEqual([0])
    }
  })

  it('of one profile count like those of others (FR6)', () => {
    const loops = row(10, sides).map((o) => profileChain(o).chain)
    const apart = [loops[1]!, loops[0]!, loops[2]!]
    const all = (own: number[]) => apart.flatMap((_, i) => own.map((s) => s + i * 116))
    const op = first(withTabHolds([profile(apart, { tabs: at(...all([39, 97])) })], bar, port))
    expect(profileOutlines(op).map((v) => resolveProfileTabs(v, bar).unheld)).toEqual([[], [], []])
    // without tabs on the outer two the middle one is loose
    const mid = first(withTabHolds([profile(apart, { tabs: at(155, 213) })], bar, port))
    expect(resolveProfileTabs(profileOutlines(mid)[1]!, bar).unheld).toEqual([0, 1])
  })

  it('a part inside an opening holds on the slug only when the slug has tabs', () => {
    const plate = { length: 200, width: 120, thickness: 10 }
    const part = profile([box(80, 40, 120, 80)], { tabs: at(20, 60) })
    const opening = (tabs: Profile['tabs']) =>
      profile([box(50, 20, 150, 100)], { id: 'opening', side: 'inside', tabs })
    expect(loose([part, opening(at())], plate)).toEqual([0, 1])
    expect(loose([part, opening(at(50, 230))], plate)).toEqual([])
  })
})

it('keeps the stretches with a cut size (FR1), over a round loop too', () => {
  const op = profile([ell], { tabs: inside })
  const held = first(withTabHolds([op], bar, port))
  const bigger = withHoldsOf(profile([ell], { tabs: inside }), held)
  expect(resolveProfileTabs(bigger, bar).unheld).toEqual([])
  expect(withHoldsOf(op, op)).toBe(op)
  // a disc in the bar: only its left and right hold
  const c: Vec2 = [100, 20]
  const disc: Loop = { elements: [arc([100, 1.5], [100, 1.5], c, true)] }
  const quarter = (Math.PI * 18.5) / 2
  const tabs = at(quarter, 2 * quarter, 3 * quarter)
  expect(loose([profile([disc], { tabs })])).toEqual([1])
})
