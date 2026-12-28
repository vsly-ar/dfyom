// @module-tag heavy
// DF280: a sloped pocket through the plan's public commands: stepped roughing and the slope
// finish (`<op>_slope`, own tool), swept onto a fine height field: no point below the sloped
// plane (no gouge), the cusp after the finish within the scallop, no rapid into material; a
// ball against a matching V-bit's flank passes (times); the tool rules and findings;
// workholding over a slope. Two overlapping slopes and a rough pass of its own tool:
// slope.overlap.test.ts; a sloped facing: slope.facing.test.ts.
// One file of the slope*.test.ts family (split by topic so they spread over the workers,
// proposal-test-tiers TT3); the plan, the height field and the tools: slope.fixture.ts.
// Spec: docs/modes/sloped-floor.md#verification
import { describe, expect, it } from 'vitest'
import { uiSource } from '../../commands/testing'
import { rect } from '../../design/edge-break.fixture'
import type { Toolpath, ToolpathTool } from '../../toolpath/model'
import { slopePlan } from '../../toolpath/slope-finish'
import { GeneratorRequestSchema } from '../../toolpath/request'
import { decorPlanOperationId } from './roughing'
import { SLOPE_LEAVE, SLOPE_SCALLOP } from './slope'
import { libraryInput } from '../../library/library.fixture'
import { ball, port, vbit, sloped, Field, toolOf } from './slope.fixture'

