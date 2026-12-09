// @module-tag heavy
// Tiling's exit X3, headless (hardening DF184, docs/modes/tiling.md#slices) on the repo fixture
// shaped like the developer's jewellery box layer 1 (tiling-box.testing.ts, own geometry): both
// setups turned 90° and tiled along Y in 2 tiles each (bottom tiles, the flip, top tiles), the "exceeds the Y travel" warnings gone,
// overlap marks for each second tile, every tile's program within the 300 × 200 mm travel, and
// the tiles of each face cutting what the untiled face cuts (heightmap within 0.05 mm).
// Doc: docs/modes/tiling.md#testing
import { describe, expect, it } from 'vitest'
import type { PlanWarning } from './checks'
import { planSetup } from './plan.fixture'
import { buildMirrorLayer, BOX_STOCK, BOX_TRAVEL } from './tiling-box.testing'
import {
  addMachine,
  addVBit,
  compare,
  programSpan,
  region2d,
  setCutting,
  sweepSetups,
} from './tiling-oracle.testing'

describe('tiling exit X3: the box-shaped tray on 300 × 200 mm of travel', () => {
  // heavy: plans, generates and exports every tile (≈ 4–5 s alone, past 15 s under load)
  it('both faces turned 90° and tiled along Y: 2 tiles each, within the travel, the same cut', async () => {
    const s = await planSetup({ part: false, stock: BOX_STOCK, services: { region2d } })
    await buildMirrorLayer(s)
    await addVBit(s)
    await s.run('project.apply', {})
    const plans = {
      tiled: await s.create({ machineLibraryItemId: await addMachine(s, BOX_TRAVEL) }),
      reference: await s.create({
        machineLibraryItemId: await addMachine(s, { x: '800', y: '800', z: '80' }),
      }),
    }
    for (const planId of Object.values(plans))
      for (const setup of s.plan(planId).setups)
        await s.run('plan.setup.update', { planId, setupId: setup.id, rotation: 90 })
    const planId = plans.tiled
    const warnings = () =>
      (s.query('plan.warning.list', { planId }) as { warnings: PlanWarning[] }).warnings
    const travel = (w: PlanWarning) =>
      w.code === 'plan.machine' && w.rule === 'travel' && w.params['axis'] === 'y'
    const faces = s.plan(planId).setups
    expect(faces.map((x) => x.name)).toEqual(['Bottom', 'Top'])
    expect(warnings().filter(travel)).toHaveLength(2)

    for (const face of faces)
      await s.run('plan.setup.update', { planId, setupId: face.id, tiling: {} })
    // TG #546: top tile 1 cuts only its part of the outline, so the part stays attached while
    // the stock is pushed: no plan.cutoutBeforeSetup on it (the last tile closes the loop)
    const tiling = () =>
      warnings()
        .filter(
          (w) =>
            // DF224's leadDeferred info is tested on its own (tiling-ledge.test.ts)
            (w.code === 'plan.tiling' && w.rule !== 'leadDeferred') ||
            w.rule === 'inPart' ||
            w.code === 'plan.cutoutBeforeSetup',
        )
        .map((w) => [w.rule, w.severity])
    // the 310 mm oval along Y: extent 320 mm, window 190, one push of 140 mm per face; the top's
    // boundary at Y 205 falls on the two tabs at the oval's middle (Y 200)
    expect(s.plan(planId).setups[0]!.tile).toMatchObject({ window: 190, overlap: 50, start: 40 })
    expect(warnings().filter(travel)).toEqual([])
    expect(tiling()).toEqual([
      ['unreached', 'info'],
      ['unreached', 'info'],
      ['tabOnBoundary', 'warning'],
      ['tabOnBoundary', 'warning'],
    ])
    // a 30 mm overlap moves the top's boundary to Y 215: clear of the tabs
    const top = s.plan(planId).setups.find((x) => x.name === 'Top')!
    await s.run('plan.setup.update', { planId, setupId: top.id, tiling: { overlap: '30' } })
    expect(tiling()).toEqual([
      ['unreached', 'info'],
      ['unreached', 'info'],
    ])
    const setups = s.plan(planId).setups
    expect(setups.map((x) => [x.name, x.tile?.index, x.tile?.count, x.tile?.axis])).toEqual([
      ['Bottom', 0, 2, 'y'],
      ['Bottom, tile 2', 1, 2, 'y'],
      ['Top', 0, 2, 'y'],
      ['Top, tile 2', 1, 2, 'y'],
    ])
    for (const k of [0, 2]) {
      const marks = setups[k]!.operations.filter((o) => o.aid?.name.startsWith('Tile mark'))
      expect(marks).toHaveLength(2)
      expect(setups[k + 1]!.zero).toEqual({ point: setups[k + 1]!.alignment![0]!.id })
    }

    await setCutting(s, Object.values(plans))
    const size: [number, number] = [288, 400]
    const cell = 0.5
    const ref = s.plan(plans.reference).setups
    for (const [face, tiles] of [
      [ref[0]!, setups.slice(0, 2)],
      [ref[1]!, setups.slice(2, 4)],
    ] as const) {
      const whole = (await sweepSetups(s, plans.reference, [face], size, cell)).hm
      const cut = await sweepSetups(s, planId, tiles, size, cell)
      const slim = (await sweepSetups(s, planId, tiles, size, cell, 0.05)).hm
      const r = compare(cut.hm, whole, 0.05)
      expect(r.higher).toBe(0)
      // each face cuts at least its recess (the bottom's 200 × 110 mm): 4 cells per mm²
      expect(r.cut).toBeGreaterThan(4 * 200 * 110 * 0.9)
      expect(compare(slim, whole, 0.05)).toMatchObject({ deeper: 0 })
      // each tile's program within the travel: X 300, Y 200 (the window and its margins)
      for (const text of cut.programs) {
        expect(programSpan(text, 'X')).toBeLessThanOrEqual(300)
        expect(programSpan(text, 'Y')).toBeLessThanOrEqual(200)
      }
    }
  })
})

describe('tiling: a tool change touches off inside the tile (IM10)', () => {
  it("after a top facing, each tile's V-bit touch-off spot lies within the tile's reach", async () => {
    const s = await planSetup({ part: false, stock: BOX_STOCK, services: { region2d } })
    // the facing first: every later tool of the top touches off on what is left of its floor;
    // the tray sits 30 mm towards the board's start, so its widest waste is at the far end, which
    // tile 1 does not reach
    const partId = s.partId
    await s.run('design.facing.add', { partId, depth: '0.5' })
    const at = ['170', '144']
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
    const setups = s.plan(planId).setups
    expect(setups.map((x) => x.name)).toEqual(['Top', 'Top, tile 2'])
    await setCutting(s, [planId])
    const { programs } = await sweepSetups(s, planId, setups, [288, 400], 2)
    // tile 1's V-bit (the marks) touches off after a modal "X… Y…" move
    expect(programs[0]).toMatch(/^M5\nX-?[\d.]+ Y-?[\d.]+\n/m)
    for (const text of programs) {
      expect(programSpan(text, 'X')).toBeLessThanOrEqual(300)
      expect(programSpan(text, 'Y')).toBeLessThanOrEqual(200)
    }
  })
})
