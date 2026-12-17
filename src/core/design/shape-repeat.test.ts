// FR8 repeat and mirror in a shape: the exit criterion (a box joint edge of 10 fingers and a
// 24-tooth wheel are one shape each, their area that of the hand-drawn shape within 0.001 mm²),
// copies that touch at a point or share an edge, mirrored arcs and curves, repeated offset items,
// refusals, the element limit, commands (add, item update, null removes, variables as counts,
// undo titles), an edge break on a repeated outline, and 200 copies in the interactive budget.
// Spec: docs/modes/design-v0.3.md#repeat-and-mirror-fr8,
// docs/plans/proposal-fits-and-repeats.md#5-repeat-and-mirror-in-a-shape
import { describe, expect, it } from 'vitest'
import { Ok, type AppResult } from '../../shared/result'
import { expectOk } from '../../shared/testing/result'
import { createInProcessWorkers } from '../commands/jobs'
import { uiSource } from '../commands/testing'
import { regionLoops } from '../geometry/2d/model'
import { nodeRegion2d } from '../geometry/2d/testing/node-wasm'
import type { DfmWarning } from '../geometry/model'
import { designSetup, testStock, type DesignSetup } from './design.fixture'
import {
  resolveDefinition,
  shapeSummary,
  SHAPE_ELEMENTS_MAX,
  type ResolvedShape,
  type ShapeDefinition,
} from './shape'
import type { ShapeDTO, ShapeItem, ShapeRepeat } from './shape.dto'
import { itemEditTitle } from './shape-edit-title'
import { placePoint, repeatPlacements } from './shape-repeat'

const port = nodeRegion2d()
const ui = uiSource()
type Item = ShapeItem<number>

const rect = (cx: number, cy: number, l: number, w: number, op: Item['op'] = 'add'): Item => ({
  kind: 'rectangle',
  op,
  center: [cx, cy],
  length: l,
  width: w,
  cornerRadius: 0,
})
const circle = (d: number, center: [number, number] = [0, 0], op: Item['op'] = 'add'): Item => ({
  kind: 'circle',
  op,
  center,
  diameter: d,
})
const withRepeat = (item: Item, repeat: ShapeRepeat<number>): Item => ({ ...item, repeat })

function resolved(def: ShapeDefinition) {
  const r = resolveDefinition(port, def)
  expect(r.isOk(), r.isErr() ? JSON.stringify(r.unwrapErr().issues) : '').toBe(true)
  return shapeSummary(r.unwrap())
}
function rules(r: AppResult<ResolvedShape>) {
  expect(r.isErr()).toBe(true)
  return r.unwrapErr().issues.map((i) => ({ path: i.path.join('.'), rule: i.rule }))
}

/** 24 teeth: a trapezoid on the rim of a Ø 50 wheel, at 15° steps (copy k turned by k × 15°). */
const TOOTH: [number, number][] = [
  [-2, 24],
  [2, 24],
  [1.2, 28],
  [-1.2, 28],
]
const toothAt = (deg: number): Item => {
  const pl = repeatPlacements({ kind: 'polar', count: 2, center: [0, 0], angle: deg })[1]!
  const pts = (deg === 0 ? TOOTH : TOOTH.map((p) => placePoint(p, pl))) as [number, number][]
  return {
    kind: 'path',
    op: 'add',
    start: pts[0]!,
    segments: pts.slice(1).map((to) => ({ kind: 'line' as const, to })),
    closed: true,
  }
}

describe('FR8 exit criterion: one shape each, area as hand-drawn within 0.001 mm²', () => {
  it('a box joint edge with 10 fingers', () => {
    // a 120 × 20 board, ten 6 × 10 notches 12 apart along its top edge leave the fingers
    const notch = rect(9, 15, 6, 10, 'subtract')
    const repeated = resolved([
      rect(60, 10, 120, 20),
      withRepeat(notch, { kind: 'linear', count: 10, step: [12, 0] }),
    ])
    const byHand = resolved([
      rect(60, 10, 120, 20),
      ...Array.from({ length: 10 }, (_, k) => rect(9 + 12 * k, 15, 6, 10, 'subtract')),
    ])
    expect(Math.abs(repeated.area - byHand.area)).toBeLessThan(0.001)
    expect(repeated.area).toBeCloseTo(120 * 20 - 10 * 6 * 10, 6)
    expect(repeated.elements).toBe(byHand.elements)
    expect(repeated.pieces).toHaveLength(1)
  })

  it('a 24-tooth wheel', () => {
    const repeated = resolved([
      circle(50),
      withRepeat(toothAt(0), { kind: 'polar', count: 24, center: [0, 0] }),
    ])
    const byHand = resolved([circle(50), ...Array.from({ length: 24 }, (_, k) => toothAt(15 * k))])
    expect(Math.abs(repeated.area - byHand.area)).toBeLessThan(0.001)
    expect(repeated.elements).toBe(byHand.elements)
    expect(repeated.pieces).toHaveLength(1)
  })
})