describe('sloped floors in the plan (DF280)', () => {
  it('roughs in steps, finishes with a ball: no gouge, cusp within the scallop, no rapid in material', async () => {
    const { ops, update, feeds, toolpath, warnings } = await sloped([
      { center: ['40', '25'], length: '50', width: '30', depth: '2', angle: '15°' },
    ])
    const pocket = ops()[0]!
    const steps = () =>
      warnings().some((w) => w.planOperationId === pocket.id && w.rule === 'slopeSteps')
    // DF299: the plan gives a sloped floor its slope finish (the ball) by default
    expect(steps()).toBe(false)
    // without a slope pass the steps stay: a warning
    await update(pocket.id, { passes: [{ type: 'slope', remove: true }] })
    expect(steps()).toBe(true)
    await update(pocket.id, { passes: [{ type: 'slope', feeds }] })
    const rough = toolpath(pocket.id)
    const finish = toolpath(decorPlanOperationId(pocket.id, 'slope'))
    expect(toolOf(finish).type).toBe('ballEndMill')
    const g = Math.tan((15 * Math.PI) / 180)
    // the floor: z = −2 − g (v − 10) over u 15…65, v 10…40
    const plane = (v: number) => -2 - g * (v - 10)
    const f = new Field(0.1, [80, 50])
    expect(f.sweep(rough, toolOf(rough))).toBeLessThanOrEqual(1e-6)
    // after the roughing: above the plane + the leave (0.2 normal) everywhere, steps of at most
    // one stepdown above it
    let lowest = Infinity
    for (let u = 15.05; u < 65; u += 0.1)
      for (let v = 10.05; v < 40; v += 0.1) lowest = Math.min(lowest, f.at(u, v) - plane(v))
    expect(lowest).toBeGreaterThanOrEqual(0.2 * Math.sqrt(1 + g * g) - 0.02)
    expect(f.sweep(finish, toolOf(finish))).toBeLessThanOrEqual(1e-6)
    // after the finish: never below the plane; within 3 mm of the walls the ball's own shape
    let below = Infinity
    let cusp = 0
    for (let u = 15.05; u < 65; u += 0.1)
      for (let v = 10.05; v < 40; v += 0.1) {
        const d = f.at(u, v) - plane(v)
        below = Math.min(below, d)
        if (u > 19.5 && u < 60.5 && v > 14.5 && v < 35.5) cusp = Math.max(cusp, d)
      }
    expect(below).toBeGreaterThanOrEqual(-0.005)
    // the scallop 0.02 normal; the field's cell adds up to g × cell / 2 vertically
    expect(cusp * Math.cos(Math.atan(g))).toBeLessThanOrEqual(0.02 + g * 0.05 + 0.005)
    expect(
      warnings().filter((w) => w.planOperationId?.startsWith(pocket.id) && w.severity === 'error'),
    ).toEqual([])
  }, 180_000)

  it('a V-bit whose flank lies on the slope: few passes, the same surface', async () => {
    // 45° slope ⇔ a 90° V-bit's flank
    const { ops, update, feeds, toolpath, ids, warnings } = await sloped(
      [{ center: ['40', '25'], length: '40', width: '16', depth: '1', angle: '45°' }],
      [ball('6'), vbit('12', '90°')],
    )
    const pocket = ops()[0]!
    // the automatic tool: the matching V-bit
    await update(pocket.id, { passes: [{ type: 'slope', feeds }] })
    const id = decorPlanOperationId(pocket.id, 'slope')
    const flank = toolpath(id)
    expect(toolOf(flank).type).toBe('chamferMill')
    await update(pocket.id, { passes: [{ type: 'slope', tool: ids[1], feeds }] })
    const raster = toolpath(id)
    expect(toolOf(raster).type).toBe('ballEndMill')
    const cuts = (tp: Toolpath) =>
      tp.passes.flatMap((p) => p.moves).filter((m) => m.kind !== 'drill' && m.role === 'cut').length
    expect(cuts(flank)).toBeLessThan(cuts(raster) / 5)
    const rough = toolpath(pocket.id)
    const time = (tp: Toolpath) => tp.stats.estimatedSeconds
    console.log(
      `DF280 40×16 pocket, 45° slope: rough ${time(rough).toFixed(1)} s; finish ball Ø6 ${time(raster).toFixed(1)} s (${cuts(raster)} passes), V-bit 90° Ø12 flank ${time(flank).toFixed(1)} s (${cuts(flank)} passes)`,
    )
    // both on the plane: never below it
    for (const tp of [flank, raster]) {
      const f = new Field(0.1, [80, 50])
      f.sweep(rough, toolOf(rough))
      f.sweep(tp, toolOf(tp))
      let below = Infinity
      for (let u = 20.05; u < 60; u += 0.1)
        for (let v = 17.05; v < 33; v += 0.1) below = Math.min(below, f.at(u, v) - (-1 - (v - 17)))
      expect(below).toBeGreaterThanOrEqual(-0.01)
    }
    expect(
      warnings().filter((w) => w.planOperationId?.startsWith(pocket.id) && w.severity === 'error'),
    ).toEqual([])
  }, 180_000)

  it('DF572 breakout: a 45° bevel through the bottom stops 0.5 mm below it, finished above it', async () => {
    // 40 × 16 at the back edge (v 34 … 50), 10 deep at v = 34, 45°: the plane meets the 20 mm
    // bottom at v = 44 and runs out below it to the back edge
    const { ops, update, feeds, toolpath, ids, warnings } = await sloped(
      [{ center: ['40', '42'], length: '40', width: '16', depth: '10', angle: '45°' }],
      [ball('3')],
    )
    const pocket = ops()[0]!
    await update(pocket.id, { passes: [{ type: 'slope', tool: ids[1], feeds }] })
    const rough = toolpath(pocket.id)
    const finish = toolpath(decorPlanOperationId(pocket.id, 'slope'))
    const lowest = (tp: Toolpath) =>
      Math.min(...tp.passes.flatMap((p) => p.moves).map((m) => (m.kind === 'drill' ? 0 : m.to[2])))
    // the clearing's last level is the breakout floor, the finish's tip never below it
    expect(lowest(rough)).toBeCloseTo(-20.5, 6)
    expect(lowest(finish)).toBeGreaterThanOrEqual(-20.5 - 1e-6)
    const f = new Field(0.1, [80, 50])
    f.sweep(rough, toolOf(rough))
    f.sweep(finish, toolOf(finish))
    let gouge = Infinity
    let through = -Infinity
    for (let u = 24.05; u < 56; u += 0.1) {
      for (let v = 34.05; v < 44; v += 0.1) gouge = Math.min(gouge, f.at(u, v) - (-10 - (v - 34)))
      for (let v = 44.55; v < 50; v += 0.1) through = Math.max(through, f.at(u, v))
    }
    // never below the plane; past the breakout line cut through the bottom
    expect(gouge).toBeGreaterThanOrEqual(-0.01)
    expect(through).toBeLessThanOrEqual(-20 + 1e-6)
    expect(
      warnings().filter((w) => w.planOperationId?.startsWith(pocket.id) && w.severity === 'error'),
    ).toEqual([])
  }, 180_000)

  it('the finish on a turned pocket has no stepover to clamp; its clearing does (DF1487)', async () => {
    const shape = { ...rect(40, 25, 40, 20, 4), rotation: '30 deg' }
    const { ops, update, toolpath, warnings } = await sloped(
      [],
      [ball('6')],
      async (s) => {
        const { partId } = s
        await s.run('design.plane.set', { partId, hinge: 'vMin', angle: '10' })
        await s.run('design.pocket.add', { partId, shape, depth: '2', slope: 'plane1' })
      },
      { region2d: port },
    )
    const notes = () => warnings().filter((w) => w.code === 'plan.stepoverClamped')
    const finish = decorPlanOperationId(ops()[0]!.id, 'slope')
    expect(toolOf(toolpath(finish)).type).toBe('ballEndMill')
    expect(notes()).toEqual([])
    await update(ops()[0]!.id, { passes: [{ feeds: { overrides: { stepover: '4.5' } } }] })
    expect(notes().map((n) => n.params)).toEqual([
      { operation: 'pocket1', stepover: 4.5, effective: 3 },
    ])
  })

  it('the tool rules: a flat end mill refused, a V-bit off the slope a warning', async () => {
    const { s, planId, ops, update, feeds, ids, warnings } = await sloped(
      [{ center: ['40', '25'], length: '40', width: '16', depth: '1', angle: '20°' }],
      [vbit('12', '90°')],
    )
    const pocket = ops()[0]!
    const r = await s.d.dispatch(
      'plan.operation.update',
      { planId, planOperationId: pocket.id, passes: [{ type: 'slope', tool: ids[0], feeds }] },
      uiSource(),
    )
    expect(r.isErr()).toBe(true)
    await update(pocket.id, { passes: [{ type: 'slope', tool: ids[1], feeds }] })
    const w = warnings().find((x) => x.rule === 'slopeFlank')
    expect(w?.severity).toBe('warning')
    expect(w?.params).toMatchObject({ match: 140 })
  }, 180_000)

  it('DF1169: a narrow floor gets the smallest ball up to half its width: no gouge', async () => {
    const narrow = {
      center: ['40', '25'] as [string, string],
      length: '50',
      width: '13',
      depth: '2',
      angle: '15°',
    }
    const { ops, toolpath } = await sloped([narrow], [ball('6.4'), ball('6'), ball('8')])
    const pocket = ops()[0]!
    const finish = toolpath(decorPlanOperationId(pocket.id, 'slope'))
    expect(toolOf(finish)).toMatchObject({ type: 'ballEndMill', diameter: 6 })
    const f = new Field(0.1, [80, 50])
    const rough = toolpath(pocket.id)
    f.sweep(rough, toolOf(rough))
    expect(f.sweep(finish, toolOf(finish))).toBeLessThanOrEqual(1e-6)
    const g = Math.tan((15 * Math.PI) / 180)
    let below = Infinity
    let middle = 0
    for (let u = 15.05; u < 65; u += 0.1)
      for (let v = 18.55; v < 31.5; v += 0.1) {
        const d = f.at(u, v) + 2 + g * (v - 18.5)
        below = Math.min(below, d)
        if (u > 19.5 && u < 60.5 && v > 23 && v < 27) middle = Math.max(middle, d)
      }
    expect(below).toBeGreaterThanOrEqual(-0.005)
    expect(middle * Math.cos(Math.atan(g))).toBeLessThanOrEqual(0.02 + g * 0.05 + 0.005)
    // no ball up to half the width: no pass
    const none = await sloped([narrow], [ball('8')])
    expect(none.warnings().some((w) => w.rule === 'slopeSteps')).toBe(true)
  }, 180_000)

  it('DF299: a slope finish by default when a tool fits; removed, a rebuild leaves it out', async () => {
    const pocket = {
      center: ['40', '25'] as [string, string],
      length: '50',
      width: '30',
      depth: '2',
    }
    const { s, planId, ops, update, warnings } = await sloped([{ ...pocket, angle: '15°' }])
    const slopes = (id = planId) =>
      s
        .plan(id)
        .setups.flatMap((x) => x.passes)
        .filter((p) => p.type === 'slope')
    const toolOfPass = (id = planId) =>
      s.plan(id).snapshots.find((x) => x.id === slopes(id)[0]?.tool)?.values as { name?: string }
    expect(slopes()).toHaveLength(1)
    expect(toolOfPass().name).toBe('Ball 6')
    expect(warnings().some((w) => w.rule === 'slopeSteps')).toBe(false)
    await update(ops()[0]!.id, { passes: [{ type: 'slope', remove: true }] })
    await s.run('plan.rebuild', { planId })
    expect(slopes()).toHaveLength(0)
    // a floor sloped after the plan was made gets it on the rebuild
    await s.run('design.pocket.add', {
      partId: s.partId,
      // at least 18 mm wide: the Ball 6 is no wider than a third of it
      shape: {
        kind: 'rectangle',
        center: ['40', '25'],
        length: '30',
        width: '20',
        cornerRadius: '4',
      },
      depth: '1',
    })
    await s.run('project.apply', {})
    const later = await s.create({ machineLibraryItemId: s.machineId })
    // pocket1's, not the flat pocket2's
    expect(slopes(later)).toHaveLength(1)
    await s.run('design.pocket.update', {
      partId: s.partId,
      operationId: 'pocket2',
      slope: 'plane1',
    })
    await s.run('project.apply', {})
    await s.run('plan.rebuild', { planId: later })
    expect(slopes(later)).toHaveLength(2)
    // no tool fits (a flat end mill only): no pass, the steps warning
    const none = await sloped([{ ...pocket, angle: '15°' }], [])
    expect(
      none.s
        .plan(none.planId)
        .setups.flatMap((x) => x.passes)
        .some((p) => p.type === 'slope'),
    ).toBe(false)
    expect(none.warnings().some((w) => w.rule === 'slopeSteps')).toBe(true)
  }, 180_000)

  it('DF1635: a slope finish without a tool is none: the steps stay said, with what is missing', async () => {
    const pocket = {
      center: ['40', '25'] as [string, string],
      length: '50',
      width: '30',
      depth: '2',
      angle: '15°',
    }
    const { s, ops, update, warnings, toolpath } = await sloped([pocket], [])
    const id = ops()[0]!.id
    const steps = () => warnings().filter((w) => w.rule === 'slopeSteps')
    const before = toolpath(id)
    // no pass, no tool: what to add to the library
    expect(steps()[0]).toMatchObject({ field: 'passes', params: { widest: 15, match: 150 } })
    expect(steps()[0]?.params).not.toHaveProperty('tool')
    await update(id, { passes: [{ type: 'slope' }] })
    expect(steps()).toHaveLength(1)
    expect(steps()[0]).toMatchObject({
      severity: 'warning',
      planOperationId: id,
      field: 'passes.slope.tool',
      params: { pass: 'on', widest: 15, match: 150 },
    })
    // the clearing leaves nothing for a pass that never comes
    expect(toolpath(id).passes).toEqual(before.passes)
    // a ball in the library: it fits, and choosing it ends the finding
    await s.run('library.tool.add', { values: libraryInput(ball('6') as never) })
    expect(steps()[0]?.params).toMatchObject({ pass: 'on', tool: 'Ball 6' })
    await update(id, { passes: [{ type: 'slope', enabled: true }] })
    expect(steps()).toEqual([])
    // DF1641: switched off it is there, and says so
    await update(id, { passes: [{ type: 'slope', enabled: false }] })
    expect(steps()[0]?.params).toMatchObject({ pass: 'off', tool: 'Ball 6' })
    await update(id, { passes: [{ type: 'slope', enabled: true }] })
    expect(steps()).toEqual([])
  }, 180_000)

  it('workholding over a slope (slice 3): every level and the finish go around it, the rest reported', async () => {
    const { s, planId, ops, update, feeds, chain, request, warnings } = await sloped([
      { center: ['40', '25'], length: '50', width: '30', depth: '2', angle: '15°' },
    ])
    const pocket = ops()[0]!
    await update(pocket.id, { passes: [{ type: 'slope', feeds }] })
    // a toe clamp on the front edge over the pocket's shallow end (its grip to 17.5 mm)
    await s.run('plan.workholding.set', {
      planId,
      setupId: s.plan(planId).setups[0]!.id,
      items: [{ kind: 'toeClamp', name: 'Toe clamp 1', edge: 'vMin', at: '40', grip: '17.5' }],
    })
    const r = request(pocket.id)
    expect(r.unmachined?.length).toBe(1)
    const f = new Field(0.1, [80, 50])
    for (const { id, tp, cutter, request: q } of chain(true)) {
      expect(GeneratorRequestSchema.safeParse(q).success, id).toBe(true)
      expect(f.sweep(tp, cutter), id).toBeLessThanOrEqual(1e-6)
    }
    // under the clamp nothing is cut; beside it the slope is
    expect(f.at(40, 12)).toBe(0)
    expect(f.at(40, 16)).toBe(0)
    expect(f.at(62, 12)).toBeLessThan(-1.9)
    expect(f.at(40, 35)).toBeLessThan(-2)
    // the clearing's request carries what it leaves (the `plan.workholding.unmachined` finding)
    expect(r.unmachined![0]!.area).toBeGreaterThan(50)
    expect(warnings().filter((w) => w.severity === 'error')).toEqual([])
  }, 180_000)
})

