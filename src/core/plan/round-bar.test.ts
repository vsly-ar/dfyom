// DF1532: a bar's toolpaths are the moves of its box: generation treats the air beside the bar as
// stock (the safe side). Doc: docs/architecture/library.md#shape-df1532
import { describe, expect, it } from 'vitest'
import type { DfmWarning } from '../geometry/model'
import { designSetup } from '../design/design.fixture'
import { nodeRegion2d } from '../geometry/2d/testing/node-wasm'
import { expectErrCode, expectOk } from '../../shared/testing/result'
import { uiSource } from '../commands/testing'
import { createToolpathCache } from '../toolpath/cache'
import { addMachine } from './tiling-oracle.testing'
import { planSetup } from './plan.fixture'

const ui = uiSource()
const material = { name: '6061-T6', class: 'aluminum' as const }
const experimental = () => true
const BAR = { name: 'Bar', shape: 'roundBar', length: '100', diameter: '50', material }
const BLOCK = {
  name: 'Block',
  shape: 'block',
  length: '100',
  width: '50',
  thickness: '50',
  material,
}

async function movesOn(stock: object) {
  const toolpaths = createToolpathCache()
  const s = await planSetup({ part: false, stock, services: { experimental, toolpaths } } as never)
  const add = (kind: string, args: object) =>
    s.run(`design.${kind}.add`, { partId: s.partId, ...args })
  const pocket = { shape: { kind: 'circle', center: ['50', '25'], diameter: '20' }, depth: '5' }
  await add('facing', { depth: '4' })
  await add('pocket', pocket)
  await add('facing', { depth: '4', on: 'stock.bottom' })
  await add('pocket', { ...pocket, on: 'stock.bottom' })
  await s.run('project.apply', {})
  const planId = await s.create({ machineLibraryItemId: s.machineId })
  const r = expectOk(await s.d.dispatch('plan.toolpath.generate', { planId }, ui))
  expectOk(await s.d.job((r.value as { jobId: string }).jobId).unwrap().result)
  return s
    .plan(planId)
    .setups.flatMap((u) => u.passes.map((p) => p.id.split('.')[0]!))
    .map((id) => [id, toolpaths.last(planId, id)?.toolpath.passes] as const)
}

describe('a round bar in a plan', () => {
  it('cuts with the moves of a block of its box, also turned over', async () => {
    const [bar, block] = [await movesOn(BAR), await movesOn(BLOCK)]
    expect(bar.length).toBeGreaterThan(3)
    for (const [id, passes] of bar) expect([id, passes?.length ?? 0]).not.toEqual([id, 0])
    expect(bar).toEqual(block)
  })
})

describe('tiling', () => {
  it('a setup on a bar is not tiled', async () => {
    const s = await planSetup({ stock: BAR, part: false, services: { experimental } } as never)
    await s.run('design.facing.add', { partId: s.partId, depth: '4' })
    await s.run('project.apply', {})
    const planId = await s.create({
      machineLibraryItemId: await addMachine(s, { x: '70', y: '800', z: '150' }),
    })
    const args = {
      planId,
      setupId: s.plan(planId).setups[0]!.id,
      tiling: { axis: 'x', overlap: '20' },
    }
    const e = expectErrCode(await s.d.dispatch('plan.setup.update', args, ui), 'input.malformed')
    expect(e.issues[0]).toMatchObject({ rule: 'roundBar' })
    expect(s.plan(planId).setups).toHaveLength(1)
  })
})

describe('dfm.outsideBar', () => {
  const findings = async (size: [string, string], depths: (string | undefined)[]) => {
    const s = await designSetup({ services: { region2d: nodeRegion2d(), experimental } })
    const { name: _, ...stock } = BAR
    await s.run('design.part.update', { partId: s.partId, stock, frame: { size } })
    for (const [i, depth] of depths.entries())
      if (depth !== undefined)
        await s.run('design.facing.add', {
          partId: s.partId,
          depth,
          on: i === 0 ? 'stock.top' : 'stock.bottom',
        })
    const r = s.d.query('design.warning.list', { partId: s.partId }, ui)
    const { warnings } = expectOk(r).value as { warnings: DfmWarning[] }
    return warnings.filter((w) => w.code === 'dfm.outsideBar')
  }

  it('Ø50 holds a square of 35 mm, not of 36; a depth missing on one side counts', async () => {
    expect(await findings(['90', '35'], ['7.5', '7.5'])).toEqual([])
    const [w] = await findings(['90', '36'], ['7', '7'])
    // the corner of 36 lies 25 − √(25² − 18²) = 7.651 down
    expect(w?.params).toMatchObject({ depth: expect.closeTo(0.651, 3) as number, diameter: 50 })
    expect(await findings(['90', '35'], ['7.5', undefined])).toHaveLength(1)
  })

  it('a part as wide as the bar keeps the round: nothing to say', async () => {
    expect(await findings(['90', '50'], ['7', '7'])).toEqual([])
  })
})
