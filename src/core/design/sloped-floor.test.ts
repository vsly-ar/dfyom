/**
 * DF280 sloped floors in design: the `slope` arg on pocket and facing, its checks, the floor no
 * face target, the removal's floor on the inclined plane (volumes against closed forms).
 * Doc: docs/modes/sloped-floor.md#model
 */
import { beforeAll, describe, expect, it } from 'vitest'
import { expectOk } from '../../shared/testing/result'
import { uiSource } from '../commands/testing'
import { nodeRegion2d } from '../geometry/2d/testing/node-wasm'
import { parameterChecks } from '../geometry/dfm'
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

describe('negative depth: a slope that runs out (DF1196)', () => {
  const region2d = nodeRegion2d()
  /** What a floor that is `at` (≤ 0) below the surface at its shallow end removes over `run` mm. */
  const wedge = (at: number, run: number, g: number, along: number) =>
    (along * (Math.max(0, at + run * g) ** 2 - Math.max(0, at) ** 2)) / (2 * g)

  async function withPort(angle = '15°', hinge = 'vMin') {
    const s = await designSetup({ thickness: '30', services: { region2d } })
    await s.run('design.plane.set', { partId: s.partId, hinge, angle })
    return s
  }
  const evaluated = (s: DesignSetup) => {
    const loaded = expectOk(loadPart(s.d.doc, s.partId, 'test'))
    const input = expectOk(toGeometryInput(loaded.part, loaded.stock, region2d))
    const e = expectOk(
      kernel.withSolids((solids) => evaluatePart(input, solids, undefined, region2d)),
    )
    return { loaded, input, e }
  }
  const refusal = async (s: DesignSetup, args: object, name = 'design.pocket.add') =>
    JSON.stringify(
      (await s.d.dispatch(name, { partId: s.partId, ...args }, uiSource())).unwrapErr().toWireData()
        .issues,
    )

  it.each([0, -1, -2, -4])(
    'a pocket at depth %d mm cuts the wedge below the surface',
    async (d) => {
      const s = await withPort()
      await pocket(s, { depth: String(d) })
      const { e, input, loaded } = evaluated(s)
      expect(e.volume).toBeCloseTo(BOX - wedge(d, 16, T15, 30), 2)
      expect(e.pieces).toBe(1)
      // ND2: flat readers see the surface it starts from
      const op = input.operations[0]!
      expect(op.kind === 'pocket' && op.depth).toBe(0)
      const table = SurfaceTable.build(
        loaded.part.operations,
        loaded.stock,
        undefined,
        loaded.part.planes,
      )
      expect(table.get('pocket1.floor').unwrap().faceZ.toNumber()).toBe(0)
      expect(reach(s) - STICKOUT_CLEARANCE).toBeCloseTo(d + 16 * T15, 9)
    },
  )

  it('refuses a depth at which nothing is cut and names the one it starts at', async () => {
    const s = await withPort()
    // the floor falls 16 tan 15 = 4.287 mm
    const text = await refusal(s, { shape: rect(), depth: '-4.3', slope: 'plane1' })
    expect(text).toContain('slopeCutsNothing')
    expect(text).toContain('-4.28')
    await pocket(s, { depth: '-4.28' })
    // rotated by 90°, the 30 mm side runs down the slope: read from the placed outline
    const turned = { ...rect(), rotation: '90°' }
    await s.run('design.pocket.add', {
      partId: s.partId,
      shape: turned,
      depth: '-7',
      slope: 'plane1',
    })
    expect(await refusal(s, { shape: turned, depth: '-8.1', slope: 'plane1' })).toContain(
      'slopeCutsNothing',
    )
  })

  it('a flat floor keeps its rules, and going flat with a negative depth is refused', async () => {
    const s = await withPort()
    expect(await refusal(s, { shape: rect(), depth: '-1' })).toContain('positive')
    await pocket(s, { depth: '-1' })
    expect(
      await refusal(s, { operationId: 'pocket1', slope: null }, 'design.pocket.update'),
    ).toContain('positive')
    expect(s.op('pocket1')).toMatchObject({ slope: 'plane1', depth: { source: '-1' } })
  })

  it('a rotated rectangle and a circle: the run-out line crosses their outline', async () => {
    const s = await withPort()
    await pocket(s, { shape: { ...rect(), rotation: '30°' }, depth: '-2' })
    const g = T15
    // ∫ of max(0, −2 + g (v − v0)) over the outline, by strips
    const integral = (width: (v: number) => number, v0: number, v1: number) => {
      const n = 200000
      const h = (v1 - v0) / n
      let sum = 0
      for (let i = 0; i < n; i++) {
        const v = v0 + (i + 0.5) * h
        sum += Math.max(0, -2 + g * (v - v0)) * width(v) * h
      }
      return sum
    }
    const [c, k] = [Math.cos(Math.PI / 6), Math.sin(Math.PI / 6)]
    const half = 15 * k + 8 * c
    // the rectangle's extent along u at height v, from its four half planes
    const rectWidth = (v: number) => {
      const y = v - 30
      const lo = Math.max((-15 - y * k) / c, (y * c - 8) / k)
      const hi = Math.min((15 - y * k) / c, (y * c + 8) / k)
      return Math.max(0, hi - lo)
    }
    expect(evaluated(s).e.volume).toBeCloseTo(BOX - integral(rectWidth, 30 - half, 30 + half), 1)
    const r = await withPort()
    await pocket(r, {
      shape: { kind: 'circle', center: ['50', '30'], diameter: '20' },
      depth: '-2',
    })
    const chord = (v: number) => 2 * Math.sqrt(Math.max(0, 100 - (v - 30) ** 2))
    // the solid's circle is a polygon within its tolerance
    expect(Math.abs(BOX - evaluated(r).e.volume - integral(chord, 20, 40))).toBeLessThan(1)
  })

  it('runs from the surface to the underside: a breakout with a negative depth', async () => {
    const s = await designSetup({ thickness: '10', services: { region2d } })
    await s.run('design.plane.set', { partId: s.partId, hinge: 'vMin', angle: '45°' })
    await pocket(s, {
      shape: { ...rect(), center: ['50', '52'], length: '30', width: '16' },
      depth: '-2',
    })
    // v 44 … 60: surface at 46, bottom at 56, through to 60
    expect(evaluated(s).e.volume).toBeCloseTo(100 * 60 * 10 - 30 * (50 + 40), 1)
  })

  it('a whole-face facing leaves a flat land at the hinge', async () => {
    const s = await withPort('10°', 'uMax')
    await s.run('design.facing.add', { partId: s.partId, depth: '-5', slope: 'plane1' })
    const g = Math.tan((10 * Math.PI) / 180)
    expect(evaluated(s).e.volume).toBeCloseTo(BOX - wedge(-5, 100, g, 60), 1)
  })

  it('names the sharp corners where there is a wall only', async () => {
    const s = await withPort()
    const warned = (part: DesignSetup) =>
      parameterChecks(evaluated(part).input, {
        tools: [],
        unitSystem: 'metric',
        region2d,
      }).filter((w) => w.code === 'dfm.cornerSharp')
    // 30° round: the corners at v 15.6 and 30.6 stay above the surface, the other two are cut
    await pocket(s, { shape: { ...rect(), rotation: '30°' }, depth: '-4' })
    expect(warned(s)).toHaveLength(2)
    await s.run('design.pocket.update', {
      partId: s.partId,
      operationId: 'pocket1',
      depth: '0',
    })
    expect(warned(s)).toHaveLength(4)
  })

  it('ND4: a higher step inside the outline is cut down to the plane', async () => {
    const s = await withPort()
    // a 3 mm floor over v 30 … 60; the sloped pocket starts on it and reaches over the step
    await s.run('design.pocket.add', {
      partId: s.partId,
      shape: { ...rect(), center: ['50', '45'], length: '100', width: '30' },
      depth: '3',
    })
    await pocket(s, { on: 'pocket1.floor', depth: '-1' })
    // the plane: 1 above the floor (z −2) at v = 22, falling; over v 22 … 30 it cuts the step
    const g = T15
    const step = 30 * (2 * 8 + (g * 8 * 8) / 2)
    const beyond = wedge(-1 + 8 * g, 8, g, 30)
    expect(evaluated(s).e.volume).toBeCloseTo(BOX - 100 * 30 * 3 - step - beyond, 1)
  })

  it('an expression that turns negative follows the sloped rule; a flat pocket still refuses it', async () => {
    const s = await withPort()
    await s.run('design.facing.add', { partId: s.partId, depth: '2' })
    await pocket(s, { depth: 'stock.top.z - facing1.floor.z - 1', on: 'facing1.floor' })
    await s.run('design.facing.update', { partId: s.partId, operationId: 'facing1', depth: '0.5' })
    expect(evaluated(s).input.operations[1]).toMatchObject({ kind: 'pocket', depth: 0 })
    const f = await withPort()
    await f.run('design.facing.add', { partId: f.partId, depth: '2' })
    await pocket(f, { depth: 'stock.top.z - facing1.floor.z - 1', slope: undefined })
    expect(
      await refusal(f, { operationId: 'facing1', depth: '0.5' }, 'design.facing.update'),
    ).toContain('positive')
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
    strategy: { kind: 'pocket' } as never,
  })
}

describe('an operation put on a sloped floor (FT8)', () => {
  it('is refused with the ways out', async () => {
    const s = await setup()
    await s.run('design.facing.add', { partId: s.partId, depth: '0', slope: 'plane1' })
    const e = await s.fail(
      'design.pocket.add',
      {
        partId: s.partId,
        on: 'facing1.floor',
        shape: { kind: 'rectangle', center: ['50', '30'], length: '30', width: '16' },
        depth: '2',
      },
      'model.invariant',
    )
    expect(e.issues[0]).toMatchObject({
      path: ['on'],
      rule: 'onSurface',
      message: 'facing1.floor is sloped: put this operation before facing1, or on plane1',
    })
  })
})

describe('where a sloped operation landed (`placed`, SL11)', () => {
  type Landed = { placed: { box: { min: number[]; max: number[] } } }

  it('its box goes down to the deepest point of the floor, no lower than the stock', async () => {
    const s = await setup()
    // depth 2 at v = 22, 16 mm of fall
    const { placed } = (await pocket(s)) as Landed
    expect(placed.box.max[2]).toBe(0)
    expect(placed.box.min[2]).toBeCloseTo(-2 - 16 * T15, 3)
    const facing = (await s.run('design.facing.add', {
      partId: s.partId,
      depth: '0',
      slope: 'plane1',
    })) as Landed
    expect(facing.placed.box.min[2]).toBeCloseTo(-60 * T15, 3)
    const steep = await setup('60°')
    expect(((await pocket(steep)) as Landed).placed.box.min[2]).toBeCloseTo(
      -2 - 16 * Math.tan(Math.PI / 3),
      3,
    )
    const through = (await steep.run('design.facing.add', {
      partId: steep.partId,
      depth: '0',
      slope: 'plane1',
    })) as Landed
    expect(through.placed.box.min[2]).toBe(-30)
  })
})
