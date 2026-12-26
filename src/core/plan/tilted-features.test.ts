// @module-tag heavy
// Features on a plane (hardening DF406–DF408, docs/architecture/stock-model.md#features-on-a-plane-df405df408):
// holes, profiles and chamfers on SM-10c's 15° plane, planned in its tilted setup, generated in
// the setup frame (a through cut down to the opposite skin's deepest point under its region, along
// the tool axis), swept into the truth and exported past the material check, the travel pass and
// the holder check.
import { describe, expect, it } from 'vitest'
import { expectOk } from '../../shared/testing/result'
import { uiSource } from '../commands/testing'
import { stockWOver } from '../geometry/plane'
import type { Vec3 } from '../geometry/model'
import { simulateStock } from '../stock/simulate-stock'
import type { TriDexel } from '../stock/tri-dexel'
import { toolpathTool } from '../toolpath/inputs'
import type { Move, Toolpath } from '../toolpath/model'
import { resolveSetupFrame } from '../toolpath/setup-frame'
import { tipLength } from '../toolpath/drilling'
import { simulateTilt, type SimulateSetup } from '../toolpath/simulate'
import { applyPlacement } from '../geometry/model'
import { setupTilt } from './inputs'
import { loadPlan } from './plan'
import { setupDirection } from './setups'
import { TILTED_STOCK, tiltedPlan } from './tilted.fixture'

const ui = uiSource()
const STOCK = TILTED_STOCK
const CELL = 0.25

type Run = (name: string, args: object) => Promise<unknown>
type Planned = Awaited<ReturnType<typeof tiltedPlan>>

/** Generates every toolpath and returns them per plan operation, with the plan and its tilt. */
async function generated(t: Planned) {
  // entered feeds for the drill and the V-bit: they have no calculator data
  for (const setup of t.d.doc.plans[t.planId]!.setups)
    for (const op of setup.operations)
      if (op.designOperationIds.some((id) => /_drill$|_countersink$|^drill/.test(id)))
        await t.run('plan.operation.update', {
          planId: t.planId,
          planOperationId: op.id,
          passes: [
            { feeds: { overrides: { spindleSpeed: '3000', feedRate: '150', plungeRate: '150' } } },
          ],
        })
  const { jobId } = (await t.run('plan.toolpath.generate', { planId: t.planId })) as {
    jobId: string
  }
  expectOk(await t.d.job(jobId).unwrap().result)
  const plan = expectOk(loadPlan(t.d.doc, t.planId, 'test'))
  const tilt = setupTilt(plan.setups[1]!, plan)!
  const toolpathOf = (id: string): Toolpath =>
    (
      expectOk(t.d.query('plan.toolpath.get', { planId: t.planId, planOperationId: id }, ui))
        .value as { toolpath: Toolpath }
    ).toolpath
  return { plan, tilt, toolpathOf }
}

/** The truth after every setup's toolpaths, each swept in its own frame. */
function truth(g: Awaited<ReturnType<typeof generated>>): TriDexel {
  const setups: SimulateSetup[] = g.plan.setups.map((setup) => {
    const s = setupTilt(setup, g.plan)
    return {
      direction: setupDirection(setup),
      rotation: 0,
      zero: [0, 0],
      ...(s === undefined ? {} : { tilt: simulateTilt(s) }),
      toolpaths: setup.operations.map((op) => ({
        tool: toolpathTool(g.plan.tools.get(op.tool!)!, op.tool!),
        toolpath: g.toolpathOf(op.id),
      })),
    }
  })
  return expectOk(simulateStock({ stock: STOCK, cell: CELL, setups })).model
}

const material = (m: TriDexel, p: Vec3): boolean =>
  m
    .intervals('z', Math.floor(p[0] / CELL), Math.floor(p[1] / CELL))
    .some(([lo, hi]) => p[2] >= lo && p[2] <= hi)

const moves = (tp: Toolpath): Move[] => tp.passes.flatMap((p) => p.moves)

