// DF1388: rapids into stock at the tool's edge, asked against the moves themselves.
// Doc: docs/modes/safe-links.md#rapids-at-the-tools-edge-df1388
import { describe, expect, it } from 'vitest'
import { expectOk } from '../../shared/testing/result'
import { finish } from '../workers/steps'
import { checkingMaterial, materialField } from './material-check'
import type { Move, Toolpath, ToolpathTool, Vec3 } from './model'
import { CutHistory, markUnknown, rimContact, type StockHistory } from './rim-check'

const flat = (diameter: number, cornerRadius = 0): ToolpathTool => ({
  id: `f${diameter}`,
  type: 'flatEndMill',
  diameter,
  cornerRadius,
  fluteLength: 30,
})
const mill = flat(6)
const line = (x: number, y: number, z: number): Move => ({
  kind: 'line',
  to: [x, y, z],
  feed: 500,
  role: 'cut',
})
const rapid = (x: number, y: number, z: number): Move => ({
  kind: 'rapid',
  to: [x, y, z],
  role: 'traverse',
})
const path = (moves: Move[]): Toolpath =>
  ({ passes: [{ kind: 'rough', moves }] }) as unknown as Toolpath

/** The 100 × 60 stock after `moves` of `tool`, 20 mm thick with `below` cut from the other face. */
function cut(tool: ToolpathTool, moves: Move[], below: Move[] = []) {
  const under = { thickness: 20, cuts: [{ tool, toolpath: path(below) }] }
  const field = materialField(
    [100, 60],
    [0, 0],
    [path(moves)],
    tool.diameter / 2,
    undefined,
    below.length === 0 ? undefined : under,
  )
  const cuts = new CutHistory()
  field.cut(tool, undefined, moves, -Infinity)
  cuts.add(tool, undefined, moves)
  const history: StockHistory = { stock: { from: [0, 0], to: [100, 60] }, cuts }
  if (below.length === 0) return { field, history }
  const from = new CutHistory()
  from.add(tool, undefined, below)
  return { field, history: { ...history, below: { cuts: from, thickness: 20 } } }
}
/** How deep the edge of `tool` goes in on a rapid from `from` to `to`, or what else is said. */
const depth = (
  { field, history }: ReturnType<typeof cut>,
  from: Vec3 | undefined,
  to: Vec3,
  tool = mill,
) => {
  const c = rimContact(field, history, tool, from, to)
  return c === undefined || c === 'unknown' ? c : Number(c.depth.toFixed(3))
}

const groove: Move[] = [rapid(20, 30, 5), line(20, 30, -4), line(80, 30, -4)]

