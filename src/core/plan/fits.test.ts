// Spec: docs/modes/fits.md (FR1 of docs/plans/proposal-fits-and-repeats.md): a wall is cut at the
// middle of the limits written in its field plus the walls pass's size adjustment; plans without
// either keep their inputs byte for byte.
import { describe, expect, it } from 'vitest'
import { Ok } from '../../shared/result'
import { expectOk } from '../../shared/testing/result'
import { nodeRegion2d } from '../geometry/2d/testing/node-wasm'
import type { Move, Toolpath } from '../toolpath/model'
import { toGeneratorInputs } from '../toolpath/inputs'
import { generateRequest } from '../toolpath/request'
import { planOperationInputs } from './inputs'
import { planSetup, type PlanSetup } from './plan.fixture'
import type { PlanWarning } from './checks'

const region2d = nodeRegion2d()

/** A plan of one pocket (or profile) on the 100 × 60 test stock with the Ø 6 flat end mill. */
async function onePlan(
  add: (s: PlanSetup) => Promise<unknown>,
  units: 'mm' | 'inch' = 'mm',
): Promise<{ s: PlanSetup; planId: string; opId: string }> {
  const s = await planSetup({ part: false, services: { region2d }, units })
  await add(s)
  await s.run('project.apply', {})
  const planId = await s.create({ machineLibraryItemId: s.machineId })
  const op = s.plan(planId).setups[0]!.operations[0]!
  return { s, planId, opId: op.id }
}

const pocket =
  (diameter: string, extra: object = {}, center: readonly [string, string] = ['50', '30']) =>
  (s: PlanSetup) =>
    s.run('design.pocket.add', {
      partId: s.partId,
      on: 'stock.top',
      shape: { kind: 'circle', center, diameter },
      depth: '5',
      floorRadius: '0',
      tool: { kind: 'specific', toolLibraryItemId: s.tools.flat6 },
      ...extra,
    })

function request(s: PlanSetup, planId: string, opId: string) {
  const [input] = expectOk(planOperationInputs(s.d.doc, planId, [opId], region2d))
  return { input: input!, req: expectOk(toGeneratorInputs(input!, region2d)) }
}

function toolpath(s: PlanSetup, planId: string, opId: string): Toolpath {
  const { req } = request(s, planId, opId)
  return expectOk(generateRequest(req, undefined, () => Ok(region2d)))
}

const ends = (moves: readonly Move[]) =>
  moves.filter((m) => m.kind !== 'drill').map((m) => (m as { to: readonly number[] }).to)

/** The largest distance from `c` of the finishing pass's moves (its wall ring). */
function finishRadius(tp: Toolpath, c: readonly [number, number]): number {
  const pts = ends(tp.passes.filter((p) => p.kind === 'finish').flatMap((p) => p.moves))
  expect(pts.length).toBeGreaterThan(0)
  return Math.max(...pts.map((p) => Math.hypot(p[0]! - c[0], p[1]! - c[1])))
}

/** The largest |x − c| of the finishing pass's moves (a rectangle's wall along x). */
function finishExtent(tp: Toolpath, axis: 0 | 1, c: number): number {
  const pts = ends(tp.passes.filter((p) => p.kind === 'finish').flatMap((p) => p.moves))
  return Math.max(...pts.map((p) => Math.abs(p[axis]! - c)))
}

const setAdjustment = (s: PlanSetup, planId: string, opId: string, value: string | null) =>
  s.run('plan.operation.update', {
    planId,
    planOperationId: opId,
    passes: [{ type: 'walls', params: { sizeAdjustment: value } }],
  })

const findings = (s: PlanSetup, planId: string) =>
  (s.query('plan.warning.list', { planId }) as { warnings: PlanWarning[] }).warnings

