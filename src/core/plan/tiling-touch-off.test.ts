// @module-tag heavy
// Tiling and the Z touch-off spots and work zero (TG #559, hardening DF184) on a box-shaped
// board (tiling-box.testing.ts, own geometry): each tile's spot is its own and lies in what
// that tile (and the ones before) actually cut, and tile 1's zero lies in its reach.
// Docs: docs/modes/tiling.md#tile-copies-follow-tile-1, docs/modes/z-reference.md#touch-off-spot
import { describe, expect, it } from 'vitest'
import { clipRange } from '../toolpath/tile-clip'
import type { PlanWarning } from './checks'
import { planSetup, type PlanSetup } from './plan.fixture'
import { tileClipOf } from './tiling'
import { BOX_STOCK, BOX_TRAVEL } from './tiling-box.testing'
import {
  addMachine,
  addVBit,
  programSpan,
  region2d,
  setCutting,
  sweepSetups,
  zeroOf,
} from './tiling-oracle.testing'

interface Run {
  setupId: string
  planOperationId: string
  run: number
  zRef: { surface: string; at: [number, number]; chosen: boolean; rule: string } | null
  candidates: { surface: string }[]
}

/** The IM10 tray: a top facing, a cavity and the through outline; the top tiled along Y. */
async function facedTray(
  centreY = '170',
  flatness?: string,
): Promise<{ s: PlanSetup; planId: string }> {
  const s = await planSetup({ part: false, stock: BOX_STOCK, services: { region2d } })
  const partId = s.partId
  if (flatness !== undefined) await s.run('design.part.update', { partId, stock: { flatness } })
  await s.run('design.facing.add', { partId, depth: '0.5' })
  const at = [centreY, '144']
  await s.run('design.pocket.add', {
    partId,
    shape: { kind: 'rectangle', center: at, length: '270', width: '179', cornerRadius: '70' },
    depth: '12',
  })
  await s.run('design.profile.add', {
    partId,
    shape: { kind: 'rectangle', center: at, length: '310', width: '219', cornerRadius: '90' },
    slotWidth: '6',
  })
  await addVBit(s)
  await s.run('project.apply', {})
  const planId = await s.create({ machineLibraryItemId: await addMachine(s, BOX_TRAVEL) })
  for (const setup of s.plan(planId).setups)
    await s.run('plan.setup.update', { planId, setupId: setup.id, rotation: 90 })
  for (const face of s.plan(planId).setups)
    await s.run('plan.setup.update', { planId, setupId: face.id, tiling: {} })
  return { s, planId }
}

const list = (s: PlanSetup, planId: string) =>
  s.query('plan.warning.list', { planId }) as { warnings: PlanWarning[]; zRefs: Run[] }

const runsOf = (s: PlanSetup, planId: string, setupId: string) =>
  list(s, planId).zRefs.filter((r) => r.setupId === setupId)

const opOf = (s: PlanSetup, planId: string, id: string) =>
  s
    .plan(planId)
    .setups.flatMap((x) => x.operations)
    .find((o) => o.id === id)!

