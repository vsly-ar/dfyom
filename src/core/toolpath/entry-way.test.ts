// The way into an operation (hardening DF1389): its first move is read from where the program's
// operation before ended, by the material check and the travel pass alike.
// Doc: docs/modes/safe-links.md#the-way-into-an-operation-df1389
import { NO_CLASS_STATS } from './stats'
import { describe, expect, it } from 'vitest'
import { planLinks, type LinkOperation, type LinkSettings } from './links'
import { materialCheck, materialField, type MaterialOperation } from './material-check'
import type { FeedRole, Move, Toolpath, Vec3 } from './model'
import { expectOk } from '../../shared/testing/result'
import { moveEnd } from './stats'
import { endMill } from './testing/fixtures'
import { Heightmap, samples } from './testing/oracles'

const D6 = endMill(6)
const OTHER = { ...endMill(6), id: 'other' }
const STOCK: [number, number] = [120, 40]
const HEIGHTS = { clearance: 10, margin: 2 }

const rapid = (to: Vec3, role: 'approach' | 'retract' | 'traverse' = 'traverse'): Move => ({
  kind: 'rapid',
  to,
  role,
})
const line = (to: Vec3, role: FeedRole = 'cut'): Move => ({ kind: 'line', to, feed: 1000, role })

function toolpath(id: string, moves: Move[], tool = D6.id): Toolpath {
  return {
    planOperationId: id,
    tool,
    spindleSpeed: 18000,
    passes: [{ kind: 'rough', moves }],
    stats: { cutLength: 0, rapidLength: 0, estimatedSeconds: 0, byClass: NO_CLASS_STATS },
  }
}

/** A slot 20 mm long from `x`, cut to `z`, after the moves `head`; it ends at the height `up`. */
const pocket = (x: number, z: number, head: Move[], up = 10): Move[] => [
  ...head,
  line([x, 20, z], 'plunge'),
  line([x + 20, 20, z]),
  rapid([x + 20, 20, up], 'retract'),
]
const entry = (x: number, clearance = 10, down = 1): Move[] => [
  rapid([x, 20, clearance]),
  rapid([x, 20, down], 'approach'),
]

/** The travel hits of the program, with the entry heights unless `heights` is undefined. */
function hitsOf(ops: readonly MaterialOperation[], heights: typeof HEIGHTS | undefined = HEIGHTS) {
  const field = materialField(
    STOCK,
    [0, 0],
    ops.map((o) => o.toolpath),
    3,
  )
  const check = expectOk(materialCheck(field, ops, heights === undefined ? {} : { entry: heights }))
  return check.hits.filter((h) => h.kind === 'travel')
}

const SETTINGS: LinkSettings = {
  retraction: 'full',
  ...HEIGHTS,
  stock: [120, 40, 20],
  rates: [5000, 5000, 1000],
}
const linkOp = (tp: Toolpath, extra: Partial<LinkOperation> = {}): LinkOperation => ({
  toolpath: tp,
  tool: D6,
  pauseBefore: false,
  ...extra,
})