describe('the slope finish’s spacing (DF280)', () => {
  it('a ball: the closed form; a matching V-bit: its flank’s width', () => {
    const g = Math.tan((15 * Math.PI) / 180)
    const b = slopePlan(
      { type: 'ballEndMill', diameter: 6, cornerRadius: 3 } as ToolpathTool,
      g,
      0.02,
      false,
    )
    // a ball on a plane: the cusp normal to it is R − √(R² − (w / 2)²), w = p / cosθ along it
    const p = 2 * Math.sqrt(2 * 3 * 0.02 - 0.02 * 0.02) * Math.cos(Math.atan(g))
    expect(b.spacing).toBeCloseTo(p, 2)
    expect(b.offset).toBeCloseTo(3 * (1 / Math.cos(Math.atan(g)) - 1), 6)
    const v = slopePlan(
      {
        type: 'chamferMill',
        diameter: 12,
        angle: 90,
        tipDiameter: 0,
        cornerRadius: 0,
      } as ToolpathTool,
      1,
      0.02,
      false,
    )
    expect(v.spacing).toBeGreaterThan(5.9)
  })
})

describe('plan.pass.types of the slope finish (SL11)', () => {
  it('gives its own defaults, not a decorative pass’s', async () => {
    const { s } = await sloped([
      { center: ['40', '25'], length: '40', width: '30', depth: '1', angle: '20°' },
    ])
    const { types } = s.query('plan.pass.types', {}) as {
      types: { type: string; params: Record<string, string> }[]
    }
    const { scallop, stockAxial, angle } = types.find((t) => t.type === 'slope')!.params
    expect(scallop).toContain(`default ${SLOPE_SCALLOP} mm`)
    expect(stockAxial).toContain(`default ${SLOPE_LEAVE} mm`)
    expect(angle).toContain('across the slope')
  })
})