describe('FR8 repeats', () => {
  it('copies that only touch at a point or share an edge', () => {
    // squares corner to corner: two pieces of 100 mm² each, or one region touching at a point
    const corner = resolved([
      withRepeat(rect(5, 5, 10, 10), { kind: 'linear', count: 3, step: [10, 10] }),
    ])
    expect(corner.area).toBeCloseTo(300, 6)
    // squares side by side: one 30 × 10 piece
    const edge = resolved([
      withRepeat(rect(5, 5, 10, 10), { kind: 'linear', count: 3, step: [10, 0] }),
    ])
    expect(edge.area).toBeCloseTo(300, 6)
    expect(edge.pieces).toHaveLength(1)
    expect(edge.bounds).toEqual({ min: [0, 0], max: [30, 10] })
  })

  it('a mirror of arcs and curves: the image is exact, arcs stay arcs', () => {
    const half: Item = {
      kind: 'path',
      op: 'add',
      start: [0, 0],
      segments: [
        { kind: 'line', to: [20, 0] },
        { kind: 'arc', to: [20, 10], radius: 5, cw: false },
        { kind: 'bezier', c1: [15, 14], c2: [5, 14], to: [0, 10] },
      ],
      closed: true,
    }
    const one = resolved([half])
    // mirrored across the vertical line x = 0: twice the area, symmetric bounds
    const both = resolved([withRepeat(half, { kind: 'mirror', center: [0, 0], angle: 90 })])
    expect(both.area).toBeCloseTo(2 * one.area, 6)
    expect(both.bounds.min[0]).toBeCloseTo(-one.bounds.max[0], 9)
    expect(both.bounds.max[0]).toBeCloseTo(one.bounds.max[0], 9)
    const arcs = both.pieces!.flatMap((p) => p.outer).filter((e) => e.kind === 'arc')
    expect(arcs.length).toBeGreaterThan(0)
    // across a horizontal line y = −1 (angle 0): the image lies below
    const below = resolved([withRepeat(half, { kind: 'mirror', center: [0, -1], angle: 0 })])
    expect(below.area).toBeCloseTo(2 * one.area, 6)
    expect(below.bounds.min[1]).toBeCloseTo(-2 - one.bounds.max[1], 9)
  })

  it('intersect keeps what lies in any copy; polar copies turn with the circle', () => {
    const r = resolved([
      rect(0, 0, 40, 40),
      withRepeat(rect(10, 0, 20, 4, 'intersect'), { kind: 'polar', count: 4, center: [0, 0] }),
    ])
    // a cross of four 20 × 4 arms; neighbouring arms share a 2 × 2 square at the centre
    expect(r.area).toBeCloseTo(4 * 20 * 4 - 4 * 4, 6)
    expect(r.bounds).toEqual({ min: [-20, -20], max: [20, 20] })
  })

  it('several items together: an offset item of distance 0, repeated', () => {
    const tooth = [rect(0, 0, 4, 4), circle(2, [0, 2])]
    const shapes = new Map<string, ShapeDefinition>([['shape2', tooth]])
    const offset: Item = {
      kind: 'offset',
      op: 'add',
      shapeId: 'shape2',
      distance: 0,
      direction: 'outward',
      source: [...shapes.get('shape2')!],
    }
    const one = resolved([offset])
    const three = resolved([withRepeat(offset, { kind: 'linear', count: 3, step: [10, 0] })])
    expect(three.area).toBeCloseTo(3 * one.area, 6)
    expect(three.pieces).toHaveLength(3)
  })

  it('copies with holes are joined, not cut by each other', () => {
    // a ring offset item (source with a hole), two copies overlapping: the union keeps both rings
    const ring: ShapeDefinition = [circle(20), circle(10, [0, 0], 'subtract')]
    const offset: Item = {
      kind: 'offset',
      op: 'add',
      shapeId: 'shape2',
      distance: 0,
      direction: 'outward',
      source: [...ring],
    }
    const one = resolved([offset]).area
    const two = resolved([withRepeat(offset, { kind: 'linear', count: 2, step: [15, 0] })])
    // the second ring's material fills part of the first's hole and the other way round
    expect(two.area).toBeGreaterThan(one * 1.5)
    expect(two.area).toBeLessThan(2 * one)
    expect(two.pieces!.reduce((s, p) => s + p.holes.length, 0)).toBeGreaterThan(0)
  })

  it('refusals: an open path, a count out of range, copies on the first, too many elements', () => {
    const open: Item = {
      kind: 'path',
      op: 'add',
      start: [0, 0],
      segments: [{ kind: 'line', to: [10, 0] }],
      closed: false,
    }
    expect(
      rules(
        resolveDefinition(port, [withRepeat(open, { kind: 'linear', count: 2, step: [1, 0] })]),
      ),
    ).toEqual([{ path: 'items.0.repeat', rule: 'repeatOpenPath' }])
    for (const count of [1, 201, 2.5])
      expect(
        rules(
          resolveDefinition(port, [
            withRepeat(rect(0, 0, 4, 4), { kind: 'linear', count, step: [5, 0] }),
          ]),
        ),
      ).toEqual([{ path: 'items.0.repeat.count', rule: 'range' }])
    expect(
      rules(
        resolveDefinition(port, [
          withRepeat(rect(0, 0, 4, 4), { kind: 'linear', count: 3, step: [0, 0] }),
        ]),
      ),
    ).toEqual([{ path: 'items.0.repeat.step', rule: 'repeatOverlaps' }])
    expect(
      rules(
        resolveDefinition(port, [
          withRepeat(rect(0, 0, 4, 4), { kind: 'polar', count: 3, center: [9, 0], angle: 0 }),
        ]),
      ),
    ).toEqual([{ path: 'items.0.repeat.angle', rule: 'range' }])
    // 200 copies of a 101-element polygon pass the limit of resolved elements
    const poly: Item = {
      kind: 'polygon',
      op: 'add',
      center: [0, 0],
      sides: 64,
      diameter: 4,
      cornerRadius: 0.5,
    }
    const r = resolveDefinition(port, [
      withRepeat(poly, { kind: 'linear', count: 200, step: [5, 0] }),
    ])
    expect(200 * 128).toBeGreaterThan(SHAPE_ELEMENTS_MAX)
    expect(rules(r)).toEqual([{ path: 'items.0.repeat', rule: 'shapeElementsMax' }])
  })

  it('200 copies resolve within the interactive budget', () => {
    const t0 = performance.now()
    const r = resolved([
      rect(0, 0, 2000, 20),
      withRepeat(rect(-995, 5, 4, 6, 'subtract'), { kind: 'linear', count: 200, step: [10, 0] }),
    ])
    const ms = performance.now() - t0
    expect(r.area).toBeCloseTo(2000 * 20 - 200 * 4 * 6, 3)
    // the editor's budget for one resolve (shape.perf.ts measures the steady state)
    expect(ms).toBeLessThan(1000)
  })
})

