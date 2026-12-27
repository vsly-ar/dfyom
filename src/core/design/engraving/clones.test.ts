// An engraved pattern's Clones copies: mirrored in u, in v and in both, across lines away from 0,
// after a plain copy, by place only, and under a turned placement. The expected lines are the
// source's own, mapped by hand here (u' = 2c - u), not by the placement code: point for point in
// the direction of travel, so the levels stay with their ends.
// Doc: docs/modes/clones-mirror.md#how-an-instance-is-mirrored
import { describe, expect, it } from 'vitest'
import { None, Some } from '../../../shared/result'
import { expectOk } from '../../../shared/testing/result'
import { signedArea, type Loop } from '../../geometry/2d/model'
import { nodeRegion2d } from '../../geometry/2d/testing/node-wasm'
import type { LineGeometry, Vec2 } from '../../geometry/model'
import { designSetup, type DesignSetup } from '../design.fixture'
import { Quantity } from '../../quantity/quantity'
import { Rational } from '../../quantity/rational'
import { loadPart, partGeometryInput } from '../load'
import type { NamedPlacement } from '../operation'
import { placedEngraving } from '../placement'

const region2d = nodeRegion2d()

/** Every line of an operation in the face frame: its points in order, closed or not, its levels. */
interface Drawn {
  readonly closed: boolean
  readonly points: readonly Vec2[]
  readonly levels: unknown
}

const middle = (l: Loop['elements'][number]): Vec2 => {
  if (l.kind === 'line') return [(l.a[0] + l.b[0]) / 2, (l.a[1] + l.b[1]) / 2]
  // the arc's middle tells its sense: half the sweep from its start
  const a0 = Math.atan2(l.a[1] - l.centre[1], l.a[0] - l.centre[0])
  const a1 = Math.atan2(l.b[1] - l.centre[1], l.b[0] - l.centre[0])
  const turn = 2 * Math.PI
  const by = l.ccw ? (a1 - a0 + turn) % turn || turn : -((a0 - a1 + turn) % turn || turn)
  const r = Math.hypot(l.a[0] - l.centre[0], l.a[1] - l.centre[1])
  return [l.centre[0] + r * Math.cos(a0 + by / 2), l.centre[1] + r * Math.sin(a0 + by / 2)]
}

function drawn(shape: LineGeometry['paths'][number], levels: unknown): Drawn[] {
  const at = (p: Vec2): Vec2 => [p[0] + shape.center[0], p[1] + shape.center[1]]
  const loop = (l: Loop, closed: boolean): Drawn => ({
    closed,
    points: [
      ...l.elements.flatMap((e) => [at(e.a), at(middle(e))]),
      ...(closed ? [] : [at(l.elements.at(-1)!.b)]),
    ],
    levels,
  })
  const c = shape.contour
  if (c.kind === 'path') return [loop(c.path, false)]
  if (c.kind !== 'region') throw new Error('a path or a region expected')
  return c.region.pieces.map((p) => {
    // outer loops run counter-clockwise, mirrored or not
    expect(signedArea(p.outer)).toBeGreaterThan(0)
    return loop(p.outer, true)
  })
}

function linesOf(s: DesignSetup, id: string): Drawn[] {
  const g = expectOk(partGeometryInput(s.d.doc, s.partId, region2d))
  const op = g.operations.find((o) => o.id === id)
  if (op?.kind !== 'line') throw new Error(`no line ${id}`)
  return op.paths.flatMap((p, i) => drawn(p, op.levels?.[i] ?? null))
}

const near = (a: Vec2, b: Vec2) => Math.hypot(a[0] - b[0], a[1] - b[1]) < 1e-6

/** `copy` is `source` mapped by `map`, line by line and level by level. */
function expectImage(source: readonly Drawn[], copy: readonly Drawn[], map: (p: Vec2) => Vec2) {
  expect(source.length).toBeGreaterThan(0)
  expect(copy).toHaveLength(source.length)
  source.forEach((from, i) => {
    const to = copy[i]!
    expect(to.closed).toBe(from.closed)
    expect(to.levels).toEqual(from.levels)
    expect(to.points).toHaveLength(from.points.length)
    const want = from.points.map(map)
    if (from.closed)
      // a mirrored closed line may start elsewhere and runs the other way round
      for (const p of want) expect(to.points.some((q) => near(p, q))).toBe(true)
    else want.forEach((p, k) => expect(near(p, to.points[k]!)).toBe(true))
  })
}

/** An engraving of `preset` 30 wide about (22, 19) on a 200 × 120 block, and Clones `rows` of it. */
async function engraved(preset: string, rows: readonly object[]) {
  const s = await designSetup({
    services: { region2d },
    stock: {
      name: 'Block',
      shape: 'block',
      length: '200',
      width: '120',
      thickness: '12',
      material: { name: '6061-T6', class: 'aluminum' },
    },
  })
  await s.run('design.engraving.add', {
    partId: s.partId,
    motif: { preset },
    layout: 'single',
    // a round preset is fitted to the face by default
    fit: 'whole',
    center: ['22', '19'],
    size: '30',
    depth: { min: '0.2', max: '1' },
  })
  if (rows.length > 0)
    await s.run('design.clones.add', {
      partId: s.partId,
      source: { featureId: 'engraving1' },
      rows,
    })
  return s
}

const U = { kind: 'mirror', flip: 'u', at: '60' }
const V = { kind: 'mirror', flip: 'v', at: '45' }
const inU = (p: Vec2): Vec2 => [120 - p[0], p[1]]
const inV = (p: Vec2): Vec2 => [p[0], 90 - p[1]]
const copyOf = (s: DesignSetup, n: number) => linesOf(s, `clones1_${n}_engraving1_line`)

