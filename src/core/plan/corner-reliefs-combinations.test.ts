// Corner reliefs with the rest of the app (docs/modes/corner-reliefs.md#testing): onion skin, tabs,
// finishing passes, roughing, adaptive clearing, side faces, inch projects, mirrored clones,
// patterns, chamfers, cut state and split parts. The programs' text alone is swept
// (relief.fixture.ts); what may be cut is worked out by hand.
import { describe, expect, it } from 'vitest'
import type { OperationDTO } from '../design/part.dto'
import {
  columns,
  dogboneAt,
  inBox,
  inCircle,
  reliefSheet,
  SHEET,
  specific,
  swept,
  type Point,
} from './relief.fixture'
import { ranMachine } from '../run/last-run.fixture'
import { rect, skinPauseLine, type Field, type SkinSheet } from './skin.fixture'

const TOL = 0.02
const T = SHEET.thickness
const errors = (s: SkinSheet) => s.findings().filter((w) => w.severity === 'error')
const stored = (s: SkinSheet, id: string) =>
  s.part().operations.find((o) => o.id === id) as OperationDTO & {
    reliefs?: { corners?: number[]; tboneWall?: string; cornerWalls?: object[] }
  }
const planOp = (s: SkinSheet, design: string) =>
  s
    .plan(s.planId)
    .setups.flatMap((x) => x.operations)
    .find((o) => o.designOperationIds.includes(design))!.id
const passes = (s: SkinSheet, design: string, list: object[]) =>
  s.run('plan.operation.update', {
    planId: s.planId,
    planOperationId: planOp(s, design),
    passes: list,
  })

interface Box {
  readonly min: Point
  readonly max: Point
}
const box = (center: Point, length: number, width: number): Box => ({
  min: [center[0] - length / 2, center[1] - width / 2],
  max: [center[0] + length / 2, center[1] + width / 2],
})
const cornersOf = ({ min, max }: Box): { at: Point; air: Point }[] => [
  { at: min, air: [1, 1] },
  { at: [max[0], min[1]], air: [-1, 1] },
  { at: max, air: [-1, -1] },
  { at: [min[0], max[1]], air: [1, -1] },
]
const dogbones = (b: Box, r: number) => cornersOf(b).map((c) => dogboneAt(c.at, c.air, r))

/** The mate of every box goes in to `depth`, and nothing but the boxes and the circles is cut. */
function fits(
  field: Field,
  boxes: readonly Box[],
  circles: readonly Point[],
  r: number,
  depth: number,
) {
  for (const b of boxes)
    expect(columns(field, (p, z) => inBox(p, b.min, b.max) && z > -depth + 1e-3)).toEqual([])
  onlyIn(field, boxes, circles, r)
}
function onlyIn(field: Field, boxes: readonly Box[], circles: readonly Point[], r: number) {
  expect(
    columns(
      field,
      (p, z) =>
        z < -1e-3 &&
        !boxes.some((b) => inBox(p, b.min, b.max, TOL)) &&
        !circles.some((q) => inCircle(p, q, r + TOL)),
    ),
  ).toEqual([])
}

const OPENING = box([40, 30], 30, 20)
const opening = (s: SkinSheet, extra: object = {}) =>
  s.run('design.profile.add', {
    partId: s.partId,
    shape: rect([40, 30], 30, 20),
    side: 'inside',
    slotWidth: '6 mm',
    reliefs: {},
    tool: specific(s.tools.flat6),
    ...extra,
  })
const square = (s: SkinSheet, extra: object = {}) =>
  s.run('design.pocket.add', {
    partId: s.partId,
    shape: rect([40, 30], 30, 20),
    depth: '4 mm',
    reliefs: {},
    tool: specific(s.tools.flat6),
    ...extra,
  })

