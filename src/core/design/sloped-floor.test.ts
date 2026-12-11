/**
 * DF280 sloped floors in design: the `slope` arg on pocket and facing, its checks, the floor no
 * face target, the removal's floor on the inclined plane (volumes against closed forms).
 * Doc: docs/modes/sloped-floor.md#model
 */
import { beforeAll, describe, expect, it } from 'vitest'
import { expectOk } from '../../shared/testing/result'
import { evaluatePart } from '../geometry/evaluate'
import { PartGeometryInputSchema } from '../geometry/schemas'
import { loadManifold } from '../geometry/manifold'
import type { SolidKernel } from '../geometry/solid-port'
import { designSetup, type DesignSetup } from './design.fixture'
import { toGeometryInput } from './geometry-input'
import { loadPart } from './load'
import { neededStickout, STICKOUT_CLEARANCE } from '../plan/checks'
import { fittingSlopeAngle, NEW_SLOPE_ANGLE } from './slope-depth'
import { SurfaceTable } from './surfaces'

let kernel: SolidKernel
beforeAll(async () => {
  kernel = expectOk(await loadManifold())
})

const T15 = Math.tan((15 * Math.PI) / 180)
const BOX = 100 * 60 * 30

async function setup(angle = '15°', hinge = 'vMin'): Promise<DesignSetup> {
  const s = await designSetup({ thickness: '30' })
  await s.run('design.plane.set', { partId: s.partId, hinge, angle })
  return s
}

const pocket = (s: DesignSetup, extra: object = {}) =>
  s.run('design.pocket.add', {
    partId: s.partId,
    shape: {
      kind: 'rectangle',
      center: ['50', '30'],
      length: '30',
      width: '16',
      cornerRadius: '0',
    },
    depth: '2',
    slope: 'plane1',
    ...extra,
  })

function evaluate(s: DesignSetup) {
  const loaded = expectOk(loadPart(s.d.doc, s.partId, 'test'))
  const input = expectOk(toGeometryInput(loaded.part, loaded.stock))
  const e = expectOk(kernel.withSolids((solids) => evaluatePart(input, solids)))
  return { loaded, input, e }
}

describe('sloped floors (DF280)', () => {
  it('a pocket: depth at its shallowest point, the floor falls at the plane angle away from the hinge', async () => {
    const s = await setup()
    await pocket(s)
    const { input, e, loaded } = evaluate(s)
    const op = input.operations[0]!
    expect(op.kind === 'pocket' && op.depth).toBe(2)
    const slope = op.kind === 'pocket' ? op.slope! : undefined
    // floor(u, v) = −2 − tan15 (v − 22)
    expect(slope!.gradient[0]).toBeCloseTo(0, 12)
    expect(slope!.gradient[1]).toBeCloseTo(-T15, 12)
    expect(slope!.z0 + slope!.gradient[1] * 22).toBeCloseTo(-2, 9)
    const removed = 30 * (2 * 16 + (T15 * 16 * 16) / 2)
    expect(e.volume).toBeCloseTo(BOX - removed, 2)
    // slice 2: the geometry worker parses its input; the slope survives (it was dropped: flat)
    const parsed = PartGeometryInputSchema.parse(input)
    expect(parsed.operations[0]).toEqual(op)
    expect(e.pieces).toBe(1)
    expect(e.surfaces).toContain('pocket1.floor')
    // the sloped floor is no face target
    const table = SurfaceTable.build(
      loaded.part.operations,
      loaded.stock,
      undefined,
      loaded.part.planes,
    )
    expect(table.get('pocket1.floor').unwrap().onTarget).toBe(false)
  })

  it('a whole-face facing at depth 0 is the plane (the bevel); flat records stay unchanged', async () => {
    const s = await setup('10°', 'uMax')
    await s.run('design.facing.add', { partId: s.partId, depth: '0', slope: 'plane1' })
    const { e, input } = evaluate(s)
    const wedge = (60 * 100 * 100 * Math.tan((10 * Math.PI) / 180)) / 2
    expect(e.volume).toBeCloseTo(BOX - wedge, 1)
    expect(PartGeometryInputSchema.parse(input).operations[0]).toEqual(input.operations[0])
    // flat: no slope field in the record
    const f = await designSetup({ thickness: '30' })
    await f.run('design.facing.add', { partId: f.partId, depth: '1' })
    expect(JSON.stringify(f.part().operations[0])).not.toContain('slope')
  })

  it('null clears the slope; checks: the plane of the face, a plain pocket, above the bottom', async () => {
    const s = await setup()
    await pocket(s)
    await s.run('design.pocket.update', { partId: s.partId, operationId: 'pocket1', slope: null })
    expect(s.op('pocket1')).not.toHaveProperty('slope')
    await s.fail(
      'design.pocket.add',
      { partId: s.partId, shape: rect(), depth: '2', slope: 'plane7' },
      'model.invariant',
    )
    await s.fail(
      'design.pocket.add',
      { partId: s.partId, shape: rect(), depth: '2', floorRadius: '1', slope: 'plane1' },
      'model.invariant',
    )
    // DF572 (SF8, breakout): 16 tan 15 = 4.29 deeper at the far side, so 26 runs out through a
    // 30 mm block's bottom (allowed); a floor wholly below the bottom is a through pocket (refused)
    await s.run('design.pocket.add', {
      partId: s.partId,
      shape: rect(),
      depth: '26',
      slope: 'plane1',
    })
    await s.fail(
      'design.pocket.add',
      { partId: s.partId, shape: rect(), depth: '30', slope: 'plane1' },
      'model.invariant',
    )
    await s.run('design.plane.set', { partId: s.partId, face: '-z', hinge: 'vMin' })
    await s.fail(
      'design.pocket.add',
      { partId: s.partId, shape: rect(), depth: '2', slope: 'plane2' },
      'model.invariant',
    )
  })
})

