// A Line that is cut (DF1198, engraved-patterns.md § Line for cutting) against a simulated stock: the
// slot is cut to its depth and as wide as its flat end mill, nothing beside or below it is touched,
// and no move meets more than the stepdown of uncut material (DF144 `deepCuts`).
// Doc: docs/modes/engraved-patterns.md#line-for-cutting-df1198
import { describe, expect, it } from 'vitest'
import { expectOk } from '../../shared/testing/result'
import { line, type Element } from '../geometry/2d/model'
import type { Shape } from '../geometry/model'
import { generateLine, type LineOperation } from './line'
import type { Toolpath } from './model'
import { endMill, lineInput } from './testing/fixtures'
import { Heightmap } from './testing/oracles'
import { deepCuts } from './testing/region-coverage'

const STOCK = { length: 100, width: 100, thickness: 10 }
const D = 6
const R = D / 2
const tool = endMill(D, 22)

const path = (elements: Element[]): Shape => ({
  center: [0, 0],
  contour: { kind: 'path', path: { elements } },
})

const cut = (elements: Element[], start: number, end = start): LineOperation => ({
  kind: 'line',
  id: 'line1',
  onZ: 0,
  paths: [path(elements)],
  depth: { start, end },
  cutter: { kind: 'flat', diameter: D },
  cut: true,
})

const generate = (op: LineOperation, stepdown = 1) =>
  expectOk(generateLine(lineInput(STOCK, op, tool, {}, { stepdown })))

const points = (tp: Toolpath) =>
  tp.passes.flatMap((p) => p.moves.flatMap((m) => (m.kind === 'drill' ? [] : [m.to])))

/** Where a move goes straight down below the face. */
const plunges = (tp: Toolpath) =>
  points(tp).filter((p, i, all) => {
    const q = all[i - 1]
    return q !== undefined && p[2] < 0 && p[2] < q[2] && Math.hypot(p[0] - q[0], p[1] - q[1]) < 1e-9
  })

const outside = (p: readonly number[]) =>
  p[0]! <= -R || p[0]! >= 100 + R || p[1]! <= -R || p[1]! >= 100 + R

const deep = (tp: Toolpath, stepdown = 1) =>
  deepCuts(tp, tool, STOCK, { stepdown, finishRadial: 0 }, { cell: 0.2 })

/**
 * Cells cut deeper than the design (`floor` at the slot, the face beside it) and cells of the slot
 * left standing; the slot's outer 0.15 mm (the grid) counts for neither.
 */
function compare(
  tp: Toolpath,
  away: (x: number, y: number) => number,
  floor: (x: number) => number,
) {
  const hm = new Heightmap(100, 100, 0.2)
  hm.sweep(tool, tp, 0.2)
  const out = { gouge: 0, leftover: 0 }
  for (let j = 0; j < hm.ny; j++)
    for (let i = 0; i < hm.nx; i++) {
      const [x, y] = hm.center(i, j)
      const z = hm.z[j * hm.nx + i]!
      const d = away(x, y)
      if (d > R + 0.15 ? z < -1e-9 : z < floor(x) - 0.01) out.gouge++
      if (d < R - 0.15 && z > floor(x) + 0.01) out.leftover++
    }
  return out
}

