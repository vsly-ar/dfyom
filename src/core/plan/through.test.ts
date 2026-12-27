// Material removed by earlier setups (hardening DF50): a top outline over a bottom pocket cuts only
// the material left, its tabs stand on it and the checks measure it, in the plan's setup order.
// DF61: through holes too, and passes over the material earlier cuts left.
// Spec: docs/modes/plan-v0.2.md#material-removed-by-earlier-setups,
// docs/modes/plan-v0.2.md#material-left-for-later-cuts-df61
import { describe, expect, it } from 'vitest'
import { Ok } from '../../shared/result'
import { expectOk } from '../../shared/testing/result'
import { noSteps } from '../workers/steps'
import type { Region2dPort } from '../geometry/2d/port'
import { nodeRegion2d } from '../geometry/2d/testing/node-wasm'
import { toGeneratorInputs } from '../toolpath/inputs'
import { generateRequest, type SingleRequest } from '../toolpath/request'
import type { Toolpath } from '../toolpath/model'
import { Heightmap } from '../toolpath/testing/oracles'
import type { PlanWarning } from './checks'
import { planOperationInputs } from './inputs'
import { loadPlan } from './plan'
import { addRoughPass, planSetup, type PlanSetup } from './plan.fixture'
import { planMaterialBands, planThroughDepths, planTipRooms } from './through'

const region2d = nodeRegion2d()

/**
 * The test part's outline (84 × 44, slot 6, tabs 3 thick) on the 100 × 60 × 20 block, plus a
 * 5 mm relief pocket on the bottom over the whole underside: setups Bottom, Top.
 */
async function relieved(): Promise<{ s: PlanSetup; planId: string }> {
  const s = await planSetup({ part: false, services: { region2d } })
  const partId = s.partId
  await s.run('design.pocket.add', {
    partId,
    on: 'stock.bottom',
    shape: {
      kind: 'rectangle',
      center: ['50', '30'],
      length: '100',
      width: '60',
      cornerRadius: '4',
    },
    depth: '5',
    floorRadius: '0',
  })
  await s.run('design.profile.add', {
    partId,
    shape: {
      kind: 'rectangle',
      center: ['50', '30'],
      length: '84',
      width: '44',
      cornerRadius: '5',
    },
    slotWidth: '6',
    tabs: { count: '4', width: '8', thickness: '3' },
  })
  await s.run('project.apply', {})
  const planId = await s.create({ machineLibraryItemId: s.machineId })
  return { s, planId }
}

const profileOp = (s: PlanSetup, planId: string) =>
  s
    .plan(planId)
    .setups.flatMap((x) => x.operations)
    .find((o) => o.designOperationIds[0] === 'profile1')!

const profileToolpath = (s: PlanSetup, planId: string): Toolpath => {
  const [input] = expectOk(
    planOperationInputs(s.d.doc, planId, [profileOp(s, planId).id], region2d),
  )
  return expectOk(generateRequest(expectOk(toGeneratorInputs(input!, region2d)) as SingleRequest))
}

const zs = (tp: Toolpath) =>
  tp.passes.flatMap((p) => p.moves.flatMap((m) => (m.kind === 'drill' ? [m.bottom] : [m.to[2]])))

const listed = (s: PlanSetup, planId: string) =>
  (
    s.query('plan.operation.list', { planId }) as {
      operations: { designOperationIds: string[]; throughDepth: number | null }[]
    }
  ).operations.find((o) => o.designOperationIds[0] === 'profile1')!.throughDepth

const reach = (s: PlanSetup, planId: string) =>
  (s.query('plan.warning.list', { planId }) as { warnings: PlanWarning[] }).warnings.filter(
    (w) => w.rule === 'reach' && w.planOperationId === profileOp(s, planId).id,
  )