// open lines that fade along their length; closed and open lines on levels
describe.each(['wood-grain', 'rosette', 'greek-key'])('Clones of an engraving: %s', (preset) => {
  it('mirrored in u, in v and in both lands on the mirror image', async () => {
    const s = await engraved(preset, [U, V])
    const source = linesOf(s, 'engraving1_line')
    expectImage(source, copyOf(s, 2), inU)
    expectImage(source, copyOf(s, 3), inV)
    expectImage(source, copyOf(s, 4), (p) => inU(inV(p)))
  })

  it('a plain copy, its mirror image, and a mirror by place only', async () => {
    const s = await engraved(preset, [
      { kind: 'offset', count: 1, du: '7', dv: '31' },
      { kind: 'mirror', flip: 'u', at: '60' },
    ])
    const source = linesOf(s, 'engraving1_line')
    const moved = (p: Vec2): Vec2 => [p[0] + 7, p[1] + 31]
    expectImage(source, copyOf(s, 2), moved)
    expectImage(source, copyOf(s, 3), inU)
    expectImage(source, copyOf(s, 4), (p) => inU(moved(p)))
  })
})

describe('the placement of an engraving', () => {
  it('by place only: moved, not turned', async () => {
    const s = await engraved('wood-grain', [{ ...U, keep: true }])
    const source = linesOf(s, 'engraving1_line')
    const copy = copyOf(s, 2)
    const us = source.flatMap((l) => l.points.map((p) => p[0]))
    const by = 120 - Math.min(...us) - Math.max(...us)
    const got = copy[0]!.points[0]![0] - source[0]!.points[0]![0]
    // the box holds the arcs' reach between the points too: the place within 0.1, the shape exact
    expect(Math.abs(got - by)).toBeLessThan(0.1)
    expectImage(source, copy, (p) => [p[0] + got, p[1]])
  })

  it('a mirror line about an engraving goes through its middle', async () => {
    const s = await engraved('rosette', [])
    const drill = (await s.run('design.drilling.add', {
      partId: s.partId,
      center: ['5', '6'],
      diameter: '3',
    })) as { operationId: string }
    const at = async (flip: 'u' | 'v') => {
      const { featureId, operationIds } = (await s.run('design.clones.add', {
        partId: s.partId,
        source: { operationIds: [drill.operationId] },
        rows: [{ kind: 'mirror', flip, about: 'engraving1' }],
      })) as { featureId: string; operationIds: string[] }
      const op = expectOk(loadPart(s.d.doc, s.partId, 'test')).part.operations.find(
        (o) => o.id === operationIds[0],
      )!
      if (op.kind !== 'drilling') throw new Error('a drilling expected')
      await s.run('design.feature.remove', { partId: s.partId, featureId })
      return op.center.map((q) => q.canonical)
    }
    // the rosette is round: its middle is where it was placed, (22, 19)
    const u = await at('u')
    expect(u[0]).toBeCloseTo(39, 6)
    expect(u[1]).toBeCloseTo(6, 6)
    const v = await at('v')
    expect(v[0]).toBeCloseTo(5, 6)
    expect(v[1]).toBeCloseTo(32, 6)
  })

  it('the copies of a circle of copies (polar) keep their orientation', async () => {
    const s = await engraved('wood-grain', [
      { kind: 'polar', count: 1, angle: '30', distance: '80' },
    ])
    const [c, n] = [80 * Math.cos(Math.PI / 6), 80 * Math.sin(Math.PI / 6)]
    const source = linesOf(s, 'engraving1_line')
    const copy = copyOf(s, 2)
    const [a, b] = [source[0]!.points[0]!, copy[0]!.points[0]!]
    // the exact numbers of a clone's place are rounded to 0.001 mm
    expect(Math.hypot(b[0] - a[0] - c, b[1] - a[1] - n)).toBeLessThan(0.001)
    expectImage(source, copy, (p) => [p[0] + b[0] - a[0], p[1] + b[1] - a[1]])
  })

  // no command turns a copy by its own angle; the placement has the field, so it must be read
  it.each([
    [false, 30],
    [true, 30],
    [true, -115],
  ])('a placement mirrored %s and turned %d° about the face origin', async (mirror, deg) => {
    const s = await engraved('wood-grain', [U])
    const { part } = expectOk(loadPart(s.d.doc, s.partId, 'test'))
    const op = part.operations.find((o) => o.id === 'clones1_2_engraving1_line')!
    if (op.kind !== 'line') throw new Error('a line expected')
    const base = op.paths[0] as NamedPlacement
    const rec = part.shapes!.get(base.shapeId)!.engraving!
    const angle = Quantity.create({
      kind: 'angle',
      source: String(deg),
      defaultUnit: 'deg',
      exact: Rational.create(BigInt(deg)).unwrap(),
      tolerance: None,
    })
    const p: NamedPlacement = { ...base, mirror, rotation: Some(expectOk(angle)) }
    const got = expectOk(placedEngraving(region2d, p, rec, part.shapes))
    const [c, n] = [Math.cos((deg * Math.PI) / 180), Math.sin((deg * Math.PI) / 180)]
    expectImage(
      linesOf(s, 'engraving1_line'),
      got.flatMap((l) => drawn(l.shape, l.levels)),
      ([u, v]) => {
        const x = mirror ? -u : u
        return [c * x - n * v + 120, n * x + c * v]
      },
    )
  })
})