describe('tiling: touch-off spots per tile (TG #559)', () => {
  it("each tile's first run touches off on what that tile has: the raw top before its facing", async () => {
    // tile 1 faces only its range (and the seam): tile 2's facing tool still finds the raw top
    // in its own range, not Facing 1 floor (TG #559 item 6c)
    const { s, planId } = await facedTray()
    const [one, two] = s.plan(planId).setups
    expect(runsOf(s, planId, one!.id).map((r) => r.zRef?.surface)).toEqual([
      'stock.top',
      'facing1.floor',
    ])
    expect(runsOf(s, planId, two!.id).map((r) => r.zRef?.surface)).toEqual(['stock.top'])
    // the floor's patch grows with each tile's facing: tile 1's V-bit spot is in its own range
    const vbit = runsOf(s, planId, one!.id)[1]!.zRef!
    expect(vbit.at[1]).toBeGreaterThanOrEqual(-5)
    expect(vbit.at[1]).toBeLessThanOrEqual(190 + 5)
  })

  it('an uneven stock (DF1132): a floor out of the tile’s reach is no reference for it', async () => {
    const even = await facedTray()
    const uneven = await facedTray('170', 'uneven')
    const of = ({ s, planId }: typeof even) =>
      s
        .plan(planId)
        .setups.map((x) => runsOf(s, planId, x.id).map((r) => [r.zRef?.surface, r.zRef?.at]))
    expect(of(uneven)).toEqual(of(even))
    expect(of(uneven)[1]!.map((r) => r[0])).toEqual(['stock.top'])
  })

  it('a spot chosen on one tile stays on that tile; a chosen surface follows (6b)', async () => {
    const { s, planId } = await facedTray()
    const [one, two] = s.plan(planId).setups
    const first = (id: string) => runsOf(s, planId, id)[0]!
    const a = first(one!.id)
    const b = first(two!.id)
    // a spot on tile 2: tile 1 keeps its default
    const at2: [number, number] = [b.zRef!.at[0] - 10, b.zRef!.at[1] + 5]
    await s.run('plan.operation.update', {
      planId,
      planOperationId: b.planOperationId,
      zRef: { at: at2.map(String) },
    })
    expect(opOf(s, planId, b.planOperationId).zRef).toEqual({ at: at2 })
    expect(opOf(s, planId, a.planOperationId).zRef).toBeUndefined()
    expect(first(one!.id).zRef).toMatchObject({ at: a.zRef!.at, chosen: false })
    // a spot on tile 1: tile 2 keeps its own
    const at1: [number, number] = [a.zRef!.at[0] + 10, a.zRef!.at[1] - 5]
    await s.run('plan.operation.update', {
      planId,
      planOperationId: a.planOperationId,
      zRef: { at: at1.map(String) },
    })
    expect(opOf(s, planId, a.planOperationId).zRef).toEqual({ at: at1 })
    expect(opOf(s, planId, b.planOperationId).zRef).toEqual({ at: at2 })
    expect(
      list(s, planId).warnings.filter((w) => w.code === 'plan.zRef' && w.severity === 'error'),
    ).toEqual([])
    // each tile's program stays within the travel with its own spot (6a)
    await setCutting(s, [planId])
    const { programs } = await sweepSetups(s, planId, [one!, two!], [288, 400], 2)
    for (const text of programs) expect(programSpan(text, 'Y')).toBeLessThanOrEqual(200)
    // choosing a surface on tile 1 follows; tile 2's spot (on another surface) is dropped
    await s.run('plan.operation.update', {
      planId,
      planOperationId: a.planOperationId,
      zRef: { surface: 'stock.top' },
    })
    expect(opOf(s, planId, b.planOperationId).zRef).toEqual({ surface: 'stock.top' })
  })

  it("tiling copies tile 1's surface, not its spot", async () => {
    const { s, planId } = await facedTray()
    const [one] = s.plan(planId).setups
    const a = runsOf(s, planId, one!.id)[0]!
    await s.run('plan.setup.update', { planId, setupId: one!.id, tiling: null })
    await s.run('plan.operation.update', {
      planId,
      planOperationId: a.planOperationId,
      zRef: { surface: 'stock.top', at: ['100', '60'] },
    })
    await s.run('plan.setup.update', { planId, setupId: one!.id, tiling: {} })
    const two = s.plan(planId).setups[1]!
    expect(two.operations.find((o) => o.tileOf === a.planOperationId)!.zRef).toEqual({
      surface: 'stock.top',
    })
  })
})

