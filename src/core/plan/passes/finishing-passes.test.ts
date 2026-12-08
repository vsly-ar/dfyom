// Spec: docs/plans/proposal-plan-workbench.md#implementation-pw6 (separate finishing and drilling
// passes): a pocket's or facing's optional floor pass with its own allowance and feeds, the walls
// pass's spring pass and own feeds, a drilling's written-out decreasing peck schedule, and a
// finishing pass's own spindle speed; each checked on the generated toolpath (heightmap oracles
// for the floor passes) through the plan's public commands.
import { describe, expect, it } from 'vitest'
import { Ok } from '../../../shared/result'
import { expectOk } from '../../../shared/testing/result'
import { nodeRegion2d } from '../../geometry/2d/testing/node-wasm'
import { toGeneratorInputs } from '../../toolpath/inputs'
import type { Toolpath } from '../../toolpath/model'
import { generateRequest, type SingleRequest } from '../../toolpath/request'
import { peckDepths } from '../../toolpath/stats'
import { Heightmap } from '../../toolpath/testing/oracles'
import { planOperationInputs } from '../inputs'
import { planSetup } from '../plan.fixture'
import { operationPasses } from './persisted'

const port = nodeRegion2d()
const portSource = () => Ok(port)

interface Listed {
  id: string
  kind: string
  passes: string[]
  strategy: Record<string, number | string>
  feeds: Record<string, { value: number; source: string } | null>
  finishFeeds: Record<string, Record<string, { value: number; source: string } | null>>
}

/** The test part's plan with the drills' feeds entered (no calculator data for drills). */
async function setup() {
  const s = await planSetup()
  const planId = await s.create({ machineLibraryItemId: s.machineId })
  const ops = () => s.plan(planId).setups[0]!.operations
  const update = (planOperationId: string, args: object) =>
    s.run('plan.operation.update', { planId, planOperationId, ...args })
  const listed = () =>
    (s.query('plan.operation.list', { planId }) as { operations: Listed[] }).operations
  const ofKind = (kind: string) => listed().find((o) => o.kind === kind)!
  for (const o of listed().filter((x) => x.kind === 'drilling'))
    await update(o.id, {
      passes: [
        { feeds: { overrides: { spindleSpeed: '3000', feedRate: '150', plungeRate: '150' } } },
      ],
    })
  /** The plan operation's toolpath as the worker makes it (tagged as `ensureToolpath` does not). */
  const toolpath = (planOperationId: string): { request: SingleRequest; tp: Toolpath } => {
    const input = expectOk(planOperationInputs(s.d.doc, planId, undefined, port)).find(
      (i) => i.planOperationId === planOperationId,
    )!
    const request = expectOk(toGeneratorInputs(input, port)) as SingleRequest
    return { request, tp: expectOk(generateRequest(request, undefined, portSource)) }
  }
  return { s, planId, ops, update, listed, ofKind, toolpath }
}

/** Cut moves' lowest Z per pass kind. */
const lowest = (tp: Toolpath, kind: string) =>
  Math.min(
    ...tp.passes
      .filter((p) => p.kind === kind)
      .flatMap((p) => p.moves.flatMap((m) => (m.kind === 'drill' ? [] : [m.to[2]]))),
  )