describe('holes on a plane (DF406)', () => {
  it('a through hole ends at the far skin under its disc; a counterbore stands on the plane', async () => {
    const t = await tiltedPlan({
      extra: async (run: Run, partId: string) => {
        // the bevel faced first: the drill's flutes (30 mm) reach through from the plane
        await run('design.facing.add', { partId, on: 'plane1', depth: '0' })
        await run('design.hole.add', { partId, on: 'plane1', center: ['30', '40'], diameter: '6' })
        await run('design.hole.add', {
          partId,
          on: 'plane1',
          center: ['80', '40'],
          diameter: '6',
          type: 'counterbore',
          cbDiameter: '10',
          cbDepth: '3',
        })
      },
    })
    const g = await generated(t)
    const { tilt } = g
    const tilted = g.plan.setups[1]!
    expect(tilted.operations.map((o) => o.designOperationIds)).toEqual([
      ['facing1'],
      ['pocket1'],
      ['hole2_counterbore'],
      ['hole1_drill', 'hole2_drill'],
    ])
    // each drill ends at the far skin's deepest point under its disc, along the tool axis, past
    // it by the breakthrough (0.5 mm) and the tip: not at the setup's deepest material
    const drills = moves(g.toolpathOf(tilted.operations[3]!.id)).filter(
      (m): m is Extract<Move, { kind: 'drill' }> => m.kind === 'drill',
    )
    expect(drills.map((d) => d.at)).toEqual([
      [30, 40],
      [80, 40],
    ])
    for (const d of drills) {
      const [u, v] = d.at
      const exit = stockWOver(tilt.frame, STOCK, [u - 3, v - 3], [u + 3, v + 3])!.bottom
      expect(d.bottom).toBeCloseTo(exit - 0.5 - tipLength(6, 118), 6)
      expect(d.bottom).toBeGreaterThan(-tilt.stock.thickness + 4)
    }

    // the truth: the hole open from the plane through the far skin, the counterbore's ring 3 deep
    const model = truth(g)
    const wcs = resolveSetupFrame(
      { direction: '+z', rotation: 0, tilt: simulateTilt(tilt) },
      STOCK,
    ).wcs
    const at = (u: number, v: number, w: number): Vec3 =>
      applyPlacement(wcs, [u - tilt.shift[0], v - tilt.shift[1], w])
    const inStock = (p: Vec3) =>
      p.every((x, a) => x > 0.3 && x < [STOCK.length, STOCK.width, STOCK.thickness][a]! - 0.3)
    let checked = 0
    for (let w = -0.5; w > -20; w -= 1) {
      const p = at(30, 40, w)
      if (!inStock(p)) continue
      checked++
      expect(material(model, p), `hole axis at w ${w}`).toBe(false)
      expect(material(model, at(30 + 4.5, 40, w)), `beside the hole at w ${w}`).toBe(true)
    }
    expect(checked).toBeGreaterThan(15)
    expect(material(model, at(80 + 4, 40, -1.5))).toBe(false)
    expect(material(model, at(80 + 4, 40, -4.5))).toBe(true)
    expect(material(model, at(80, 40, -15))).toBe(false)

    // exported: the material check, the travel pass and the holder check pass
    const out = expectOk(
      await t.d.dispatch(
        'plan.export',
        { planId: t.planId, setupId: tilted.id, target: '/out/holes.nc' },
        ui,
      ),
    )
    expect(out.value).toMatchObject({ filePath: '/out/holes.nc' })
  }, 240_000)
})

