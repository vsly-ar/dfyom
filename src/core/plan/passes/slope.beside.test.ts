// @module-tag heavy
// DF1110: a sloped pocket that falls into what an earlier pocket cleared: the strip is roughed at
// every level and the slope finished whole, proven on a height field, each operation after the truth
// before it and its request through the worker's schema (DF1080).
// One file of the slope*.test.ts family; the plan, the height field and the tools: slope.fixture.ts.
// Spec: docs/modes/sloped-floor.md#beside-an-earlier-cut-df1110
import { describe, expect, it } from 'vitest'
import { Ok } from '../../../shared/result'
import { expectOk } from '../../../shared/testing/result'
import type { ToolpathTool, Toolpath } from '../../toolpath/model'
import type { RegionPocketInput } from '../../toolpath/region-pocket'
import {
  generateRequest,
  GeneratorRequestSchema,
  type GeneratorRequest,
} from '../../toolpath/request'
import { ball, Field, port, sloped, vbit } from './slope.fixture'

const CELL = 0.1

/** What a clearing took: its widest engagement (degrees, over 1 mm of path) and deepest bite (mm). */
interface Load {
  deg: number
  depth: number
  /** Where the deepest bite was. */
  at: string
}

/** Sweeps a toolpath; the rapids' worst depth into material, and the fed clearing moves' load. */
function sweep(field: Field, tp: Toolpath, tool: ToolpathTool): { worst: number; load: Load } {
  const load: Load = { deg: 0, depth: 0, at: '' }
  const R = tool.diameter / 2
  let last: readonly number[] = [0, 0, 0]
  let path = 0
  let taken = 0
  const worst = field.sweep(tp, tool, (at, m, pass, deep, area) => {
    const length = Math.hypot(at[0]! - last[0]!, at[1]! - last[1]!)
    last = at
    if (pass.kind !== 'rough' || m.kind === 'rapid' || m.kind === 'drill' || m.role === 'plunge') {
      path = taken = 0
      return
    }
    if (deep > load.depth) {
      load.depth = deep
      load.at = `${pass.kind} ${m.role} ${at.map((x) => x.toFixed(2)).join(' ')}`
    }
    path += length
    taken += area
    if (path < 1) return
    const wide = Math.min(2 * R, taken / path)
    load.deg = Math.max(load.deg, (Math.acos(1 - wide / R) * 180) / Math.PI)
    path = taken = 0
  })
  return { worst, load }
}

/** The request as the worker gets it (DF1080: what its schema does not list is dropped). */
const sent = (r: GeneratorRequest): GeneratorRequest =>
  GeneratorRequestSchema.parse(JSON.parse(JSON.stringify(r)))

const inputsOf = (r: GeneratorRequest): readonly RegionPocketInput[] =>
  (r as unknown as { readonly inputs: readonly RegionPocketInput[] }).inputs