describe('floor pass (PW6)', () => {
  it('a facing: added by the user, its own level at the face, the whole face left at depth', async () => {
    const { s, planId, ofKind, update, toolpath } = await setup()
    const facing = ofKind('facing')
    const before = toolpath(facing.id).tp
    await update(facing.id, { passes: [{ type: 'floor' }] })
    const plan = s.plan(planId)
    const op = plan.setups[0]!.operations.find((o) => o.id === facing.id)!
    expect(operationPasses(plan, op).map((p) => p.type)).toEqual(['clear', 'floor'])
    const after = ofKind('facing')
    expect(after.strategy['floorAllowance']).toBe(0.2)
    // its own feeds: the cutting pass's, its stepdown the floor allowance
    expect(after.finishFeeds['floor']!['stepdown']).toMatchObject({
      value: 0.2,
      source: 'strategy',
    })
    expect(after.finishFeeds['floor']!['feedRate']!.value).toBe(after.feeds['feedRate']!.value)

    const { request, tp } = toolpath(facing.id)
    expect(request.kind).toBe('facing')
    expect(request.inputs).toHaveLength(2)
    const depth = -0.5
    expect(lowest(tp, 'floor')).toBeCloseTo(depth, 9)
    expect(lowest(tp, 'rough')).toBeCloseTo(depth + 0.2, 9)
    expect(tp.passes.at(-1)!.kind).toBe('floor')
    // the same face as without the floor pass, sampled
    const stock = request.inputs[0]!.stock
    const tool = request.inputs[0]!.tool
    const face = (t: Toolpath) => {
      const map = new Heightmap(stock.length, stock.width, 0.5)
      map.sweep(tool, t, 0.25)
      return map
    }
    const a = face(before)
    const b = face(tp)
    let cells = 0
    for (let i = 0; i < a.z.length; i++) {
      const za = Math.min(a.z[i]!, 0)
      const zb = Math.min(b.z[i]!, 0)
      if (Math.abs(za - zb) > 1e-6) throw new Error(`cell ${i}: ${zb} ≠ ${za}`)
      if (Math.abs(zb - depth) < 1e-6) cells++
    }
    expect(cells).toBe(a.z.length)
  })

  it('a pocket: roughs to the floor allowance, finishes walls then the floor at depth', async () => {
    const { ofKind, update, toolpath } = await setup()
    const pocket = ofKind('pocket')
    await update(pocket.id, { passes: [{ type: 'floor' }] })
    expect(ofKind('pocket').passes.map((p) => p.split('.').at(-1))).toEqual([
      'clear',
      'walls',
      'floor',
    ])
    const { request, tp } = toolpath(pocket.id)
    expect(request.kind).toBe('regionPocket')
    const last = request.inputs.at(-1)!
    expect(last.strategy).toMatchObject({ floorPass: true, finishAllowance: 0 })
    const floorZ = -0.5 - 8
    expect(lowest(tp, 'floor')).toBeCloseTo(floorZ, 9)
    expect(lowest(tp, 'rough')).toBeCloseTo(floorZ + 0.2, 9)
    const kinds = tp.passes.map((p) => p.kind)
    expect(kinds.indexOf('floor')).toBeGreaterThan(kinds.lastIndexOf('finish'))
    // nothing below the floor; the floor is reached (heightmap)
    const map = new Heightmap(100, 60, 0.5)
    map.sweep(request.inputs[0]!.tool, tp, 0.25)
    const min = Math.min(...map.z)
    expect(min).toBeGreaterThanOrEqual(floorZ - 1e-6)
    expect(min).toBeCloseTo(floorZ, 6)
  })

  it('its own feeds: entered values only, its preset and locks refused', async () => {
    const { s, planId, ofKind, update } = await setup()
    const pocket = ofKind('pocket')
    await update(pocket.id, { passes: [{ type: 'floor' }] })
    const floorId = `${pocket.id}.floor`
    await update(pocket.id, {
      passes: [{ id: floorId, feeds: { overrides: { feedRate: '400', stepover: '2' } } }],
    })
    const f = ofKind('pocket').finishFeeds['floor']!
    expect(f['feedRate']).toMatchObject({ value: 400, source: 'override' })
    expect(f['stepover']).toMatchObject({ value: 2, source: 'override' })
    // the cutting pass keeps its own
    expect(ofKind('pocket').feeds['feedRate']!.value).not.toBe(400)
    const refused = await s.failWith(
      'plan.operation.update',
      { planId, planOperationId: pocket.id, passes: [{ id: floorId, feeds: { auto: true } }] },
      'plan.pass',
    )
    expect(refused.issues?.map((i) => i.rule)).toContain('noFeeds')
    const stepdown = await s.failWith(
      'plan.operation.update',
      {
        planId,
        planOperationId: pocket.id,
        passes: [{ id: `${pocket.id}.walls`, feeds: { overrides: { stepover: '1' } } }],
      },
      'plan.pass',
    )
    expect(stepdown.issues?.[0]?.rule).toBe('noFeeds')
  })
})