describe('profiles on a plane (DF407)', () => {
  it('a through profile ends at the far skin under its region; a blind groove at its depth', async () => {
    const t = await tiltedPlan({
      extra: async (run: Run, partId: string) => {
        await run('design.facing.add', { partId, on: 'plane1', depth: '0' })
        // tabs: none on a plane (the default there)
        await run('design.profile.add', {
          partId,
          on: 'plane1',
          shape: { kind: 'circle', center: ['70', '40'], diameter: '16' },
          side: 'inside',
        })
        await run('design.profile.add', {
          partId,
          on: 'plane1',
          shape: { kind: 'circle', center: ['25', '40'], diameter: '16' },
          side: 'inside',
          depth: '2',
        })
      },
    })
    const g = await generated(t)
    const { tilt } = g
    const tilted = g.plan.setups[1]!
    const opOf = (id: string) => tilted.operations.find((o) => o.designOperationIds.includes(id))!
    const lowest = (id: string) => Math.min(...moves(g.toolpathOf(opOf(id).id)).map(lowZ))
    // through: the far skin's deepest point under the circle grown by its slot (6) − 0.5
    const exit = stockWOver(tilt.frame, STOCK, [70 - 14, 40 - 14], [70 + 14, 40 + 14])!.bottom
    expect(lowest('profile1')).toBeCloseTo(exit - 0.5, 6)
    expect(lowest('profile1')).toBeGreaterThan(-tilt.stock.thickness)
    // blind: 2 mm below the plane, along the tool axis
    expect(lowest('profile2')).toBeCloseTo(-2, 6)

    // the truth: the slot open from the plane through the far skin, the groove 2 deep
    const model = truth(g)
    const wcs = resolveSetupFrame(
      { direction: '+z', rotation: 0, tilt: simulateTilt(tilt) },
      STOCK,
    ).wcs
    const at = (u: number, v: number, w: number): Vec3 =>
      applyPlacement(wcs, [u - tilt.shift[0], v - tilt.shift[1], w])
    const inStock = (p: Vec3) =>
      p.every((x, a) => x > 0.3 && x < [STOCK.length, STOCK.width, STOCK.thickness][a]! - 0.3)
    let checked = 0
    for (let w = -0.5; w > -20; w -= 1) {
      const p = at(70 + 5, 40, w)
      if (!inStock(p)) continue
      checked++
      expect(material(model, p), `the slot at w ${w}`).toBe(false)
      expect(material(model, at(70 + 9.5, 40, w)), `beside the slot at w ${w}`).toBe(true)
    }
    expect(checked).toBeGreaterThan(15)
    expect(material(model, at(30, 40, -1))).toBe(false)
    expect(material(model, at(30, 40, -3))).toBe(true)
    expect(material(model, at(25, 40, -1))).toBe(true)

    const out = expectOk(
      await t.d.dispatch(
        'plan.export',
        { planId: t.planId, setupId: tilted.id, target: '/out/profiles.nc' },
        ui,
      ),
    )
    expect(out.value).toMatchObject({ filePath: '/out/profiles.nc' })
  }, 240_000)
})

