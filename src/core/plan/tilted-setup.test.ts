// Stock model SM-10c (docs/architecture/stock-model.md#sm-10c-implemented): a 3+2 pocket on a
// user plane planned in its tilted setup (after the axis setups), generated from the stock top
// over its region, the truth swept in the setup's frame against an independent Manifold design
// solid (SM-10a's bounds: points classified within 1.5 cells, removed volume per family within
// 3 %, the mean within 2 %), the floor read in the tilted frame, and exported with the tilt in
// the header after the material check, the travel pass and the holder check.
import Module, { type Manifold, type ManifoldToplevel } from 'manifold-3d/manifold.js'
import { beforeAll, describe, expect, it } from 'vitest'
import { Ok } from '../../shared/result'
import { expectOk } from '../../shared/testing/result'
import { createDispatcher, type Dispatcher } from '../commands/dispatcher'
import { createInProcessWorkers } from '../commands/jobs'
import { createAppRegistry } from '../commands/registry'
import { fakeIds, uiSource } from '../commands/testing'
import { testStock } from '../design/design.fixture'
import type { UserPlaneDTO } from '../design/part.dto'
import { applyPlacement, type Placement, type Vec3 } from '../geometry/model'
import { planeFrame } from '../geometry/plane'
import { nodeManifoldSource } from '../geometry/testing/node-wasm'
import { qty } from '../library/library.fixture'
import type { ExportFiles } from '../post/plan-export'
import { CROSS_AXES } from '../stock/cross-sweep'
import type { RayAxis } from '../stock/query'
import { simulateStock, tiltedFrame } from '../stock/simulate-stock'
import { lcg, oracleFill } from '../stock/testing/manifold-oracle'
import type { TriDexel } from '../stock/tri-dexel'
import { createToolpathCache } from '../toolpath/cache'
import { toolpathTool } from '../toolpath/inputs'
import type { Toolpath } from '../toolpath/model'
import { simulateTilt, type SimulateSetup } from '../toolpath/simulate'
import { setupTilt } from './inputs'
import { loadPlan } from './plan'
import { planSetup } from './plan.fixture'
import { setupDirection } from './setups'

const ui = uiSource()
const CELL = 0.25
const BAND = 3 * CELL
const STOCK = { length: 100, width: 60, thickness: 30 }
const DEG = Math.PI / 180

let wasm: ManifoldToplevel

beforeAll(async () => {
  const factory = Module as unknown as (o: object) => Promise<ManifoldToplevel>
  wasm = await factory({ wasmBinary: nodeManifoldSource().wasmBinary })
  wasm.setup()
})

const PLANE: UserPlaneDTO = {
  id: 'plane1',
  name: 'Bevel',
  face: '+z',
  hinge: 'vMin',
  angle: qty('angle', '15°'),
}

/** A plan on the 100 × 60 × 30 block: a pocket on the 15° plane and a pocket on the top face. */
async function tiltedPlan() {
  const s = await planSetup({ part: false, stock: testStock('30') })
  const doc = s.d.doc
  const written: string[] = []
  const files: ExportFiles = {
    write(target, text) {
      written.push(text)
      return Promise.resolve(Ok({ filePath: target }))
    },
  }
  const d: Dispatcher = createDispatcher({
    registry: expectOk(createAppRegistry()),
    doc: {
      ...doc,
      parts: { ...doc.parts, [s.partId]: { ...doc.parts[s.partId]!, planes: [PLANE] } },
    },
    ids: fakeIds(),
    services: {
      workers: createInProcessWorkers(),
      library: s.library,
      toolpaths: createToolpathCache(),
      exportFiles: files,
    },
  })
  const run = async (name: string, args: object) => expectOk(await d.dispatch(name, args, ui)).value
  const partId = s.partId
  // the axis pocket first in design order would not matter: the tilted setup comes last
  await run('design.pocket.add', {
    partId,
    on: 'plane1',
    shape: {
      kind: 'rectangle',
      center: ['50', '20'],
      length: '30',
      width: '16',
      cornerRadius: '4',
    },
    depth: '6',
  })
  await run('design.pocket.add', {
    partId,
    shape: { kind: 'circle', center: ['20', '48'], diameter: '14' },
    depth: '3',
  })
  await run('project.apply', {})
  const { planId } = (await run('plan.create', { partId, machineLibraryItemId: s.machineId })) as {
    planId: string
  }
  return { d, run, planId, written }
}