describe('what a plan derives, when it is first read (PF7)', () => {
  it('the through depths alone make no material bands', async () => {
    const { s, planId } = await relieved()
    let booleans = 0
    const counting = Object.create(region2d) as Region2dPort
    counting.intersect = (a, b) => (booleans++, region2d.intersect(a, b))
    counting.difference = (a, b) => (booleans++, region2d.difference(a, b))
    const plan = () => expectOk(loadPlan(s.d.doc, planId, 'test'))
    const read = plan()
    planThroughDepths(read, counting)
    const alone = booleans
    planMaterialBands(read, counting)
    planTipRooms(read, counting)
    const all = booleans
    expect(alone).toBeLessThan(all)
    // kept by the record: read again, nothing is made again
    planThroughDepths(read, counting)
    planMaterialBands(read, counting)
    expect(booleans).toBe(all)
    // and the same values whichever is read first
    const other = plan()
    expect(planMaterialBands(other, region2d)).toEqual(planMaterialBands(read, counting))
    expect(planThroughDepths(other, region2d)).toEqual(planThroughDepths(read, counting))
    expect(planThroughDepths(other, region2d).get('profile1')).toBe(15)
  })

  it('choosing the tools of a new plan makes no bands: the work grows with the operations', async () => {
    const work = async (n: number) => {
      let booleans = 0
      const counting = Object.create(region2d) as Region2dPort
      counting.intersect = (a, b) => (booleans++, region2d.intersect(a, b))
      counting.difference = (a, b) => (booleans++, region2d.difference(a, b))
      const s = await planSetup({ part: false, services: { region2d: counting } })
      for (let k = 0; k < n; k++)
        await s.run('design.pocket.add', {
          partId: s.partId,
          shape: {
            kind: 'rectangle',
            center: [`${10 + (k % 5) * 20}`, `${10 + Math.floor(k / 5) * 20}`],
            length: '14',
            width: '12',
            cornerRadius: '3.5',
          },
          depth: `${2 + (k % 3)}`,
        })
      await s.run('project.apply', {})
      booleans = 0
      await s.create({ machineLibraryItemId: s.machineId })
      return booleans
    }
    // three times the operations: before PF7 far more than nine times the booleans
    expect(await work(15)).toBeLessThanOrEqual(9 * Math.max(1, await work(5)))
  })
})

describe('through profiles after an earlier setup (DF50)', () => {
  it('cuts the material the bottom setup left, tabs standing on it', async () => {
    const { s, planId } = await relieved()
    expect(s.plan(planId).setups.map((x) => x.name)).toEqual(['Bottom', 'Top'])
    const [input] = expectOk(
      planOperationInputs(s.d.doc, planId, [profileOp(s, planId).id], region2d),
    )
    expect(input!.throughDepths?.get('profile1')).toBe(15)
    const z = zs(profileToolpath(s, planId))
    // 15 mm of material + 0.5 breakthrough, no passes below; the tool lifts to 3 above the floor
    expect(Math.min(...z)).toBeCloseTo(-15.5, 9)
    expect(z.some((v) => Math.abs(v - -12) < 1e-9)).toBe(true)
    expect(listed(s, planId)).toBe(15)
  })

  it('the tool checks measure the material left: a shorter stickout reaches', async () => {
    const { s, planId } = await relieved()
    const op = profileOp(s, planId)
    await s.run('plan.operation.update', { planId, planOperationId: op.id, stickout: '18' })
    expect(reach(s, planId)).toEqual([])
  })

  it('in the plan’s setup order: the top first cuts the whole stock', async () => {
    const { s, planId } = await relieved()
    const top = s.plan(planId).setups.find((x) => x.name === 'Top')!.id
    await s.run('plan.setup.move', { planId, setupId: top, toIndex: 0 })
    expect(listed(s, planId)).toBe(20)
    expect(Math.min(...zs(profileToolpath(s, planId)))).toBeCloseTo(-20.5, 9)
    await s.run('plan.operation.update', {
      planId,
      planOperationId: profileOp(s, planId).id,
      stickout: '18',
    })
    expect(reach(s, planId)).toEqual([
      expect.objectContaining({ params: expect.objectContaining({ depth: 20.5 }) }),
    ])
  })

  it('design: dfm.tabsTall measures from the material left (DF90)', async () => {
    const { s } = await relieved()
    const set = async (thickness: string) =>
      (
        (await s.run('design.profile.update', {
          partId: s.partId,
          operationId: 'profile1',
          tabs: { thickness },
        })) as { warnings: { code: string; params: Record<string, unknown> }[] }
      ).warnings.filter((w) => w.code === 'dfm.tabsTall')
    expect(await set('7')).toEqual([])
    expect(await set('8')).toEqual([
      expect.objectContaining({ params: { thickness: 8, material: 15 } }),
    ])
  })

  it('design: dfm.tabsThick when the tabs reach the stock face', async () => {
    const { s } = await relieved()
    const out = (await s.run('design.profile.update', {
      partId: s.partId,
      operationId: 'profile1',
      tabs: { thickness: '16' },
    })) as { warnings: { code: string; params: Record<string, unknown> }[] }
    expect(out.warnings.filter((w) => w.code === 'dfm.tabsThick')).toEqual([
      expect.objectContaining({ params: { thickness: 16, material: 15 } }),
    ])
  })
})