const rect = () => ({
  kind: 'rectangle',
  center: ['50', '30'],
  length: '30',
  width: '16',
  cornerRadius: '0',
})

describe('breakout: a sloped floor through the stock bottom (DF572, SF8)', () => {
  it('a 45° corner bevel: the removal is the analytic prism, clipped by the bottom', async () => {
    const s = await designSetup({ thickness: '10' })
    await s.run('design.plane.set', { partId: s.partId, hinge: 'vMin', angle: '45°' })
    // 30 × 16 at the back edge (v 44 … 60), 2 deep at v = 44, falling 1 mm per mm: the floor
    // meets the 10 mm bottom at v = 52, from there to the back edge it runs out below
    await pocket(s, {
      shape: {
        kind: 'rectangle',
        center: ['50', '52'],
        length: '30',
        width: '16',
        cornerRadius: '0',
      },
      slope: 'plane1',
    })
    const { e } = evaluate(s)
    // per mm along u: the trapezoid 2 … 10 over 8 mm, then the full 10 mm over 8 mm
    const removed = 30 * (((2 + 10) / 2) * 8 + 10 * 8)
    expect(e.volume).toBeCloseTo(100 * 60 * 10 - removed, 1)
    expect(e.pieces).toBe(1)
    // the reach reads the deepest cut: the bottom + the breakout allowance, not the plane's 18 mm
    expect(reach(s) - STICKOUT_CLEARANCE).toBeCloseTo(10.5, 9)
  })

  it('the reach of a sloped floor inside the stock: its deepest point', async () => {
    const s = await setup()
    await pocket(s)
    expect(reach(s) - STICKOUT_CLEARANCE).toBeCloseTo(2 + 16 * T15, 9)
  })
})

describe('a new plane for a sloped floor fits the stock (DF572)', () => {
  /** What the Design UI does on Floor › Sloped: a front-hinged plane at the fitting angle. */
  async function turnSloped(s: DesignSetup, opId: string, kind: 'pocket' | 'facing') {
    const loaded = expectOk(loadPart(s.d.doc, s.partId, 'test'))
    const table = SurfaceTable.build(
      loaded.part.operations,
      loaded.stock,
      undefined,
      loaded.part.planes,
    )
    const op = loaded.part.operations.find((o) => o.id === opId)!
    if (op.kind !== 'pocket' && op.kind !== 'facing') throw new Error('not sloping')
    const angle = fittingSlopeAngle(op, table, loaded.stock, 'vMin')
    const { planeId } = (await s.run('design.plane.set', {
      partId: s.partId,
      hinge: 'vMin',
      angle: `${angle}°`,
    })) as { planeId: string }
    await s.run(`design.${kind}.update`, { partId: s.partId, operationId: opId, slope: planeId })
    return angle
  }

  it('a whole-face facing on a 6 mm stock: a shallow plane, the update accepted', async () => {
    const s = await designSetup({ thickness: '6' })
    await s.run('design.facing.add', { partId: s.partId, depth: '0.5' })
    // half the 5.5 mm left across the 60 mm face: atan(2.75 / 60) = 2.6°
    expect(await turnSloped(s, 'facing1', 'facing')).toBe(2)
    expect(s.op('facing1')).toHaveProperty('slope', 'plane1')
  })

  it('a pocket on a 6 mm stock: steeper over its short span, never past 15°', async () => {
    const s = await designSetup({ thickness: '6' })
    await pocket(s, { slope: undefined })
    // half the 4 mm left across 16 mm: atan(2 / 16) = 7.1°
    expect(await turnSloped(s, 'pocket1', 'pocket')).toBe(7)
    expect(s.op('pocket1')).toHaveProperty('slope', 'plane1')
    const thick = await designSetup({ thickness: '30' })
    await pocket(thick, { slope: undefined })
    expect(await turnSloped(thick, 'pocket1', 'pocket')).toBe(NEW_SLOPE_ANGLE)
  })
})

/** The plan's minimum stickout for the part's first operation (DF130: its deepest cut + 5 mm). */
function reach(s: DesignSetup): number {
  const { part, stock } = expectOk(loadPart(s.d.doc, s.partId, 'test'))
  return neededStickout({
    ops: [part.operations[0]!],
    part,
    stock,
    tool: {} as never,
    stickout: 30,
    strategy: { kind: 'pocket' } as never,
  })
}