/** The design solid (stock frame): the box less the plane pocket's column and the top pocket. */
function designSolid(): Manifold {
  const frame = planeFrame({ id: 'plane1', face: '+z', hinge: 'vMin', angle: 15 }, STOCK)
  const T = STOCK.thickness
  const box = wasm.Manifold.cube([STOCK.length, STOCK.width, T])
  // the rounded rectangle 30 × 16, r 4, from w = −6 up past the stock
  const section = wasm.CrossSection.square([22, 8], true).offset(4, 'Round', 2, 256)
  const prism = section.extrude(80).translate([50, 20, -6])
  const m = (p: Placement): [number, ...number[]] => [
    p.u[0],
    p.u[1],
    p.u[2],
    0,
    p.v[0],
    p.v[1],
    p.v[2],
    0,
    p.n[0],
    p.n[1],
    p.n[2],
    0,
    p.origin[0],
    p.origin[1],
    p.origin[2] + T,
    1,
  ]
  const placed = prism.transform(m(frame) as never)
  const hole = wasm.Manifold.cylinder(40, 7, 7, 256).translate([20, 48, T - 3])
  const out = box.subtract(placed).subtract(hole)
  for (const x of [box, prism, placed, hole]) x.delete()
  section.delete()
  return out
}

/** The family's verdict at a point: material if its ray through the point's cell holds it. */
function materialAt(model: TriDexel, axis: RayAxis, p: Vec3): boolean {
  const a = ['x', 'y', 'z'].indexOf(axis)
  const [pa, qa] = CROSS_AXES[axis]
  const ivs = model.intervals(axis, Math.floor(p[pa]! / CELL), Math.floor(p[qa]! / CELL))
  return ivs.some(([lo, hi]) => p[a]! >= lo && p[a]! <= hi)
}

