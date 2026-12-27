/**
 * The findings of a plan of many parts on one stock (hardening DF1463): parts with five copies of
 * four pockets and an outline each, planned together, their pockets too narrow for any library
 * tool, so every operation is a tool run of its own with a touch-off spot to find.
 * Doc: docs/modes/z-reference.md#touch-off-spot. Run: `npm run perf -- plan-parts`.
 */
import { expect, it } from 'vitest'
import { testStock } from '../design/design.fixture'
import { nodeRegion2d } from '../geometry/2d/testing/node-wasm'
import { planSetup } from './plan.fixture'

const region2d = nodeRegion2d()

const rectangle = (x: number, y: number, length: number, width: number) => ({
  kind: 'rectangle',
  center: [`${x}`, `${y}`],
  length: `${length}`,
  width: `${width}`,
  cornerRadius: '1',
})

async function sheet(n: number) {
  const s = await planSetup({
    part: false,
    stock: { ...testStock('20'), length: '1200', width: '600' },
    services: { region2d },
  })
  const frame = (k: number) => ({
    size: ['40', '40'],
    at: [`${5 + (k % 10) * 110}`, `${5 + Math.floor(k / 10) * 190}`],
  })
  await s.run('design.part.update', { partId: s.partId, name: 'Part 1', frame: frame(0) })
  const ids = [s.partId]
  for (let k = 1; k < n; k++) {
    const { partId } = (await s.run('design.part.add', {
      name: `Part ${k + 1}`,
      onStockOf: s.partId,
      frame: frame(k),
    })) as { partId: string }
    ids.push(partId)
  }
  for (const partId of ids) {
    for (let j = 0; j < 4; j++)
      await s.run('design.pocket.add', {
        partId,
        depth: '3',
        shape: rectangle(8 + j * 8, 20, 6, 20),
      })
    await s.run('design.profile.add', { partId, side: 'outside', shape: rectangle(20, 20, 40, 40) })
    await s.run('design.clones.add', {
      partId,
      source: { operationIds: ['pocket1', 'pocket2', 'pocket3', 'pocket4', 'profile1'] },
      rows: [
        { kind: 'offset', count: 1, du: '50', dv: '0' },
        { kind: 'offset', count: 2, du: '0', dv: '60' },
      ],
    })
  }
  await s.run('project.apply', {})
  return { s, planId: await s.create({ machineLibraryItemId: s.machineId, parts: ids }) }
}

// before DF1463 34 s and 68 s where these took 2 and 7 (a load of 20 to 30)
it.each([
  [8, 5_000],
  [20, 15_000],
])(
  'lists the findings of %i parts planned together',
  async (n, limit) => {
    const { s, planId } = await sheet(n)
    const t = performance.now()
    const got = s.query('plan.warning.list', { planId }) as { warnings: unknown[] }
    const ms = performance.now() - t
    console.log(`${n} parts, ${got.warnings.length} findings: ${ms.toFixed(0)} ms`)
    expect(ms).toBeLessThan(limit)
  },
  600_000,
)