/**
 * A part framed 60 × 40 at (20, 10) on the 100 × 60 × 20 block: its bottom faced 0.5 (inside the
 * frame only: the waste keeps the stock's bottom), then its outline cut out on tabs 1.2 thick.
 */
async function facedFrame(
  opts: { rough?: boolean; shape?: object } = {},
): Promise<{ s: PlanSetup; planId: string }> {
  const s = await planSetup({ part: false, services: { region2d } })
  const partId = s.partId
  await s.run('design.part.update', { partId, frame: { size: ['60', '40'], at: ['20', '10'] } })
  await s.run('design.facing.add', { partId, on: 'stock.bottom', depth: '0.5' })
  await s.run('design.profile.add', {
    partId,
    shape: opts.shape ?? {
      kind: 'rectangle',
      center: ['30', '20'],
      length: '60',
      width: '40',
      cornerRadius: '3',
    },
    slotWidth: '6.4',
    tabs: { count: '4', width: '8', thickness: '1.2' },
  })
  await s.run('project.apply', {})
  const planId = await s.create({ machineLibraryItemId: s.machineId })
  return { s, planId }
}

/** The Z levels a toolpath runs at (moves that keep their Z), each once. */
const flats = (tp: Toolpath): number[] => {
  const out = new Set<number>()
  let last: number | undefined
  for (const m of tp.passes.flatMap((p) => p.moves)) {
    if (m.kind === 'drill') continue
    if (m.kind !== 'rapid' && last !== undefined && Math.abs(m.to[2] - last) < 1e-9)
      out.add(Math.round(last * 1e6) / 1e6)
    last = m.to[2]
  }
  return [...out]
}

describe('tabs over a bottom an earlier setup faced (DF953)', () => {
  it('count their thickness from the faced bottom; the slot still cuts the whole stock', async () => {
    const { s, planId } = await facedFrame()
    expect(s.plan(planId).setups.map((x) => x.name)).toEqual(['Bottom', 'Top'])
    // the waste beside the part still stands on the stock's bottom
    expect(listed(s, planId)).toBe(20)
    const tp = profileToolpath(s, planId)
    expect(Math.min(...zs(tp))).toBeCloseTo(-20.5, 9)
    // the part's bottom is at −19.5: a 1.2 mm tab ends at −18.3 (it was −18.8, 0.7 mm thick)
    expect(flats(tp)).toContain(-18.3)
    expect(flats(tp)).not.toContain(-18.8)
  })

  it('with the top first too: the facing after it cuts the tabs to their thickness (DF971)', async () => {
    const { s, planId } = await facedFrame()
    const top = s.plan(planId).setups.find((x) => x.name === 'Top')!.id
    await s.run('plan.setup.move', { planId, setupId: top, toIndex: 0 })
    expect(flats(profileToolpath(s, planId))).toContain(-18.3)
  })

  it('a general outline too (the region generator)', async () => {
    const s = await planSetup({ part: false, services: { region2d } })
    const partId = s.partId
    await s.run('design.part.update', { partId, frame: { size: ['60', '40'], at: ['20', '10'] } })
    await s.run('design.facing.add', { partId, on: 'stock.bottom', depth: '0.5' })
    await s.run('design.shape.add', {
      partId,
      items: [
        { kind: 'rectangle', center: ['0', '0'], length: '60', width: '20', cornerRadius: '0' },
        { kind: 'rectangle', center: ['0', '0'], length: '30', width: '40', cornerRadius: '0' },
      ],
    })
    await s.run('design.profile.add', {
      partId,
      shape: { kind: 'named', shapeId: 'shape1', center: ['30', '20'] },
      slotWidth: '6.4',
      tabs: { count: '4', width: '6', thickness: '1.2' },
    })
    await s.run('project.apply', {})
    const planId = await s.create({ machineLibraryItemId: s.machineId })
    expect(inputOf(s, planId, 'profile1').tabLifts?.get('profile1')?.lift).toBeCloseTo(0.5, 9)
    const z = flats(toolpathOf(s, planId, 'profile1'))
    expect(z).toContain(-18.3)
    expect(z).not.toContain(-18.8)
  })

  it('a roughing pass stops at the lifted tabs’ tops', async () => {
    const { s, planId } = await facedFrame()
    await addRoughPass(s, planId, [profileOp(s, planId).id])
    const inputs = expectOk(planOperationInputs(s.d.doc, planId, undefined, region2d))
    const rough = inputs.find((i) => i.operations[0]?.id === 'profile1_roughing')!
    // 0.5 + 1.2 above the slot's bottom (the skin's default is 0.5)
    expect(rough.roughingFloor).toBeCloseTo(1.7, 9)
  })
})