describe('rapids at the edge of the tool (DF1388)', () => {
  const g = cut(mill, groove)

  it('a rapid down between the walls it cut is clear, 0.1 mm beside them it is not', () => {
    expect(depth(g, [50, 30, 5], [50, 30, -4])).toBeUndefined()
    expect(depth(g, [50, 30.1, 5], [50, 30.1, -4])).toBe(4)
    expect(depth(g, [50, 30.1, 5], [50, 30.1, -2.5])).toBe(2.5)
  })

  it('says where the tool and the stock are', () => {
    const c = rimContact(g.field, g.history, mill, [50, 30.2, 5], [50, 30.2, -4])
    expect(c).toMatchObject({ at: [50, 30.2, -4], material: 0 })
    if (c === undefined || c === 'unknown') return
    expect(c.place[1]).toBeGreaterThan(33)
  })

  it('a low crossing along the groove is clear, one that leaves it is not', () => {
    expect(depth(g, [20, 30, -4], [80, 30, -4])).toBeUndefined()
    expect(depth(g, [20, 30, -3], [80, 30.2, -3])).toBe(3)
    // clear at both ends, a rib between
    const two = cut(mill, [...groove, rapid(80, 30, 5), rapid(20, 40, 5), line(20, 40, -4)])
    expect(depth(two, [20, 40, -4], [20, 30, -4])).toBe(4)
  })

  it('on a slant the front of the tool counts too, up or down', () => {
    // out of the groove across its wall: the front meets the wall at once, the sides 3 mm on
    expect(depth(g, [50, 30, -4], [50, 40, 4])).toBeGreaterThan(3.8)
    // into it: over the wall the back is the last to leave it
    expect(depth(g, [50, 40, 4], [50, 30, -4])).toBeGreaterThan(3.8)
    // along it, clear
    expect(depth(g, [25, 30, -4], [75, 30, 4])).toBeUndefined()
  })

  it('a rapid straight up or over the stock is not asked, stock beside the blank is none', () => {
    expect(depth(g, [50, 33, -4], [50, 33, 5])).toBeUndefined()
    expect(depth(g, [10, 10, 0], [90, 50, 0])).toBeUndefined()
    expect(depth(g, [50, -3, 5], [50, -3, -10])).toBeUndefined()
    expect(depth(g, [50, -2.8, 5], [50, -2.8, -10])).toBe(10)
  })

  it('follows arcs, slopes and a ball’s round end', () => {
    const ring: Move[] = [
      rapid(60, 30, 5),
      line(60, 30, -3),
      { kind: 'arc', to: [60, 30, -3], center: [50, 30], cw: false, feed: 500, role: 'cut' },
    ]
    const r = cut(mill, ring)
    const at = (a: number, off: number): Vec3 => [
      50 + (10 + off) * Math.cos(a),
      30 + (10 + off) * Math.sin(a),
      -3,
    ]
    for (const a of [0.3, 1.7, 4]) {
      expect(depth(r, undefined, at(a, 0))).toBeUndefined()
      expect(depth(r, undefined, at(a, 0.1))).toBe(3)
    }
    const slope = cut(mill, [rapid(20, 30, 5), line(20, 30, 0), line(60, 30, -8)])
    // over the slope's end the whole tool stood at its depth; before it the stock rises
    expect(depth(slope, undefined, [60, 30, -8])).toBeUndefined()
    expect(depth(slope, undefined, [40, 30, -4])).toBeUndefined()
    expect(depth(slope, undefined, [40, 30, -7])).toBeGreaterThan(2)
    const ball: ToolpathTool = { ...flat(6, 3), type: 'ballEndMill' }
    const b = cut(ball, groove)
    expect(depth(b, undefined, [50, 30, -4], ball)).toBeUndefined()
    expect(depth(b, undefined, [50, 30, -4], flat(6))).toBeGreaterThan(2)
  })

  it('knows the air an opposite setup left below', () => {
    const under = cut(mill, groove, [rapid(20, 30.5, 5), line(20, 30.5, -16), line(80, 30.5, -16)])
    // Z −4 here is where the cut from the other face ends
    expect(depth(under, undefined, [50, 30.2, -4])).toBe(4)
    const through = cut(mill, groove, [rapid(20, 31, 5), line(20, 31, -20), line(80, 31, -20)])
    expect(depth(through, undefined, [50, 30.5, -4])).toBeUndefined()
  })

  it('says nothing where the stock is not known from moves', () => {
    const { field, history } = cut(mill, groove)
    // the cell at X 50, Y 33
    markUnknown(field, history, Int32Array.from([100, 66]))
    expect(depth({ field, history }, undefined, [70, 30.1, -4])).toBe(4)
    // the whole contact lies within 1 mm of it
    const near = cut(flat(1), [rapid(48, 33, 5), line(48, 33, -4), line(52, 33, -4)])
    markUnknown(near.field, near.history, Int32Array.from([100, 67]))
    expect(depth(near, undefined, [50.2, 33.1, -4], flat(1))).toBe('unknown')
  })

  it('the material check reports the deepest per operation, and one clear of stock none', () => {
    const { field, history } = cut(mill, [])
    const op = (moves: Move[]) => ({ tool: mill, toolpath: path(moves) })
    const r = expectOk(
      finish(
        checkingMaterial(
          field,
          [
            op([...groove, rapid(80, 30, 5), rapid(50, 30, 5), rapid(50, 30, -3)]),
            op([rapid(50, 30.2, 5), rapid(50, 30.2, -1), rapid(50, 30.2, 5), rapid(50, 30.2, -3)]),
          ],
          { history },
        ),
      ),
    )
    expect(r.hits).toMatchObject([
      { index: 1, kind: 'travel', rapid: true, at: [50, 30.2, -3], rim: { depth: 3, moves: 2 } },
    ])
    expect(r.rims).toEqual({ unknown: [] })
  })

  it('a drilling cycle’s own rapids run in its hole', () => {
    const { field, history } = cut(mill, [])
    const drill: Move = {
      kind: 'drill',
      at: [50, 30],
      top: 0,
      bottom: -12,
      retract: 2,
      cycle: 'peck',
      peck: 3,
      feed: 100,
      role: 'drill',
    } as Move
    const op = { tool: mill, toolpath: path([rapid(50, 30, 5), drill]) }
    const r = expectOk(finish(checkingMaterial(field, [op], { history })))
    expect(r.hits).toEqual([])
    expect(r.rims).toEqual({ unknown: [] })
  })

  it('the shank of a V-bit at its edge is refused, its listed flutes and a sliver are not (DF1418)', () => {
    // a wall of 4 mm beside the groove; the V-bit's edge reaches `into` mm into it
    const { field, history } = cut(mill, groove)
    const hits = (fluteLength: number, into: number, z = -4) => {
      const vbit: ToolpathTool = {
        id: 'v',
        type: 'chamferMill',
        diameter: 4,
        cornerRadius: 0,
        tipDiameter: 0,
        angle: 90,
        fluteLength,
      }
      const y = 31 + into
      const op = { tool: vbit, toolpath: path([rapid(30, y, 5), line(30, y, z), line(60, y, z)]) }
      const fresh = { stock: history.stock, cuts: new CutHistory() }
      fresh.cuts.add(mill, undefined, groove)
      const r = expectOk(finish(checkingMaterial(field.copy(), [op], { history: fresh })))
      return r.hits.map((h) => [h.kind, h.material])
    }
    // the cone is 2 mm high: from there on it is the shank, 2 mm deep in the wall
    expect(hits(2.83, 0.4)).toEqual([['cut', 0]])
    // 5.2 mm of cutting edge reach 2.37 mm above the cone
    expect(hits(5.2, 0.4)).toEqual([])
    // nothing at the last 0.05 mm of the radius, nor under 0.1 mm of height
    expect(hits(2.83, 0.03)).toEqual([])
    expect(hits(2.83, 0.4, -2.08)).toEqual([])
    expect(hits(2.83, 0.4, -2.2)).toEqual([['cut', 0]])
  })

  // Doc: docs/modes/safe-links.md#the-shank-of-an-end-mill-df1436
  describe('the shank of an end mill at its edge (DF1436)', () => {
    /** Hits of a Ø 4 mill with `flutes` whose edge goes `into` mm into the 4 mm wall of the groove. */
    const hits = (
      into: number,
      { flutes = 2, shank = 2, moves }: { flutes?: number; shank?: number; moves?: Move[] } = {},
    ) => {
      const { field, history } = cut(mill, groove)
      const y = 31 + into
      const own = moves ?? [rapid(30, y, 5), line(30, y, -4), line(60, y, -4)]
      const tool = { ...flat(4), fluteLength: flutes }
      const ops = [{ tool, shank, toolpath: path(own) }]
      return expectOk(finish(checkingMaterial(field, ops, { history }))).hits
    }

    it('as wide as the cutter: metal it stands in is a contact, a wall it touches is none', () => {
      expect(hits(0.4)).toMatchObject([{ kind: 'cut', material: 0, limit: -2, flutes: 2 }])
      expect(hits(0)).toEqual([])
      expect(hits(0.03)).toEqual([])
      // the flutes reach over the stock
      expect(hits(0.4, { flutes: 4 })).toEqual([])
    })

    it('narrower: only what reaches in as far as the shank', () => {
      expect(hits(0.4, { shank: 1.5 })).toEqual([])
      expect(hits(0.8, { shank: 1.5 })).toHaveLength(1)
    })

    it('a wall cut in levels no deeper than the flutes is only touched', () => {
      const y = 31.4
      const levels = [-1.5, -3, -4].flatMap((z) => [line(30, y, z), line(60, y, z), line(30, y, z)])
      expect(hits(0.4, { moves: [rapid(30, y, 5), ...levels] })).toEqual([])
    })

    it('a ball needs flutes for its radius and a level: the level above is narrower', () => {
      const ball: ToolpathTool = { ...flat(4, 2), type: 'ballEndMill' }
      const levels = [-1.2, -2.4, -3.6].flatMap((z) => [
        line(30, 30, z),
        line(60, 30, z),
        line(30, 30, z),
      ])
      const contacts = (fluteLength: number, shank: number) => {
        const { field, history } = cut(mill, [])
        const toolpath = path([rapid(30, 30, 5), ...levels])
        const ops = [{ tool: { ...ball, fluteLength }, shank, toolpath }]
        return expectOk(finish(checkingMaterial(field, ops, { history }))).hits.length
      }
      expect(contacts(2, 2)).toBe(1)
      expect(contacts(3.2, 2)).toBe(0)
      expect(contacts(2, 1.5)).toBe(0)
    })

    it('straight down beside a wall it meets it too', () => {
      const down = [rapid(30, 31.4, 5), line(30, 31.4, -4)]
      expect(hits(0.4, { moves: down })).toHaveLength(1)
      expect(hits(0, { moves: [rapid(30, 31, 5), line(30, 31, -4)] })).toEqual([])
    })
  })
})