// ── commands ─────────────────────────────────────────────────────────────────────────────────

const setup = () =>
  designSetup({
    stock: testStock('12'),
    services: {
      region2d: port,
      workers: createInProcessWorkers({ region2d: () => Ok(port) }),
    },
  })
const shapes = (s: DesignSetup): ShapeDTO[] => s.part().shapes ?? []
const area = (s: DesignSetup, shapeId: string) =>
  (
    expectOk(s.d.query('design.shape.get', { partId: s.partId, shapeId }, ui)).value as {
      resolved: { area: number }
    }
  ).resolved.area
const warnings = (s: DesignSetup) =>
  (
    expectOk(s.d.query('design.warning.list', { partId: s.partId }, ui)).value as {
      warnings: DfmWarning[]
    }
  ).warnings

const board = {
  kind: 'rectangle',
  center: ['60', '10'],
  length: '120',
  width: '20',
  cornerRadius: '0',
}
const notch = {
  kind: 'rectangle',
  op: 'subtract',
  center: ['9', '15'],
  length: '6',
  width: '10',
  cornerRadius: '0',
}

describe('FR8 commands', () => {
  it('design.shape.add takes a repeat; item update changes it, null removes it; one undo step each', async () => {
    const s = await setup()
    await s.run('design.shape.add', {
      partId: s.partId,
      items: [board, { ...notch, repeat: { kind: 'linear', count: '10', step: ['12', '0'] } }],
    })
    const stored = shapes(s)[0]!.items[1]!
    expect(stored.repeat).toMatchObject({ kind: 'linear', count: { source: '10', kind: 'scalar' } })
    expect(area(s, 'shape1')).toBeCloseTo(2400 - 600, 6)
    await s.run('design.shape.item.update', {
      partId: s.partId,
      shapeId: 'shape1',
      index: 1,
      repeat: { kind: 'linear', count: '5', step: ['24', '0'] },
    })
    expect(area(s, 'shape1')).toBeCloseTo(2400 - 300, 6)
    expect(s.d.history.undoable.at(-1)?.title).toBe('Change Rectangle repeat')
    await s.run('design.shape.item.update', {
      partId: s.partId,
      shapeId: 'shape1',
      index: 1,
      repeat: null,
    })
    expect(shapes(s)[0]!.items[1]!.repeat).toBeUndefined()
    expect(area(s, 'shape1')).toBeCloseTo(2400 - 60, 6)
    expect(s.d.history.undoable.at(-1)?.title).toBe('Remove Rectangle repeat')
    await s.undo()
    expect(area(s, 'shape1')).toBeCloseTo(2400 - 300, 6)
  })

  it('refuses fields another repeat kind takes and a missing one, with paths', async () => {
    const s = await setup()
    const e = await s.fail(
      'design.shape.add',
      {
        partId: s.partId,
        items: [board, { ...notch, repeat: { kind: 'mirror', count: '2', angle: '90' } }],
      },
      'input.malformed',
    )
    expect(e.issues.map((i) => i.path.join('.')).sort()).toEqual([
      'items.1.repeat.center',
      'items.1.repeat.count',
    ])
    const c = await s.fail(
      'design.shape.add',
      {
        partId: s.partId,
        items: [board, { ...notch, repeat: { kind: 'linear', count: '300', step: ['12', '0'] } }],
      },
      'model.invariant',
    )
    expect(c.issues[0]!.path).toEqual(['items', 1, 'repeat', 'count'])
    expect(shapes(s)).toHaveLength(0)
  })

  it('a count and a step can be project variables (FR7)', async () => {
    const s = await setup()
    await s.run('project.variable.set', { name: 'fingers', value: '10' })
    await s.run('project.variable.set', { name: 'pitch', value: '12 mm' })
    await s.run('design.shape.add', {
      partId: s.partId,
      items: [
        board,
        { ...notch, repeat: { kind: 'linear', count: 'fingers', step: ['pitch', '0'] } },
      ],
    })
    expect(area(s, 'shape1')).toBeCloseTo(2400 - 600, 6)
    await s.run('project.variable.set', { name: 'fingers', value: '8' })
    expect(area(s, 'shape1')).toBeCloseTo(2400 - 480, 6)
    // a count that a variable makes invalid refuses the variable's change, naming the field
    const e = await s.fail(
      'project.variable.set',
      { name: 'fingers', value: '0.5' },
      'model.invariant',
    )
    expect(e.issues.some((i) => i.path.join('.').endsWith('items.1.repeat.count'))).toBe(true)
  })

  it('an edge break on a repeated outline: one chamfer of the pocket, no finding', async () => {
    const s = await setup()
    await s.run('design.shape.add', {
      partId: s.partId,
      items: [
        { kind: 'circle', center: ['0', '0'], diameter: '30' },
        {
          kind: 'rectangle',
          center: ['0', '15'],
          length: '4',
          width: '6',
          cornerRadius: '0',
          repeat: { kind: 'polar', count: '6', center: ['0', '0'] },
        },
      ],
    })
    await s.run('design.pocket.add', {
      partId: s.partId,
      shape: { kind: 'named', shapeId: 'shape1', center: ['50', '30'] },
      depth: '3',
    })
    await s.run('design.edgeBreak.add', {
      partId: s.partId,
      width: '0.5',
      targets: [{ edgeOf: 'pocket1' }],
    })
    expect(s.op('edgeBreak1_edge1')).toMatchObject({ kind: 'chamfer', edgeOf: 'pocket1' })
    expect(warnings(s).filter((w) => w.code.startsWith('dfm.edgeBreak'))).toEqual([])
  })
})

describe('FR8 undo titles', () => {
  const dto = (repeat?: unknown) =>
    ({
      kind: 'circle',
      op: 'add',
      center: [],
      diameter: {},
      ...(repeat === undefined ? {} : { repeat }),
    }) as unknown as Parameters<typeof itemEditTitle>[0]
  it('names an added, changed and removed repeat', () => {
    expect(itemEditTitle(dto(), dto({ kind: 'mirror' }))).toBe('Repeat Circle')
    expect(itemEditTitle(dto({ kind: 'mirror' }), dto({ kind: 'polar' }))).toBe(
      'Change Circle repeat',
    )
    expect(itemEditTitle(dto({ kind: 'mirror' }), dto())).toBe('Remove Circle repeat')
  })
})

it('the loops of a repeated shape are ordinary loops (no copy stored)', () => {
  const r = resolveDefinition(port, [
    withRepeat(rect(0, 0, 4, 4), { kind: 'linear', count: 3, step: [10, 0] }),
  ])
  const v = r.unwrap()
  expect(v.kind === 'region' && regionLoops(v.region)).toHaveLength(3)
})