const opOf = (s: PlanSetup, planId: string, id: string) =>
  s
    .plan(planId)
    .setups.flatMap((x) => x.operations)
    .find((o) => o.designOperationIds.includes(id))!

const inputOf = (s: PlanSetup, planId: string, id: string) =>
  expectOk(planOperationInputs(s.d.doc, planId, [opOf(s, planId, id).id], region2d))[0]!

const toolpathOf = (s: PlanSetup, planId: string, id: string): Toolpath =>
  expectOk(
    generateRequest(
      expectOk(toGeneratorInputs(inputOf(s, planId, id), region2d)) as SingleRequest,
      noSteps,
      () => Ok(region2d),
    ),
  )

describe('through holes after an earlier setup (DF61)', () => {
  it('a top through hole over the relief drills the material left', async () => {
    const { s } = await relieved()
    await s.run('design.drilling.add', { partId: s.partId, center: ['50', '30'], diameter: '6' })
    await s.run('project.apply', {})
    const planId = await s.create({ machineLibraryItemId: s.machineId })
    await s.run('plan.operation.update', {
      planId,
      planOperationId: opOf(s, planId, 'drill1').id,
      passes: [
        { feeds: { overrides: { spindleSpeed: '3000', feedRate: '150', plungeRate: '150' } } },
      ],
    })
    expect(inputOf(s, planId, 'drill1').throughDepths?.get('drill1')).toBe(15)
    const drill = toolpathOf(s, planId, 'drill1')
      .passes.flatMap((p) => p.moves)
      .find((m) => m.kind === 'drill')
    // 15 mm of material + breakthrough + the drill tip, not the 20 mm stock
    if (drill?.kind !== 'drill') throw new Error('no drill cycle')
    expect(drill.bottom).toBeGreaterThan(-20)
    expect(drill.bottom).toBeLessThan(-15)
  })
})

describe('passes over the material earlier cuts left (DF61)', () => {
  it('a step below a facing starts at the facing floor; the floor stays', async () => {
    const s = await planSetup({ part: false, services: { region2d } })
    await s.run('design.facing.add', { partId: s.partId, depth: '2' })
    await s.run('design.profile.add', {
      partId: s.partId,
      shape: {
        kind: 'rectangle',
        center: ['50', '30'],
        length: '84',
        width: '44',
        cornerRadius: '5',
      },
      slotWidth: '6',
      depth: '5',
      tabs: { count: '0', width: '8', thickness: '3' },
    })
    await s.run('project.apply', {})
    const planId = await s.create({ machineLibraryItemId: s.machineId })
    expect(inputOf(s, planId, 'profile1').material).toEqual({ top: -2 })
    const z = zs(toolpathOf(s, planId, 'profile1'))
    // no move between the stock face and the facing floor; down to the step's floor
    expect(z.filter((v) => v < 0 && v > -2 + 1e-9)).toEqual([])
    expect(Math.min(...z)).toBeCloseTo(-5, 9)
  })
})

