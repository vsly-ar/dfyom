// DF1342: a wall beside an edge nearer than the bevel's width. The bevel ends at it: nothing is taken
// off the wall above the face, and the finding has the length, the place and the width that fits. The
// volumes are worked out by hand (stock 100 × 60 × 20).
// Spec: docs/modes/edge-chamfers.md#a-wall-beside-the-edge
import { beforeAll, describe, expect, it } from 'vitest'
import { expectOk } from '../../shared/testing/result'
import { evaluatePart, type PartEvaluation } from '../geometry/evaluate'
import { loadManifold } from '../geometry/manifold'
import type { PartGeometryInput } from '../geometry/model'
import type { SolidKernel } from '../geometry/solid-port'
import { chamfer, part, pocket, rect, region2d } from './edge-break.fixture'

let kernel: SolidKernel
beforeAll(async () => {
  kernel = expectOk(await loadManifold())
})
const evaluate = (input: PartGeometryInput): PartEvaluation =>
  expectOk(kernel.withSolids((s) => evaluatePart(input, s, undefined, region2d)))
/** What the chamfers take off (mm³). */
const taken = (input: PartGeometryInput): number => {
  const { edgeBreaks: _, ...rest } = input
  const bare = { ...rest, operations: input.operations.filter((o) => o.kind !== 'chamfer') }
  return evaluate(bare).volume - evaluate(input).volume
}
const findings = (e: PartEvaluation) =>
  e.warnings
    .filter((w) => w.code.startsWith('dfm.edgeBreak'))
    .map(({ code, severity, params }) => ({ code, severity, ...params }))
/** How far the part without its chamfers and the one with them differ above `z` (mm³). */
const takenAbove = (input: PartGeometryInput, z: number): number => {
  const { edgeBreaks: _, ...rest } = input
  const bare = { ...rest, operations: input.operations.filter((o) => o.kind !== 'chamfer') }
  return volumeAbove(evaluate(bare), z) - volumeAbove(evaluate(input), z)
}
/** The volume of a part above a height: its triangles moved up to it at least. */
function volumeAbove({ positions, indices }: PartEvaluation, z: number): number {
  const at = (i: number): [number, number, number] => [
    positions[3 * i]!,
    positions[3 * i + 1]!,
    Math.max(z, positions[3 * i + 2]!) - z,
  ]
  let six = 0
  for (let t = 0; t < indices.length; t += 3) {
    const [a, b, c] = [at(indices[t]!), at(indices[t + 1]!), at(indices[t + 2]!)]
    six +=
      a[0] * (b[1] * c[2] - b[2] * c[1]) -
      a[1] * (b[0] * c[2] - b[2] * c[0]) +
      a[2] * (b[0] * c[1] - b[1] * c[0])
  }
  return six / 6
}
/** The section (mm²) of a bevel `w` wide that ends at a wall `d` mm from its edge. */
const section = (w: number, d = w) => (w ** 2 - (w - d) ** 2) / 2

type Feature = [string, object]
/** A recess 3 mm deep about the middle of the stock, and a pocket on its floor. */
const recess = (length: number, width: number, r: number): Feature =>
  pocket(3, rect(50, 30, length, width, r))
const inner = (r: number): Feature => pocket(6, rect(50, 30, 50, 30, r), { on: 'pocket1.floor' })
const disc = (diameter: string, depth: number, more: object = {}): Feature =>
  pocket(depth, { kind: 'circle', center: ['50', '30'], diameter }, more)

