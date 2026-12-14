// @module-tag heavy
// A recessed countersink's V-bit keeps off the recess wall (hardening DF429): its cone goes on
// widening above the countersink's rim, so a V-bit wider than the recess bevelled the wall. Checked
// on the truth (the material left by every setup's toolpaths) on the top face and on an unfaced
// 15° plane: the wall stands from the floor to the face, the cone at the floor is right; a V-bit
// no ring of which clears the wall is refused in the plan.
// Spec: docs/modes/hole-slots-and-round-corners.md#keeping-the-cone-off-the-recess-wall-df429
import { describe, expect, it } from 'vitest'
import { expectOk } from '../../shared/testing/result'
import { uiSource } from '../commands/testing'
import { applyPlacement, type Vec3 } from '../geometry/model'
import { simulateStock } from '../stock/simulate-stock'
import { toolpathTool } from '../toolpath/inputs'
import type { Toolpath } from '../toolpath/model'
import { resolveSetupFrame } from '../toolpath/setup-frame'
import { simulateTilt, type SimulateSetup } from '../toolpath/simulate'
import type { PlanWarning } from './checks'
import { setupTilt } from './inputs'
import { loadPlan } from './plan'
import { setupDirection } from './setups'
import { TILTED_STOCK as STOCK, tiltedPlan } from './tilted.fixture'

const ui = uiSource()
const CELL = 0.25

/** A part with the recessed countersink `hole` and one 90° V-bit of `diameter`, planned. */
async function planned(diameter: string, hole: object) {
  let vbit = ''
  const t = await tiltedPlan({
    extra: async (run, partId) => {
      const tool = (values: object) =>
        run('library.tool.add', { values: { overallLength: '100', fluteCount: '2', ...values } })
      const added = await tool({
        name: 'V-bit',
        type: 'chamferMill',
        diameter,
        angle: '90',
        fluteLength: '10',
      })
      vbit = (added as { id: string }).id
      await tool({
        name: 'Flat 4 long',
        type: 'flatEndMill',
        diameter: '4',
        fluteLength: '50',
        toolMaterial: 'carbide',
      })
      await run('design.hole.add', { partId, type: 'recessedCountersink', ...hole })
    },
  })
  const countersink = t.d.doc.plans[t.planId]!.setups.flatMap((s) => s.operations).find((o) =>
    o.designOperationIds.includes('hole1_countersink'),
  )!
  return { ...t, countersink, vbit }
}
type Planned = Awaited<ReturnType<typeof planned>>

/** Whether the truth has material at (u, v, w) of the hole's face frame (w up from the face). */
async function truth(t: Planned) {
  // entered feeds: the V-bit has no calculator data
  await t.run('plan.operation.update', {
    planId: t.planId,
    planOperationId: t.countersink.id,
    passes: [
      { feeds: { overrides: { spindleSpeed: '3000', feedRate: '150', plungeRate: '150' } } },
    ],
  })
  const { jobId } = (await t.run('plan.toolpath.generate', { planId: t.planId })) as {
    jobId: string
  }
  expectOk(await t.d.job(jobId).unwrap().result)
  const plan = expectOk(loadPlan(t.d.doc, t.planId, 'test'))
  const setups = plan.setups.map((setup): SimulateSetup => {
    const tilt = setupTilt(setup, plan)
    return {
      direction: setupDirection(setup),
      rotation: 0,
      zero: [0, 0],
      ...(tilt === undefined ? {} : { tilt: simulateTilt(tilt) }),
      toolpaths: setup.operations.map((op) => ({
        tool: toolpathTool(plan.tools.get(op.tool!)!, op.tool!),
        toolpath: (
          expectOk(t.d.query('plan.toolpath.get', { planId: t.planId, planOperationId: op.id }, ui))
            .value as { toolpath: Toolpath }
        ).toolpath,
      })),
    }
  })
  const { model } = expectOk(simulateStock({ stock: STOCK, cell: CELL, setups }))
  const tilt = setupTilt(
    plan.setups.find((s) => s.operations.some((o) => o.id === t.countersink.id))!,
    plan,
  )
  const place = (u: number, v: number, w: number): Vec3 =>
    tilt === undefined
      ? [u, v, STOCK.thickness + w]
      : applyPlacement(
          resolveSetupFrame({ direction: '+z', rotation: 0, tilt: simulateTilt(tilt) }, STOCK).wcs,
          [u - tilt.shift[0], v - tilt.shift[1], w],
        )
  return (u: number, v: number, w: number): boolean => {
    const p = place(u, v, w)
    return model
      .intervals('z', Math.floor(p[0] / CELL), Math.floor(p[1] / CELL))
      .some(([lo, hi]) => p[2] >= lo && p[2] <= hi)
  }
}

const findings = (t: Planned) =>
  (
    expectOk(t.d.query('plan.warning.list', { planId: t.planId }, ui)).value as {
      warnings: PlanWarning[]
    }
  ).warnings.filter((w) => w.planOperationId === t.countersink.id && w.severity === 'error')

const AROUND = Array.from({ length: 8 }, (_, i) => (i * Math.PI) / 4)
// M4: hole Ø4.5, countersink Ø9.36 (90°), recess Ø10.36 × 2 deep
const M4 = { fastener: 'M4', bottom: 'flat', depth: '6' }
const RECESS = 5.18