describe('reach on an unfaced plane (DF409)', () => {
  const long = (values: object) => ({
    values: { fluteCount: '2', overallLength: '100', toolMaterial: 'carbide', ...values },
  })
  /** The library item name of the tool the plan gives `designId`, or undefined. */
  const toolName = (t: Planned, designId: string): string | undefined => {
    const plan = t.d.doc.plans[t.planId]!
    const op = plan.setups
      .flatMap((s) => s.operations)
      .find((o) => o.designOperationIds.includes(designId))
    const snap = plan.snapshots.find((s) => s.id === op?.tool)
    return snap?.values.name
  }

  it('the tool cuts through the stock above the plane first: no drill reaches, and it says why', async () => {
    const t = await tiltedPlan({
      extra: async (run: Run, partId: string) => {
        await run('design.hole.add', { partId, on: 'plane1', center: ['30', '40'], diameter: '6' })
      },
    })
    const partId = Object.keys(t.d.doc.parts)[0]!
    const design = expectOk(t.d.query('design.warning.list', { partId }, ui)).value as {
      warnings: { code: string; operation?: string; params: { depth: number } }[]
    }
    const reach = design.warnings.find((w) => w.code === 'dfm.reach')
    expect(reach).toMatchObject({ operation: 'hole1_drill' })
    // the stock above the plane over the hole, then the far skin below it under the hole
    const tilt = setupTilt(
      expectOk(loadPlan(t.d.doc, t.planId, 'test')).setups[1]!,
      expectOk(loadPlan(t.d.doc, t.planId, 'test')),
    )!
    const w = stockWOver(tilt.frame, STOCK, [27, 37], [33, 43])!
    expect(reach!.params.depth).toBeCloseTo(w.top - w.bottom, 3)
    const plan = expectOk(t.d.query('plan.warning.list', { planId: t.planId }, ui)).value as {
      warnings: { code: string; rule?: string; message: string }[]
    }
    // the Flat 4 goes 42 mm out (60 mm less 3 × its shank) and bores it, with its 25 mm flutes a
    // warning (DF945; until then it counted as reaching the flutes only)
    expect(toolName(t, 'hole1_drill')).toBe('Flat 4')
    expect(plan.warnings).toContainEqual(
      expect.objectContaining({
        rule: 'shankRub',
        message: expect.stringContaining('hole depth 33.17 mm is deeper than the flute length'),
      }),
    )
  }, 240_000)

  it('a long-enough drill and end mill are chosen, and the export passes the material check', async () => {
    const t = await tiltedPlan({
      extra: async (run: Run, partId: string) => {
        await run(
          'library.tool.add',
          long({
            name: 'Drill 6 long',
            type: 'drill',
            diameter: '6',
            fluteLength: '60',
            pointAngle: '118',
            toolMaterial: undefined,
          }),
        )
        await run(
          'library.tool.add',
          long({ name: 'Flat 6 long', type: 'flatEndMill', diameter: '6', fluteLength: '50' }),
        )
        await run('design.hole.add', { partId, on: 'plane1', center: ['30', '40'], diameter: '6' })
        await run('design.profile.add', {
          partId,
          on: 'plane1',
          shape: { kind: 'circle', center: ['70', '40'], diameter: '16' },
          side: 'inside',
        })
      },
    })
    expect(toolName(t, 'hole1_drill')).toBe('Drill 6 long')
    expect(toolName(t, 'profile1')).toBe('Flat 6 long')
    const g = await generated(t)
    const tilted = g.plan.setups[1]!
    const out = expectOk(
      await t.d.dispatch(
        'plan.export',
        { planId: t.planId, setupId: tilted.id, target: '/out/unfaced.nc' },
        ui,
      ),
    )
    expect(out.value).toMatchObject({ filePath: '/out/unfaced.nc' })
  }, 240_000)
})

