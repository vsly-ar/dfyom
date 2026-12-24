// @module-tag heavy
// FP1 (DF1356), FP2 (DF1357), FP3 (DF1358): a facing finished with a covering pattern (docs/modes/covering-finish.md). What is
// left of the stock is read off the exported program alone, swept through a height field.
import { uiSource } from '../commands/testing'
import { describe, expect, it } from 'vitest'
import { expectOk } from '../../shared/testing/result'
import { nodeRegion2d } from '../geometry/2d/testing/node-wasm'
import { len, libraryInput } from '../library/library.fixture'
import { exportPlan } from '../post/plan-export'
import { planOperationInputs } from './inputs'
import { machiningDTO } from './passes/roughing'
import { bull6, flat6 } from './plan.fixture'
import { Field, motions, rect, skinSheet, type Motion, type SkinSheet } from './skin.fixture'

const BLOCK = { length: '100 mm', width: '60 mm', thickness: '10 mm' }
const SIZE = { length: 100, width: 60, thickness: 10 }
const DEPTH = 0.4

const ops = (s: SkinSheet) => s.plan(s.planId).setups.flatMap((v) => v.operations)
const passes = (s: SkinSheet) => s.plan(s.planId).setups.flatMap((v) => v.passes)
const edit = (s: SkinSheet, ...entries: object[]) =>
  s.run('plan.operation.update', {
    planId: s.planId,
    planOperationId: ops(s)[0]!.id,
    passes: entries,
  })
const CROSS = { type: 'floor', params: { floorPattern: 'crosshatch' } }
const OUTLINE = { type: 'floor', params: { floorPattern: 'outlineRings' } }
const RINGS = { type: 'floor', params: { floorPattern: 'rings' } }

async function faced(region?: object, stock: object = BLOCK): Promise<SkinSheet> {
  const s = await skinSheet({ stock })
  await s.run('design.facing.add', {
    partId: s.partId,
    depth: `${DEPTH} mm`,
    ...(region === undefined ? {} : { region: { shape: region } }),
  })
  await s.planIt()
  return s
}

/** A closed outline (mm) as a design shape, and the points at least 0.3 mm inside it. */
function path(...pts: [number, number][]) {
  const mm = (p: [number, number]) => p.map(String)
  const middle = (k: 0 | 1) =>
    (Math.min(...pts.map((p) => p[k])) + Math.max(...pts.map((p) => p[k]))) / 2
  return {
    center: [`${middle(0)}`, `${middle(1)}`],
    shape: {
      kind: 'path',
      start: mm(pts[0]!),
      segments: pts.slice(1).map((p) => ({ kind: 'line', to: mm(p) })),
      closed: true,
    },
    inside: (x: number, y: number): boolean => {
      let inside = false
      for (const [i, a] of pts.entries()) {
        const b = pts[(i + 1) % pts.length]!
        const [dx, dy] = [b[0] - a[0], b[1] - a[1]]
        const t = Math.max(
          0,
          Math.min(1, ((x - a[0]) * dx + (y - a[1]) * dy) / (dx * dx + dy * dy)),
        )
        if (Math.hypot(x - a[0] - t * dx, y - a[1] - t * dy) < 0.3) return false
        if (a[1] > y !== b[1] > y && x < (dx * (y - a[1])) / dy + a[0]) inside = !inside
      }
      return inside
    },
  }
}

interface Swept {
  field: Field
  cuts: Motion[]
  /** The rapids that met stock (the tool 0.15 mm less in radius: the field's cells). */
  struck: Motion[]
}

/**
 * The program cut in a field of the block, its cells 0.25 mm. A tool set to Z0 on a surface the
 * program names stands on what is there: the height it states must be the stock's.
 */