describe('the V-bit of a recessed countersink keeps off the recess wall (DF429)', () => {
  it.each([
    ['the top face', { center: ['78', '45'] }, [-0.3, -1, -1.8]],
    ['an unfaced plane', { center: ['78', '45'], on: 'plane1' }, [5, 1, -0.3, -1, -1.8]],
  ])(
    'on %s: a Ø8 V-bit, contoured inside the recess',
    async (_face, where, heights) => {
      const t = await planned('8', { ...M4, ...where })
      expect(findings(t).filter((w) => w.rule === 'recess')).toEqual([])
      const solid = await truth(t)
      for (const a of AROUND) {
        const at = (r: number, w: number) => solid(78 + r * Math.cos(a), 45 + r * Math.sin(a), w)
        for (const w of heights) {
          expect(at(RECESS - 0.4, w), `in the recess at ${a}, w ${w}`).toBe(false)
          expect(at(RECESS + 0.4, w), `the recess wall at ${a}, w ${w}`).toBe(true)
        }
        // the cone below the floor: r 4.68 at w −2, r 2.25 at w −4.43
        expect(at(4, -2.3), `in the cone at ${a}`).toBe(false)
        expect(at(4, -3.1), `below the cone at ${a}`).toBe(true)
        expect(at(3, -3.3), `in the cone at ${a}`).toBe(false)
        expect(at(3, -4.1), `below the cone at ${a}`).toBe(true)
      }
      // the tip stays in the blind hole
      expect(solid(78, 45, -6.4)).toBe(true)
    },
    240_000,
  )

  // DF680: M6, hole Ø6.4, countersink Ø13.84, recess Ø14.84 × 2; the tool starts above a plane that
  // no facing made, so its levels begin there and not at the recess floor
  it('on an unfaced plane, in levels: a 1/4" V-bit, the recess wall untouched', async () => {
    const hole = { fastener: 'M6', fit: 'close', bottom: 'flat', depth: '9' }
    const t = await planned('1/4"', { ...hole, center: ['78', '45'], on: 'plane1' })
    await t.run('plan.tool.assign', {
      planId: t.planId,
      planOperationId: t.countersink.id,
      toolLibraryItemId: t.vbit,
    })
    const solid = await truth(t)
    expect(findings(t)).toEqual([])
    const { toolpath } = expectOk(
      t.d.query('plan.toolpath.get', { planId: t.planId, planOperationId: t.countersink.id }, ui),
    ).value as { toolpath: Toolpath }
    const levels = new Set(
      toolpath.passes
        .flatMap((p) => p.moves)
        .flatMap((m) =>
          (m.kind === 'line' || m.kind === 'arc') && m.role === 'cut' ? [m.to[2].toFixed(3)] : [],
        ),
    )
    expect(levels.size).toBeGreaterThan(1)
    for (const a of AROUND) {
      const at = (r: number, w: number) => solid(78 + r * Math.cos(a), 45 + r * Math.sin(a), w)
      for (const w of [5, 1, -0.3, -1, -1.8]) {
        expect(at(7.42 - 0.4, w), `in the recess at ${a}, w ${w}`).toBe(false)
        expect(at(7.42 + 0.4, w), `the recess wall at ${a}, w ${w}`).toBe(true)
      }
      // the cone below the floor: r 6.92 at w −2, r 3.2 at w −5.72
      for (const r of [6, 5, 4]) {
        expect(at(r, -2 - (6.92 - r) + 0.5), `in the cone at ${a}, r ${r}`).toBe(false)
        expect(at(r, -2 - (6.92 - r) - 0.5), `below the cone at ${a}, r ${r}`).toBe(true)
      }
    }
  }, 240_000)

  it('a slotted hole on the top face: a Ø12 V-bit, its ring inside the slot', async () => {
    // M5: slot 5.5 wide, recess 12.6 wide, 10 mm travel along X
    const t = await planned('12', { fastener: 'M5', slotLength: '10', center: ['75', '45'] })
    expect(findings(t).filter((w) => w.rule === 'recess')).toEqual([])
    const solid = await truth(t)
    for (const side of [1, -1])
      for (const u of [70, 75, 80]) {
        for (const w of [-0.3, -1, -1.8]) {
          expect(solid(u, 45 + side * 5.9, w), `in the recess at ${u}, w ${w}`).toBe(false)
          expect(solid(u, 45 + side * 6.7, w), `the recess wall at ${u}, w ${w}`).toBe(true)
        }
        // the bevel: 5.8 from the centre line at the floor, 2.75 at w −5.05
        expect(solid(u, 45 + side * 4.5, -2.9), `in the bevel at ${u}`).toBe(false)
        expect(solid(u, 45 + side * 4.5, -3.8), `below the bevel at ${u}`).toBe(true)
      }
    for (const [end, dir] of [
      [80, 1],
      [70, -1],
    ] as const) {
      expect(solid(end + dir * 5.9, 45, -1), 'in the recess at the end').toBe(false)
      expect(solid(end + dir * 6.7, 45, -1), 'the recess wall at the end').toBe(true)
    }
  }, 240_000)

  it('a V-bit wider than the recess is never chosen, and refused when assigned', async () => {
    const t = await planned('12', { ...M4, center: ['78', '45'] })
    const chosen = t.d.doc.plans[t.planId]!.snapshots.find((s) => s.id === t.countersink.tool)
    expect(chosen?.libraryItemId).not.toBe(t.vbit)
    await t.run('plan.tool.assign', {
      planId: t.planId,
      planOperationId: t.countersink.id,
      toolLibraryItemId: t.vbit,
    })
    expect(findings(t)).toContainEqual(
      expect.objectContaining({
        field: 'tool',
        rule: 'recess',
        params: expect.objectContaining({ toolDiameter: 12 }),
      }),
    )
    const out = await t.d.dispatch(
      'plan.export',
      { planId: t.planId, setupId: t.d.doc.plans[t.planId]!.setups[0]!.id, target: '/out/x.nc' },
      ui,
    )
    expect(out.isErr()).toBe(true)
    expect(t.written).toEqual([])
  }, 240_000)
})