describe('blind features on an unfaced plane (DF426)', () => {
  // the stock rises 11–15 mm above the plane over these features (the generators' Z0, `lift`, sits
  // there): each floor must still land at its depth below the plane, not below the stock top
  const long = (values: object) => ({
    values: { fluteCount: '2', overallLength: '100', toolMaterial: 'carbide', ...values },
  })
  /** The truth's material at plane-frame (u, v, w) of the tilted setup. */
  const oracle = (g: Awaited<ReturnType<typeof generated>>) => {
    const model = truth(g)
    const { tilt } = g
    const wcs = resolveSetupFrame(
      { direction: '+z', rotation: 0, tilt: simulateTilt(tilt) },
      STOCK,
    ).wcs
    return (u: number, v: number, w: number) =>
      material(model, applyPlacement(wcs, [u - tilt.shift[0], v - tilt.shift[1], w]))
  }

  it('a blind hole and a blind groove: floors at their depths below the plane', async () => {
    const t = await tiltedPlan({
      extra: async (run: Run, partId: string) => {
        await run(
          'library.tool.add',
          long({
            name: 'Drill 6 long',
            type: 'drill',
            diameter: '6',
            fluteLength: '60',
            pointAngle: '118',
            toolMaterial: undefined,
          }),
        )
        await run(
          'library.tool.add',
          long({ name: 'Flat 6 long', type: 'flatEndMill', diameter: '6', fluteLength: '50' }),
        )
        await run('design.hole.add', {
          partId,
          on: 'plane1',
          center: ['30', '40'],
          diameter: '6',
          bottom: 'drillPoint',
          depth: '5',
        })
        await run('design.profile.add', {
          partId,
          on: 'plane1',
          shape: { kind: 'circle', center: ['70', '40'], diameter: '16' },
          side: 'inside',
          depth: '2',
        })
      },
    })
    const g = await generated(t)
    expect(stockWOver(g.tilt.frame, STOCK, [27, 37], [33, 43])!.top).toBeGreaterThan(10)
    const solid = oracle(g)
    // the hole: open through the stock above and down to 5 below the plane (full Ø), the tip's
    // cone below; solid beside it
    for (const w of [8, 3, -1, -4.6]) {
      expect(solid(30, 40, w), `hole axis at w ${w}`).toBe(false)
      expect(solid(32.4, 40, w), `hole wall at w ${w}`).toBe(false)
    }
    expect(solid(32.4, 40, -5.6), 'below the full Ø').toBe(true)
    expect(solid(30, 40, -6.4), 'the tip').toBe(false)
    expect(solid(30, 40, -7.3), 'below the tip').toBe(true)
    expect(solid(34.5, 40, 3), 'beside the hole').toBe(true)
    // the groove (Ø16 inside, a 6 mm slot): open to 2 below the plane, solid under it and in the core
    for (const w of [8, 1, -1.6]) expect(solid(75, 40, w), `groove at w ${w}`).toBe(false)
    expect(solid(75, 40, -2.6), 'under the groove').toBe(true)
    expect(solid(70, 40, 5), 'the core').toBe(true)
    expect(solid(70, 40, -1), 'the core').toBe(true)
  }, 240_000)

  it('a spot on the faced plane: its full diameter there, the cone below (DF1294)', async () => {
    const t = await tiltedPlan({
      extra: async (run: Run, partId: string) => {
        await run('library.tool.add', {
          values: {
            name: '90 V-bit long',
            type: 'chamferMill',
            diameter: '8',
            angle: '90',
            fluteLength: '10',
            overallLength: '80',
            fluteCount: '2',
          },
        })
        await run('design.facing.add', { partId, on: 'plane1', depth: '0' })
        const spot = { partId, on: 'plane1', center: ['30', '40'], bottom: 'spot', diameter: '6' }
        await run('design.drilling.add', spot)
      },
    })
    const g = await generated(t)
    const op = g.plan.setups[1]!.operations.find((o) => o.designOperationIds.includes('drill1'))!
    const [plunge] = moves(g.toolpathOf(op.id)).filter((m) => m.kind === 'drill')
    expect(plunge).toMatchObject({ at: [30, 40], cycle: 'simple' })
    expect(plunge!.kind === 'drill' && plunge!.bottom).toBeCloseTo(-3, 6)
    const solid = oracle(g)
    expect(solid(32.4, 40, -0.2), 'the rim').toBe(false)
    expect(solid(30, 40, -2.3), 'the tip').toBe(false)
    expect(solid(30, 40, -3.6), 'below the tip').toBe(true)
    expect(solid(32.4, 40, -1.4), 'beside the cone').toBe(true)
    expect(solid(33.8, 40, -0.6), 'beside the spot').toBe(true)
  }, 240_000)

  it('a recessed countersink: the cone at the recess floor below the plane', async () => {
    const t = await tiltedPlan({
      extra: async (run: Run, partId: string) => {
        await run('library.tool.add', {
          values: {
            name: '90 V-bit long',
            type: 'chamferMill',
            // Ø8: a Ø12 cone does not fit the Ø10.36 recess (DF429)
            diameter: '8',
            angle: '90',
            fluteLength: '10',
            overallLength: '80',
            fluteCount: '2',
          },
        })
        await run(
          'library.tool.add',
          long({ name: 'Flat 6 long', type: 'flatEndMill', diameter: '6', fluteLength: '50' }),
        )
        await run('design.hole.add', {
          partId,
          on: 'plane1',
          center: ['45', '45'],
          fastener: 'M4',
          type: 'recessedCountersink',
          bottom: 'flat',
          depth: '6',
        })
      },
    })
    const g = await generated(t)
    expect(stockWOver(g.tilt.frame, STOCK, [40, 40], [50, 50])!.top).toBeGreaterThan(10)
    const solid = oracle(g)
    // the recess floor 2 below the plane; the cone (M4: rim r 4.68, 90°) below it; the bore
    for (const [du, dv] of [
      [4, 0],
      [0, 4],
      [-4, 0],
      [0, -4],
    ] as const) {
      expect(solid(45 + du, 45 + dv, 5), `the recess at ${du},${dv}`).toBe(false)
      expect(solid(45 + du, 45 + dv, -2.4), `in the cone at ${du},${dv}`).toBe(false)
      expect(solid(45 + du, 45 + dv, -3.2), `below the cone at ${du},${dv}`).toBe(true)
    }
    expect(solid(48, 45, -3.4), 'in the cone at r 3').toBe(false)
    expect(solid(48, 45, -4.2), 'below the cone at r 3').toBe(true)
    expect(solid(45, 45, -5.6), 'the bore').toBe(false)
    expect(solid(45, 45, -6.6), 'under the bore').toBe(true)
  }, 240_000)
})