describe("tiling: tile 1's work zero in its reach (TG #559 item 7)", () => {
  it('the corner zero moves onto the window start; moved back, a finding offers the fix', async () => {
    // the tray from Y 75 to 385: the cut extent starts at Y 70, the corner (Y 0) is 65 mm before
    // tile 1's reach (Y 65–265)
    const { s, planId } = await facedTray('230')
    const [one, two] = s.plan(planId).setups
    expect(one!.tile).toMatchObject({ start: 70, window: 190 })
    expect(one!.zero).toEqual({ at: [0, 70] })
    expect(two!.zero).toEqual({ point: two!.alignment![0]!.id })
    const zeroFindings = () => list(s, planId).warnings.filter((w) => w.rule === 'zeroOutsideReach')
    expect(zeroFindings()).toEqual([])
    // tile 1's program, its zero included, spans at most the Y travel
    await setCutting(s, [planId])
    const { programs } = await sweepSetups(s, planId, [one!], [288, 400], 2)
    const ys = [...programs[0]!.matchAll(/^(?!G53)[^(;\n]*?Y(-?[\d.]+)/gm)].map((m) => Number(m[1]))
    expect(Math.max(0, ...ys) - Math.min(0, ...ys)).toBeLessThanOrEqual(200)
    // the zero back on the corner: warned, with the fix
    await s.run('plan.setup.update', { planId, setupId: one!.id, zero: null })
    expect(zeroFindings()).toEqual([
      expect.objectContaining({
        code: 'plan.tiling',
        severity: 'warning',
        params: { setupId: one!.id, fixAt: '0,70' },
      }),
    ])
    expect(zeroFindings()[0]!.message).toBe(
      'the work zero of Top (X 0 Y 0) lies outside its reach (Y 65–265 mm): move it to X 0 Y 70',
    )
  })
})

describe('a region facing floor as the chosen Z reference (DF195)', () => {
  /**
   * The bottom of the board faced in a band from the front edge, leaving a 28 mm strip at the
   * back, then a recess and a hole (another tool): the hole's run defaults to the strip (rule 1;
   * a region facing is no default) but may choose the faced band, also by its plan operation id.
   */
  async function bandBottom(): Promise<{ s: PlanSetup; planId: string }> {
    const s = await planSetup({ part: false, stock: BOX_STOCK, services: { region2d } })
    const partId = s.partId
    const on = 'stock.bottom'
    const region = { band: { edge: 'front', width: '260' } }
    await s.run('design.facing.add', { partId, on, depth: '0.5', region })
    await s.run('design.pocket.add', {
      partId,
      on,
      shape: { kind: 'rectangle', center: ['200', '144'], length: '200', width: '110' },
      depth: '3',
    })
    await s.run('design.drilling.add', { partId, on, center: ['60', '60'], diameter: '6' })
    await s.run('project.apply', {})
    const planId = await s.create({ machineLibraryItemId: await addMachine(s, BOX_TRAVEL) })
    for (const setup of s.plan(planId).setups)
      await s.run('plan.setup.update', { planId, setupId: setup.id, rotation: 90 })
    return { s, planId }
  }

  const holeRun = (s: PlanSetup, planId: string, setupId: string) =>
    runsOf(s, planId, setupId).find((r) =>
      opOf(s, planId, r.planOperationId).designOperationIds.includes('drill1'),
    )!

  it('offers the band floor and takes it by its plan operation id too', async () => {
    const { s, planId } = await bandBottom()
    const [bottom] = s.plan(planId).setups
    const run = holeRun(s, planId, bottom!.id)
    expect(run.zRef).toMatchObject({ surface: 'stock.bottom', rule: 'top' })
    expect(run.candidates.map((c) => c.surface)).toContain('facing1.floor')
    // the facing's plan operation id names the same floor; stored as the design id
    const facingOp = bottom!.operations.find((o) => o.designOperationIds[0] === 'facing1')!
    await s.run('plan.operation.update', {
      planId,
      planOperationId: run.planOperationId,
      zRef: { surface: `${facingOp.id}.floor` },
    })
    expect(opOf(s, planId, run.planOperationId).zRef).toEqual({ surface: 'facing1.floor' })
    expect(holeRun(s, planId, bottom!.id).zRef).toMatchObject({
      surface: 'facing1.floor',
      chosen: true,
    })
    // an unknown id is still refused, naming what the run can touch off on
    const bad = await s.failWith(
      'plan.operation.update',
      { planId, planOperationId: run.planOperationId, zRef: { surface: 'nothing.floor' } },
      'model.invariant',
    )
    expect(bad.issues[0]!.message).toMatch(/can touch off on stock\.bottom, facing1\.floor/)
  })

  it("tiled: each tile's spot lies on that tile's part of the band floor", async () => {
    const { s, planId } = await bandBottom()
    for (const face of s.plan(planId).setups)
      await s.run('plan.setup.update', { planId, setupId: face.id, tiling: {} })
    const [one, two] = s.plan(planId).setups
    expect(two!.tile).toBeDefined()
    await s.run('plan.operation.update', {
      planId,
      planOperationId: holeRun(s, planId, one!.id).planOperationId,
      zRef: { surface: 'facing1.floor' },
    })
    const plan = s.plan(planId)
    const spots = [one!, two!].map((setup) => {
      const z = holeRun(s, planId, setup.id).zRef!
      expect(z).toMatchObject({ surface: 'facing1.floor', chosen: true })
      const clip = tileClipOf(setup.tile!, zeroOf(plan, setup))
      const [lo, hi] = clipRange(clip, 'point')
      expect(z.at[clip.axis]).toBeGreaterThanOrEqual(lo)
      expect(z.at[clip.axis]).toBeLessThanOrEqual(hi)
      return z.at
    })
    expect(spots[0]).not.toEqual(spots[1])
    expect(
      list(s, planId).warnings.filter((w) => w.code === 'plan.zRef' && w.severity === 'error'),
    ).toEqual([])
  })
})
