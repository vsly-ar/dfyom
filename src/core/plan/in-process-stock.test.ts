// Cut state C5 (hardening DF135, docs/modes/cut-state.md#in-process-stock-display-c5): the
// removed-material input of the in-process stock display – only the already-cut operations'
// toolpaths, in machining order, waiting while one is missing – and its mesh: the faced top and
// the cut pocket in the material left, the bottom map mirrored, a column cut through empty.
import { describe, expect, it } from 'vitest'
import { Ok } from '../../shared/result'
import { expectOk } from '../../shared/testing/result'
import { createInProcessWorkers } from '../commands/jobs'
import { nodeRegion2d } from '../geometry/2d/testing/node-wasm'
import { exportPlan } from '../post/plan-export'
import { createToolpathCache } from '../toolpath/cache'
import { simulateHeightmap } from '../toolpath/simulate'
import { faceSetupFrame } from '../stock/query'
import { simulateStock } from '../stock/simulate-stock'
import { legacyCutMapsStock, legacyStampAsCut } from '../stock/testing/legacy-cut-maps'
import { ZDexel } from '../stock/z-dexel'
import {
  asCutStamps,
  inProcessCell,
  inProcessStock,
  inProcessStockInput,
  inProcessStockMesh,
  meshVolume,
  type CutToolpathEntry,
} from './in-process-stock'
import { loadPlanDTO } from './plan'
import { planSetup } from './plan.fixture'

const region2d = nodeRegion2d()

async function cutPart() {
  const svc = {
    region2d,
    toolpaths: createToolpathCache(),
    workers: createInProcessWorkers({ region2d: () => Ok(region2d) }),
  }
  const s = await planSetup({
    part: false,
    services: svc,
    stock: {
      name: 'Block',
      shape: 'block' as const,
      length: '80',
      width: '50',
      thickness: '12',
      material: { name: 'Walnut', class: 'hardwood' as const },
    },
  })
  await s.run('design.facing.add', { partId: s.partId, depth: '0.5' })
  await s.run('design.pocket.add', {
    partId: s.partId,
    on: 'facing1.floor',
    shape: {
      kind: 'rectangle',
      center: ['40', '25'],
      length: '40',
      width: '30',
      cornerRadius: '3',
    },
    depth: '6',
  })
  await s.run('project.apply', {})
  const planId = await s.create({ machineLibraryItemId: s.machineId })
  // the real cut: every toolpath generated (the mark is not in their input hash)
  expectOk(await exportPlan(s.d.doc, planId, svc as never))
  const toolpathOf = (planOperationId: string) =>
    s.query('plan.toolpath.get', { planId, planOperationId }) as CutToolpathEntry
  const loaded = () => expectOk(loadPlanDTO(s.plan(planId), 'mm', 'test'))
  return { s, planId, toolpathOf, loaded }
}

