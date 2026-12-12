// Hardening DF671: what Plan names X or Y (a facing's "Rows along", a decorative pass's angle from
// X and its centre X/Y) is the machine's, whatever the setup's rotation: the toolpath, turned onto
// the machine, runs along the named axis at 0°, 90°, 180° and 270°.
// Spec: docs/modes/plan-v0.2.md#machine-x-and-y-in-plan-df671
import { describe, expect, it } from 'vitest'
import { Ok } from '../../shared/result'
import { expectOk } from '../../shared/testing/result'
import { nodeRegion2d } from '../geometry/2d/testing/node-wasm'
import { len, libraryInput } from '../library/library.fixture'
import { toGeneratorInputs } from '../toolpath/inputs'
import type { Toolpath, Vec3 } from '../toolpath/model'
import { generateRequest, type SingleRequest } from '../toolpath/request'
import { setupWcs, toWcs, type WcsRotation } from '../toolpath/wcs'
import { planOperationInputs } from './inputs'
import { flat6, opsOf, planSetup } from './plan.fixture'
import { decorPlanOperationId } from './passes/roughing'

const port = nodeRegion2d()
const ROTATIONS: readonly WcsRotation[] = [0, 90, 180, 270]

/** 80 × 50: its length lies along machine X at 0° and 180°, along Y at 90° and 270°. */
const LID = {
  name: 'Lid',
  shape: 'block' as const,
  length: '80',
  width: '50',
  thickness: '12',
  material: { name: 'Walnut', class: 'hardwood' as const },
}
const ball6 = {
  ...flat6(),
  name: 'Ball 6',
  type: 'ballEndMill' as const,
  diameter: len('6'),
  presets: [],
}
const feeds = { overrides: { spindleSpeed: '18000', feedRate: '1200', plungeRate: '300' } }

/** The lid faced 0.5 mm, a 60 × 40 × 8 pocket at its middle, one top setup. */
async function lid() {
  const s = await planSetup({ part: false, stock: LID })
  for (const t of [flat6(), ball6]) await s.run('library.tool.add', { values: libraryInput(t) })
  await s.run('design.facing.add', { partId: s.partId, on: 'stock.top', depth: '0.5' })
  const facingId = s.part().operations.at(-1)!.id
  await s.run('design.pocket.add', {
    partId: s.partId,
    on: `${facingId}.floor`,
    shape: { kind: 'rectangle', center: ['40', '25'], length: '60', width: '40' },
    depth: '8',
  })
  await s.run('project.apply', {})
  const planId = await s.create({ machineLibraryItemId: s.machineId })
  const [facing, pocket] = opsOf(s.plan(planId))
  const setupId = s.plan(planId).setups[0]!.id
  const turn = (rotation: WcsRotation) => s.run('plan.setup.update', { planId, setupId, rotation })
  const update = (id: string, args: object) =>
    s.run('plan.operation.update', { planId, planOperationId: id, ...args })
  const toolpath = (id: string): Toolpath => {
    const input = expectOk(planOperationInputs(s.d.doc, planId, undefined, port)).find(
      (i) => i.planOperationId === id,
    )!
    const request = expectOk(toGeneratorInputs(input, port)) as SingleRequest
    return expectOk(generateRequest(request, undefined, () => Ok(port)))
  }
  return { s, facing: facing!, pocket: pocket!, turn, update, toolpath }
}

/** The cut moves' travel along machine X and along Y (mm; straight cuts only). */
function cutTravel(tp: Toolpath, kinds?: readonly string[]): { x: number; y: number } {
  let at: Vec3 | undefined
  let x = 0
  let y = 0
  for (const p of tp.passes)
    for (const m of p.moves) {
      if (m.kind === 'drill') continue
      if (
        at !== undefined &&
        m.kind === 'line' &&
        m.role === 'cut' &&
        (kinds === undefined || kinds.includes(p.kind))
      ) {
        x += Math.abs(m.to[0] - at[0])
        y += Math.abs(m.to[1] - at[1])
      }
      at = m.to
    }
  return { x, y }
}

/** The machine axis most of the cut runs along (at least 3 × the other). */
function dominant(tp: Toolpath, kinds?: readonly string[]): 'x' | 'y' | 'mixed' {
  const t = cutTravel(tp, kinds)
  return t.x > 3 * t.y ? 'x' : t.y > 3 * t.x ? 'y' : 'mixed'
}

describe('DF671: X and Y in Plan are the machine axes, whatever the setup rotation', () => {
  it('facing rows run along the chosen machine axis at 0°, 90°, 180° and 270°', async () => {
    const { facing, turn, update, toolpath } = await lid()
    for (const r of ROTATIONS) {
      await turn(r)
      for (const axis of ['x', 'y'] as const) {
        await update(facing.id, { passes: [{ params: { axis } }] })
        expect(dominant(toolpath(facing.id), ['rough']), `${r}° rows along ${axis}`).toBe(axis)
      }
    }
  })

  it('a facing without a chosen axis runs along the stock length on the machine', async () => {
    const { facing, turn, toolpath } = await lid()
    for (const r of ROTATIONS) {
      await turn(r)
      const along = r === 90 || r === 270 ? 'y' : 'x'
      expect(dominant(toolpath(facing.id), ['rough']), `${r}°`).toBe(along)
    }
  })

  it('a raster at 0° runs along machine X and at 90° along machine Y in every rotation', async () => {
    const { pocket, turn, update, toolpath } = await lid()
    const id = decorPlanOperationId(pocket.id, 'raster')
    for (const r of ROTATIONS) {
      await turn(r)
      for (const [angle, axis] of [
        ['0', 'x'],
        ['90', 'y'],
      ] as const) {
        await update(pocket.id, { passes: [{ type: 'raster', params: { angle }, feeds }] })
        expect(dominant(toolpath(id)), `${r}° raster at ${angle}°`).toBe(axis)
      }
    }
  })

  it('a spiral moved by Centre X lands that far along machine X in every rotation', async () => {
    const { s, pocket, turn, update, toolpath } = await lid()
    const id = decorPlanOperationId(pocket.id, 'spiral')
    await update(pocket.id, {
      passes: [{ type: 'spiral', params: { centreX: '10', centreY: '-5' }, feeds }],
    })
    const stock = { length: 80, width: 50, thickness: 12 }
    for (const r of ROTATIONS) {
      await turn(r)
      const wcs = setupWcs('+z', r, stock)
      // the pocket's middle on the machine, moved +10 along X and −5 along Y
      const mid = wcs === undefined ? [40, 25] : toWcs([40, 25], wcs)
      const want = [mid[0]! + 10, mid[1]! - 5]
      const tp = toolpath(id)
      // the groove starts at the centre: the first cut's start
      const moves = tp.passes.flatMap((p) => p.moves)
      const first = moves.findIndex((m) => m.kind !== 'drill' && m.role === 'cut')
      const start = moves[first - 1]!
      expect(start.kind).not.toBe('drill')
      if (start.kind === 'drill') continue
      expect(start.to[0], `${r}° X`).toBeCloseTo(want[0]!, 3)
      expect(start.to[1], `${r}° Y`).toBeCloseTo(want[1]!, 3)
    }
    expect(s).toBeDefined()
  })
})