async function swept(s: SkinSheet, setupId?: string, size = SIZE): Promise<Swept> {
  const { lines } = await s.program(setupId === undefined ? {} : { setupId })
  const field = new Field(0.25, size)
  let [radius, zero] = [0, 0]
  const spots = new Map<number, [number, number]>()
  const at = lines.map((l, i) => {
    const m = /^\(DFYOM TOOL CHANGE \d+: .*?, ([\d.]+) mm /.exec(l)
    if (m !== null) radius = Number(m[1]) / 2
    const below = /^\(Z0 for tool \d+: .*, ([\d.]+) below the stock top\)/.exec(l)
    if (below !== null) zero = -Number(below[1])
    const spot = /^\(Touch off Z here, X([-\d.]+) Y([-\d.]+):/.exec(l)
    if (spot !== null) spots.set(i, [Number(spot[1]), Number(spot[2])])
    return { radius, zero }
  })
  const cuts: Motion[] = []
  const struck: Motion[] = []
  for (const m of motions(lines)) {
    for (const [line, [x, y]] of spots) {
      if (line > m.line) continue
      const z = span(field, (u, v) => Math.hypot(u - x, v - y) < 1)
      expect(z).toEqual([at[line]!.zero, at[line]!.zero])
      spots.delete(line)
    }
    const { radius: r, zero: z0 } = at[m.line]!
    const cut = { ...m, points: m.points.map(([x, y, z]) => [x, y, +(z + z0).toFixed(6)] as const) }
    if (cut.rapid && field.cut(cut, r - 0.15) > 0) struck.push(cut)
    field.cut(cut, r)
    cuts.push(cut)
  }
  return { field, cuts, struck }
}

/** The lowest and highest the stock is left where `inside`. */
function span(f: Field, inside: (x: number, y: number) => boolean = () => true): [number, number] {
  let [lo, hi] = [Infinity, -Infinity]
  for (let j = 0; j < f.ny; j++)
    for (let i = 0; i < f.nx; i++) {
      if (!inside((i + 0.5) * f.cell, (j + 0.5) * f.cell)) continue
      const z = f.z[j * f.nx + i]!
      lo = Math.min(lo, z)
      hi = Math.max(hi, z)
    }
  return [lo, hi]
}

/** The directions (0–180°) cut at the face, by length (mm). */
function directions(cuts: readonly Motion[], z = -DEPTH): Map<number, number> {
  const out = new Map<number, number>()
  for (const m of cuts) {
    const [a, b] = [m.points[0]!, m.points.at(-1)!]
    const l = Math.hypot(b[0] - a[0], b[1] - a[1])
    if (m.rapid || l < 5 || Math.abs(a[2] - z) > 1e-6 || Math.abs(b[2] - z) > 1e-6) continue
    const deg = Math.round((Math.atan2(b[1] - a[1], b[0] - a[0]) * 180) / Math.PI)
    const d = ((deg % 180) + 180) % 180
    out.set(d, (out.get(d) ?? 0) + l)
  }
  return out
}

const errors = (s: SkinSheet) => s.findings().filter((w) => w.severity === 'error')

describe('a facing finished with a crosshatch (FP1)', () => {
  it('lands on size over the whole face, corners included', async () => {
    const s = await faced()
    await edit(s, CROSS)
    expect(errors(s)).toEqual([])
    const { field, cuts } = await swept(s)
    expect(span(field)).toEqual([-DEPTH, -DEPTH])
    const d = directions(cuts)
    expect([...d.keys()].sort((a, b) => a - b)).toEqual([45, 135])
    // the level before stands the leave above the face
    expect(directions(cuts, -DEPTH + 0.05).size).toBeGreaterThan(0)
    expect(cuts.every((m) => m.points.every((p) => p[2] >= -DEPTH - 1e-6))).toBe(true)
  })

  it.each([
    ['one way', { bothWays: 'off' }, undefined],
    ['other angles', { angle: '10°', angle2: '40°' }, undefined],
    ['the widest stepover', {}, '5.4 mm'],
  ])('%s: covers', async (_, params, stepover) => {
    const s = await faced()
    await edit(s, {
      type: 'floor',
      params: { ...CROSS.params, ...params },
      ...(stepover === undefined ? {} : { feeds: { overrides: { stepover } } }),
    })
    expect(errors(s)).toEqual([])
    const { field } = await swept(s)
    expect(span(field)).toEqual([-DEPTH, -DEPTH])
  })

  describe.each([
    ['crosshatch', CROSS],
    ['rings', RINGS],
    ['outline rings', OUTLINE],
  ])('%s', (_pattern, PATTERN) =>
    it.each([
      ['a triangle', path([0, 0], [100, 0], [0, 60]), path([100, 0], [100, 60], [0, 60])],
      [
        'an L',
        path([0, 0], [100, 0], [100, 25], [45, 25], [45, 60], [0, 60]),
        path([45, 25], [100, 25], [100, 60], [45, 60]),
      ],
    ])('covers %s beside a deeper face', async (_, face, lower) => {
      const s = await skinSheet({ stock: BLOCK })
      const facing = async (depth: number, { shape: item, center }: ReturnType<typeof path>) => {
        const { shapeId } = (await s.run('design.shape.add', {
          partId: s.partId,
          items: [item],
        })) as { shapeId: string }
        await s.run('design.facing.add', {
          partId: s.partId,
          depth: `${depth} mm`,
          region: { shape: { kind: 'named', shapeId, center } },
        })
      }
      await facing(1.5, lower)
      await facing(DEPTH, face)
      await s.planIt()
      await edit(s, PATTERN)
      const id = ops(s).find((o) => o.designOperationIds[0] === 'facing2')!.id
      await s.run('plan.operation.update', {
        planId: s.planId,
        planOperationId: id,
        passes: [PATTERN],
      })
      // the lower face has the stock of the higher one beside it (FP6)
      expect(errors(s)).toEqual([])
      const { field } = await swept(s)
      // the cells a quarter of a millimetre inside the outline
      expect(span(field, (x, y) => face.inside(x, y))).toEqual([-DEPTH, -DEPTH])
    }),
  )

  it('a framed part: also the waste beside it is faced as far as the tool goes', async () => {
    const s = await skinSheet({ stock: BLOCK })
    await s.run('design.part.update', {
      partId: s.partId,
      frame: { size: ['60', '36'], at: ['20', '12'] },
    })
    await s.run('design.facing.add', { partId: s.partId, depth: '2 mm' })
    await s.planIt()
    await edit(s, CROSS)
    expect(errors(s)).toEqual([])
    const { field } = await swept(s)
    expect(span(field, (x, y) => x > 20 && x < 80 && y > 12 && y < 48)).toEqual([-2, -2])
    // nothing is cut by the pattern that the levels before did not open
    const [lo, hi] = span(field, (x, y) => x > 17 && x < 83 && y > 9 && y < 51)
    expect(lo).toBe(-2)
    expect(hi).toBeLessThanOrEqual(-1.95 + 1e-6)
  })

  it('in a turned setup: the angles are the machine’s', async () => {
    const s = await faced()
    await s.run('plan.setup.update', {
      planId: s.planId,
      setupId: s.plan(s.planId).setups[0]!.id,
      rotation: 90,
    })
    await edit(s, { type: 'floor', params: { ...CROSS.params, angle: '10°', angle2: '60°' } })
    expect(errors(s)).toEqual([])
    const { cuts } = await swept(s)
    expect([...directions(cuts).keys()].sort((a, b) => a - b)).toEqual([10, 60])
  })

  it('off, deleted or another pattern: the facing goes to the face by itself', async () => {
    const s = await faced()
    await edit(s, CROSS)
    for (const change of [
      { type: 'floor', enabled: false },
      { type: 'floor', remove: true },
      { type: 'floor', params: { floorPattern: 'oneWay' } },
    ]) {
      await edit(s, change)
      expect(errors(s)).toEqual([])
      const { field, cuts } = await swept(s)
      expect(span(field)).toEqual([-DEPTH, -DEPTH])
      expect(directions(cuts).has(45)).toBe(false)
    }
  })

  it('is one undo step', async () => {
    const s = await faced()
    const before = JSON.stringify(passes(s))
    await edit(s, CROSS)
    expect(passes(s).find((p) => p.type === 'floor')?.params.floorPattern).toBe('crosshatch')
    await s.run('history.undo', {})
    expect(JSON.stringify(passes(s))).toBe(before)
  })
})

describe('a facing finished in rings (FP2)', () => {
  /** The program's arcs at the face, whole turns joined: their centre, radius and direction. */
  const arcs = async (s: SkinSheet) => {
    const { lines } = await s.program()
    const { cuts, field } = await swept(s)
    const flat = cuts.filter(
      (m) => /\bI|\bJ/.test(lines[m.line]!) && m.points.every((p) => Math.abs(p[2] + DEPTH) < 1e-6),
    )
    // the word in force (it is modal)
    const word = (line: number) =>
      lines
        .slice(0, line + 1)
        .findLast((l) => /^(N\d+ )?G[0-3]\b/.test(l))!
        .match(/G[0-3]\b/)![0]
    return { field, cuts, codes: new Set(flat.map((m) => word(m.line))) }
  }

  it('lands on size over the whole face, the centre and the corners included', async () => {
    const s = await faced()
    await edit(s, RINGS)
    expect(errors(s)).toEqual([])
    const { field, cuts } = await swept(s)
    expect(span(field, (x, y) => Math.hypot(x - 50, y - 30) < 3)).toEqual([-DEPTH, -DEPTH])
    expect(span(field)).toEqual([-DEPTH, -DEPTH])
    expect(cuts.every((m) => m.points.every((p) => p[2] >= -DEPTH - 1e-6))).toBe(true)
  })

  it.each([
    ['the widest stepover', {}, '5.4 mm'],
    ['the centre at a corner', { centreX: '-50 mm', centreY: '30 mm' }, undefined],
    ['the centre off the face', { centreX: '80 mm', centreY: '7 mm' }, undefined],
  ])('%s: covers', async (_, params, stepover) => {
    const s = await faced()
    await edit(s, {
      type: 'floor',
      params: { ...RINGS.params, ...params },
      ...(stepover === undefined ? {} : { feeds: { overrides: { stepover } } }),
    })
    expect(errors(s)).toEqual([])
    expect(span((await swept(s)).field)).toEqual([-DEPTH, -DEPTH])
  })

  it('true arcs, all the climb way; conventional the other way', async () => {
    const s = await faced()
    await edit(s, RINGS)
    expect((await arcs(s)).codes).toEqual(new Set(['G3']))
    await edit(s, { type: 'clear', params: { direction: 'conventional' } })
    const back = await arcs(s)
    expect(back.codes).toEqual(new Set(['G2']))
    expect(span(back.field)).toEqual([-DEPTH, -DEPTH])
  })

  it('in a turned setup the centre moves along the machine’s axes', async () => {
    const s = await faced()
    await s.run('plan.setup.update', {
      planId: s.planId,
      setupId: s.plan(s.planId).setups[0]!.id,
      rotation: 90,
    })
    const middle = async (centreX: string) => {
      await edit(s, { type: 'floor', params: { ...RINGS.params, centreX } })
      const { lines } = await s.program()
      const at = (await swept(s)).cuts.find(
        (m) => /\bI|\bJ/.test(lines[m.line]!) && Math.abs(m.points[0]![2] + DEPTH) < 1e-6,
      )!
      const word = (k: string) =>
        Number(new RegExp(`${k}(-?[\\d.]+)`).exec(lines[at.line]!)?.[1] ?? 0)
      return [at.points[0]![0] + word('I'), at.points[0]![1] + word('J')]
    }
    const [a, b] = [await middle('0'), await middle('10 mm')]
    expect(b[0]! - a[0]!).toBeCloseTo(10, 2)
    expect(b[1]! - a[1]!).toBeCloseTo(0, 2)
  })

  it('off or back to rows: the facing goes to the face by itself; too far a centre is refused', async () => {
    const s = await faced()
    await edit(s, RINGS)
    for (const change of [
      { type: 'floor', enabled: false },
      { type: 'floor', remove: true },
      { type: 'floor', params: { floorPattern: 'oneWay' } },
    ]) {
      await edit(s, change)
      expect(errors(s)).toEqual([])
      const got = await arcs(s)
      expect(span(got.field)).toEqual([-DEPTH, -DEPTH])
      expect(directions(got.cuts).size).toBe(1)
    }
    const r = await s.d.dispatch(
      'plan.operation.update',
      {
        planId: s.planId,
        planOperationId: ops(s)[0]!.id,
        passes: [{ type: 'floor', params: { ...RINGS.params, centreX: '1001 mm' } }],
      },
      uiSource(),
    )
    expect(r.unwrapErr().issues.map((i) => i.rule)).toEqual(['coverCentre'])
  })
})

describe('a facing finished in outline rings (FP3)', () => {
  it.each([
    ['the defaults', {}, undefined],
    ['the widest stepover', {}, '5.4 mm'],
    ['the roundest', { morph: '4' }, undefined],
    ['the least round, the widest stepover', { morph: '0.5' }, '5.4 mm'],
  ])(
    '%s: on size over the whole face, centre and corners included',
    async (_, params, stepover) => {
      const s = await faced()
      await edit(s, {
        type: 'floor',
        params: { ...OUTLINE.params, ...params },
        ...(stepover === undefined ? {} : { feeds: { overrides: { stepover } } }),
      })
      expect(s.findings().filter((w) => w.rule.startsWith('cover'))).toEqual([])
      expect(errors(s)).toEqual([])
      const { field, cuts } = await swept(s)
      expect(span(field)).toEqual([-DEPTH, -DEPTH])
      expect(cuts.every((m) => m.points.every((p) => p[2] >= -DEPTH - 1e-6))).toBe(true)
    },
  )

  it('a U beside a deeper face: covered, with a note that the rings follow its hull', async () => {
    const s = await skinSheet({ stock: BLOCK })
    const face = path([0, 0], [100, 0], [100, 60], [70, 60], [70, 25], [30, 25], [30, 60], [0, 60])
    const lower = path([30, 25], [70, 25], [70, 60], [30, 60])
    for (const [depth, { shape, center }] of [
      ['1.5 mm', lower],
      [`${DEPTH} mm`, face],
    ] as const) {
      const { shapeId } = (await s.run('design.shape.add', {
        partId: s.partId,
        items: [shape],
      })) as { shapeId: string }
      await s.run('design.facing.add', {
        partId: s.partId,
        depth,
        region: { shape: { kind: 'named', shapeId, center } },
      })
    }
    await s.planIt()
    const id = ops(s).find((o) => o.designOperationIds[0] === 'facing2')!.id
    await s.run('plan.operation.update', {
      planId: s.planId,
      planOperationId: id,
      passes: [OUTLINE],
    })
    expect(errors(s)).toEqual([])
    expect(s.findings().filter((w) => w.rule === 'coverHull')).toEqual([
      expect.objectContaining({ severity: 'info', planOperationId: id }),
    ])
    const { field } = await swept(s)
    expect(span(field, (x, y) => face.inside(x, y))).toEqual([-DEPTH, -DEPTH])
  })

  it('off: the facing goes to the face by itself; morph out of range is refused', async () => {
    const s = await faced()
    await edit(s, OUTLINE)
    await edit(s, { type: 'floor', enabled: false })
    const { field, cuts } = await swept(s)
    expect(span(field)).toEqual([-DEPTH, -DEPTH])
    expect(directions(cuts).size).toBe(1)
    const r = await s.d.dispatch(
      'plan.operation.update',
      {
        planId: s.planId,
        planOperationId: ops(s)[0]!.id,
        passes: [{ type: 'floor', params: { ...OUTLINE.params, morph: '5' } }],
      },
      uiSource(),
    )
    expect(r.unwrapErr().issues.map((i) => i.path.at(-1))).toEqual(['morph'])
  })
})

/** How far (mm) a point is from what stands; negative inside it. */
type Standing = (x: number, y: number) => number

/** From an upright box, negative inside. */
const box =
  (x0: number, y0: number, x1: number, y1: number): Standing =>
  (x, y) => {
    const [dx, dy] = [Math.max(x0 - x, x - x1), Math.max(y0 - y, y - y1)]
    return dx > 0 && dy > 0 ? Math.hypot(dx, dy) : Math.max(dx, dy)
  }
const nearest =
  (...all: Standing[]): Standing =>
  (x, y) =>
    Math.min(...all.map((d) => d(x, y)))

/**
 * What the program left beside `stands`: the face on size wherever a tool of `radius` can come, no
 * leave anywhere, and not a cell of what stands touched.
 */
function besideWalls(f: Field, face: Standing, stands: Standing, radius = 3, floor = -DEPTH) {
  const reached = (x: number, y: number): boolean => {
    // half a cell of play: the field's cells are 0.25 mm
    const d = stands(x, y)
    if (d >= radius) return true
    for (let a = 0; a < 360; a += 2)
      for (const r of [radius - 0.15, radius / 2]) {
        const [u, v] = [
          x + r * Math.cos((a * Math.PI) / 180),
          y + r * Math.sin((a * Math.PI) / 180),
        ]
        if (stands(u, v) >= radius + 0.01) return true
      }
    return false
  }
  const at = (inside: (x: number, y: number) => boolean) => span(f, inside)
  return {
    onSize: at((x, y) => face(x, y) < -0.01 && stands(x, y) > 0.2 && reached(x, y)),
    lowest: at(() => true)[0],
    // cut at all, but not to size: the leave
    leave: (() => {
      let n = 0
      for (let j = 0; j < f.ny; j++)
        for (let i = 0; i < f.nx; i++) {
          const [x, y] = [(i + 0.5) * f.cell, (j + 0.5) * f.cell]
          const z = f.z[j * f.nx + i]!
          if (face(x, y) < -0.01 && z < -1e-6 && z > floor + 1e-6) n++
        }
      return n
    })(),
    wall: at((x, y) => stands(x, y) < -0.01),
  }
}

/** Whether a fed move goes straight down to the face over the stock: it would leave a mark. */
const plunges = (cuts: readonly Motion[], radius = 3): boolean =>
  cuts.some((m) => {
    const [a, b] = [m.points[0]!, m.points.at(-1)!]
    if (m.rapid || b[2] > -DEPTH + 1e-6 || a[2] <= b[2] + 1e-6) return false
    return Math.hypot(b[0] - a[0], b[1] - a[1]) < 1e-3 && box(0, 0, 100, 60)(b[0], b[1]) < radius
  })

const SIZED = { onSize: [-DEPTH, -DEPTH], lowest: -DEPTH, leave: 0, wall: [0, 0] }

describe('a pattern beside what stands (FP6)', () => {
  const PATTERNS = [
    ['crosshatch', CROSS],
    ['one way', { type: 'floor', params: { ...CROSS.params, bothWays: 'off' } }],
    ['rings', RINGS],
    ['outline rings', OUTLINE],
  ] as const

  describe.each(PATTERNS)('%s', (_name, PATTERN) => {
    it('one wall: on size up to it, the wall untouched', async () => {
      const s = await faced(rect([30, 30], 60, 60))
      await edit(s, PATTERN)
      expect(errors(s)).toEqual([])
      const { field, cuts } = await swept(s)
      expect(besideWalls(field, box(0, 0, 60, 60), box(60, -99, 199, 199))).toEqual(SIZED)
      expect(plunges(cuts)).toBe(false)
    })

    it('the widest stepover, conventional: still on size up to the wall', async () => {
      const s = await faced(rect([30, 20], 60, 40))
      await edit(
        s,
        { type: 'clear', params: { direction: 'conventional' } },
        { ...PATTERN, feeds: { overrides: { stepover: '5.4 mm' } } },
      )
      expect(errors(s)).toEqual([])
      const { field, cuts } = await swept(s)
      const stands = nearest(box(60, -99, 199, 199), box(-99, 40, 199, 199))
      expect(besideWalls(field, box(0, 0, 60, 40), stands)).toEqual(SIZED)
      expect(plunges(cuts)).toBe(false)
    })

    it('two walls and their corner', async () => {
      const s = await faced(rect([30, 20], 60, 40))
      await edit(s, PATTERN)
      expect(errors(s)).toEqual([])
      const { field } = await swept(s)
      const stands = nearest(box(60, -99, 199, 199), box(-99, 40, 199, 199))
      expect(besideWalls(field, box(0, 0, 60, 40), stands)).toEqual(SIZED)
    })
  })
  const zonesOf = (s: SkinSheet): Standing => {
    const id = ops(s)[0]!.id
    const input = expectOk(planOperationInputs(s.d.doc, s.planId, [id], nodeRegion2d()))[0]!
    const { zones, margin } = input.keepOut!
    return nearest(
      ...zones.map(({ footprint: f }): Standing => {
        if (f.kind === 'circle')
          return (x, y) => Math.hypot(x - f.center[0], y - f.center[1]) - f.radius - margin
        const [xs, ys] = [f.points.map((q) => q[0]), f.points.map((q) => q[1])]
        const b = box(Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys))
        return (x, y) => b(x, y) - margin
      }),
    )
  }
  const hold = (s: SkinSheet, items: object[]) =>
    s.run('plan.workholding.set', {
      planId: s.planId,
      setupId: s.plan(s.planId).setups[0]!.id,
      items,
    })
  const clamp = (at: string, top: string) => ({
    kind: 'toeClamp',
    edge: 'uMin',
    at,
    width: '10',
    grip: '5',
    reach: '10',
    top,
  })
  const vise = (protrusion: string) => ({
    kind: 'vise',
    axis: 'v',
    jawThickness: '10',
    jawLength: '80',
    protrusion,
  })
  const WHOLE = box(0, 0, 100, 60)
  const uncut = (s: SkinSheet) =>
    s.findings().filter((w) => w.code === 'plan.workholding.unmachined')

  describe.each(PATTERNS)('%s', (_name, PATTERN) => {
    it.each([
      ['a clamp in the corner', [clamp('6', '1')]],
      ['a clamp on an edge', [clamp('30', '1')]],
      ['a screw in the middle', [{ kind: 'screw', center: ['50', '30'], top: '1' }]],
    ])('%s: goes round it, says what stays, leaves no allowance', async (_, items) => {
      const s = await faced()
      await hold(s, items)
      await edit(s, PATTERN)
      expect(errors(s)).toEqual([])
      expect(uncut(s)).toHaveLength(1)
      const { field, cuts } = await swept(s)
      expect(besideWalls(field, WHOLE, zonesOf(s))).toEqual(SIZED)
      expect(plunges(cuts)).toBe(false)
    })

    it('another part close by: up to its frame, not into it', async () => {
      const s = await skinSheet({ stock: BLOCK })
      await s.run('design.part.update', {
        partId: s.partId,
        frame: { size: ['30', '40'], at: ['10', '10'] },
      })
      await s.run('design.part.add', {
        name: 'Lid',
        onStockOf: s.partId,
        frame: { size: ['30', '40'], at: ['43', '10'] },
      })
      await s.run('design.facing.add', { partId: s.partId, depth: `${DEPTH} mm` })
      await s.planIt()
      await edit(s, PATTERN)
      expect(errors(s)).toEqual([])
      const { field } = await swept(s)
      const other = box(43, 10, 73, 50)
      expect(besideWalls(field, box(10, 10, 40, 50), other)).toEqual(SIZED)
    })
  })

  it.each(PATTERNS)('%s in a turned setup, a clamp in it', async (_, PATTERN) => {
    const s = await faced()
    await s.run('plan.setup.update', {
      planId: s.planId,
      setupId: s.plan(s.planId).setups[0]!.id,
      rotation: 90,
    })
    await hold(s, [clamp('30', '1')])
    await edit(s, PATTERN)
    expect(errors(s)).toEqual([])
    expect(uncut(s)).toHaveLength(1)
    const { field } = await swept(s, undefined, { ...SIZE, length: 60, width: 100 })
    expect(besideWalls(field, box(0, 0, 60, 100), zonesOf(s))).toEqual(SIZED)
  })

  it.each([
    ['off', { type: 'floor', enabled: false }],
    ['deleted', { type: 'floor', remove: true }],
  ])('%s beside a wall: the clearing goes to size', async (_, change) => {
    for (const [, PATTERN] of PATTERNS) {
      const s = await faced(rect([30, 20], 60, 40))
      await edit(s, PATTERN)
      await edit(s, change)
      expect(errors(s)).toEqual([])
      const { field } = await swept(s)
      const stands = nearest(box(60, -99, 199, 199), box(-99, 40, 199, 199))
      expect(besideWalls(field, box(0, 0, 60, 40), stands)).toEqual(SIZED)
    }
  })

  it('a clamp beside the face, or below it, leaves nothing uncut', async () => {
    const s = await faced()
    await edit(s, CROSS)
    for (const items of [
      [{ kind: 'screw', center: ['-8', '30'], top: '1' }],
      [vise('5')],
      [vise('0.3')],
      [{ kind: 'screw', center: ['-40', '30'], top: '2' }],
    ]) {
      await hold(s, items)
      expect(errors(s)).toEqual([])
      const { field } = await swept(s)
      expect(besideWalls(field, WHOLE, zonesOf(s)).leave).toBe(0)
    }
  })

  it.each([
    ['above the retract height', '1', true],
    ['flush, below it', '0', false],
  ])('a facing round a screw %s: exports, over it where it must (DF1370)', async (_, top, over) => {
    const s = await faced()
    await hold(s, [{ kind: 'screw', center: ['50', '30'], top }])
    expect(errors(s)).toEqual([])
    const { field, cuts } = await swept(s)
    expect(besideWalls(field, WHOLE, zonesOf(s))).toMatchObject({ leave: 0, wall: [0, 0] })
    const rapids = cuts.filter((m) => m.rapid)
    const clearance = Math.max(...rapids.flatMap((m) => m.points.map((q) => q[2])))
    const high = rapids.filter((m) => m.points.every((q) => q[2] >= clearance - 1e-6))
    // the first way to the cut is one
    expect(high.length > 1).toBe(over)
  })

  it('off with a clamp on the face: the clearing goes to size round it', async () => {
    const s = await faced()
    await hold(s, [clamp('30', '1')])
    await edit(s, RINGS)
    await edit(s, { type: 'floor', enabled: false })
    const { field } = await swept(s)
    expect(besideWalls(field, WHOLE, zonesOf(s))).toMatchObject({ leave: 0, wall: [0, 0] })
  })

  it('no room for the tool between what stands: refused', async () => {
    const s = await faced(rect([30, 30], 4, 4))
    await edit(s, CROSS)
    expect(errors(s).map((w) => w.rule)).toContain('coverRoom')
  })

  describe.each([
    ['a larger', '10', 1],
    ['a smaller', '3', 0],
  ])('%s floor tool', (_name, diameter, notes) => {
    it('beside a clamp', async () => {
      const s = await faced()
      await hold(s, [clamp('6', '1'), clamp('40', '1')])
      const { id: tool } = (await s.run('library.tool.add', {
        values: libraryInput({ ...flat6(), name: 'Finisher', diameter: len(diameter) }),
      })) as { id: string }
      await edit(s, { ...CROSS, tool })
      expect(errors(s)).toEqual([])
      const { field } = await swept(s)
      expect(besideWalls(field, WHOLE, zonesOf(s))).toEqual(SIZED)
    })

    it.each(PATTERNS)('%s: no leave in the corner', async (_, PATTERN) => {
      const s = await faced(rect([30, 20], 60, 40))
      const { id: tool } = (await s.run('library.tool.add', {
        values: libraryInput({ ...flat6(), name: 'Finisher', diameter: len(diameter) }),
      })) as { id: string }
      await edit(s, { ...PATTERN, tool })
      expect(errors(s)).toEqual([])
      expect(s.findings().filter((w) => w.rule === 'coverRest')).toHaveLength(notes)
      const { field } = await swept(s)
      const stands = nearest(box(60, -99, 199, 199), box(-99, 40, 199, 199))
      expect(besideWalls(field, box(0, 0, 60, 40), stands)).toEqual(SIZED)
    })
  })
})

describe('a crosshatch is refused (FP1)', () => {
  it('values out of range', async () => {
    const s = await faced()
    const refused = async (params: object) => {
      const r = await s.d.dispatch(
        'plan.operation.update',
        {
          planId: s.planId,
          planOperationId: ops(s)[0]!.id,
          passes: [{ type: 'floor', params: { ...CROSS.params, ...params } }],
        },
        uiSource(),
      )
      return r.unwrapErr().issues.map((i) => i.rule)
    }
    expect(await refused({ floorAllowance: '0.4 mm' })).toEqual(['coverLeave'])
    expect(await refused({ floorAllowance: '0.01 mm' })).toEqual(['coverLeave'])
    expect(await refused({ angle2: '50°' })).toEqual(['coverAngles'])
  })
})

describe('a floor pass with a tool of its own (FP1)', () => {
  const FINER = { name: 'Finisher', diameter: len('4') }
  const add = async (s: SkinSheet, values: object) =>
    ((await s.run('library.tool.add', { values: libraryInput(values) })) as { id: string }).id
  async function withTool(values: object = {}, params: object = CROSS.params) {
    const s = await faced()
    const tool = await add(s, { ...flat6(), ...FINER, ...values })
    await edit(s, { type: 'floor', params, tool })
    return { s, tool }
  }
  const view = (s: SkinSheet) =>
    machiningDTO(s.plan(s.planId)).setups.flatMap((v) => v.operations.map((o) => o.id))

  it.each([
    ['a crosshatch', CROSS.params],
    ['rings', RINGS.params],
    ['outline rings', OUTLINE.params],
    ['rows', { floorPattern: 'zigzag', floorAllowance: '0.1 mm' }],
  ])('%s: the clearing leaves it, the other tool cuts to size', async (_, params) => {
    const { s } = await withTool({}, params)
    const id = ops(s)[0]!.id
    expect(view(s)).toEqual([id, `${id}_floor`])
    expect(errors(s)).toEqual([])
    const { lines } = await s.program()
    expect(lines.filter((l) => l.startsWith('(DFYOM TOOL CHANGE')).length).toBe(2)
    const { field, cuts } = await swept(s)
    expect(span(field)).toEqual([-DEPTH, -DEPTH])
    const change = lines.findLastIndex((l) => l.startsWith('(DFYOM TOOL CHANGE'))
    const low = Math.min(
      ...cuts.filter((m) => m.line < change).flatMap((m) => m.points.map((p) => p[2])),
    )
    expect(low).toBeCloseTo(params.floorPattern === 'zigzag' ? -DEPTH + 0.1 : -DEPTH + 0.05, 6)
  })

  it('off, its tool taken off or refused: nothing is left standing', async () => {
    const { s } = await withTool()
    await edit(s, { type: 'floor', enabled: false })
    expect(view(s)).toHaveLength(1)
    expect(span((await swept(s)).field)).toEqual([-DEPTH, -DEPTH])
    await edit(s, { type: 'floor', enabled: true, tool: null })
    expect(view(s)).toHaveLength(1)
    expect(errors(s)).toEqual([])
    expect(span((await swept(s)).field)).toEqual([-DEPTH, -DEPTH])

    const wide = await withTool()
    // over 90 % of its flat Ø: not covered
    const bull = await add(wide.s, { ...bull6(), name: 'Bull' })
    await edit(wide.s, {
      type: 'floor',
      tool: bull,
      feeds: { overrides: { stepover: '3 mm' } },
    })
    expect(errors(wide.s)).toEqual([
      expect.objectContaining({
        rule: 'coverStepover',
        planOperationId: ops(wide.s)[0]!.id,
        field: 'passes.floor.stepover',
      }),
    ])
    const inputs = expectOk(
      planOperationInputs(wide.s.d.doc, wide.s.planId, [ops(wide.s)[0]!.id], nodeRegion2d()),
    )
    expect(inputs.map((i) => i.floorFinish)).toEqual([undefined])
    expect(
      (await exportPlan(wide.s.d.doc, wide.s.planId, wide.s.services as never, {})).isErr(),
    ).toBe(true)
  })

  it('a bull nose end mill: its stepover follows its flat', async () => {
    const { s } = await withTool({ ...bull6() })
    expect(errors(s)).toEqual([])
    expect(span((await swept(s)).field)).toEqual([-DEPTH, -DEPTH])
  })

  it('the operation’s own tool is no other one', async () => {
    const { s } = await withTool()
    const own = s.plan(s.planId).snapshots.find((x) => x.id === ops(s)[0]!.tool)!.libraryItemId
    await edit(s, { type: 'floor', tool: own })
    expect(passes(s).find((p) => p.type === 'floor')?.tool).toBeUndefined()
  })
  it('marked as cut already: the clearing goes to the face', async () => {
    const { s } = await withTool()
    await edit(s, { type: 'floor', cut: true })
    const { field, cuts } = await swept(s)
    expect(span(field)).toEqual([-DEPTH, -DEPTH])
    expect(directions(cuts).has(45)).toBe(false)
  })

  it('a pocket’s floor takes no tool of its own', async () => {
    const s = await pocketed()
    const tool = await add(s, { ...flat6(), ...FINER })
    const r = await s.d.dispatch(
      'plan.operation.update',
      { planId: s.planId, planOperationId: ops(s)[0]!.id, passes: [{ type: 'floor', tool }] },
      uiSource(),
    )
    expect(r.unwrapErr().issues.map((i) => i.rule)).toEqual(['notForPass'])
  })
})

const POCKET = 3
/** A pocket's rectangle, its corners the tool's. */
const tray = (y = 30, width = 40, cornerRadius = '3 mm') => ({
  ...rect([50, y], 60, width),
  cornerRadius,
})
async function pocketed(shape: object = tray(), more: object = {}) {
  const s = await skinSheet({ stock: BLOCK })
  await s.run('design.pocket.add', { partId: s.partId, shape, depth: `${POCKET}`, ...more })
  await s.planIt()
  return s
}

describe('a pattern on a pocket’s floor (FP6)', () => {
  const PATTERNS = [
    ['crosshatch', CROSS],
    ['rings', RINGS],
    ['outline rings', OUTLINE],
  ] as const
  const IN = box(20, 10, 80, 50)
  /** Everything but the pocket, and its island. */
  const walls =
    (inside: Standing, ...islands: Standing[]): Standing =>
    (x, y) =>
      Math.min(-inside(x, y), ...islands.map((d) => d(x, y)))
  const FLOOR = { ...SIZED, onSize: [-POCKET, -POCKET], lowest: -POCKET }
  const left = (field: Field, stands: Standing, radius = 3) =>
    besideWalls(field, IN, stands, radius, -POCKET)
  const ROUND: Standing = (x, y) => Math.hypot(x - 40, y - 30) - 6
  /** The pocket with a round island. */
  const ringed = async () => {
    const s = await skinSheet({ stock: BLOCK })
    await s.run('design.shape.add', {
      partId: s.partId,
      name: 'Tray',
      items: [
        { ...tray(), op: 'add', center: ['0', '0'] },
        { kind: 'circle', op: 'subtract', center: ['-10', '0'], diameter: '12' },
      ],
    })
    const shapeId = s.d.doc.parts[s.partId]!.shapes![0]!.id
    await s.run('design.pocket.add', {
      partId: s.partId,
      shape: { kind: 'named', shapeId, center: ['50', '30'] },
      depth: `${POCKET}`,
    })
    await s.planIt()
    return s
  }
  const down = (cuts: readonly Motion[]) =>
    cuts.some((m) => {
      const [a, b] = [m.points[0]!, m.points.at(-1)!]
      const still = Math.hypot(b[0] - a[0], b[1] - a[1]) < 1e-3
      return !m.rapid && still && b[2] < -POCKET + 1e-6 && a[2] > b[2] + 1e-6
    })

  it.each(PATTERNS)('%s: on size up to the walls', async (_, PATTERN) => {
    const s = await pocketed()
    await edit(s, PATTERN)
    expect(errors(s)).toEqual([])
    const { field, cuts } = await swept(s)
    expect(left(field, walls(IN))).toEqual(FLOOR)
    expect(down(cuts)).toBe(false)
  })

  it.each(PATTERNS)('%s round an island; off or deleted: on size too', async (_, PATTERN) => {
    const s = await ringed()
    for (const change of [
      PATTERN,
      { type: 'floor', enabled: false },
      { type: 'floor', enabled: true },
      { type: 'floor', params: { floorPattern: null } },
      PATTERN,
      { type: 'floor', remove: true },
    ]) {
      await edit(s, change)
      expect(errors(s)).toEqual([])
      const { field, cuts } = await swept(s)
      expect(left(field, walls(IN, ROUND))).toEqual(FLOOR)
      if (change === PATTERN) expect(down(cuts)).toBe(false)
    }
  })

  describe.each(['offset', 'adaptive'])('no rapid meets stock, %s clearing', (clearing) =>
    it.each(
      PATTERNS.flatMap(([name, PATTERN]) => [
        [name, 'on', PATTERN] as const,
        [name, 'off', PATTERN] as const,
      ]),
    )('%s, the walls pass %s', async (_, walls, PATTERN) => {
      const s = await ringed()
      await edit(
        s,
        { type: 'clear', params: { clearing } },
        { type: 'walls', enabled: walls === 'on' },
        PATTERN,
      )
      const { struck } = await swept(s)
      expect(struck.map((m) => m.points.at(-1))).toEqual([])
    }),
  )

  it.each(PATTERNS)('%s: the widest stepover, adaptive clearing', async (_, PATTERN) => {
    const s = await ringed()
    await edit(
      s,
      { type: 'clear', params: { clearing: 'adaptive' } },
      { ...PATTERN, feeds: { overrides: { stepover: '5.4 mm' } } },
    )
    expect(errors(s)).toEqual([])
    expect(left((await swept(s)).field, walls(IN, ROUND))).toEqual(FLOOR)
  })

  it.each(PATTERNS)('%s: past an open side, no contour there', async (_, PATTERN) => {
    const s = await pocketed(tray(45))
    await edit(s, PATTERN)
    expect(errors(s)).toEqual([])
    const { field, cuts } = await swept(s)
    const open = box(20, 25, 80, 99)
    expect(besideWalls(field, box(20, 25, 80, 60), walls(open), 3, -POCKET)).toEqual(FLOOR)
    // a feed at depth along the open edge would be the contour's (or the outline's own ring)
    if (PATTERN === OUTLINE) return
    const along = cuts.filter(
      (m) =>
        !m.rapid &&
        m.points.every((q) => Math.abs(q[2] + POCKET) < 1e-6 && q[1] > 58) &&
        Math.abs(m.points[0]![0] - m.points.at(-1)![0]) > 30,
    )
    expect(along).toEqual([])
  })

  it.each(PATTERNS)('%s: round a clamp in it', async (_, PATTERN) => {
    const s = await pocketed()
    await s.run('plan.workholding.set', {
      planId: s.planId,
      setupId: s.plan(s.planId).setups[0]!.id,
      items: [{ kind: 'screw', center: ['50', '30'], top: '1' }],
    })
    await edit(s, PATTERN)
    expect(errors(s)).toEqual([])
    const { field } = await swept(s)
    // an 8 mm head and its 2 mm margin
    const screw: Standing = (x, y) => Math.hypot(x - 50, y - 30) - 6
    expect(left(field, walls(IN, screw))).toEqual(FLOOR)
  })

  it('a bull nose, its radius the floor’s: on size inside its fillet', async () => {
    const s = await pocketed(undefined, { floorRadius: '2' })
    const { id: tool } = (await s.run('library.tool.add', {
      values: libraryInput(bull6()),
    })) as { id: string }
    await s.run('plan.tool.assign', {
      planId: s.planId,
      planOperationId: ops(s)[0]!.id,
      toolLibraryItemId: tool,
    })
    await edit(s, CROSS)
    expect(errors(s)).toEqual([])
    // the flat end (Ø 2) sizes the stepover; swept with it the flat floor inside the fillet (2 mm
    // from the wall) is on size, and nothing cuts nearer the wall than the tool's radius
    const { cuts } = await swept(s)
    const flat = new Field(0.1, SIZE)
    for (const m of cuts) flat.cut(m, 1)
    expect(span(flat, (x, y) => IN(x, y) < -2.6)).toEqual([-POCKET, -POCKET])
    const deep = cuts.flatMap((m) => m.points.filter((q) => q[2] < -1e-6))
    expect(Math.max(...deep.map((q) => IN(q[0], q[1])))).toBeCloseTo(-3, 2)
  })

  it.each(PATTERNS)('%s: open into a framed part’s waste, a contour there', async (_, PATTERN) => {
    const s = await skinSheet({ stock: BLOCK })
    await s.run('design.part.update', {
      partId: s.partId,
      frame: { size: ['70', '40'], at: ['10', '10'] },
    })
    await s.run('design.pocket.add', {
      partId: s.partId,
      shape: { ...tray(), center: ['35', '35'], length: '40', width: '20' },
      depth: `${POCKET}`,
    })
    await s.planIt()
    await edit(s, PATTERN)
    expect(errors(s)).toEqual([])
    const { field } = await swept(s)
    const inside = box(25, 35, 65, 50)
    expect(besideWalls(field, inside, walls(box(25, 35, 65, 99)), 3, -POCKET)).toMatchObject({
      onSize: [-POCKET, -POCKET],
      leave: 0,
      lowest: -POCKET,
    })
  })

  it('its own settings change the pattern: angle, centre, morph', async () => {
    const s = await pocketed()
    const cut = async (params: object) => {
      await edit(s, { type: 'floor', params })
      expect(errors(s)).toEqual([])
      const { field, cuts } = await swept(s)
      expect(left(field, walls(IN))).toEqual(FLOOR)
      return JSON.stringify(cuts.map((m) => m.points.at(-1)))
    }
    for (const [params, more] of [
      [CROSS.params, { angle: '30°' }],
      [RINGS.params, { centreX: '8 mm' }],
      [OUTLINE.params, { morph: '3' }],
    ] as const) {
      const before = await cut(params)
      expect(await cut({ ...params, ...more })).not.toBe(before)
    }
  })

  it('a surface finish on the same floor: no finding, the floor still on size below it', async () => {
    const s = await skinSheet({ stock: BLOCK })
    await s.run('design.pocket.add', { partId: s.partId, shape: tray(), depth: `${POCKET}` })
    await s.run('design.surfaceFinish.add', { partId: s.partId, on: 'pocket1.floor' })
    await s.planIt()
    const before = s.findings().map((w) => [w.code, w.rule])
    await edit(s, CROSS)
    expect(errors(s)).toEqual([])
    expect(s.findings().map((w) => [w.code, w.rule])).toEqual(before)
    const { cuts } = await swept(s)
    // the spots, 0.05 mm deep, come after the pattern's last cut
    // (each goes straight down through the floor's level)
    const at = (z: number, down: boolean) =>
      cuts.map((m) => {
        const [a, b] = [m.points[0]!, m.points.at(-1)!]
        const straight = Math.hypot(b[0] - a[0], b[1] - a[1]) < 1e-3
        return !m.rapid && straight === down && Math.abs(b[2] - z) < 1e-6
      })
    const [cut, spot] = [at(-POCKET, false), at(-POCKET - 0.05, true)]
    expect(cut).toContain(true)
    expect(spot.indexOf(true)).toBeGreaterThan(cut.lastIndexOf(true))
    const field = new Field(0.25, SIZE)
    for (const m of cuts.slice(0, spot.indexOf(true))) field.cut(m, 3)
    expect(left(field, walls(IN))).toEqual(FLOOR)
  })

  it('refused in tiles, on a tilted plane', async () => {
    const tiled = await skinSheet({ stock: { ...BLOCK, length: '1300 mm' } })
    await tiled.run('design.pocket.add', {
      partId: tiled.partId,
      shape: { ...tray(), center: ['650', '30'], length: '1240' },
      depth: `${POCKET}`,
    })
    await tiled.planIt()
    await edit(tiled, CROSS)
    await tiled.run('plan.setup.update', {
      planId: tiled.planId,
      setupId: (tiled.plan(tiled.planId).setups[0] as { id: string }).id,
      tiling: {},
    })
    expect(errors(tiled).map((w) => w.rule)).toContain('coverFace')
    const tilted = await skinSheet({ stock: BLOCK })
    await tilted.run('design.plane.set', {
      partId: tilted.partId,
      face: '+z',
      hinge: 'vMax',
      angle: '5',
    })
    await tilted.run('design.pocket.add', {
      partId: tilted.partId,
      on: 'plane1',
      shape: { ...tray(), length: '30', width: '20' },
      depth: `${POCKET}`,
    })
    await tilted.planIt()
    await edit(tilted, CROSS)
    expect(errors(tilted).map((w) => w.rule)).toContain('coverFace')
  })

  it('refused: through, no room, a facing’s rows', async () => {
    const floor = async (s: SkinSheet, params: object) =>
      (
        await s.d.dispatch(
          'plan.operation.update',
          { planId: s.planId, planOperationId: ops(s)[0]!.id, passes: [{ type: 'floor', params }] },
          uiSource(),
        )
      )
        .unwrapErr()
        .issues.map((i) => i.rule)
    const through = await pocketed(undefined, { through: true })
    expect(await floor(through, CROSS.params)).toEqual(['throughFloor'])
    const narrow = await pocketed(tray(30, 6.1))
    await edit(narrow, CROSS)
    expect(errors(narrow).map((w) => w.rule)).toContain('coverRoom')
    expect(await floor(await pocketed(), { floorPattern: 'zigzag' })).toEqual(['notForKind'])
  })
})
