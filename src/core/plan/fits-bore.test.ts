// Spec: docs/modes/fits.md#bores-fr2 (FR2 of docs/plans/proposal-fits-and-repeats.md): a helical
// bore with a written tolerance ends with a lap over its whole wall, at the cut size at every
// depth; a bore without a tolerance or an adjustment stays as it was.
import { describe, expect, it } from 'vitest'
import { Ok } from '../../shared/result'
import { expectOk } from '../../shared/testing/result'
import { nodeRegion2d } from '../geometry/2d/testing/node-wasm'
import type { Move, Toolpath } from '../toolpath/model'
import type { DrillingInput } from '../toolpath/model'
import { toGeneratorInputs } from '../toolpath/inputs'
import { generateRequest } from '../toolpath/request'
import { planOperationInputs } from './inputs'
import { planSetup, type PlanSetup } from './plan.fixture'
import type { PlanWarning } from './checks'
import { operationPasses } from './passes/persisted'

const region2d = nodeRegion2d()
const C = [50, 30] as const

/** A plan of one through bore at (50, 30) on the 100 × 60 test stock, bored by `tool`. */
async function bore(
  diameter: string,
  tool: 'flat6' | 'flat4' | 'drill6' = 'flat6',
): Promise<{ s: PlanSetup; planId: string; opId: string }> {
  const s = await planSetup({ part: false, services: { region2d } })
  await s.run('design.drilling.add', {
    partId: s.partId,
    on: 'stock.top',
    center: [String(C[0]), String(C[1])],
    diameter,
    bottom: 'through',
    tool: { kind: 'specific', toolLibraryItemId: s.tools[tool] },
  })
  await s.run('project.apply', {})
  const planId = await s.create({ machineLibraryItemId: s.machineId })
  const op = s.plan(planId).setups[0]!.operations[0]!
  return { s, planId, opId: op.id }
}

function request(s: PlanSetup, planId: string, opId: string) {
  const [input] = expectOk(planOperationInputs(s.d.doc, planId, [opId], region2d))
  return { input: input!, req: expectOk(toGeneratorInputs(input!, region2d)) }
}

function toolpath(s: PlanSetup, planId: string, opId: string): Toolpath {
  const { req } = request(s, planId, opId)
  return expectOk(generateRequest(req, undefined, () => Ok(region2d)))
}

const passTypes = (s: PlanSetup, planId: string, opId: string) =>
  operationPasses(s.plan(planId), { id: opId }).map((p) => p.type)

const setWalls = (s: PlanSetup, planId: string, opId: string, params: object) =>
  s.run('plan.operation.update', {
    planId,
    planOperationId: opId,
    passes: [{ type: 'walls', params }],
  })

const findings = (s: PlanSetup, planId: string) =>
  (s.query('plan.warning.list', { planId }) as { warnings: PlanWarning[] }).warnings

type Pos = readonly [number, number, number]
const to = (m: Move): Pos | undefined =>
  m.kind === 'drill' ? undefined : ((m as { to: readonly number[] }).to as unknown as Pos)

/** The end points of the moves of passes of `kind` that are fed (not rapid). */
function fedPoints(tp: Toolpath, kind: 'rough' | 'finish'): Pos[] {
  return tp.passes
    .filter((p) => p.kind === kind)
    .flatMap((p) => p.moves)
    .filter((m) => m.kind !== 'rapid')
    .map(to)
    .filter((p): p is Pos => p !== undefined)
}
const radius = (p: Pos) => Math.hypot(p[0] - C[0], p[1] - C[1])

/** The lap's wall diameter at every fed point of the finish pass away from the centre. */
function lapWall(tp: Toolpath, tool: number): number[] {
  return fedPoints(tp, 'finish')
    .filter((p) => radius(p) > 1e-6)
    .map((p) => 2 * radius(p) + tool)
}