describe('a 3+2 pocket in a tilted setup (SM-10c)', () => {
  it('plans, generates, sweeps the truth in the setup frame and exports with the tilt', async () => {
    const t = await tiltedPlan()
    const dto = t.d.doc.plans[t.planId]!
    // the axis setup first, the tilted setup after it, named by its plane
    expect(dto.setups.map((s) => [s.name, s.plane ?? null])).toEqual([
      [dto.setups[0]!.name, null],
      ['Bevel', 'plane1'],
    ])
    const { jobId } = (await t.run('plan.toolpath.generate', { planId: t.planId })) as {
      jobId: string
    }
    expectOk(await t.d.job(jobId).unwrap().result)
    const plan = expectOk(loadPlan(t.d.doc, t.planId, 'test'))
    const tilt = setupTilt(plan.setups[1]!, plan)!
    expect(tilt.top).toBeCloseTo(STOCK.width * Math.sin(15 * DEG), 9)

    // the truth: every setup's toolpaths swept in its frame
    const setups: SimulateSetup[] = plan.setups.map((setup) => {
      const s = setupTilt(setup, plan)
      return {
        direction: setupDirection(setup),
        rotation: 0,
        zero: [0, 0],
        ...(s === undefined ? {} : { tilt: simulateTilt(s) }),
        toolpaths: setup.operations.map((op) => {
          const got = expectOk(
            t.d.query('plan.toolpath.get', { planId: t.planId, planOperationId: op.id }, ui),
          ).value as { toolpath: Toolpath }
          return { tool: toolpathTool(plan.tools.get(op.tool!)!, op.tool!), toolpath: got.toolpath }
        }),
      }
    })
    const sim = expectOk(simulateStock({ stock: STOCK, cell: CELL, setups }))
    const model = sim.model
    expect(sim.sides).toBe(true)

    // removed volume per family and the mean against the design solid
    const solid = designSolid()
    const box = STOCK.length * STOCK.width * STOCK.thickness
    const removed = box - solid.volume()
    const families = {
      z: box - model.z.volume(),
      x: box - model.x!.volume(),
      y: box - model.y!.volume(),
    }
    for (const [axis, v] of Object.entries(families))
      expect(Math.abs(v - removed) / removed, `${axis} removed ${v} vs ${removed}`).toBeLessThan(
        0.03,
      )
    expect(Math.abs(box - model.volume() - removed) / removed).toBeLessThan(0.02)

    // points near the plane pocket and anywhere: every family agrees away from the surface
    const frame = tiltedFrame(simulateTilt(tilt), { rotation: 0 }, STOCK)
    const next = lcg(1015)
    let decided = 0
    let air = 0
    for (let n = 0; n < 400; n++) {
      const near = n % 4 !== 0
      // near: around the pocket's column (frame u, v over the pocket, w from −9 to the top)
      const shift = tilt.shift
      const local: Vec3 = [
        50 - shift[0] - 19 + next() * 38,
        20 - shift[1] - 12 + next() * 24,
        -9 + next() * (tilt.top + 9),
      ]
      const p: Vec3 = near
        ? applyPlacement(frame, local)
        : [next() * STOCK.length, next() * STOCK.width, next() * STOCK.thickness]
      if (p.some((x, a) => x < 0 || x > [STOCK.length, STOCK.width, STOCK.thickness][a]!)) continue
      const fill = oracleFill(wasm, solid, p, BAND)
      if (fill > 1e-3 && fill < 1 - 1e-3) continue
      decided++
      const inside = fill >= 1 - 1e-3
      if (!inside) air++
      for (const axis of ['x', 'y', 'z'] as const)
        expect(materialAt(model, axis, p), `${axis} at ${p.join(', ')} (fill ${fill})`).toBe(inside)
    }
    expect(decided).toBeGreaterThan(150)
    expect(air).toBeGreaterThan(20)
    solid.delete()

    // the pocket's floor read in the tilted frame: w = −6 within a cell
    const field = model.heightField(frame, { mode: 'sample' })!
    for (const [u, v] of [
      [45, 18],
      [55, 22],
      [50, 20],
    ] as const) {
      const fu = u - tilt.shift[0]
      const fv = v - tilt.shift[1]
      const i = Math.floor((fu - field.origin[0]) / field.cell)
      const j = Math.floor((fv - field.origin[1]) / field.cell)
      expect(Math.abs(field.h[j * field.nu + i]! + 6), `floor at ${u}, ${v}`).toBeLessThan(CELL)
    }

    // exported: the material check, the travel pass and the holder check pass; the header tilts
    const setupId = plan.setups[1]!.id
    // the fixture is the tilted setup's (STQ8); an axis setup has none
    await t.run('plan.setup.update', { planId: t.planId, setupId, fixture: 'sineVise' })
    const refused = await t.d.dispatch(
      'plan.setup.update',
      { planId: t.planId, setupId: plan.setups[0]!.id, fixture: 'wedge' },
      ui,
    )
    expect(refused.isErr() && refused.unwrapErr().issues.map((i) => i.rule)).toEqual([
      'fixtureNeedsPlane',
    ])
    const out = expectOk(
      await t.d.dispatch('plan.export', { planId: t.planId, setupId, target: '/out/b.nc' }, ui),
    )
    expect(out.value).toMatchObject({ filePath: '/out/b.nc' })
    const text = t.written.at(-1)!
    expect(text).toContain('(Setup 2 of 2: Bevel)')
    expect(text).toContain('(Tilt: Bevel, 15 deg about the front edge of the top face)')
    expect(text).toContain('(Fixture: sine vise under the stock, the plane level on the machine)')
    expect(text).toContain('(Work zero G54 X0 Y0: front-left corner of the stock seen from above)')
    expect(text).toMatch(/^\(Z0 on the plane: 15\.529 mm below the stock's highest point\)$/m)
    // the program's deepest cut is the floor, 6 mm below the plane
    const zs = [...text.matchAll(/Z(-?\d+(?:\.\d+)?)/g)].map((x) => Number(x[1]))
    expect(Math.min(...zs)).toBeCloseTo(-6, 3)
  }, 240_000)
})