describe('in-process stock (C5): the removed-material input', () => {
  it(
    'takes only the already-cut operations, and draws the faced top and the cut pocket',
    { tags: ['heavy'], timeout: 120_000 },
    async () => {
      const { s, planId, toolpathOf, loaded } = await cutPart()
      expect(inProcessStockInput(loaded(), toolpathOf)).toEqual({ kind: 'none' })
      await s.run('design.part.update', { partId: s.partId, alreadyCut: ['facing1', 'pocket1'] })
      // new work after the cut: a pocket in the floor, not cut, not in the input
      await s.run('design.pocket.add', {
        partId: s.partId,
        on: 'pocket1.floor',
        shape: {
          kind: 'rectangle',
          center: ['35', '25'],
          length: '20',
          width: '10',
          cornerRadius: '3',
        },
        depth: '3',
      })
      await s.run('project.apply', {})
      const ops = s.plan(planId).setups[0]!.operations
      // the new pocket has no toolpath yet: it does not hold the display back; the cut pocket's
      // is stale (the work on its floor changed its inputs) and is drawn as last generated
      const input = inProcessStockInput(loaded(), toolpathOf)
      if (input.kind !== 'ready') throw new Error(`not ready: ${JSON.stringify(input)}`)
      expect(input.operations).toEqual(ops.slice(0, 2).map((o) => o.id))
      expect(input.simulate.setups).toHaveLength(1)
      expect(input.simulate.setups[0]!.toolpaths).toHaveLength(2)
      expect(input.simulate.cell).toBe(0.5)
      expect(input.sides).toBe(false)
      expect(input.outdated).toBe(true)
      // the same toolpaths give the same key (the window's cache)
      expect(inProcessStockInput(loaded(), toolpathOf)).toMatchObject({ key: input.key })

      const t0 = performance.now()
      const mesh = expectOk(inProcessStock(input.simulate, input.stamps))
      const ms = performance.now() - t0
      const top = expectOk(simulateStock(input.simulate)).model.faceMaps()[0]!
      // SM-5: the same solid as the cut maps drew before, byte for byte
      const old = inProcessStockMesh(
        legacyCutMapsStock(expectOk(simulateHeightmap(input.simulate)), input.simulate.stock),
      )
      expect(Buffer.from(mesh.positions.buffer).equals(Buffer.from(old.positions.buffer))).toBe(
        true,
      )
      expect([...mesh.indices]).toEqual([...old.indices])
      const h = (x: number, y: number) => top.h[Math.floor(y / 0.5) * top.nu + Math.floor(x / 0.5)]!
      expect(h(40, 25)).toBeCloseTo(-6.5, 3) // the pocket's floor
      expect(h(5, 5)).toBeCloseTo(-0.5, 3) // the faced top
      // the solid: the faced block less the pocket (R3 corners), within the wall cells' slope
      const expected = 80 * 50 * 11.5 - (40 * 30 - (4 - Math.PI) * 9) * 6
      expect(Math.abs(meshVolume(mesh) - expected) / expected).toBeLessThan(0.01)
      // SM-10f: the truth's surface (≈ 142 k vertices); fast enough to run in the window
      expect(mesh.positions.length / 3).toBeLessThan(160_000)
      expect(ms).toBeLessThan(1000)
    },
  )

  it(
    'waits while a cut operation has no toolpath',
    { tags: ['heavy'], timeout: 120_000 },
    async () => {
      const { s, toolpathOf, loaded } = await cutPart()
      await s.run('design.part.update', { partId: s.partId, alreadyCut: ['pocket1'] })
      await s.run('project.apply', {})
      const plan = loaded()
      const pocket = plan.setups[0]!.operations[1]!.id
      expect(inProcessStockInput(plan, () => undefined)).toEqual({
        kind: 'waiting',
        missing: [pocket],
      })
      const none = (id: string) => ({ ...toolpathOf(id), toolpath: null })
      expect(inProcessStockInput(plan, none)).toEqual({ kind: 'waiting', missing: [pocket] })
      expect(inProcessStockInput(plan, toolpathOf)).toMatchObject({
        kind: 'ready',
        outdated: false,
      })
    },
  )

  it(
    "stamps a recut pocket's as-cut region (C4 follow-up) before the recut runs",
    { tags: ['heavy'], timeout: 120_000 },
    async () => {
      const { s, planId, toolpathOf, loaded } = await cutPart()
      await s.run('design.part.update', {
        partId: s.partId,
        alreadyCut: ['facing1', 'pocket1'],
        cutByRun: planId,
      })
      await s.run('project.apply', {})
      expect(asCutStamps(loaded(), region2d)).toEqual([]) // nothing recut yet
      // deepened after the run: the pocket is recut, the old 6 mm still gone
      await s.run('design.pocket.update', { partId: s.partId, operationId: 'pocket1', depth: '8' })
      await s.run('project.apply', {})
      const plan = loaded()
      const stamps = asCutStamps(plan, region2d)
      expect(stamps.map((st) => [st.unit, st.direction, st.floor])).toEqual([
        ['pocket1', '+z', -6.5],
      ])
      expect(asCutStamps(plan, undefined)).toEqual([]) // no 2D port: nothing stamped
      const input = inProcessStockInput(plan, toolpathOf, undefined, stamps)
      if (input.kind !== 'ready') throw new Error(`not ready: ${JSON.stringify(input)}`)
      // only the facing is still cut (the recut pocket is no cut operation), the stamp is keyed
      expect(input.operations).toHaveLength(1)
      expect(input.recut).toEqual(['pocket1'])
      expect(input.key).not.toBe((inProcessStockInput(plan, toolpathOf) as { key?: string }).key)
      const model = expectOk(simulateStock(input.simulate, { stamps })).model
      const top = model.faceMaps()[0]!
      // SM-5: the stamped truth is the stamped cut map, byte for byte
      const old = legacyStampAsCut(
        expectOk(simulateHeightmap(input.simulate)),
        stamps,
        input.simulate.stock,
      )[0]!
      expect(Buffer.from(top.h.buffer).equals(Buffer.from(old.h.buffer))).toBe(true)
      const h = (x: number, y: number) => top.h[Math.floor(y / 0.5) * top.nu + Math.floor(x / 0.5)]!
      expect(h(40, 25)).toBeCloseTo(-6.5, 3) // the old floor, not the new one
      expect(h(5, 5)).toBeCloseTo(-0.5, 3) // the faced top, untouched
      expect(h(18, 25)).toBeCloseTo(-0.5, 3) // outside the pocket (x 20…60)
      expect(h(21, 25)).toBeCloseTo(-6.5, 3) // inside its wall
      // a stamp only lowers: stamping again changes nothing
      for (const st of stamps) model.stamp(st)
      expect(model.faceMaps()[0]!.h).toEqual(top.h)
      // a recut unit alone (nothing else cut) still draws
      await s.run('design.part.update', { partId: s.partId, alreadyCut: ['pocket1'] })
      await s.run('project.apply', {})
      const alone = inProcessStockInput(
        loaded(),
        toolpathOf,
        undefined,
        asCutStamps(loaded(), region2d),
      )
      expect(alone).toMatchObject({ kind: 'ready', operations: [] })
    },
  )

  it('keeps the map within its cell budget', () => {
    expect(inProcessCell({ length: 100, width: 72, thickness: 12 })).toBe(0.5)
    const big = { length: 1200, width: 600, thickness: 18 }
    const cell = inProcessCell(big)
    expect(Math.ceil(big.length / cell) * Math.ceil(big.width / cell)).toBeLessThanOrEqual(150_000)
  })
})

