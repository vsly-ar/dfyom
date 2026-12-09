// @module-tag heavy
// DF280: a sloped facing (the whole face): levels against the cut stock without a wall
// allowance, the finish within the scallop, no gouge.
// One file of the slope*.test.ts family (split by topic so they spread over the workers,
// proposal-test-tiers TT3); the plan, the height field and the tools: slope.fixture.ts.
// Spec: docs/modes/sloped-floor.md#verification
import { describe, expect, it } from 'vitest'
import { type GeneratorRequest } from '../../toolpath/request'
import { GeneratorRequestSchema } from '../../toolpath/request'
import { decorPlanOperationId } from './roughing'
import { ball, sloped, Field, toolOf } from './slope.fixture'

describe('sloped floors in the plan (DF280)', () => {
  it('a sloped facing (the whole face, 10°, depth 0.5): against the cut stock, levels without a wall allowance', async () => {
    const { ops, update, feeds, request, toolpath, warnings } = await sloped(
      [],
      [ball('6')],
      async (s) => {
        await s.run('design.plane.set', { partId: s.partId, hinge: 'vMin', angle: '10°' })
        await s.run('design.facing.add', { partId: s.partId, depth: '0.5', slope: 'plane1' })
      },
    )
    const facing = ops()[0]!
    await update(facing.id, { passes: [{ type: 'slope', feeds }] })
    const g = Math.tan((10 * Math.PI) / 180)
    // the floor: z = −0.5 − g v over the whole face (the shallowest point is the hinge edge)
    const plane = (v: number) => -0.5 - g * v
    const req = request(facing.id) as GeneratorRequest & {
      readonly inputs: readonly { strategy: { finishAllowance: number }; material?: unknown }[]
    }
    expect(req.kind).toBe('regionPocket')
    // a facing has no walls to finish: every level is cut to its region (the step's edge is
    // the slope plus the leave, the stock edges open)
    expect(req.inputs.length).toBeGreaterThan(2)
    expect(req.inputs.every((i) => i.strategy.finishAllowance === 0)).toBe(true)
    expect(GeneratorRequestSchema.safeParse(req).success).toBe(true)
    const rough = toolpath(facing.id)
    const finish = toolpath(decorPlanOperationId(facing.id, 'slope'))
    const f = new Field(0.1, [80, 50])
    expect(f.sweep(rough, toolOf(rough))).toBeLessThanOrEqual(1e-6)
    // after the roughing: the leave (0.2 normal) everywhere, the top faced at the hinge
    let lowest = Infinity
    let highest = -Infinity
    for (let u = 0.05; u < 80; u += 0.1)
      for (let v = 0.05; v < 50; v += 0.1) {
        lowest = Math.min(lowest, f.at(u, v) - plane(v))
        highest = Math.max(highest, f.at(u, v) - plane(v))
      }
    expect(lowest).toBeGreaterThanOrEqual(0.2 * Math.sqrt(1 + g * g) - 0.02)
    // steps of at most one stepdown (the flat 6's, 2 mm here at most) above the leave
    expect(highest).toBeLessThanOrEqual(0.2 * Math.sqrt(1 + g * g) + 3 + 0.02)
    expect(f.sweep(finish, toolOf(finish))).toBeLessThanOrEqual(1e-6)
    // after the finish: never below the plane, the scallop inside (the ball's radius off the
    // face's edges)
    let below = Infinity
    let cusp = 0
    for (let u = 0.05; u < 80; u += 0.1)
      for (let v = 0.05; v < 50; v += 0.1) {
        const d = f.at(u, v) - plane(v)
        below = Math.min(below, d)
        if (u > 3.5 && u < 76.5 && v > 3.5 && v < 46.5) cusp = Math.max(cusp, d)
      }
    expect(below).toBeGreaterThanOrEqual(-0.005)
    expect(cusp * Math.cos(Math.atan(g))).toBeLessThanOrEqual(0.02 + g * 0.05 + 0.005)
    expect(
      warnings().filter((w) => w.planOperationId?.startsWith(facing.id) && w.severity === 'error'),
    ).toEqual([])
  }, 180_000)
})