describe('a wall beside the edge nearer than the bevel is wide (DF1342)', () => {
  it('on two sides: the bevel ends at the walls there, and is whole at the ends', async () => {
    // sharp corners: the bevels meet in a mitre, less what the round V-bit leaves of it
    const input = await part(recess(70, 33, 0), inner(0), chamfer('pocket2', {}, '2.4'))
    const e = evaluate(input)
    expect(e.breaks[0]).toMatchObject({ bevel: 'runs' })
    expect(e.breaks[0]).not.toHaveProperty('failed')
    expect(findings(e)).toMatchObject([
      { code: 'dfm.edgeBreakBeside', severity: 'info', of: 160, width: 1.45 },
    ])
    const { length, at } = findings(e)[0] as unknown as { length: number; at: number[] }
    // both long sides, and round their corners as far as the cone meets the wall
    expect(length).toBeGreaterThan(100)
    expect(length).toBeLessThan(100 + 4 * Math.sqrt(2.4 ** 2 - 1.5 ** 2) + 0.1)
    expect(at[0]).toBeCloseTo(50, 0)
    expect([15, 45]).toContain(at[1])
    const sides = 2 * 50 * section(2.4, 1.5) + 2 * 30 * section(2.4)
    const got = taken(input)
    expect(got).toBeGreaterThan(sides)
    expect(got).toBeLessThan(sides + 4 * (2.4 ** 3 / 3))
    // nothing off the walls: above the floor of the recess the part is the one without the chamfer
    expect(Math.abs(takenAbove(input, -3 + 1e-3))).toBeLessThan(0.01)
  })

  it.each<[string, Feature[], number]>([
    ['with round corners', [recess(53, 33, 4.5), inner(3)], 2 * (44 + 24) + 6 * Math.PI],
    ['with sharp corners', [recess(53, 33, 0), inner(0)], 160],
    ['round a round pocket', [disc('30', 3), disc('27', 6, { on: 'pocket1.floor' })], 27 * Math.PI],
  ])('all round, %s: a bevel up to the walls; the width it names fits', async (_name, f, of) => {
    const input = await part(...f, chamfer('pocket2', {}, '2.4'))
    const e = evaluate(input)
    expect(e.breaks[0]).toMatchObject({ bevel: 'runs' })
    expect(Math.abs(e.breaks[0]!.beside! - of)).toBeLessThan(0.1)
    // the bevel takes the whole floor of the recess
    expect(e.surfaces).not.toContain('pocket1.floor')
    // its middle is less than half the wall's distance outside the edge
    const straight = section(2.4, 1.5) * of
    expect(taken(input)).toBeGreaterThan(straight)
    expect(taken(input)).toBeLessThan(straight + section(2.4, 1.5) * 8 * 0.75)
    expect(Math.abs(takenAbove(input, -3 + 1e-3))).toBeLessThan(0.01)
    const [said, ...more] = findings(e)
    expect(more).toEqual([])
    expect(said).toMatchObject({ code: 'dfm.edgeBreakBeside', width: 1.45 })
    const fits = evaluate(await part(...f, chamfer('pocket2', {}, '1.45')))
    expect(fits.breaks[0]).toMatchObject({ bevel: 'loops' })
    expect(findings(fits)).toEqual([])
  })

  it('a round edge beside a square wall: in four places', async () => {
    const input = await part(
      recess(29, 29, 3),
      disc('26', 6, { on: 'pocket1.floor' }),
      chamfer('pocket2', {}, '2'),
    )
    // the walls are 14.5 / cos t − 13 away
    const t = Math.acos(14.5 / 15)
    expect(Math.abs(evaluate(input).breaks[0]!.beside! - 8 * 13 * t)).toBeLessThan(0.5)
    // ∫ of what the wall keeps of the section, by its distance from the middle of the pocket
    let kept = 0
    const n = 2000
    for (let i = 0; i < n; i++) {
      const wall = 14.5 / Math.cos(((i + 0.5) / n) * t)
      const u = 15 - wall
      kept += ((8 * t) / n) * (15 * (u ** 2 / 2) - u ** 3 / 3)
    }
    const whole = 2 * Math.PI * (2 ** 2 / 2) * (13 + 2 / 3)
    expect(Math.abs(taken(input) / (whole - kept) - 1)).toBeLessThan(0.01)
    expect(Math.abs(takenAbove(input, -3 + 1e-3))).toBeLessThan(0.01)
  })

  it('a wall near a sharp corner only: the cone ends at it', async () => {
    // the corner of the recess, R12 about (18, 8), is 12 − √98 = 2.1 mm past the pocket's corner,
    // and 2.75 mm and more beside its sides
    const input = await part(recess(60, 40, 12), inner(0), chamfer('pocket2', {}, '2.4'))
    const e = evaluate(input)
    expect(e.breaks[0]!.beside).toBeGreaterThan(0.3)
    expect(e.breaks[0]!.beside).toBeLessThan(8 * 2.4)
    expect(findings(e)).toMatchObject([{ code: 'dfm.edgeBreakBeside', width: 2.05 }])
    expect(Math.abs(takenAbove(input, -3 + 1e-3))).toBeLessThan(0.01)
  })

  it('a wall that rises from the floor of another pocket at the same height', async () => {
    const outline: Feature = [
      'profile',
      { side: 'outside', slotWidth: '6.3', shape: rect(50, 30, 80, 40) },
    ]
    // the edge lies on the floor of the narrow pocket, the wall on that of the wide one
    const input = await part(
      pocket(1, rect(50, 5.5, 100, 11)),
      pocket(1, rect(50, 6, 30, 12)),
      outline,
      chamfer('profile1', { sides: [0] }, '1.8'),
    )
    // 1 mm of strip along the outer 50 mm, 2 mm along the middle 30 mm
    const e = evaluate(input)
    expect(Math.abs(e.breaks[0]!.beside! - 50)).toBeLessThan(0.1)
    const volume = section(1.8, 1) * 50 + section(1.8) * 30
    expect(Math.abs(taken(input) / volume - 1)).toBeLessThan(0.005)
  })

  it('a fillet ends at the wall too', async () => {
    const input = await part(recess(70, 33, 4.5), inner(3), [
      'edgeBreak',
      { form: 'fillet', radius: '2', targets: [{ edgeOf: 'pocket2' }] },
    ])
    const e = evaluate(input)
    expect(e.breaks[0]!.beside).toBeGreaterThan(88)
    expect(findings(e)).toMatchObject([{ code: 'dfm.edgeBreakBeside', width: 1.45 }])
    expect(taken(input)).toBeGreaterThan(100)
    expect(Math.abs(takenAbove(input, -3 + 1e-3))).toBeLessThan(0.01)
  })
})
