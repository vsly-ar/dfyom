// @module-tag heavy
// DF1586: lids in a row along the tiled axis, each a pocket, four bored holes and its outline. A
// tile's program never goes to a hole of another tile, a pocket whose wall stands just inside a
// boundary is the next tile's, and the tiles together cut what the untiled setup cuts.
// Doc: docs/modes/tiling.md#ownership-and-clipping
import { describe, expect, it } from 'vitest'
import type { PlanWarning } from './checks'
import { planSetup } from './plan.fixture'
import { rect } from './skin.fixture'
import {
  addMachine,
  addVBit,
  compare,
  programSpan,
  region2d,
  setCutting,
  sweepSetups,
} from './tiling-oracle.testing'

const SHEET = { length: 400, width: 110 }

async function lids() {
  const s = await planSetup({
    part: false,
    services: { region2d },
    stock: {
      name: 'Sheet',
      shape: 'block',
      length: `${SHEET.length} mm`,
      width: `${SHEET.width} mm`,
      thickness: '12 mm',
      material: { name: '6061-T6', class: 'aluminum' },
    },
  })
  const { partId } = s
  await addVBit(s)
  await s.run('library.tool.add', {
    values: {
      name: 'Flat 3',
      type: 'flatEndMill',
      diameter: '3 mm',
      fluteLength: '15 mm',
      overallLength: '38 mm',
      fluteCount: '2',
      toolMaterial: 'carbide',
      presets: [],
    },
  })
  const [x, y] = [11, 15]
  await s.run('design.pocket.add', {
    partId,
    shape: { ...rect([x + 60, y + 40], 100, 60), cornerRadius: '5 mm' },
    depth: '6 mm',
  })
  const featureIds: string[] = []
  for (const [u, v] of [
    [6, 6],
    [114, 6],
    [114, 74],
    [6, 74],
  ] as const) {
    const hole = await s.run('design.hole.add', {
      partId,
      on: 'stock.top',
      center: [`${x + u} mm`, `${y + v} mm`],
      diameter: '4 mm',
      chamfer: null,
    })
    featureIds.push((hole as { featureId: string }).featureId)
  }
  await s.run('design.profile.add', { partId, shape: rect([x + 60, y + 40], 120, 80) })
  // copies share an operation, so one bores holes of every tile
  await s.run('design.clones.add', {
    partId,
    source: { featureIds, operationIds: ['pocket1', 'profile1'] },
    rows: [{ kind: 'grid', cols: 3, rows: 1, du: '129 mm', dv: '98 mm' }],
  })
  await s.run('project.apply', {})
  const plan = async (travel: { x: string; y: string; z?: string }) => {
    const planId = await s.create({ machineLibraryItemId: await addMachine(s, travel) })
    await s.run('plan.setup.update', {
      planId,
      setupId: s.plan(planId).setups[0]!.id,
      rotation: 90,
    })
    return planId
  }
  return { s, plan }
}

describe('lids along the tiled axis (DF1586)', () => {
  it.each([
    ['the default overlap: a pocket’s wall stands 1 mm before a boundary', {}],
    ['an overlap of 21 mm', { margin: '15 mm', overlap: '21 mm' }],
  ])(
    'every tile exports inside its travel, and together they cut it all: %s',
    async (_, tiling) => {
      const { s, plan } = await lids()
      const whole = await plan({ x: '800', y: '800' })
      const tiled = await plan({ x: '300', y: '180', z: '45' })
      const setupId = s.plan(tiled).setups[0]!.id
      await s.run('plan.setup.update', { planId: tiled, setupId, tiling: { axis: 'y', ...tiling } })
      await setCutting(s, [whole, tiled])
      const setups = s.plan(tiled).setups
      expect(setups).toHaveLength(3)

      const size: [number, number] = [SHEET.width, SHEET.length]
      const cut = await sweepSetups(s, tiled, setups, size, 0.5)
      for (const text of cut.programs) expect(programSpan(text, 'Y')).toBeLessThanOrEqual(180)
      const reference = await sweepSetups(s, whole, s.plan(whole).setups, size, 0.5)
      expect(compare(cut.hm, reference.hm, 0.05)).toMatchObject({ higher: 0 })
      const errors = (
        s.query('plan.warning.list', { planId: tiled }) as { warnings: PlanWarning[] }
      ).warnings.filter((w) => w.severity === 'error')
      expect(errors.map((w) => w.message)).toEqual([])
    },
    60_000,
  )
})
