// Corner reliefs from the design to the program's text (docs/modes/corner-reliefs.md#testing): the
// square mate fits and nothing outside the relieved region is cut, whichever tool the plan uses.
import { describe, expect, it } from 'vitest'
import { expectOk } from '../../shared/testing/result'
import type { PartDTO } from '../design/part.dto'
import { nodeRegion2d } from '../geometry/2d/testing/node-wasm'
import { toGeneratorInputs } from '../toolpath/inputs'
import { GeneratorRequestSchema } from '../toolpath/request'
import { planOperationInputs } from './inputs'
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
import { rect, type SkinSheet } from './skin.fixture'

const MIN: Point = [25, 20]
const MAX: Point = [55, 40]
const CORNERS = [
  { at: [25, 20], air: [1, 1] },
  { at: [55, 20], air: [-1, 1] },
  { at: [55, 40], air: [-1, -1] },
  { at: [25, 40], air: [1, -1] },
] as const
/** Chords and columns: what the sweep may be out by (mm). */
const TOL = 0.02
const DEPTH = 4

const pocket = (s: SkinSheet, extra: object = {}) =>
  s.run('design.pocket.add', {
    partId: s.partId,
    shape: rect([40, 30], 30, 20),
    depth: `${DEPTH} mm`,
    ...extra,
  })
const errors = (s: SkinSheet) => s.findings().filter((w) => w.severity === 'error')

/** The relief circles of the 30 × 20 rectangle by hand: T-bones lie in the long (x) walls. */
const circles = (kind: 'dogbone' | 'tbone', r: number, corners = CORNERS.map((_, i) => i)) =>
  corners.map((i): Point => {
    const { at, air } = CORNERS[i]!
    return kind === 'dogbone' ? dogboneAt(at, air, r) : [at[0] + air[0] * r, at[1]]
  })

describe('a square pocket', () => {
  for (const d of [3, 6, 6.35])
    for (const kind of ['dogbone', 'tbone'] as const)
      it(`Ø${d} ${kind}: the square mate fits, nothing else is cut`, async () => {
        const s = await reliefSheet([3, 6.35])
        await pocket(s, { reliefs: { kind }, tool: specific(s.mills.get(d)!) })
        await s.planIt()
        expect(errors(s)).toEqual([])
        const field = swept((await s.program()).lines)
        expect(columns(field, (p, z) => inBox(p, MIN, MAX) && z > -DEPTH + 1e-3)).toEqual([])
        const c = circles(kind, d / 2 + 0.05)
        expect(
          columns(
            field,
            (p, z) =>
              z < -1e-3 &&
              !inBox(p, MIN, MAX, TOL) &&
              !c.some((q) => inCircle(p, q, d / 2 + 0.05 + TOL)),
          ),
        ).toEqual([])
        expect(field.z.reduce((a, z) => Math.min(a, z), 0)).toBeGreaterThan(-DEPTH - 1e-3)
      }, 60_000)

  it('corners rounded to the tool take no mate: the oracle sees them', async () => {
    const s = await reliefSheet()
    await pocket(s, {
      shape: { ...rect([40, 30], 30, 20), cornerRadius: '3 mm' },
      tool: specific(s.mills.get(6)!),
    })
    await s.planIt()
    const field = swept((await s.program()).lines)
    // (4 − π) r² of corner in 0.01 mm² columns
    expect(columns(field, (p, z) => inBox(p, MIN, MAX) && z > -1e-3).length).toBeGreaterThan(700)
  }, 60_000)

  it('the plan tool decides: another tool in Plan cuts its own reliefs, the old toolpath is outdated', async () => {
    const s = await reliefSheet([3])
    await pocket(s, { reliefs: {}, tool: specific(s.mills.get(6)!) })
    await s.planIt()
    const op = s.plan(s.planId).setups[0]!.operations[0]!.id
    const outdated = () =>
      (
        s.query('plan.toolpath.get', { planId: s.planId, planOperationId: op }) as {
          stale: boolean
        }
      ).stale
    await s.program()
    expect(outdated()).toBe(false)
    await s.run('plan.tool.assign', {
      planId: s.planId,
      planOperationId: op,
      toolLibraryItemId: s.mills.get(3)!,
    })
    expect(outdated()).toBe(true)
    const field = swept((await s.program()).lines)
    const r = 1.55
    expect(columns(field, (p, z) => inBox(p, MIN, MAX) && z > -DEPTH + 1e-3)).toEqual([])
    expect(
      columns(
        field,
        (p, z) =>
          z < -1e-3 &&
          !inBox(p, MIN, MAX, TOL) &&
          !circles('dogbone', r).some((q) => inCircle(p, q, r + TOL)),
      ),
    ).toEqual([])
  }, 60_000)

  it('picked corners: only those, the others keep the radius', async () => {
    const s = await reliefSheet()
    await pocket(s, { reliefs: { corners: [1, 3] }, tool: specific(s.mills.get(6)!) })
    await s.planIt()
    const field = swept((await s.program()).lines)
    const near = (i: number) =>
      columns(field, (p, z) => inBox(p, MIN, MAX) && z > -1e-3 && inCircle(p, CORNERS[i]!.at, 3))
        .length
    expect([near(0) > 50, near(1), near(2) > 50, near(3)]).toEqual([true, 0, true, 0])
  }, 60_000)
})