describe('the way into an operation (DF1389)', () => {
  // the first pocket ends at `up`; the last one is started twice: its floor is open already
  const first = toolpath('a', pocket(10, -3, entry(10)))
  const middle = toolpath('b', pocket(50, -3, entry(50)))
  const deep = toolpath('c', pocket(90, -8, entry(90)))
  const wrong = toolpath('d', pocket(90, -9, [rapid([95, 20, -7], 'approach')]))
  const program: MaterialOperation[] = [
    { tool: D6, toolpath: deep },
    { tool: D6, toolpath: first },
    { tool: D6, toolpath: middle, skip: true },
    { tool: D6, toolpath: wrong },
  ]

  it('a wrong link on a slant through the stock to an open floor is a hit', () => {
    const hits = hitsOf(program)
    expect(hits).toHaveLength(1)
    expect(hits[0]).toMatchObject({ index: 3, rapid: true, at: [95, 20, -7] })
    expect(hits[0]!.material).toBeCloseTo(0, 6)
  })

  it('a level link below the top of the stock is a hit, over it with the margin none', () => {
    const at = (z: number) =>
      hitsOf([
        { tool: D6, toolpath: toolpath('a', pocket(10, -3, entry(10), z)) },
        {
          tool: D6,
          toolpath: toolpath('b', pocket(60, -3, [rapid([60, 20, z]), ...entry(60).slice(1)])),
        },
      ])
    expect(at(-1)).toHaveLength(1)
    expect(at(0.7)).toHaveLength(1)
    expect(at(2)).toEqual([])
  })

  it('keeps the margin the links promise: the retract height where it is less than 1 mm', () => {
    const ops = (z: number): MaterialOperation[] => [
      { tool: D6, toolpath: toolpath('a', pocket(10, -3, entry(10), z)) },
      { tool: D6, toolpath: toolpath('b', pocket(60, -3, [rapid([60, 20, z])])) },
    ]
    expect(hitsOf(ops(0.6), { clearance: 10, margin: 0.6 })).toEqual([])
    expect(hitsOf(ops(0.6), { clearance: 10, margin: 2 })).toHaveLength(1)
    // level at the clearance height, which is the user's: only what it would touch
    expect(hitsOf(ops(0.6), { clearance: 0.6, margin: 2 })).toEqual([])
    expect(hitsOf(ops(-0.5), { clearance: -0.5, margin: 2 })).toHaveLength(1)
  })

  it('after a tool change X and Y are unknown: only a rapid at the clearance height is safe', () => {
    const second = (head: Move[]): MaterialOperation[] => [
      { tool: D6, toolpath: deep },
      { tool: OTHER, toolpath: toolpath('d', pocket(90, -9, head), 'other') },
    ]
    expect(hitsOf(second([rapid([95, 20, -7], 'approach')]))).toHaveLength(1)
    expect(hitsOf(second([rapid([95, 20, 10]), rapid([95, 20, -7], 'approach')]))).toEqual([])
  })

  it('a first move that is fed cuts from where the tool is', () => {
    // from the end of the first slot (X 30) on: what it cuts on the way is gone for the rapid after
    const fed = toolpath('b', [
      line([60, 20, -3]),
      rapid([60, 20, -1], 'retract'),
      rapid([40, 20, -1]),
      rapid([40, 20, 10], 'retract'),
    ])
    const start = toolpath('a', pocket(10, -3, entry(10), -3))
    expect(
      hitsOf([
        { tool: D6, toolpath: start },
        { tool: D6, toolpath: fed },
      ]),
    ).toEqual([])
    // a new tool may come from anywhere
    expect(
      hitsOf([
        { tool: D6, toolpath: start },
        { tool: OTHER, toolpath: fed },
      ]),
    ).toHaveLength(1)
  })

  it('the travel pass takes such an entry by the clearance height, and the check agrees', () => {
    const ops = [
      linkOp(deep),
      linkOp(first),
      linkOp(middle, { cut: true }),
      linkOp(wrong, { unchecked: false }),
    ]
    const out = planLinks(ops, SETTINGS)
    expect(out.collisions).toEqual([])
    expect(out.raised.map((r) => [r.index, r.level])).toEqual([[3, 10]])
    expect(out.toolpaths[3]!.passes[0]!.moves.slice(0, 2)).toEqual([
      rapid([95, 20, 10]),
      rapid([95, 20, -7], 'approach'),
    ])
    expect(hitsOf(program.map((o, i) => ({ ...o, toolpath: out.toolpaths[i]! })))).toEqual([])
  })

  it('random programs with operations cut already: no rapid enters stock, none is refused', () => {
    let seed = 1389
    const random = (from: number, to: number) => {
      seed = (seed * 48271) % 2147483647
      return Number((from + (to - from) * (seed / 2147483647)).toFixed(1))
    }
    const refused: string[] = []
    const inStock: string[] = []
    let pairs = 0
    for (let n = 0; n < 40; n++) {
      const margin = random(0.5, 2.5)
      const clearance = Number((margin + random(0.1, 4)).toFixed(1))
      // four slots along X, then some of them deeper, from their floor on; a third is cut already
      const floors: number[] = []
      const ops = Array.from({ length: 8 }, (_, i) => {
        const slot = i < 4 ? i : Math.min(3, Math.floor(random(0, 4)))
        const [x, y] = [8 + 28 * slot, 20]
        const top = floors[slot] ?? 0
        const z = Number((top - random(1, 4)).toFixed(1))
        floors[slot] = z
        const moves = [
          rapid([x, y, clearance]),
          rapid([x, y, Number((top + margin).toFixed(1))], 'approach'),
          line([x, y, z], 'plunge'),
          line([x + 16, y, z]),
          rapid([x + 16, y, clearance], 'retract'),
        ]
        const cut = random(0, 1) < 0.4
        return linkOp(toolpath(`op${i}`, moves), cut ? { cut: true } : {})
      })
      pairs += ops.filter((o, i) => o.cut === true && i > 0 && ops[i - 1]!.cut !== true).length
      const out = planLinks(ops, {
        ...SETTINGS,
        clearance,
        margin,
        clampHeight: 0,
        retraction: 'minimum',
      })
      if (out.collisions.length > 0) refused.push(`${n}: ${JSON.stringify(out.collisions[0])}`)
      const checked = ops.map((o, i) => ({
        tool: D6,
        toolpath: out.toolpaths[i]!,
        ...(o.cut === true ? { skip: true } : {}),
      }))
      for (const h of hitsOf(checked, { clearance, margin })) refused.push(`${n}: ${h.index}`)
      // the replay: a straight line per rapid, over what is cut by then
      const hm = new Heightmap(STOCK[0], STOCK[1], 0.25)
      let at: Vec3 | undefined
      ops.forEach((o, i) => {
        const moves = out.toolpaths[i]!.passes.flatMap((p) => p.moves)
        let from = o.cut === true ? undefined : at
        for (const m of moves) {
          if (m.kind === 'drill') continue
          const to = moveEnd(m)
          for (const p of from === undefined ? [to] : samples({ from, move: m, pass: 0 }, 0.1))
            if (m.kind !== 'rapid') hm.stamp(D6, p)
            else if (o.cut !== true && hm.probeFlat(2.6, p) > 0.01) inStock.push(`${n}: ${i}`)
          from = to
        }
        if (o.cut !== true) at = from
      })
    }
    expect(pairs).toBeGreaterThan(20)
    expect(inStock).toEqual([])
    expect(refused).toEqual([])
  })
})
