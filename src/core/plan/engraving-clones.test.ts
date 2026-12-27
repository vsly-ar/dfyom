// @module-tag heavy
// The exported program of an engraved pattern with mirrored Clones copies, replayed: what each
// copy cuts is the source's own cut, turned over by hand here (one flip in u, one in v, both),
// and nothing is cut anywhere else. The source's cut stands in its place by the plain test below.
// The reader takes the V-bit for a flat tool: the place and the depth of the tip are checked, not
// the groove's walls. Doc: docs/modes/clones-mirror.md#how-an-instance-is-mirrored
import { describe, expect, it } from 'vitest'
import { Ok } from '../../shared/result'
import { expectOk } from '../../shared/testing/result'
import { createInProcessWorkers } from '../commands/jobs'
import { uiSource } from '../commands/testing'
import { nodeRegion2d } from '../geometry/2d/testing/node-wasm'
import { exportPlan } from '../post/plan-export'
import { createToolpathCache } from '../toolpath/cache'
import { Heightmap } from '../toolpath/testing/oracles'
import { gcodeSweeps } from '../toolpath/testing/stock-oracle'
import { deg, len, libraryInput, num } from '../library/library.fixture'
import { planSetup } from './plan.fixture'

const region2d = nodeRegion2d()
const VBIT = {
  name: 'V-bit 60° 1/8',
  type: 'chamferMill' as const,
  diameter: len('3.175'),
  angle: deg('60'),
  fluteLength: len('12'),
  overallLength: len('38'),
  fluteCount: num('1'),
  toolMaterial: 'carbide' as const,
  presets: [],
}

const [LENGTH, WIDTH, CELL] = [100, 70, 0.2]

/** The heights the program leaves of a 100 × 70 block with a Wood grain 24 wide about (24, 18). */
async function cut(rows: readonly object[]): Promise<Heightmap> {
  const svc = {
    region2d,
    toolpaths: createToolpathCache(),
    workers: createInProcessWorkers({ region2d: () => Ok(region2d) }),
  }
  const stock = {
    name: 'Block',
    shape: 'block',
    length: String(LENGTH),
    width: String(WIDTH),
    thickness: '6',
    material: { name: 'Birch plywood', class: 'sheetGood' },
  }
  const s = await planSetup({ part: false, services: svc, stock })
  await s.run('library.tool.add', { values: libraryInput(VBIT) })
  await s.run('design.engraving.add', {
    partId: s.partId,
    motif: { preset: 'wood-grain' },
    layout: 'single',
    center: ['24', '18'],
    size: '24',
    depth: { min: '0.2', max: '1' },
  })
  if (rows.length > 0)
    await s.run('design.clones.add', {
      partId: s.partId,
      source: { featureId: 'engraving1' },
      rows,
    })
  await s.run('project.apply', {})
  const planId = await s.create({ machineLibraryItemId: s.machineId })
  const { jobId } = expectOk(await s.d.dispatch('plan.toolpath.generate', { planId }, uiSource()))
    .value as { jobId: string }
  expectOk(await s.d.job(jobId).unwrap().result)
  const e = expectOk(await exportPlan(s.d.doc, planId, svc))
  const hm = new Heightmap(LENGTH, WIDTH, CELL)
  for (const { tool, tp } of gcodeSweeps(e.lines.join('\n')))
    hm.sweep({ ...tool, diameter: 0.6 }, tp, CELL / 4)
  return hm
}

describe('the program of a mirrored engraving', () => {
  it('cuts the mirror images, at the same depths, and nothing else', async () => {
    const plain = await cut([])
    const all = await cut([
      { kind: 'mirror', flip: 'u', at: '50' },
      { kind: 'mirror', flip: 'v', at: '35' },
    ])
    const { nx, ny } = plain
    const z = (hm: Heightmap, i: number, j: number) => hm.z[j * nx + i]!
    let cells = 0
    let off = 0
    let deepest = 0
    for (let j = 0; j < ny; j++)
      for (let i = 0; i < nx; i++) {
        const [u, v] = plain.center(i, j)
        const own = z(plain, i, j)
        if (own < 0) {
          cells++
          deepest = Math.min(deepest, own)
          // the source: where it was drawn
          expect(Math.abs(u - 24)).toBeLessThan(12.5)
          expect(v).toBeLessThan(35)
        }
        const want = z(plain, u < 50 ? i : nx - 1 - i, v < 35 ? j : ny - 1 - j)
        if (Math.abs(z(all, i, j) - want) > 0.05) off++
      }
    expect(deepest).toBeLessThan(-0.9)
    expect(cells).toBeGreaterThan(500)
    // the four are 4 × cells; a rim cell in a thousand may fall on the other side of the tool
    expect(off).toBeLessThan((4 * cells) / 1000)
  })
})