describe('cut size of a toleranced bearing seat (FR1 acceptance)', () => {
  it('cuts Ø 22 +0.02/+0.01 at Ø 22.015, and at 21.985 with an adjustment of −0.03', async () => {
    const { s, planId, opId } = await onePlan(pocket('22 +0.02/+0.01'))
    const R = 3
    const at = finishRadius(toolpath(s, planId, opId), [50, 30])
    expect(Math.abs(2 * (at + R) - 22.015)).toBeLessThanOrEqual(0.001)
    await setAdjustment(s, planId, opId, '-0.03')
    const adjusted = finishRadius(toolpath(s, planId, opId), [50, 30])
    expect(Math.abs(2 * (adjusted + R) - 21.985)).toBeLessThanOrEqual(0.001)
    // the design keeps its size: only the toolpath moves
    const design = s.d.doc.parts[s.partId]!.operations[0] as { shape: { diameter: unknown } }
    expect((design.shape.diameter as { source: string }).source).toBe('22 +0.02/+0.01')
  })

  it('keeps a plan without either byte for byte (symmetric limits, adjustment 0)', async () => {
    const plain = await onePlan(pocket('22'))
    const symmetric = await onePlan(pocket('22 ±0.02'))
    const a = request(plain.s, plain.planId, plain.opId)
    const b = request(symmetric.s, symmetric.planId, symmetric.opId)
    expect(JSON.stringify(b.req)).toBe(JSON.stringify(a.req))
    expect(a.input.sizeAdjustment).toBeUndefined()
    // an adjustment set back to 0 keeps the inputs too
    await setAdjustment(plain.s, plain.planId, plain.opId, '0')
    const c = request(plain.s, plain.planId, plain.opId)
    expect(JSON.stringify(c.req)).toBe(JSON.stringify(a.req))
    expect(c.input.sizeAdjustment).toBeUndefined()
  })

  it('moves the input hash with the adjustment', async () => {
    const { s, planId, opId } = await onePlan(pocket('22'))
    const before = request(s, planId, opId).input.inputHash
    await setAdjustment(s, planId, opId, '+0.05')
    expect(request(s, planId, opId).input.inputHash).not.toBe(before)
  })
})

describe('which sizes move', () => {
  it('moves a rectangle length by its own limits and leaves the width at nominal', async () => {
    const { s, planId, opId } = await onePlan((s) =>
      s.run('design.pocket.add', {
        partId: s.partId,
        on: 'stock.top',
        shape: {
          kind: 'rectangle',
          center: ['50', '30'],
          length: '40 +0.1/+0.06',
          width: '20',
          cornerRadius: '4',
        },
        depth: '5',
        floorRadius: '0',
        tool: { kind: 'specific', toolLibraryItemId: s.tools.flat6 },
      }),
    )
    const tp = toolpath(s, planId, opId)
    expect(finishExtent(tp, 0, 50) + 3).toBeCloseTo(20.04, 3)
    expect(finishExtent(tp, 1, 30) + 3).toBeCloseTo(10, 3)
    await setAdjustment(s, planId, opId, '0.02')
    const adj = toolpath(s, planId, opId)
    // every wall moves by half of it
    expect(finishExtent(adj, 0, 50) + 3).toBeCloseTo(20.05, 3)
    expect(finishExtent(adj, 1, 30) + 3).toBeCloseTo(10.01, 3)
  })

  it('grows a named shape by half the adjustment on every wall', async () => {
    const { s, planId, opId } = await onePlan(async (s) => {
      await s.run('design.shape.add', {
        partId: s.partId,
        items: [{ kind: 'circle', center: ['0', '0'], diameter: '30' }],
      })
      const shapeId = s.part().shapes!.at(-1)!.id
      await s.run('design.pocket.add', {
        partId: s.partId,
        on: 'stock.top',
        shape: { kind: 'named', shapeId, center: ['50', '30'] },
        depth: '5',
        floorRadius: '0',
        tool: { kind: 'specific', toolLibraryItemId: s.tools.flat6 },
      })
    })
    const base = finishRadius(toolpath(s, planId, opId), [50, 30])
    expect(base + 3).toBeCloseTo(15, 3)
    await setAdjustment(s, planId, opId, '0.1')
    expect(finishRadius(toolpath(s, planId, opId), [50, 30]) + 3).toBeCloseTo(15.05, 3)
  })

  it('moves a shape item by its own written limits', async () => {
    const { s, planId, opId } = await onePlan(async (s) => {
      await s.run('design.shape.add', {
        partId: s.partId,
        items: [{ kind: 'circle', center: ['0', '0'], diameter: '30 +0.04/+0.02' }],
      })
      const shapeId = s.part().shapes!.at(-1)!.id
      await s.run('design.pocket.add', {
        partId: s.partId,
        on: 'stock.top',
        shape: { kind: 'named', shapeId, center: ['50', '30'] },
        depth: '5',
        floorRadius: '0',
        tool: { kind: 'specific', toolLibraryItemId: s.tools.flat6 },
      })
    })
    expect(finishRadius(toolpath(s, planId, opId), [50, 30]) + 3).toBeCloseTo(15.015, 3)
  })

  it('cuts an outside profile at its cut size', async () => {
    const { s, planId, opId } = await onePlan((s) =>
      s.run('design.profile.add', {
        partId: s.partId,
        on: 'stock.top',
        side: 'outside',
        shape: { kind: 'circle', center: ['50', '30'], diameter: '40 -0.02/-0.06' },
        slotWidth: '8',
        tabs: { count: '0', width: '5', thickness: '2' },
        tool: { kind: 'specific', toolLibraryItemId: s.tools.flat6 },
      }),
    )
    const tp = toolpath(s, planId, opId)
    // the tool centre runs R outside the wall: Ø 39.96 + 2 R
    const pts = ends(tp.passes.filter((p) => p.kind === 'finish').flatMap((p) => p.moves))
    const inner = Math.min(
      ...pts.filter((p) => p[2]! < -1).map((p) => Math.hypot(p[0]! - 50, p[1]! - 30)),
    )
    expect(inner - 3).toBeCloseTo(19.98, 3)
  })

  it('works in an inch project', async () => {
    const { s, planId, opId } = await onePlan(
      pocket('1" +0.002"/+0.001"', { depth: '0.2"', floorRadius: '0"' }, ['1"', '1"']),
      'inch',
    )
    const at = finishRadius(toolpath(s, planId, opId), [25.4, 25.4])
    expect(2 * (at + 3)).toBeCloseTo(25.4 + 0.0015 * 25.4, 4)
  })
})