describe('through profiles', () => {
  it('onion skin: the reliefs stop at the top of the skin and go through in the skin pass', async () => {
    const s = await reliefSheet()
    await opening(s, { skin: { thickness: '0.3 mm' } })
    await s.planIt()
    expect(errors(s)).toEqual([])
    const { lines } = await s.program()
    const pause = skinPauseLine(lines)
    expect(pause).toBeGreaterThan(0)
    const before = swept(lines, pause)
    const centres = dogbones(OPENING, 3.05)
    expect(before.z.reduce((a, z) => Math.min(a, z), 0)).toBeGreaterThanOrEqual(-T + 0.3 - 1e-3)
    const after = swept(lines)
    for (const [k, c] of centres.entries()) {
      // the corner itself, at the far side of its relief
      const { at, air } = cornersOf(OPENING)[k]!
      const tip: Point = [at[0] + air[0] * 0.1, at[1] + air[1] * 0.1]
      expect(before.at(...c)).toBeCloseTo(-T + 0.3, 3)
      expect(before.at(...tip)).toBeCloseTo(-T + 0.3, 3)
      expect(after.at(...c)).toBeLessThanOrEqual(-T + 1e-6)
      expect(after.at(...tip)).toBeLessThanOrEqual(-T + 1e-6)
    }
    onlyIn(after, [OPENING], centres, 3.05)
  }, 60_000)

  it('tabs stay whole beside relieved corners, where they are without reliefs', async () => {
    const tabbed = async (extra: object) => {
      const s = await reliefSheet()
      await opening(s, {
        tabs: { positions: ['15 mm', '40 mm', '65 mm', '90 mm'], width: '6 mm', thickness: '2 mm' },
        ...extra,
      })
      await s.planIt()
      expect(errors(s)).toEqual([])
      return swept((await s.program()).lines)
    }
    const field = await tabbed({})
    onlyIn(field, [OPENING], dogbones(OPENING, 3.05), 3.05)
    // a tab over a relieved corner stands in the relief as well: 2 mm thick, nothing cut deeper
    const atCorner = await tabbed({
      tabs: { positions: ['0 mm', '65 mm'], width: '6 mm', thickness: '2 mm' },
    })
    expect(atCorner.at(...dogbones(OPENING, 3.05)[0]!)).toBeCloseTo(-T + 2, 3)
    onlyIn(atCorner, [OPENING], dogbones(OPENING, 3.05), 3.05)
    // along the ring 3 mm inside the opening, tab or cut through: four tabs of full width
    const ring: [Point, number][] = []
    const inner = box([40, 30], 24, 14)
    const push = (a: Point, b: Point) => {
      const len = Math.hypot(b[0] - a[0], b[1] - a[1])
      for (let d = 0.05; d < len; d += 0.1) {
        const p: Point = [a[0] + ((b[0] - a[0]) * d) / len, a[1] + ((b[1] - a[1]) * d) / len]
        ring.push([p, field.at(...p)])
      }
    }
    const c = cornersOf(inner).map((x) => x.at)
    c.forEach((p, i) => push(p, c[(i + 1) % 4]!))
    const tabs: number[] = []
    for (const [i, [, z]] of ring.entries()) {
      if (z < -T + 1.9) continue
      expect(z).toBeLessThan(-T + 2 + 1e-3)
      if (i > 0 && ring[i - 1]![1] >= -T + 1.9) tabs[tabs.length - 1]! += 0.1
      else tabs.push(0.1)
    }
    expect(tabs).toHaveLength(4)
    for (const w of tabs) expect(w).toBeGreaterThan(5.5)
  }, 60_000)

  it('a tab that starts on a relief reaches straight across the slot', async () => {
    const s = await reliefSheet()
    const { shapeId } = (await s.run('design.shape.add', {
      partId: s.partId,
      name: 'L',
      items: [
        {
          kind: 'path',
          start: ['0 mm', '0 mm'],
          closed: true,
          segments: [
            [20, 0],
            [20, 16],
            [10, 16],
            [10, 36],
            [0, 36],
          ].map((to) => ({ kind: 'line', to: to.map((v) => `${v} mm`) })),
        },
      ],
    })) as { shapeId: string }
    // the corner at (46, 28), 46 mm along the outline: its relief takes the 4.3 mm before and after
    await s.run('design.profile.add', {
      partId: s.partId,
      shape: { kind: 'named', shapeId, center: ['46 mm', '30 mm'] },
      side: 'outside',
      slotWidth: '6.5 mm',
      reliefs: {},
      tool: specific(s.tools.flat6),
      tabs: { positions: ['14 mm', '42 mm', '70 mm', '98 mm'], width: '6 mm', thickness: '2 mm' },
    })
    await s.planIt()
    expect(errors(s)).toEqual([])
    const field = swept((await s.program()).lines)
    // 42 mm along: x = 50 on the wall y = 28; the tab is x 47 … 53 from the part to the stock
    for (const x of [47.2, 50, 52.8])
      for (const y of [28.1, 30, 32, 34.4])
        expect(field.at(x, y)).toBeGreaterThanOrEqual(-T + 2 - 1e-3)
    // and beside it the slot goes through
    expect(field.at(57, 31)).toBeLessThanOrEqual(-T + 1e-6)
  }, 60_000)

  it('a finishing allowance: the walls pass goes into the reliefs too', async () => {
    const s = await reliefSheet()
    await opening(s, { slotWidth: '8 mm' })
    await s.planIt()
    await passes(s, 'profile1', [{ type: 'walls', params: { finishAllowance: '0.3 mm' } }])
    expect(errors(s)).toEqual([])
    const field = swept((await s.program()).lines)
    // the ring against the walls is gone, right into the corners
    const core = box([40, 30], 30 - 12, 20 - 12)
    expect(
      columns(
        field,
        (p, z) =>
          inBox(p, OPENING.min, OPENING.max) && !inBox(p, core.min, core.max) && z > -T + 2.5,
      ),
    ).toEqual([])
    onlyIn(field, [OPENING], dogbones(OPENING, 3.05), 3.05)
  }, 60_000)
})

