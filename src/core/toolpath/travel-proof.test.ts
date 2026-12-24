// @module-tag heavy
// DF1390: a travel hit of the material check's 0.5 mm field is dropped only when the moves
// themselves prove that nothing stands under the whole tool. Real contacts stay refused.
// Doc: docs/modes/safe-links.md#cells-cut-by-two-passes-df1390
import { describe, expect, it } from 'vitest'
import { expectOk } from '../../shared/testing/result'
import { materialCheck, materialField, type MaterialHit } from './material-check'
import type { Move, Toolpath, ToolpathTool, Vec3 } from './model'
import { CutHistory, markUnknown, type StockHistory } from './rim-check'

const flat = (diameter: number, cornerRadius = 0): ToolpathTool => ({
  id: `f${diameter}`,
  type: cornerRadius > 0 ? 'ballEndMill' : 'flatEndMill',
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
const rapid = (x: number, y: number, z: number, role: 'traverse' | 'approach' = 'traverse') =>
  ({ kind: 'rapid', to: [x, y, z], role }) as Move
const path = (moves: Move[]): Toolpath =>
  ({ passes: [{ kind: 'rough', moves }] }) as unknown as Toolpath

/** A pass along X at `y`, from X 20 to 80. */
const pass = (y: number, z = -4, to = 80): Move[] => [
  rapid(20, y, 5),
  line(20, y, z),
  line(to, y, z),
  rapid(to, y, 5),
]
/** Over, and down at rapid to 0.5 mm over `z` at `y`. */
const down = (y: number, z = -4): Move[] => [rapid(50, y, 5), rapid(50, y, z + 0.5, 'approach')]

/** The travel hit of `moves` over the 100 × 60 stock, `before` cut by an earlier setup. */
function hit(
  moves: Move[],
  o: {
    tool?: ToolpathTool
    before?: readonly { tool: ToolpathTool; moves: Move[] }[]
    unknown?: number[]
    history?: false
    raw?: number
  } = {},
): MaterialHit | undefined {
  const { tool = mill, before = [] } = o
  const field = materialField([100, 60], [0, 0], [path(moves)], 5)
  if (o.raw !== undefined) field.raw = { off: o.raw } as never
  const cuts = new CutHistory()
  for (const b of before) {
    field.cut(b.tool, undefined, b.moves, -Infinity)
    cuts.add(b.tool, undefined, b.moves)
  }
  const history: StockHistory = { stock: { from: [0, 0], to: [100, 60] }, cuts }
  if (o.unknown !== undefined) markUnknown(field, history, Int32Array.from(o.unknown))
  const r = expectOk(
    materialCheck(field, [{ tool, toolpath: path(moves) }], o.history === false ? {} : { history }),
  )
  return r.hits.find((h) => h.kind === 'travel')
}

describe('a cell cut by two passes that each take a part of it (DF1390)', () => {
  // the first takes Y 17.2 … 23.2, the second from 23.1: the cell 23 … 23.5 is gone, and the field
  // holds it at Z 0
  const both = [...pass(20.2), ...pass(26.1)]

  it('is no stock in the way: down, across and slanted', () => {
    expect(hit([...both, ...down(23.2)], { history: false })).toMatchObject({ material: 0 })
    expect(hit([...both, ...down(23.2)])).toBeUndefined()
    const at = [...both, rapid(30, 23.2, 5), rapid(30, 23.2, -2.5, 'approach')]
    expect(hit([...at, rapid(70, 23.2, -2.5)])).toBeUndefined()
    expect(hit([...at, rapid(70, 23.2, 1)])).toBeUndefined()
  })

  it('also when an earlier tile or setup cut it, or two tools did', () => {
    const own = [rapid(50, 23.2, 5), rapid(50, 23.2, -3.5, 'approach')]
    expect(hit(own, { before: [{ tool: mill, moves: both }] })).toBeUndefined()
    const two = [
      { tool: mill, moves: pass(20.2) },
      { tool: flat(4), moves: pass(25.1) },
      { tool: flat(4), moves: pass(27) },
    ]
    expect(hit(own, { before: two })).toBeUndefined()
  })

  it('each level counts at its own depth, with the margin', () => {
    // the second only 2 mm deep
    const step = [...pass(20.2), ...pass(26.1, -2)]
    expect(hit([...step, ...down(23.2)])).toMatchObject({ kind: 'travel' })
    expect(hit([...step, ...down(23.2, -2)])).toBeUndefined()
    // 0.4 mm over it: less than an approach keeps
    expect(hit([...step, ...down(23.2, -2.1)])).toMatchObject({ kind: 'travel' })
  })

  it('holds with an uneven raw top, which is gone there too', () => {
    expect(hit([...both, ...down(23.2)], { raw: 0.8 })).toBeUndefined()
    expect(hit([...both, ...down(28)], { raw: 0.8 })).toBeDefined()
  })
})

describe('stock that stands stays refused (DF1390)', () => {
  it.each<[string, Move[]]>([
    ['a wall', [...pass(20.2), ...pass(26.1), ...down(28)]],
    ['a rib of 0.3 mm between two passes', [...pass(20.2), ...pass(26.5), ...down(23.3)]],
    ['a sliver of 0.05 mm', [...pass(20.2), ...pass(26.25), ...down(23.2)]],
    // thinner than a proof can tell
    ['a sliver of 0.01 mm', [...pass(20.2), ...pass(26.21), ...down(23.2)]],
    ['two passes that only just touch', [...pass(20.2), ...pass(26.2), ...down(23.2)]],
    [
      'a rib that starts on the way',
      [
        ...[...pass(20.2), ...pass(26.1, -4, 60)],
        ...[rapid(30, 23.2, 5), rapid(30, 23.2, -2.5, 'approach')],
        rapid(75, 23.2, -2.5),
      ],
    ],
  ])('%s', (_, moves) => {
    // at the move meant, the last one
    expect(hit(moves)).toMatchObject({ kind: 'travel', material: 0 })
    expect(hit(moves.slice(0, -1))).toBeUndefined()
  })

  it('stock at the edge of the tool, past where the field is read', () => {
    // Y 19.2 … 27.1 is gone in two parts; the 6 mm tool reaches 3 mm to either side
    const small = flat(4)
    const before = [{ tool: small, moves: [...pass(21.2), ...pass(25.1)] }]
    const at = (y: number) => hit([rapid(50, y, 5), rapid(50, y, -3.5, 'approach')], { before })
    expect(at(24)).toBeUndefined()
    expect(at(24.3)).toMatchObject({ kind: 'travel' })
  })

  it('a cusp between two passes of a ball end mill', () => {
    const cusp = [...pass(20.2), ...pass(26.1), ...down(23.15)]
    expect(hit(cusp, { tool: flat(6, 3) })).toMatchObject({ kind: 'travel' })
  })

  it('an uneven raw top nothing has cut, at and over Z 0', () => {
    // up to 0.8 mm over Z 0; far from both passes, and from the one before it
    for (const z of [0.1, 0.5, 0.9]) {
      const moves = [...pass(20.2), rapid(50, 40, 5), rapid(50, 40, z, 'approach')]
      expect(hit(moves, { raw: 0.8 }), `Z ${z}`).toMatchObject({ kind: 'travel' })
    }
  })

  it('a place an earlier run cut, where no moves tell', () => {
    const moves = [...pass(20.2), ...pass(26.1), ...down(23.2)]
    // the cell at X 50, Y 23
    expect(hit(moves, { unknown: [100, 46] })).toMatchObject({ kind: 'travel' })
    expect(hit(moves, { unknown: [150, 46] })).toBeUndefined()
  })
})

// ── Against an oracle that knows only discs ──────────────────────────────────────────────────

interface Seg {
  readonly a: Vec3
  readonly b: Vec3
  readonly r: number
}
/** How low the disc of `c` ever stood over a place; ∞: never. */
function lowestOver(c: Seg, x: number, y: number): number {
  const n = c.a[2] === c.b[2] ? 48 : 240
  let z = Infinity
  for (let k = 0; k <= n; k++) {
    const at = (i: 0 | 1 | 2) => c.a[i] + ((c.b[i] - c.a[i]) * k) / n
    if (at(2) < z && Math.hypot(x - at(0), y - at(1)) <= c.r) z = at(2)
  }
  return z
}
/** The deepest a flat tool at `at` stands in the stock (its top at `raw`), read every 0.08 mm. */
function contact(cuts: readonly Seg[], at: Vec3, r: number, raw: number): number {
  let deep = 0
  for (let x = at[0] - r; x <= at[0] + r; x += 0.08)
    for (let y = at[1] - r; y <= at[1] + r; y += 0.08) {
      if (Math.hypot(x - at[0], y - at[1]) > r - 0.05) continue
      deep = Math.max(deep, Math.min(raw, ...cuts.map((c) => lowestOver(c, x, y))) - at[2])
    }
  return deep
}
/** A repeatable random number in 0 … 1. */
function random(seed: number): () => number {
  let s = seed
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0
    return s / 2 ** 32
  }
}

it('drops no hit where a disc oracle finds stock, and some where it finds none', () => {
  const next = random(1390)
  let dropped = 0
  let kept = 0
  for (let n = 0; n < 300; n++) {
    const tool = flat(next() < 0.5 ? 6 : 4)
    const r = tool.diameter / 2
    const turn = next() * Math.PI
    const [ux, uy] = [Math.cos(turn), Math.sin(turn)]
    const [cx, cy] = [40 + 20 * next(), 25 + 10 * next()]
    // rows about a tool apart: some overlap, some leave a rib
    const step = 2 * r * (0.88 + 0.16 * next())
    const cuts: Seg[] = []
    const moves: Move[] = []
    for (const k of [-1, 0, 1]) {
      const off = k * step + (next() - 0.5) * 0.1
      const z = next() < 0.8 ? -4 : -2
      // some climb to the face on the way
      const rise = next() < 0.8 ? 0 : 4 * next()
      const p = (s: number): Vec3 => [
        cx + s * ux - off * uy,
        cy + s * uy + off * ux,
        z + (rise * (s + 12)) / 24,
      ]
      const [a, b] = [p(-12), p(12)]
      cuts.push({ a, b, r })
      moves.push(rapid(a[0], a[1], 5), line(...a), line(...b), rapid(b[0], b[1], 5))
    }
    const off = (next() - 0.5) * step
    const raw = next() < 0.7 ? 0 : 0.8
    const low = next() < 0.6 ? -3.5 : 4 * next() - 3.2
    const at: Vec3 = [cx - off * uy, cy + off * ux, low]
    moves.push(rapid(at[0], at[1], 5), rapid(...at, 'approach'))
    const o = raw === 0 ? { tool } : { tool, raw }
    if (hit(moves, { ...o, history: false }) === undefined) continue
    if (hit(moves, o) !== undefined) {
      kept++
      continue
    }
    dropped++
    expect(contact(cuts, at, r, raw), `case ${n}`).toBeLessThanOrEqual(0.05)
  }
  expect(dropped).toBeGreaterThan(20)
  expect(kept).toBeGreaterThan(20)
})