describe('roughing on the adjusted wall', () => {
  it("a rough pass leaves its stock on the owner's cut size", async () => {
    const { s, planId, opId } = await onePlan(pocket('40'))
    await setAdjustment(s, planId, opId, '0.4')
    await s.run('plan.operation.update', {
      planId,
      planOperationId: opId,
      passes: [{ type: 'rough', params: { stockRadial: '0.5' }, tool: s.tools.flat6 }],
    })
    const rough = `${opId}_rough`
    const tp = toolpath(s, planId, rough)
    const pts = ends(tp.passes.flatMap((p) => p.moves))
    const outer = Math.max(...pts.map((p) => Math.hypot(p[0]! - 50, p[1]! - 30)))
    // Ø 40.4 cut size, 0.5 stock, R 3: the tool centre at most 20.2 − 0.5 − 3 out
    expect(outer).toBeLessThanOrEqual(20.2 - 0.5 - 3 + 1e-6)
    expect(outer).toBeGreaterThan(20 - 0.5 - 3 + 0.1)
  })
})

describe('refusals and findings', () => {
  it('refuses an adjustment beyond ±0.5 mm', async () => {
    const { s, planId, opId } = await onePlan(pocket('22'))
    const e = await s.failWith(
      'plan.operation.update',
      {
        planId,
        planOperationId: opId,
        passes: [{ type: 'walls', params: { sizeAdjustment: '0.6' } }],
      },
      'model.invariant',
    )
    expect(JSON.stringify(e.issues)).toContain('sizeAdjustment')
  })

  it('refuses one on a drilled hole: the drill decides', async () => {
    const { s, planId, opId } = await onePlan((s) =>
      s.run('design.drilling.add', {
        partId: s.partId,
        on: 'stock.top',
        center: ['50', '30'],
        diameter: '6 +0.02/0',
        bottom: 'through',
      }),
    )
    const e = await s.failWith(
      'plan.operation.update',
      {
        planId,
        planOperationId: opId,
        passes: [{ params: { sizeAdjustment: '0.02' } }],
      },
      'input.malformed',
    )
    expect(JSON.stringify(e.issues)).toContain('bore it with an end mill')
  })

  it('names a depth whose nominal lies outside its own limits', async () => {
    const { s, planId } = await onePlan(pocket('22', { depth: '5 +0.2/+0.1' }))
    const f = findings(s, planId).find((w) => w.code === 'plan.fit.depth')
    expect(f?.params).toMatchObject({ nominal: 5, low: 5.1, high: 5.2 })
  })

  it('notes an edge break whose width an adjustment above 0.1 mm changes', async () => {
    const { s, planId, opId } = await onePlan(pocket('22'))
    const pocketId = s.part().operations[0]!.id
    await s.run('design.chamfer.add', {
      partId: s.partId,
      edgeOf: pocketId,
      width: '0.5',
      angle: '90°',
    })
    await s.run('project.apply', {})
    expect(findings(s, planId).some((w) => w.code === 'plan.fit.edgeBreak')).toBe(false)
    await setAdjustment(s, planId, opId, '0.2')
    expect(findings(s, planId).some((w) => w.code === 'plan.fit.edgeBreak')).toBe(true)
  })
})