describe('an outside profile', () => {
  it('relieves the concave corner only; the part keeps everything else', async () => {
    const s = await reliefSheet()
    // an L of 40 × 30 with a 20 × 15 notch at its top right: the concave corner is (40, 30)
    await s.run('design.shape.add', {
      partId: s.partId,
      items: [
        {
          kind: 'rectangle',
          op: 'add',
          center: ['0 mm', '0 mm'],
          length: '40 mm',
          width: '30 mm',
          cornerRadius: '0 mm',
        },
        {
          kind: 'rectangle',
          op: 'subtract',
          center: ['10 mm', '7.5 mm'],
          length: '20 mm',
          width: '15 mm',
          cornerRadius: '0 mm',
        },
      ],
    })
    await s.run('design.profile.add', {
      partId: s.partId,
      shape: { kind: 'named', shapeId: 'shape1', center: ['40 mm', '30 mm'] },
      side: 'outside',
      slotWidth: '6 mm',
      reliefs: {},
    })
    await s.planIt()
    expect(errors(s)).toEqual([])
    const field = swept((await s.program()).lines)
    const part = (p: Point) =>
      inBox(p, [20, 15], [60, 45]) && !(p[0] > 40 - 1e-9 && p[1] > 30 - 1e-9)
    const r = 3.05
    const c = dogboneAt([40, 30], [1, 1], r)
    const inner = (p: Point) =>
      inBox(p, [20 + TOL, 15 + TOL], [60 - TOL, 45 - TOL]) && !(p[0] > 40 - TOL && p[1] > 30 - TOL)
    expect(
      columns(field, (p, z) => part(p) && inner(p) && z < -1e-3 && !inCircle(p, c, r + TOL)),
    ).toEqual([])
    // the mate's square corner goes in, right to the corner
    expect(
      columns(field, (p, z) => inBox(p, [40, 30], [43, 33]) && z > -SHEET.thickness + 2.5),
    ).toEqual([])
  }, 60_000)
})

// DF1085: the worker's schema dropped where the bands of a relieved profile's tabs are built
describe('tabs of a relieved profile', () => {
  it('reach the worker with their bands', async () => {
    const s = await reliefSheet()
    await s.run('design.shape.add', {
      partId: s.partId,
      // the L of the profile above: one concave corner
      items: [
        { op: 'add', ...rect([0, 0], 40, 30) },
        { op: 'subtract', ...rect([10, 7.5], 20, 15) },
      ],
    })
    await s.run('design.profile.add', {
      partId: s.partId,
      shape: { kind: 'named', shapeId: 'shape1', center: ['40 mm', '30 mm'] },
      side: 'outside',
      slotWidth: '6 mm',
      reliefs: {},
      tabs: { count: '4', width: '6 mm', thickness: '1 mm' },
    })
    await s.planIt()
    const region2d = nodeRegion2d()
    const op = s
      .plan(s.planId)
      .setups.flatMap((x) => x.operations)
      .find((o) => o.designOperationIds.includes('profile1'))!
    const [input] = expectOk(planOperationInputs(s.d.doc, s.planId, [op.id], region2d))
    const request = expectOk(toGeneratorInputs(input!, region2d))
    const tabsOf = (r: unknown) =>
      (r as { inputs: { operation: { tabs: { bands?: unknown } } }[] }).inputs[0]!.operation.tabs
    expect(tabsOf(request).bands).toBeDefined()
    expect(tabsOf(GeneratorRequestSchema.parse(request))).toEqual(tabsOf(request))
  }, 60_000)
})

describe('records', () => {
  it('an operation without reliefs is written as before; null takes them away', async () => {
    const s = await reliefSheet()
    const { operationId } = (await pocket(s)) as { operationId: string }
    const op = () =>
      (s.d.doc.parts[s.partId] as PartDTO).operations.find((o) => o.id === operationId)!
    const before = JSON.stringify(op())
    expect(before).not.toContain('reliefs')
    const update = (reliefs: unknown) =>
      s.run('design.pocket.update', { partId: s.partId, operationId, reliefs })
    await update({ kind: 'tbone' })
    // the auto choice takes a mill for it: with reliefs a sharp corner asks for none smaller
    await s.run('project.apply', {})
    expect((op() as { reliefs?: object }).reliefs).toMatchObject({ kind: 'tbone' })
    const listed = s.query('design.operation.list', { partId: s.partId }) as {
      reliefs: { index: number; kind?: string; wall?: string }[]
    }
    expect(listed.reliefs.map((r) => [r.index, r.kind, r.wall])).toEqual([
      [0, 'tbone', 'b'],
      [1, 'tbone', 'a'],
      [2, 'tbone', 'b'],
      [3, 'tbone', 'a'],
    ])
    const { reliefs: _, ...rest } = op() as { reliefs?: object }
    await update(null)
    expect(op()).toEqual(rest)
  })
})