/** Arcs of the finish pass: each is a turn (or the flat circle) about the bore's centre. */
function lapArcs(tp: Toolpath) {
  return tp.passes
    .filter((p) => p.kind === 'finish')
    .flatMap((p) => p.moves)
    .filter((m) => m.kind === 'arc') as unknown as {
    to: Pos
    center: readonly [number, number]
  }[]
}

describe('a toleranced bore ends with a lap over its whole wall (FR2 acceptance)', () => {
  it('laps a Ø 10 +0.02/+0.01 bore at Ø 10.015 ± 0.001 from the top to full depth', async () => {
    const { s, planId, opId } = await bore('10 +0.02/+0.01')
    expect(passTypes(s, planId, opId)).toEqual(['drill', 'walls'])
    const { req } = request(s, planId, opId)
    const input = (req as unknown as { inputs: DrillingInput[] }).inputs[0]!
    expect(input.operation.diameter).toBeCloseTo(10.015, 9)
    const tp = toolpath(s, planId, opId)
    const walls = lapWall(tp, 6)
    expect(walls.length).toBeGreaterThan(2)
    for (const w of walls) expect(Math.abs(w - 10.015)).toBeLessThanOrEqual(0.001)
    // every turn is an arc about the bore's centre at that radius, so the wall is at size at
    // every depth between its end points
    for (const a of lapArcs(tp)) {
      expect(a.center[0]).toBeCloseTo(C[0], 9)
      expect(a.center[1]).toBeCloseTo(C[1], 9)
    }
    // the lap spans the whole wall: from the material top down to the hole's full depth
    const zs = fedPoints(tp, 'finish').map((p) => p[2])
    const roughZ = fedPoints(tp, 'rough').map((p) => p[2])
    expect(Math.max(...zs)).toBeCloseTo(0, 9)
    expect(Math.min(...zs)).toBeCloseTo(Math.min(...roughZ), 9)
    // nothing is cut beyond the wall, and the roughing leaves the allowance (0.2 mm on ABS…)
    const all = [...fedPoints(tp, 'rough'), ...fedPoints(tp, 'finish')]
    expect(Math.max(...all.map(radius)) * 2 + 6).toBeLessThanOrEqual(10.015 + 1e-9)
    const rough = Math.max(...fedPoints(tp, 'rough').map(radius)) * 2 + 6
    expect(rough).toBeLessThan(10.015 - 0.1)
    // and the lap is the last thing cut
    expect(tp.passes.filter((p) => p.kind !== 'rough').map((p) => p.kind)).toEqual(['finish'])
  })

  it('moves the lap to Ø 9.985 with an adjustment of −0.03', async () => {
    const { s, planId, opId } = await bore('10 +0.02/+0.01')
    await setWalls(s, planId, opId, { sizeAdjustment: '-0.03' })
    const walls = lapWall(toolpath(s, planId, opId), 6)
    for (const w of walls) expect(Math.abs(w - 9.985)).toBeLessThanOrEqual(0.001)
  })

  it('descends at most the finishing stepdown per lap turn', async () => {
    const { s, planId, opId } = await bore('10 +0.02/+0.01')
    await setWalls(s, planId, opId, { finishStepdown: '2' })
    const arcs = lapArcs(toolpath(s, planId, opId))
    const zs = arcs.map((a) => a.to[2])
    // turns of ≤ 2 mm through the stock, then the flat circle at the bottom
    for (let i = 1; i < zs.length; i++) expect(zs[i - 1]! - zs[i]!).toBeLessThanOrEqual(2 + 1e-9)
    expect(zs.length).toBeGreaterThan(2)
  })
})

