// A setup's start after earlier setups cut the stock beside it (hardening DF952): the touch-off
// spot keeps off what cuts from the other sides took of the face, and a work zero on a stock edge
// that is gone is a warning.
// Spec: docs/modes/z-reference.md#cuts-from-the-sides-df952,
// docs/modes/alignment.md#validity-already-cut-and-reachable
import { describe, expect, it } from 'vitest'
import { expectOk } from '../../shared/testing/result'
import { nodeRegion2d } from '../geometry/2d/testing/node-wasm'
import type { PlanWarning } from './checks'
import { loadPlan } from './plan'
import { planSetup, type PlanSetup } from './plan.fixture'
import { planZReferences } from './z-reference'

const region2d = nodeRegion2d()

interface Opts {
  /** The outline's centre X and length (mm); its width is 59 at Y 30.2 (0.7 … 59.7). */
  readonly x?: string
  readonly length?: string
  readonly y?: string
  readonly width?: string
  readonly topFirst?: boolean
  readonly facing?: string
}

/**
 * The 100 × 60 × 20 block: a hole in the front and an outline through from the top, 5 mm slot, one
 * tab. By default the outline spans X 1 … 61, Y 0.7 … 59.7: its slot takes the stock's whole left
 * end and the front up to X 66, the waste on the right stays whole. `topFirst`: Top, then Front.
 */
async function cut(opts: Opts = {}): Promise<{ s: PlanSetup; planId: string; front: string }> {
  const s = await planSetup({ part: false, services: { region2d } })
  const partId = s.partId
  if (opts.facing !== undefined)
    await s.run('design.facing.add', { partId, on: 'stock.bottom', depth: opts.facing })
  await s.run('design.drilling.add', {
    partId,
    on: 'stock.side[0]',
    center: ['30', '10'],
    diameter: '6',
    bottom: 'flat',
    depth: '8',
  })
  await s.run('design.profile.add', {
    partId,
    shape: {
      kind: 'rectangle',
      center: [opts.x ?? '31', opts.y ?? '30.2'],
      length: opts.length ?? '60',
      width: opts.width ?? '59',
      cornerRadius: '3',
    },
    slotWidth: '5',
    tabs: { count: '1', width: '8', thickness: '2' },
  })
  await s.run('project.apply', {})
  const planId = await s.create({ machineLibraryItemId: s.machineId })
  const id = (name: string) => s.plan(planId).setups.find((x) => x.name === name)!.id
  if (opts.topFirst !== false)
    await s.run('plan.setup.move', { planId, setupId: id('Top'), toIndex: 0 })
  return { s, planId, front: id('Front') }
}

const frontRun = (s: PlanSetup, planId: string, front: string) =>
  planZReferences(expectOk(loadPlan(s.d.doc, planId, 'test')), region2d).find(
    (r) => r.setupId === front,
  )!

const gone = (s: PlanSetup, planId: string) =>
  (s.query('plan.warning.list', { planId }) as { warnings: PlanWarning[] }).warnings.filter(
    (w) => w.code === 'plan.alignment' && w.rule === 'zeroCutAway',
  )

describe('the touch-off spot after cuts from other sides (DF952)', () => {
  it('lies on what an earlier setup’s outline left of the face', async () => {
    const { s, planId, front } = await cut()
    const r = frontRun(s, planId, front)
    expect(r.zRef).toMatchObject({ surface: 'stock.side[0]', level: 0 })
    // the slot ran off the stock's front up to X 66: only the waste right of it is left
    expect(r.zRef!.at[0]).toBeGreaterThan(66)
  })

  it('in the plan’s order: before the outline the whole face is there', async () => {
    const { s, planId, front } = await cut({ topFirst: false })
    expect(frontRun(s, planId, front).zRef!.at[0]).toBe(50)
  })

  it('offers none where nothing is left, and says what took the face', async () => {
    const { s, planId, front } = await cut({ x: '50', length: '98' })
    const r = frontRun(s, planId, front)
    expect(r.zRef).toBeUndefined()
    expect(r.candidates).toEqual([])
    expect(r.findings).toEqual([expect.objectContaining({ severity: 'error', rule: 'none' })])
    expect(r.findings[0]!.message).toMatch(/earlier setup/)
  })
})

describe('a work zero on stock an earlier setup cut away (DF952)', () => {
  it('warns on the setup, names the cut and the axes', async () => {
    const { s, planId, front } = await cut()
    expect(gone(s, planId)).toEqual([
      expect.objectContaining({
        severity: 'warning',
        params: expect.objectContaining({ setupId: front, axes: 'x', by: 'profile1' }),
      }),
    ])
  })

  it.each([
    // the slot's round corner leaves a strip of the left end this wide at the front (mm)
    { strip: 0.6, gone: true },
    { strip: 1.4, gone: false },
  ])('a strip $strip mm wide of the left end: gone $gone (DF1626)', async (c) => {
    // outline from X 1, corner radius 3, slot 5: its outer corner R 8 about (4, low + 3)
    const low = c.strip + Math.sqrt(8 ** 2 - 4 ** 2) - 3
    const { s, planId } = await cut({ y: `${(low + 59.7) / 2}`, width: `${59.7 - low}` })
    const axes = gone(s, planId).map((w) => String(w.params['axes']))
    expect(axes.some((x) => x.includes('x'))).toBe(c.gone)
  })

  it('not with the setups in the order that keeps the corner', async () => {
    const { s, planId } = await cut({ topFirst: false })
    expect(gone(s, planId)).toEqual([])
  })

  it('not when the outline stays inside the stock: its edges still stand', async () => {
    const { s, planId } = await cut({ x: '50', length: '60', y: '30', width: '30' })
    expect(gone(s, planId)).toEqual([])
  })

  it('not for a zero off the stock edges: nothing is known to be gone there', async () => {
    const { s, planId, front } = await cut()
    await s.run('plan.setup.update', { planId, setupId: front, zero: { at: ['1', '2'] } })
    expect(gone(s, planId)).toEqual([])
  })

  it('a face lowered over its whole area: the edge is not where the zero says', async () => {
    const { s, planId, front } = await cut({ facing: '0.5', topFirst: false })
    expect(gone(s, planId)).toEqual([
      expect.objectContaining({
        params: expect.objectContaining({ setupId: front, axes: 'y', by: 'facing1' }),
      }),
    ])
    // zeroed on the edge the facing left, nothing is wrong
    await s.run('plan.setup.update', { planId, setupId: front, zero: { at: ['0', '0.5'] } })
    expect(gone(s, planId)).toEqual([])
  })

  it('both sides stand but not at their corner: touch off X and Y apart', async () => {
    const s = await planSetup({ part: false, services: { region2d } })
    const partId = s.partId
    // a step along the bottom's whole left end, 16 wide and 8 deep, cut first
    await s.run('design.pocket.add', {
      partId,
      on: 'stock.bottom',
      shape: { kind: 'rectangle', center: ['6', '30'], length: '20', width: '80' },
      depth: '8',
    })
    await s.run('design.drilling.add', {
      partId,
      on: 'stock.side[0]',
      center: ['30', '10'],
      diameter: '6',
      bottom: 'flat',
      depth: '8',
    })
    await s.run('project.apply', {})
    const planId = await s.create({ machineLibraryItemId: s.machineId })
    const [w, ...rest] = gone(s, planId)
    expect(rest).toEqual([])
    expect(w!.params).toMatchObject({ axes: 'corner', by: 'pocket1' })
    expect(w!.message).toMatch(/bottom left corner.*touch off X and Y apart/)
  })
})
