// @module-tag heavy
// A fillet on a pocket's rim in a sloped face (hardening DF714): what the moves leave of the round
// and of the face beside it, point by point against the designed part; its roughing; and the finding
// for a corner rounding end mill that the slope would lift too far.
// Spec: docs/modes/edge-chamfers.md#a-fillet-on-a-slope-df714
import { describe, expect, it } from 'vitest'
import { expectOk } from '../../shared/testing/result'
import { uiSource } from '../commands/testing'
import { toolpathTool } from '../toolpath/inputs'
import type { Toolpath } from '../toolpath/model'
import {
  ball,
  cut,
  pocket,
  rect,
  roundingMill,
  surfaceOver,
  type Point,
  type Run,
} from './chamfer-walls.fixture'
import { loadPlan } from './plan'
import { addRoughPass } from './plan.fixture'

const EDGE = 'edgeBreak1_edge1'
const tan = (deg: number) => Math.tan((deg * Math.PI) / 180)
const heightAt = (deg: number, y: number) => -1 - tan(deg) * y

/** A 30 × 20 pocket at (50, 25) in a face that falls away from the front edge, its rim rounded. */
const rim = (deg: number, radius: number) => async (run: Run, partId: string) => {
  await run('design.plane.set', { partId, hinge: 'vMin', angle: `${deg}°` })
  await run('design.facing.add', { partId, depth: '1', slope: 'plane1' })
  const shape = rect([50, 25], '30', '20', { cornerRadius: '3' })
  await pocket(run, partId, shape, '18', { on: 'stock.top' })
  const targets = [{ edgeOf: 'pocket1' }]
  await run('design.edgeBreak.add', { partId, form: 'fillet', radius: String(radius), targets })
}

/** The middle of a side of the rim and the way into the material: along the slope, up and down it. */
const SIDES = {
  along: { at: [65, 25], into: [1, 0] },
  high: { at: [50, 15], into: [0, -1] },
  low: { at: [50, 35], into: [0, 1] },
} as const

/**
 * The designed part across a side, up to `to` mm beyond the edge: the round, where it lies below the
 * face, and the face.
 */
function across(side: keyof typeof SIDES, deg: number, R: number, to = 7) {
  const { at, into } = SIDES[side]
  const edge = heightAt(deg, at[1])
  const [round, face]: [Point[], Point[]] = [[], []]
  for (let x = 0.1; x <= to; x += 0.05) {
    const [px, py] = [at[0] + into[0] * x, at[1] + into[1] * x]
    const r = x < R ? edge - R + Math.sqrt(R * R - (R - x) ** 2) : Infinity
    const f = heightAt(deg, py)
    if (r < f) round.push([px, py, r])
    else face.push([px, py, f])
  }
  return { round, all: [...round, ...face] }
}

describe('a fillet on a pocket’s rim in a sloped face', () => {
  it.each([
    { deg: 5, d: 6, R: 2 },
    { deg: 20, d: 6, R: 2 },
    { deg: 20, d: 3, R: 1 },
  ])('Ø$d ball end mill, R $R on $deg°: the designed round, the face whole', async (c) => {
    const { toolpath, mill, errors } = await cut(EDGE, ball(String(c.d)), rim(c.deg, c.R))
    expect(errors).toEqual([])
    const left = {} as Record<keyof typeof SIDES, number>
    for (const side of ['along', 'high', 'low'] as const) {
      const { round, all } = across(side, c.deg, c.R)
      expect(surfaceOver(toolpath!, mill, all).below).toBeLessThan(0.03)
      left[side] = surfaceOver(toolpath!, mill, round).left
    }
    // as on a level edge: the scallop, measured straight up
    expect(left.along).toBeLessThan(0.1)
    expect(left.low).toBeLessThan(0.1)
    // the step that the design has there stays as a cove, no higher than the step
    expect(left.high).toBeLessThan(c.R * tan(c.deg))
  })

  it('a corner rounding end mill on a shallow slope: at most 0.1 mm left, nothing cut', async () => {
    const { toolpath, mill, errors } = await cut(EDGE, roundingMill(10, 2, 4), rim(1, 2))
    expect(errors).toEqual([])
    for (const side of ['along', 'high', 'low'] as const) {
      const { round, all } = across(side, 1, 2)
      expect(surfaceOver(toolpath!, mill, all).below).toBeLessThan(0.02)
      expect(surfaceOver(toolpath!, mill, round).left).toBeLessThan(0.11)
    }
  })

  it.each([
    { deg: 2, d: 10, tip: 4 },
    { deg: 5, d: 8, tip: 4 },
    { deg: 20, d: 8, tip: 4 },
  ])('a Ø$d corner rounding end mill on $deg°: sharp where it cannot go', async (c) => {
    const r = await cut(EDGE, roundingMill(c.d, 2, c.tip), rim(c.deg, 2))
    expect(r.errors).toEqual([])
    expect(r.sharp).toBeGreaterThan(5)
    const { warnings } = r.setup!.query('plan.warning.list', { planId: r.planId! }) as {
      warnings: { code: string; rule: string }[]
    }
    const said = warnings.filter((w) => w.code.startsWith('plan.chamfer')).map((w) => w.rule)
    expect(said).toEqual(['steep'])
    if (!r.toolpath!.passes.some((p) => p.moves.length > 0)) return
    for (const side of ['along', 'high', 'low'] as const)
      expect(surfaceOver(r.toolpath!, r.mill, across(side, c.deg, 2).all).below).toBeLessThan(0.03)
  })

  it('its roughing leaves the face whole too', async () => {
    let op = ''
    const build = async (run: Run, p: string) => {
      await run('library.tool.add', {
        values: {
          name: 'Flat 12',
          type: 'flatEndMill',
          diameter: '12',
          fluteLength: '20',
          overallLength: '60',
          fluteCount: '2',
          toolMaterial: 'carbide',
        },
      })
      await rim(30, 8)(run, p)
    }
    const made = await cut(EDGE, ball('6'), build, {}, async (s, planId) => {
      const ops = s.plan(planId).setups.flatMap((x) => x.operations)
      op = ops.find((o) => o.designOperationIds.includes(EDGE))!.id
      await addRoughPass(s, planId, [op])
    })
    const [s, planId] = [made.setup!, made.planId!]
    const planOperationId = `${op}_rough`
    const job = expectOk(
      await s.d.dispatch(
        'plan.toolpath.generate',
        { planId, planOperationIds: [planOperationId] },
        uiSource(),
      ),
    ).value as { jobId: string }
    expectOk(await s.d.job(job.jobId).unwrap().result)
    const { toolpath } = s.query('plan.toolpath.get', { planId, planOperationId }) as {
      toolpath: Toolpath
    }
    const pass = s
      .plan(planId)
      .setups.flatMap((x) => x.passes)
      .find((p) => p.type === 'rough')!
    const tool = toolpathTool(
      expectOk(loadPlan(s.d.doc, planId, 'test')).tools.get(pass.tool!)!,
      pass.tool!,
    )
    // 0.15 mm before
    expect(surfaceOver(toolpath, tool, across('along', 30, 8, 14).all).below).toBeLessThan(0.02)
  })
})