describe('pockets', () => {
  it('a walls pass with an allowance, and stock left on the walls', async () => {
    const s = await reliefSheet()
    await square(s)
    await s.planIt()
    await passes(s, 'pocket1', [{ type: 'walls', params: { finishAllowance: '0.3 mm' } }])
    fits(swept((await s.program()).lines), [OPENING], dogbones(OPENING, 3.05), 3.05, 4)
  }, 60_000)

  it('roughed by a larger tool, which cannot enter the reliefs; the finishing tool cuts them', async () => {
    const s = await reliefSheet([8])
    await square(s)
    await s.planIt()
    await passes(s, 'pocket1', [{ type: 'rough', tool: s.mills.get(8)! }])
    expect(errors(s)).toEqual([])
    const e = await s.program()
    expect(e.lines.filter((l) => l.startsWith('(DFYOM TOOL CHANGE'))).toHaveLength(2)
    fits(swept(e.lines), [OPENING], dogbones(OPENING, 3.05), 3.05, 4)
  }, 60_000)

  // heavy: two adaptive clearings and their sweeps, 4 s alone
  it(
    'cleared adaptively, alone and as the rest after a roughing',
    { tags: ['heavy'] },
    async () => {
      for (const rough of [false, true]) {
        const s = await reliefSheet([3])
        await square(s, { tool: specific(s.mills.get(3)!) })
        await s.planIt()
        if (rough) await passes(s, 'pocket1', [{ type: 'rough', tool: s.mills.get(6)! }])
        await passes(s, 'pocket1', [
          { id: `${planOp(s, 'pocket1')}.clear`, params: { clearing: 'adaptive' } },
        ])
        expect(errors(s)).toEqual([])
        fits(swept((await s.program()).lines), [OPENING], dogbones(OPENING, 1.55), 1.55, 4)
      }
    },
  )

  it('on a side face', async () => {
    const size = { length: 80, width: 40, thickness: 60 }
    const s = await reliefSheet([], { stock: { thickness: '40 mm' } })
    await square(s, { on: 'stock.side[0]', shape: rect([40, 20], 30, 20) })
    await s.planIt()
    expect(errors(s)).toEqual([])
    const b = box([40, 20], 30, 20)
    const field = swept((await s.program()).lines, Infinity, size)
    fits(field, [b], dogbones(b, 3.05), 3.05, 4)
  }, 60_000)

  it('in an inch project: 0.002″ clearance and a 1/4″ tool', async () => {
    const s = await reliefSheet([6.35], { units: 'inch' })
    await square(s, { tool: specific(s.mills.get(6.35)!) })
    expect(
      (stored(s, 'pocket1').reliefs as unknown as { clearance: { source: string } }).clearance
        .source,
    ).toMatch(/^0?\.002/)
    await s.planIt()
    const r = 6.35 / 2 + 0.0508
    const e = await s.program()
    fits(swept(e.lines), [OPENING], dogbones(OPENING, r), r, 4)
  }, 60_000)

  it('a chamfer follows the edge without reliefs', async () => {
    const s = await reliefSheet()
    await square(s)
    await s.run('library.tool.add', {
      values: {
        name: 'V 90',
        type: 'chamferMill',
        diameter: '6 mm',
        angle: '90 deg',
        fluteLength: '8 mm',
        overallLength: '50 mm',
        fluteCount: '2',
        toolMaterial: 'carbide',
        presets: [],
      },
    })
    await s.run('design.chamfer.add', { partId: s.partId, edgeOf: 'pocket1', width: '0.5 mm' })
    await s.planIt()
    expect(errors(s)).toEqual([])
    await s.program()
  }, 60_000)
})