// a channel 7 deep across the stock (u 25 … 55), and a 45° slope 7 wide into it from each side,
// both ends open: the shape of TG #1143
describe('two slopes into a channel across the stock (DF1110, TG #1143)', () => {
  const FLOOR = -7
  const slopes = [
    { shallow: 62, deep: 55 },
    { shallow: 18, deep: 25 },
  ] as const

  it.each([
    ['side passes', 'adaptive'],
    ['offset rings', 'offset'],
  ] as const)(
    '%s: every level is roughed and the slope finished whole; nothing else is touched',
    async (how, clearing) => {
      const across = { width: '60', depth: '0', angle: '45°' }
      const { chain, ops, update } = await sloped(
        [
          { center: ['40', '25'], length: '30', width: '60', depth: String(-FLOOR) },
          { ...across, center: ['58.5', '25'], length: '7', hinge: 'uMax' },
          { ...across, center: ['21.5', '25'], length: '7', hinge: 'uMin' },
        ],
        [vbit('6', '90°')],
      )
      for (const op of ops().slice(1))
        await update(op.id, {
          passes: [{ type: 'clear', params: { clearing } }],
        })
      const all = chain(true)
      const field = new Field(CELL, [80, 50])
      const floorOf = (z: Float64Array, u: number, v: number) =>
        z[Math.floor(v / CELL) * field.n[0] + Math.floor(u / CELL)]!
      const cut = (o: (typeof all)[number]) =>
        sweep(
          field,
          expectOk(generateRequest(sent(o.request), undefined, () => Ok(port))),
          o.cutter,
        )
      const [flat, ...rest] = all
      expect(rest).toHaveLength(4)
      cut(flat!)
      const before = field.z.slice()
      // the plan's order: both clearings, then (the V-bit) both finishes
      const loads = [cut(rest[0]!), cut(rest[1]!)]
      const cleared = field.z.slice()
      const rapids = [cut(rest[2]!).worst, cut(rest[3]!).worst]
      const inside = (u: number) => slopes.some((s) => (u - s.deep) * (u - s.shallow) < 0)
      let outside = 0
      for (let u = 0.05; u < 80; u += CELL)
        for (let v = 0.05; v < 50; v += CELL)
          if (!inside(u))
            outside = Math.max(outside, floorOf(before, u, v) - floorOf(field.z, u, v))
      // the channel, its walls' ends and the face: as they were
      expect(outside).toBeLessThanOrEqual(0.02)
      for (const [k, s] of slopes.entries()) {
        const inputs = inputsOf(rest[k]!.request)
        const beside = inputs.filter((i) => i.operation.beside !== undefined)
        const stepdown = inputs[0]!.cutting.stepdown
        const dir = Math.sign(s.shallow - s.deep)
        const { worst, load } = loads[k]!
        const got = { stands: 0, gouge: 0, left: 0, below: 0 }
        for (let u = 0.05; u < 80; u += CELL)
          for (let v = 0.05; v < 50; v += CELL) {
            const z = floorOf(field.z, u, v)
            if ((u - s.deep) * dir < 0 || (s.shallow - u) * dir < 0) continue
            const plane = -Math.abs(s.shallow - u)
            const rough = floorOf(cleared, u, v)
            got.stands = Math.max(got.stands, rough - plane)
            got.gouge = Math.max(got.gouge, plane - rough)
            got.left = Math.max(got.left, z - plane)
            got.below = Math.max(got.below, plane - z)
          }
        const where = `${how} ${s.shallow} ${load.at}`
        expect(got.stands, where).toBeLessThanOrEqual(stepdown + 0.2 * Math.SQRT2 + CELL)
        expect(got.gouge, where).toBeLessThanOrEqual(0.02)
        expect(got.left, where).toBeLessThanOrEqual(0.05)
        expect(got.below, where).toBeLessThanOrEqual(0.02)
        expect(worst, where).toBeLessThanOrEqual(1e-6)
        expect(rapids[k], where).toBeLessThanOrEqual(1e-6)
        expect(load.depth, where).toBeLessThanOrEqual(stepdown + 0.05)
        expect(beside.length).toBeGreaterThan(0)
        expect(beside.some((i) => i.operation.side !== undefined)).toBe(how === 'side passes')
        // no full-width slot at the side passes' load
        if (how === 'side passes') expect(load.deg, where).toBeLessThanOrEqual(90)
      }
    },
    300_000,
  )
})

/** A flat pocket `floor` deep behind (v > 24) a slope from v = 24 − `run`, and the plan of both. */
async function pair(o: {
  /** The slope's tool; absent: the V-bit whose flank lies on it. */
  readonly tool?: object
  readonly angle: number
  readonly run: number
  readonly floor: number
  readonly slopeFirst?: boolean
  readonly alone?: boolean
}) {
  const slope = {
    center: ['40', String(24 - o.run / 2)] as [string, string],
    length: '40',
    width: String(o.run),
    depth: '0',
    angle: `${o.angle}°`,
  }
  const flat = {
    center: ['40', '34'] as [string, string],
    length: '64',
    width: '20',
    depth: String(o.floor),
  }
  const pockets = o.alone === true ? [slope] : o.slopeFirst === true ? [slope, flat] : [flat, slope]
  const x = await sloped(pockets, [o.tool ?? vbit('6', String(180 - 2 * o.angle))])
  if (o.tool !== undefined)
    await x.update(x.ops()[1]!.id, { passes: [{ type: 'slope', feeds: x.feeds }] })
  return { x, id: o.slopeFirst === true || o.alone === true ? 0 : 1 }
}