describe('walls pass (PW6)', () => {
  it('a spring pass repeats the last finishing level', async () => {
    const { ofKind, update, toolpath } = await setup()
    const pocket = ofKind('pocket')
    const finishMoves = (tp: Toolpath) =>
      tp.passes.filter((p) => p.kind === 'finish').flatMap((p) => p.moves)
    const off = finishMoves(toolpath(pocket.id).tp)
    await update(pocket.id, {
      passes: [{ id: `${pocket.id}.walls`, params: { springPass: 'on' } }],
    })
    expect(ofKind('pocket').strategy['springPass']).toBe('on')
    const on = finishMoves(toolpath(pocket.id).tp)
    expect(on.length).toBeGreaterThan(off.length)
    const cutsAt = (moves: typeof on, z: number) =>
      moves.filter((m) => m.kind !== 'drill' && m.kind !== 'rapid' && Math.abs(m.to[2] - z) < 1e-9)
        .length
    const floorZ = -0.5 - 8
    expect(cutsAt(on, floorZ)).toBeGreaterThan(cutsAt(off, floorZ))
  })

  it('its own spindle speed and feed rate (source override)', async () => {
    const { ofKind, update } = await setup()
    const pocket = ofKind('pocket')
    await update(pocket.id, {
      passes: [
        {
          id: `${pocket.id}.walls`,
          feeds: { overrides: { spindleSpeed: '20000', feedRate: '900' } },
        },
      ],
    })
    const w = ofKind('pocket').finishFeeds['walls']!
    expect(w['spindleSpeed']).toMatchObject({ value: 20000, source: 'override' })
    expect(w['feedRate']).toMatchObject({ value: 900, source: 'override' })
  })
})

describe('peck schedule (PW6)', () => {
  it('equal pecks without a decrement; decreasing to the minimum peck with one', () => {
    expect(peckDepths(0, -10, 4)).toEqual([-4, -8, -10])
    expect(peckDepths(0, -10, 4, 1, 1.5)).toEqual([-4, -7, -9, -10])
    expect(peckDepths(0, -10, 4, 2, 1.5)).toEqual([-4, -6, -7.5, -9, -10])
  })

  it('a drilling writes its decreasing pecks out', async () => {
    const { listed, update, toolpath } = await setup()
    const d = listed().find((o) => o.kind === 'drilling')!
    await update(d.id, {
      passes: [{ params: { cycle: 'peck', peckDepth: '3', peckDecrement: '1', minPeck: '1' } }],
    })
    const tp = toolpath(d.id).tp
    const drills = tp.passes.flatMap((p) => p.moves).filter((m) => m.kind === 'drill')
    expect(drills.length).toBeGreaterThan(0)
    for (const m of drills) expect(m).toMatchObject({ cycle: 'peck', decrement: 1, minPeck: 1 })
  })
})

// PW13 (docs/plans/proposal-plan-workbench.md#implementation-pw13): the walls pass's direction and
// leads, the clearing's order and helix angle, set through the public commands
describe('advanced strategies (PW13)', () => {
  it('the walls pass: its own direction and leads reach its generator; the roughing unchanged', async () => {
    const { ofKind, update, toolpath, s, planId } = await setup()
    const pocket = ofKind('pocket')
    const moves = (tp: Toolpath, kind: string) =>
      tp.passes.filter((p) => p.kind === kind).flatMap((p) => p.moves)
    const before = toolpath(pocket.id).tp
    await update(pocket.id, {
      passes: [
        {
          id: `${pocket.id}.walls`,
          params: { finishDirection: 'conventional', lead: 'line', leadRadius: '1 mm' },
        },
      ],
    })
    const listed = ofKind('pocket').strategy
    expect(listed['finishDirection']).toBe('conventional')
    expect(listed['lead']).toBe('line')
    expect(listed['leadRadius']).toBe(1)
    const { request, tp } = toolpath(pocket.id)
    expect(request.inputs[0]!.strategy).toMatchObject({
      finishDirection: 'conventional',
      lead: 'line',
      leadRadius: 1,
    })
    expect(moves(tp, 'rough')).toEqual(moves(before, 'rough'))
    expect(moves(tp, 'finish')).not.toEqual(moves(before, 'finish'))
    // `arc` is the default: stored as entered, resolved as absent
    await update(pocket.id, { passes: [{ id: `${pocket.id}.walls`, params: { lead: 'arc' } }] })
    expect(ofKind('pocket').strategy['lead']).toBeUndefined()
    // a clearing key on the walls pass is refused
    await s.failWith(
      'plan.operation.update',
      {
        planId,
        planOperationId: pocket.id,
        passes: [{ id: `${pocket.id}.walls`, params: { order: 'region' } }],
      },
      'input.malformed',
    )
  })

  it('the clearing: order by region and its own helix angle', async () => {
    const { ofKind, update, toolpath } = await setup()
    const pocket = ofKind('pocket')
    await update(pocket.id, { passes: [{ params: { order: 'region', helixAngle: '2' } }] })
    expect(ofKind('pocket').strategy['order']).toBe('region')
    expect(ofKind('pocket').strategy['helixAngle']).toBe(2)
    expect(toolpath(pocket.id).request.inputs[0]!.strategy).toMatchObject({
      order: 'region',
      helixAngle: 2,
    })
  })
})