describe('partial coverage and holes on cleared material (DF61 follow-ups)', () => {
  /** Pocket 1 (30 × 30, 6 deep) first, then pocket 2 (60 × 40, 8 deep) round it, both on top. */
  async function stacked(): Promise<{ s: PlanSetup; planId: string }> {
    const s = await planSetup({ part: false, services: { region2d } })
    const pocket = (length: string, width: string, depth: string) =>
      s.run('design.pocket.add', {
        partId: s.partId,
        shape: { kind: 'rectangle', center: ['50', '30'], length, width, cornerRadius: '4' },
        depth,
        floorRadius: '0',
      })
    await pocket('30', '30', '6')
    await pocket('60', '40', '8')
    await s.run('project.apply', {})
    return { s, planId: await s.create({ machineLibraryItemId: s.machineId }) }
  }

  it('a pocket partly over a deeper earlier one cuts the rest down to its floor first', async () => {
    const { s, planId } = await stacked()
    const input = inputOf(s, planId, 'pocket2')
    expect(input.material?.partial?.level).toBe(-6)
    const request = expectOk(toGeneratorInputs(input, region2d)) as SingleRequest
    expect(request.kind).toBe('regionPocket')
    expect(request.inputs).toHaveLength(2)
    const split = toolpathOf(s, planId, 'pocket2')
    const { material: _, ...plain } = input
    const whole = expectOk(
      generateRequest(expectOk(toGeneratorInputs(plain, region2d)) as SingleRequest, noSteps, () =>
        Ok(region2d),
      ),
    )
    expect(split.stats.estimatedSeconds).toBeLessThan(whole.stats.estimatedSeconds)
    // heightmap oracle: pocket 1 then pocket 2 leaves what pocket 1 then the unsplit pocket leaves
    const first = toolpathOf(s, planId, 'pocket1')
    const tool = (expectOk(toGeneratorInputs(input, region2d)) as SingleRequest).inputs[0]!.tool
    const after = (tp: Toolpath) => {
      const map = new Heightmap(100, 60, 0.25)
      map.sweep(tool, first)
      map.sweep(tool, tp)
      return map
    }
    const a = after(split)
    const b = after(whole)
    let worst = 0
    for (let k = 0; k < a.z.length; k++) worst = Math.max(worst, a.z[k]! - b.z[k]!)
    expect(worst).toBeLessThan(1e-6)
  })

  it('a hole on top inside a deeper earlier pocket starts its cycle on the pocket floor', async () => {
    const { s } = await stacked()
    await s.run('design.drilling.add', {
      partId: s.partId,
      center: ['50', '30'],
      diameter: '6',
      bottom: 'flat',
      depth: '10',
    })
    await s.run('project.apply', {})
    const planId = await s.create({ machineLibraryItemId: s.machineId })
    await s.run('plan.operation.update', {
      planId,
      planOperationId: opOf(s, planId, 'drill1').id,
      passes: [
        { feeds: { overrides: { spindleSpeed: '3000', feedRate: '150', plungeRate: '150' } } },
      ],
    })
    // the plan drills first; after the pockets the hole meets their floor
    await s.run('plan.operation.move', {
      planId,
      planOperationId: opOf(s, planId, 'drill1').id,
      toIndex: 2,
    })
    expect(inputOf(s, planId, 'drill1').materials?.get('drill1')).toEqual({ top: -8 })
    // the 6 mm end mill bores it: every feed move on or below the pocket floor, the retract
    // plane above it
    const moves = toolpathOf(s, planId, 'drill1').passes.flatMap((p) => p.moves)
    const ends = moves.map((m) => (m.kind === 'drill' ? m.bottom : m.to[2]))
    const feeds = moves.filter((m) => m.kind !== 'rapid' && m.kind !== 'drill')
    expect(feeds.length).toBeGreaterThan(0)
    expect(Math.max(...feeds.map((m) => m.to[2]))).toBe(-8)
    expect(Math.min(...ends)).toBeCloseTo(-10, 9)
    const rapids = moves.filter((m) => m.kind === 'rapid').map((m) => m.to[2])
    expect(Math.min(...rapids)).toBeLessThan(0)
  })
})

/**
 * Patterns P4 follow-up: a through grille (Ø 6 hex circles, margin 10) over the same 5 mm bottom
 * relief: the grille's through pocket cuts the 15 mm left, in the plan's setup order.
 */