describe('chamfers on a plane (DF408)', () => {
  it('a countersink on the faced plane: the cone about the plane normal at the mouth', async () => {
    const t = await tiltedPlan({
      extra: async (run: Run, partId: string) => {
        await run('library.tool.add', {
          values: {
            name: '90 V-bit',
            type: 'chamferMill',
            diameter: '12',
            angle: '90',
            fluteLength: '10',
            overallLength: '60',
            fluteCount: '2',
          },
        })
        await run('design.facing.add', { partId, on: 'plane1', depth: '0' })
        await run('design.hole.add', {
          partId,
          on: 'plane1',
          center: ['70', '40'],
          fastener: 'M4',
          type: 'countersink',
        })
      },
    })
    const g = await generated(t)
    const tilted = g.plan.setups[1]!
    const { tilt } = g
    const ids = tilted.operations.flatMap((o) => o.designOperationIds)
    expect(ids).toEqual(expect.arrayContaining(['facing1', 'hole1_drill', 'hole1_countersink']))
    const op = tilted.operations.find((o) => o.designOperationIds.includes('hole1_countersink'))!
    // the V-bit cuts at the plane (Z0 on the faced plane), never below the cone's tip
    const low = Math.min(...moves(g.toolpathOf(op.id)).map(lowZ))
    expect(low).toBeLessThan(0)
    expect(low).toBeGreaterThan(-6)

    // the truth: the cone about the plane normal (M4: Ø4.5 edge, 2.43 wide at 90°, rim r 4.68)
    const model = truth(g)
    const wcs = resolveSetupFrame(
      { direction: '+z', rotation: 0, tilt: simulateTilt(tilt) },
      STOCK,
    ).wcs
    const at = (u: number, v: number, w: number): Vec3 =>
      applyPlacement(wcs, [u - tilt.shift[0], v - tilt.shift[1], w])
    for (const [du, dv] of [
      [4, 0],
      [0, 4],
      [-4, 0],
      [0, -4],
    ] as const) {
      expect(material(model, at(70 + du, 40 + dv, -0.3)), `in the cone at ${du},${dv}`).toBe(false)
      expect(material(model, at(70 + du, 40 + dv, -1.3)), `below the cone at ${du},${dv}`).toBe(
        true,
      )
      expect(material(model, at(70 + du * 1.4, 40 + dv * 1.4, -0.3)), 'outside the rim').toBe(true)
    }
    expect(material(model, at(70, 40, -5))).toBe(false)

    const out = expectOk(
      await t.d.dispatch(
        'plan.export',
        { planId: t.planId, setupId: tilted.id, target: '/out/countersink.nc' },
        ui,
      ),
    )
    expect(out.value).toMatchObject({ filePath: '/out/countersink.nc' })
  }, 240_000)
})

/** The lowest Z a move reaches (its end; an arc's or a helix's too). */
function lowZ(m: Move): number {
  if ('to' in m && Array.isArray(m.to)) return m.to[2] as number
  if (m.kind === 'drill') return m.bottom
  return Infinity
}