describe('copies', () => {
  it('mirrored clones: every T-bone is the mirror image of its source’s', async () => {
    const s = await reliefSheet()
    // a square: its walls are equally long, so `longer` is a tie
    await s.run('design.pocket.add', {
      partId: s.partId,
      shape: rect([20, 30], 20, 20),
      depth: '4 mm',
      reliefs: { kind: 'tbone', corners: [0, 1, 2], cornerWalls: [{ corner: 1, wall: 'b' }] },
      tool: specific(s.tools.flat6),
    })
    await s.run('design.clones.add', {
      partId: s.partId,
      source: { operationIds: ['pocket1'] },
      rows: [{ kind: 'mirror', flip: 'u', at: '40 mm' }],
    })
    await s.planIt()
    const field = swept((await s.program()).lines)
    const cut = (x: number, y: number) => field.at(x, y) < -1
    // source: corner 0 (10, 20) in its arriving wall (x = 10), 1 (30, 20) in x = 30 (leaving),
    // 2 (30, 40) in its arriving wall x = 30; corner 3 has none
    const notches: Point[] = [
      [8, 23],
      [32, 23],
      [32, 37],
    ]
    const none: Point[] = [
      [13, 18],
      [27, 18],
      [27, 42],
      [13, 42],
      [8, 37],
    ]
    expect(notches.map((p) => cut(...p))).toEqual([true, true, true])
    expect(none.map((p) => cut(...p))).toEqual(none.map(() => false))
    for (const [x, y] of [...notches, ...none]) expect(cut(80 - x, y)).toBe(cut(x, y))
    // the picked-out corner keeps its radius in both
    expect([field.at(10.3, 39.7), field.at(69.7, 39.7)]).toEqual([0, 0])
  }, 60_000)

  it('a pattern: every cell takes its mate', async () => {
    const s = await reliefSheet()
    await s.run('design.pattern.add', {
      partId: s.partId,
      lattice: 'square',
      cell: { kind: 'rectangle', length: '14 mm', width: '12 mm', cornerRadius: '0 mm' },
      spacing: { gap: '8 mm' },
      margin: '6 mm',
      depth: '3 mm',
      reliefs: { kind: 'dogbone' },
    })
    await s.run('design.operation.tool.set', {
      partId: s.partId,
      operationId: 'pattern1_pocket',
      tool: specific(s.tools.flat6),
    })
    await s.planIt()
    expect(errors(s)).toEqual([])
    const field = swept((await s.program()).lines)
    // the cells by hand: rows and columns 22 and 20 apart about the sheet's centre
    const seen = columns(field, (_, z) => z < -2.99)
    const xs = [40 - 22, 40, 40 + 22]
    const ys = [30 - 20, 30, 30 + 20].filter((y) => seen.some((p) => Math.abs(p[1] - y) < 0.1))
    const cells = xs.flatMap((x) => ys.map((y) => box([x, y], 14, 12)))
    expect(cells.length).toBeGreaterThanOrEqual(3)
    fits(
      field,
      cells,
      cells.flatMap((b) => dogbones(b, 3.05)),
      3.05,
      3,
    )
  }, 60_000)

  it('split parts: a piece keeps the reliefs of the corners it has, the cut’s corners get none', async () => {
    const s = await reliefSheet()
    await square(s, { reliefs: { kind: 'tbone' } })
    const split = async (at: string) => {
      const r = (await s.run('design.split.set', {
        partId: s.partId,
        split: { lines: [{ axis: 'x', at }] },
      })) as { pieces: { partId: string }[] }
      return r.pieces.map(
        (p) =>
          s.d.doc.parts[p.partId]!.operations.find((o) => o.kind === 'pocket') as ReturnType<
            typeof stored
          >,
      )
    }
    for (const piece of await split('40 mm')) {
      expect(piece.reliefs!.corners).toHaveLength(2)
      expect(piece.reliefs!.cornerWalls).toHaveLength(2)
    }
    // 5 mm past the corners at x = 25: their 6.1 mm T-bones reach over the line, as in the source
    const [left, right] = await split('30 mm')
    expect([left!, right!].map((p) => p.reliefs!.corners!.length)).toEqual([2, 4])
  }, 60_000)
})

describe('a changed shape', () => {
  it('a picked corner that is gone gets no relief and is reported', async () => {
    const s = await reliefSheet()
    await square(s, { reliefs: { corners: [1, 6] } })
    const found = (
      s.query('design.warning.list', { partId: s.partId }) as { warnings: { code: string }[] }
    ).warnings
    expect(found.map((w) => w.code)).toContain('dfm.reliefGone')
  })
})

describe('cut state', () => {
  it('an already cut pocket keeps the reliefs its run cut, whatever tool it has now', async () => {
    const { machine, ran } = ranMachine()
    const s = await reliefSheet([3], { services: { machine } })
    await square(s)
    await s.planIt()
    await s.program()
    ran(s.d.doc, s.planId)
    await s.run('design.part.update', {
      partId: s.partId,
      alreadyCut: ['pocket1'],
      cutByRun: s.planId,
    })
    const mark = s.part().alreadyCutMarks!['pocket1']!
    expect(JSON.stringify(mark)).toContain('"cutDiameter":6')
    await s.run('design.operation.tool.set', {
      partId: s.partId,
      operationId: 'pocket1',
      tool: specific(s.mills.get(3)!),
    })
    const g = s.query('design.operation.list', { partId: s.partId }) as { reliefs: object[] }
    expect(g.reliefs).toHaveLength(4)
  }, 60_000)
})