async function grilleOverRelief(): Promise<{ s: PlanSetup; planId: string }> {
  const s = await planSetup({ part: false, services: { region2d } })
  const partId = s.partId
  await s.run('design.pocket.add', {
    partId,
    on: 'stock.bottom',
    shape: {
      kind: 'rectangle',
      center: ['50', '30'],
      length: '100',
      width: '60',
      cornerRadius: '4',
    },
    depth: '5',
    floorRadius: '0',
  })
  await s.run('design.pattern.add', {
    partId,
    lattice: 'hex',
    cell: { kind: 'circle', diameter: '6' },
    spacing: { gap: '2' },
    margin: '10',
    through: true,
  })
  await s.run('project.apply', {})
  const planId = await s.create({ machineLibraryItemId: s.machineId })
  return { s, planId }
}

describe('through pockets after an earlier setup (patterns P4 follow-up)', () => {
  const grilleOp = (s: PlanSetup, planId: string) =>
    s
      .plan(planId)
      .setups.flatMap((x) => x.operations)
      .find((o) => o.designOperationIds[0] === 'pattern1_pocket')!
  const grilleZ = (s: PlanSetup, planId: string) => {
    const [input] = expectOk(
      planOperationInputs(s.d.doc, planId, [grilleOp(s, planId).id], region2d),
    )
    const request = expectOk(toGeneratorInputs(input!, region2d)) as SingleRequest
    const tp = expectOk(generateRequest(request, noSteps, () => Ok(region2d)))
    return { input: input!, z: Math.min(...zs(tp)) }
  }
  const grilleReach = (s: PlanSetup, planId: string) =>
    (s.query('plan.warning.list', { planId }) as { warnings: PlanWarning[] }).warnings.filter(
      (w) => w.rule === 'reach' && w.planOperationId === grilleOp(s, planId).id,
    )

  it('cuts the material the bottom setup left + the breakthrough; the checks measure it', async () => {
    const { s, planId } = await grilleOverRelief()
    expect(s.plan(planId).setups.map((x) => x.name)).toEqual(['Bottom', 'Top'])
    const { input, z } = grilleZ(s, planId)
    expect(input.throughDepths?.get('pattern1_pocket')).toBe(15)
    expect(z).toBeCloseTo(-15.5, 9)
    await s.run('plan.operation.update', {
      planId,
      planOperationId: grilleOp(s, planId).id,
      stickout: '18',
    })
    expect(grilleReach(s, planId)).toEqual([])
  })

  it('breakthrough: taken by the through pocket, refused on a blind pocket (not ignored)', async () => {
    const { s, planId } = await grilleOverRelief()
    await s.run('plan.operation.update', {
      planId,
      planOperationId: grilleOp(s, planId).id,
      passes: [{ params: { breakthrough: '1' } }],
    })
    expect(grilleZ(s, planId).z).toBeCloseTo(-16, 9)
    const relief = s
      .plan(planId)
      .setups.flatMap((x) => x.operations)
      .find((o) => o.designOperationIds[0] === 'pocket1')!
    const before = s.d.doc
    const e = await s.failWith(
      'plan.operation.update',
      { planId, planOperationId: relief.id, passes: [{ params: { breakthrough: '1' } }] },
      'model.invariant',
    )
    expect(e.issues).toEqual([
      expect.objectContaining({
        path: ['passes', 0, 'params', 'breakthrough'],
        rule: 'throughOnly',
      }),
    ])
    expect(s.d.doc).toBe(before)
    // clearing it stays allowed
    await s.run('plan.operation.update', {
      planId,
      planOperationId: relief.id,
      passes: [{ params: { breakthrough: null } }],
    })
  })

  it('in the plan’s setup order: the top first cuts the whole stock', async () => {
    const { s, planId } = await grilleOverRelief()
    const top = s.plan(planId).setups.find((x) => x.name === 'Top')!.id
    await s.run('plan.setup.move', { planId, setupId: top, toIndex: 0 })
    expect(grilleZ(s, planId).z).toBeCloseTo(-20.5, 9)
    await s.run('plan.operation.update', {
      planId,
      planOperationId: grilleOp(s, planId).id,
      stickout: '18',
    })
    expect(grilleReach(s, planId)).toEqual([
      expect.objectContaining({ params: expect.objectContaining({ depth: 20.5 }) }),
    ])
  })
})