describe('a slope into an earlier pocket, inside the stock (DF1110)', () => {
  it.each([
    ['45°', { angle: 45, run: 8, floor: 9 }],
    ['steeper, 60°', { angle: 60, run: 6, floor: 11 }],
    ['shallower, 20°', { angle: 20, run: 14, floor: 6 }],
  ] as const)(
    '%s: roughed whole, from the cleared side',
    async (_name, o) => {
      const { x, id } = await pair(o)
      const [flat, made, finish] = x.chain(true)
      const clear = made!
      expect(clear.id).toBe(x.ops()[id]!.id)
      const inputs = (clear.request as unknown as { inputs: RegionPocketInput[] }).inputs
      expect(inputs.some((i) => i.operation.beside !== undefined)).toBe(true)
      const field = new Field(CELL, [80, 50])
      field.sweep(flat!.tp, flat!.cutter)
      const before = field.z.slice()
      const { worst, load } = sweep(field, clear.tp, clear.cutter)
      const stepdown = inputs[0]!.cutting.stepdown
      const g = Math.tan((o.angle * Math.PI) / 180)
      let stands = 0
      let gouge = 0
      let outside = 0
      for (let u = 0.05; u < 80; u += CELL)
        for (let v = 0.05; v < 50; v += CELL) {
          const plane = -(v - 24 + o.run) * g
          const z = field.at(u, v)
          const was = before[Math.floor(v / CELL) * 800 + Math.floor(u / CELL)]!
          if (v < 24 && v > 24 - o.run && u > 20 && u < 60) {
            gouge = Math.max(gouge, plane - z)
            // away from the ends, where the tool does not fit between the step and the wall
            if (u > 27 && u < 53) stands = Math.max(stands, z - plane)
          } else outside = Math.max(outside, was - z)
        }
      expect(stands).toBeLessThanOrEqual(stepdown + 0.2 * Math.hypot(1, g) + CELL * g + 0.02)
      expect(gouge).toBeLessThanOrEqual(0.02)
      expect(outside).toBeLessThanOrEqual(0.02)
      expect(worst).toBeLessThanOrEqual(1e-6)
      expect(load.depth, load.at).toBeLessThanOrEqual(stepdown + 0.05)
      // the V-bit finishes it down to its low end
      expect(field.sweep(finish!.tp, finish!.cutter)).toBeLessThanOrEqual(1e-6)
      let [left, deeper] = [0, 0]
      for (let u = 27.05; u < 53; u += CELL)
        for (let v = 0.05; v < 50; v += CELL) {
          const z = field.at(u, v)
          const plane = -(v - 24 + o.run) * g
          if (v < 24 && v > 24 - o.run) {
            left = Math.max(left, z - plane)
            deeper = Math.max(deeper, plane - z)
          } else
            deeper = Math.max(
              deeper,
              before[Math.floor(v / CELL) * 800 + Math.floor(u / CELL)]! - z,
            )
        }
      expect(left).toBeLessThanOrEqual(0.05)
      expect(deeper).toBeLessThanOrEqual(0.02)
    },
    300_000,
  )

  it('a pocket shallower than the slope’s low end: closed below its floor, which stays', async () => {
    const { x } = await pair({ angle: 45, run: 8, floor: 5 })
    const [flat, clear, finish] = x.chain(true)
    const inputs = (clear!.request as unknown as { inputs: RegionPocketInput[] }).inputs
    for (const i of inputs)
      if (i.operation.beside !== undefined)
        expect(i.operation.onZ - i.operation.depth).toBeGreaterThanOrEqual(-5 - 1e-6)
    const field = new Field(CELL, [80, 50])
    field.sweep(flat!.tp, flat!.cutter)
    const { worst } = sweep(field, clear!.tp, clear!.cutter)
    expect(worst).toBeLessThanOrEqual(1e-6)
    expect(field.sweep(finish!.tp, finish!.cutter)).toBeLessThanOrEqual(1e-6)
    const stepdown = inputs[0]!.cutting.stepdown
    for (let u = 25.05; u < 55; u += CELL) {
      for (let v = 24.05; v < 43; v += CELL) expect(field.at(u, v)).toBeGreaterThanOrEqual(-5.02)
      // as far down as that floor every level is cut whole
      for (let v = 16.05; v < 20; v += CELL)
        expect(field.at(u, v) + (v - 16)).toBeLessThanOrEqual(stepdown + 0.3 + CELL)
    }
  }, 300_000)

  // its lowest tip: the V-bit's at the slope's end, 8 mm deep; the Ø3 ball's 0.44 lower
  it.each([
    ['a V-bit, floor 1 mm below the end', undefined, 9, 0.2],
    ['a V-bit, floor 0.3 mm below it: halfway', undefined, 8.3, 0.15],
    ['a ball', ball('3'), 9, 0.2],
    ['a ball that needs the floor’s height', ball('3'), 8.5, 0.03],
  ] as const)(
    'the slope pass keeps its point off the flat floor (DF1683): %s',
    async (_name, tool, floor, gap) => {
      const { x } = await pair({
        angle: 45,
        run: 8,
        floor,
        ...(tool === undefined ? {} : { tool }),
      })
      const all = x.chain(true)
      const field = new Field(CELL, [80, 50])
      for (const o of all) {
        if (o !== all.at(-1)) {
          field.sweep(o.tp, o.cutter)
          continue
        }
        let least = Infinity
        field.sweep(o.tp, o.cutter, ([u, v, z], m) => {
          if (m.kind !== 'rapid' && u! > 8.2 && u! < 71.8 && v! > 24.05 && v! < 43.8)
            least = Math.min(least, z! + floor)
        })
        expect(least).toBeGreaterThanOrEqual(gap - 1e-6)
        expect(least).toBeLessThan(gap + 0.05)
      }
      // the slope is finished to its low end all the same
      let left = 0
      for (let u = 27.05; u < 53; u += CELL)
        for (let v = 19.05; v < 24; v += CELL) left = Math.max(left, field.at(u, v) + (v - 16))
      expect(left).toBeLessThanOrEqual(0.05)
    },
    300_000,
  )

  it('the slope before the flat pocket: cut as if it stood alone', async () => {
    const o = { angle: 45, run: 8, floor: 9 }
    const first = (await pair({ ...o, slopeFirst: true })).x.chain(true)[0]!
    const alone = (await pair({ ...o, alone: true })).x.chain(true)[0]!
    expect(first.tp.passes).toEqual(alone.tp.passes)
    expect(JSON.stringify(first.request)).not.toContain('"beside"')
  }, 300_000)
})