describe('in-process stock (C5): the mesh', () => {
  const stock = { length: 10, width: 10, thickness: 5 }
  /** The truth with both sides' surfaces laid by hand (face frames). */
  const model = (top: number, bottom: number) => {
    const m = new ZDexel(stock, 1)
    m.use('+z')
    m.use('-z')
    m.above.h.fill(top)
    m.below.h.fill(bottom)
    return m
  }

  it('is the raw block without a cut, closed and wound outwards', () => {
    expect(meshVolume(inProcessStockMesh(new ZDexel(stock, 1)))).toBeCloseTo(500, 6)
  })

  it('raises the bottom by the bottom field and empties a column cut through, mirrored', () => {
    const m = model(-0.5, -1)
    // SM-10f: the cut bottom between two nodes rounds its rim within a quarter cell
    expect(Math.abs(meshVolume(inProcessStockMesh(m)) - 350) / 350).toBeLessThan(0.02)
    // through from below at the bottom frame's cells (0..2, 0..2): the part's back left corner
    for (let j = 0; j < 3; j++) for (let i = 0; i < 3; i++) m.below.h[j * 10 + i] = -5
    const mesh = inProcessStockMesh(m)
    expect(Math.abs(meshVolume(mesh) - 91 * 3.5) / (91 * 3.5)).toBeLessThan(0.02)
    // no vertex inside the emptied columns (x < 3, y > 7)
    for (let v = 0; v < mesh.positions.length / 3; v++)
      expect(mesh.positions[3 * v]! < 2.6 && mesh.positions[3 * v + 1]! > 7.4).toBe(false)
  })

  it('reads the bottom of each column on its own ray (SM-5: one grid, a width of 9.6 cells)', () => {
    const odd = { length: 10, width: 9.6, thickness: 5 }
    const m = new ZDexel(odd, 1)
    m.use('-z')
    // the ray of row j (y = j + ½) seen from below: face row 9 − j
    for (let j = 0; j < 10; j++) for (let i = 0; i < 10; i++) m.below.h[(9 - j) * 10 + i] = -j * 0.1
    const field = m.heightField(faceSetupFrame('-z', odd), { mode: 'sample' })!
    expect(field.origin[1]).toBeCloseTo(-0.4, 12)
    const mesh = inProcessStockMesh(m)
    // SM-10f: the vertex between rows j and j + 1 (y = j + 1, x = 5) is their bottoms' mean
    const bottomAt = (x: number, y: number) => {
      for (let v = 0; v < mesh.positions.length / 3; v++)
        if (
          Math.abs(mesh.positions[3 * v]! - x) < 1e-6 &&
          Math.abs(mesh.positions[3 * v + 1]! - y) < 1e-6 &&
          mesh.positions[3 * v + 2]! < -2.5
        )
          return mesh.positions[3 * v + 2]!
      return NaN
    }
    for (let j = 1; j < 4; j++) expect(bottomAt(5, j + 1)).toBeCloseTo(-5 + (j + 0.5) * 0.1, 5)
  })
})