describe('a Line that is cut to a depth (DF1198)', () => {
  it('a slot inside the stock: as wide as the tool, to the depth, ramped in at both ends', () => {
    const tp = generate(cut([line([20, 50], [80, 50])], 3.5))
    const away = (x: number, y: number) => Math.hypot(Math.max(20 - x, 0, x - 80), y - 50)
    expect(compare(tp, away, () => -3.5)).toEqual({ gouge: 0, leftover: 0 })
    expect(deep(tp)).toEqual([])
  })

  it('from edge to edge: enters and leaves outside the stock, start → end and round a bend too', () => {
    const flat = generate(cut([line([0, 50], [100, 50])], 3.5))
    expect(
      compare(
        flat,
        (_, y) => Math.abs(y - 50),
        () => -3.5,
      ),
    ).toEqual({ gouge: 0, leftover: 0 })
    expect(deep(flat)).toEqual([])
    // no plunge over the stock
    for (const p of plunges(flat)) expect(outside(p)).toBe(true)

    const slope = generate(cut([line([0, 50], [100, 50])], 1, 4))
    expect(
      compare(
        slope,
        (_, y) => Math.abs(y - 50),
        (x) => -(1 + 0.03 * x),
      ),
    ).toMatchObject({
      leftover: 0,
    })
    expect(Math.min(...points(slope).map((p) => p[2]))).toBeCloseTo(-4, 9)
    // the leads are level with their end: the floor starts to fall at the edge
    expect(points(slope).filter((p) => p[0] < 0 && p[2] < -1 - 1e-9 && p[2] < 0)).toEqual([])

    const bend = generate(cut([line([50, 0], [50, 50]), line([50, 50], [100, 50])], 2))
    const away = (x: number, y: number) =>
      Math.min(Math.hypot(x - 50, Math.max(0, y - 50)), Math.hypot(Math.max(0, 50 - x), y - 50))
    expect(compare(bend, away, () => -2)).toEqual({ gouge: 0, leftover: 0 })
    for (const p of plunges(bend)) expect(outside(p)).toBe(true)
  })

  it('one end inside the stock: starts at the open end', () => {
    const tp = generate(cut([line([40, 50], [100, 50])], 3))
    const away = (x: number, y: number) => Math.hypot(Math.max(0, 40 - x), y - 50)
    expect(compare(tp, away, () => -3)).toEqual({ gouge: 0, leftover: 0 })
    expect(points(tp)[0]![0]).toBeGreaterThan(100 + R)
    expect(deep(tp)).toEqual([])
  })

  it('an engraved Line of the same depth stays on its path', () => {
    const { cut: _, ...engraved } = cut([line([0, 50], [100, 50])], 3)
    for (const p of points(generate(engraved))) {
      expect(p[0]).toBeGreaterThanOrEqual(0)
      expect(p[0]).toBeLessThanOrEqual(100)
    }
  })
})

/** A counter-clockwise square about `c`. */
const square = (c: readonly [number, number], a: number): Element[] => {
  const [x, y] = c
  const h = a / 2
  const p = [
    [x - h, y - h],
    [x + h, y - h],
    [x + h, y + h],
    [x - h, y + h],
  ] as const
  return p.map((q, i) => line(q, p[(i + 1) % 4]!))
}

describe('a through Cut along shapes (DF1198 LC-2)', () => {
  const region = (elements: Element[]): Shape => ({
    center: [0, 0],
    contour: { kind: 'region', region: { pieces: [{ outer: { elements }, holes: [] }] } },
  })
  const through = (paths: Shape[]): LineOperation => {
    const { cut: _, ...op } = cut([], 10)
    return { ...op, paths, through: true }
  }

  it('cuts what lies inside a loop first, the loop next and an open line beside it last', () => {
    const op = through([
      path([line([0, 90], [100, 90])]),
      region(square([50, 45], 60)),
      region(square([50, 45], 20)),
      path([line([50, 45], [54, 45])]),
    ])
    const tp = generate(op)
    // the order in which the lines are first reached
    const order: string[] = []
    for (const p of points(tp)) {
      if (p[2] > -9.99) continue
      const r = Math.max(Math.abs(p[0] - 50), Math.abs(p[1] - 45))
      const name =
        Math.abs(p[1] - 90) < 1e-6 ? 'open' : r > 29 ? 'outer' : r > 9 ? 'inner' : 'middle'
      if (order.at(-1) !== name) order.push(name)
    }
    expect(order).toEqual(['middle', 'inner', 'outer', 'open'])
    expect(deep(tp)).toEqual([])
  })
})