describe('bores that stay as they were', () => {
  it('gives an untoleranced bore no walls pass and no lap', async () => {
    const { s, planId, opId } = await bore('10')
    expect(passTypes(s, planId, opId)).toEqual(['drill'])
    const { input } = request(s, planId, opId)
    expect(input.strategy).not.toHaveProperty('finishAllowance')
    expect(input.strategy).not.toHaveProperty('sizeAdjustment')
    const tp = toolpath(s, planId, opId)
    expect(tp.passes.some((p) => p.kind === 'finish')).toBe(false)
    // one helix at the wall, as before FR2
    const wall = Math.max(...fedPoints(tp, 'rough').map(radius)) * 2 + 6
    expect(wall).toBeCloseTo(10, 9)
  })

  it('laps a symmetric tolerance at the nominal', async () => {
    const { s, planId, opId } = await bore('10 ±0.01')
    expect(passTypes(s, planId, opId)).toEqual(['drill', 'walls'])
    for (const w of lapWall(toolpath(s, planId, opId), 6))
      expect(Math.abs(w - 10)).toBeLessThanOrEqual(0.001)
  })

  it('gives a drilled hole no walls pass, and refuses an adjustment there', async () => {
    const { s, planId, opId } = await bore('6 +0.02/0', 'drill6')
    expect(passTypes(s, planId, opId)).toEqual(['drill'])
    const e = await s.failWith(
      'plan.operation.update',
      { planId, planOperationId: opId, passes: [{ params: { sizeAdjustment: '0.02' } }] },
      'input.malformed',
    )
    expect(JSON.stringify(e.issues)).toContain('bore it with an end mill')
  })
})

describe('the walls pass of a bore', () => {
  it('cuts an untoleranced bore with an adjustment at its cut size, lapped', async () => {
    const { s, planId, opId } = await bore('10')
    await setWalls(s, planId, opId, { sizeAdjustment: '0.04' })
    expect(passTypes(s, planId, opId)).toEqual(['drill', 'walls'])
    for (const w of lapWall(toolpath(s, planId, opId), 6))
      expect(Math.abs(w - 10.04)).toBeLessThanOrEqual(0.001)
  })

  it('goes with the tool: a drill drops it', async () => {
    const { s, planId, opId } = await bore('6 +0.02/0', 'flat4')
    expect(passTypes(s, planId, opId)).toEqual(['drill', 'walls'])
    await s.run('plan.tool.assign', {
      planId,
      planOperationId: opId,
      toolLibraryItemId: s.tools.drill6,
    })
    expect(passTypes(s, planId, opId)).toEqual(['drill'])
  })

  it('stays removed when the user removes it', async () => {
    const { s, planId, opId } = await bore('10 +0.02/+0.01')
    await s.run('plan.operation.update', {
      planId,
      planOperationId: opId,
      passes: [{ type: 'walls', remove: true }],
    })
    expect(passTypes(s, planId, opId)).toEqual(['drill'])
    await s.run('plan.operation.update', {
      planId,
      planOperationId: opId,
      passes: [{ type: 'drill', params: { helixPitch: '1' } }],
    })
    expect(passTypes(s, planId, opId)).toEqual(['drill'])
    // without its lap the bore is still cut at the middle of its limits
    const wall = Math.max(...fedPoints(toolpath(s, planId, opId), 'rough').map(radius)) * 2 + 6
    expect(wall).toBeCloseTo(10.015, 9)
  })

  it('notes a tool too big for the allowance: it plunges and the lap takes the rest', async () => {
    // Ø 6.2 with Ø 6: 0.1 mm of room, less than the 0.2 mm allowance
    const { s, planId, opId } = await bore('6.2 +0.02/0')
    const f = findings(s, planId).find((w) => w.code === 'plan.fit.boreAllowance')
    expect(f?.params).toMatchObject({ allowance: 0.2 })
    expect((f?.params as { lap: number }).lap).toBeCloseTo(0.105, 9)
    const tp = toolpath(s, planId, opId)
    // TP1: it pecks down the axis, and no lap opens the bore before the walls pass
    const rough = tp.passes.filter((p) => p.kind === 'rough').flatMap((p) => p.moves)
    expect(rough.map((m) => m.kind)).toContain('drill')
    expect(fedPoints(tp, 'rough')).toEqual([])
    for (const w of lapWall(tp, 6)) expect(Math.abs(w - 6.21)).toBeLessThanOrEqual(0.001)
  })
})
