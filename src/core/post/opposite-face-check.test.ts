// The material check over a flip (DF227 SM6's through pocket): the earlier setup of the opposite
// face leaves air below the columns, as the generator's DF61 band plans. A top pocket that meets
// the bottom one rapids its walls entry into that air (DF272), which the check took for material
// before. Doc: docs/modes/safe-links.md#material-check-df224
import { describe, expect, it } from 'vitest'
import { Ok } from '../../shared/result'
import { expectOk } from '../../shared/testing/result'
import { createDispatcher } from '../commands/dispatcher'
import { createInProcessWorkers } from '../commands/jobs'
import { createAppRegistry } from '../commands/registry'
import { agentSource, fakeIds } from '../commands/testing'
import { nodeRegion2d } from '../geometry/2d/testing/node-wasm'
import { planSetup } from '../plan/plan.fixture'
import { createToolpathCache } from '../toolpath/cache'

const agent = agentSource()
const region2d = nodeRegion2d()

interface Warning {
  code: string
  rule?: string
  message: string
}

/** A 30 × 16 mm pocket `depth` deep from each face of the 20 mm block: setups Bottom, Top. */
async function throughPlan(depth: string) {
  const s = await planSetup({ part: false })
  const pocket = { kind: 'rectangle', center: ['50', '30'], length: '30', width: '16' }
  await s.run('design.pocket.add', { partId: s.partId, shape: pocket, depth })
  await s.run('design.pocket.add', { partId: s.partId, on: 'stock.bottom', shape: pocket, depth })
  await s.run('project.apply', {})
  const planId = await s.create({ machineLibraryItemId: s.machineId })
  const d = createDispatcher({
    registry: expectOk(createAppRegistry()),
    doc: s.d.doc,
    revision: s.d.revision,
    ids: fakeIds(),
    services: {
      workers: createInProcessWorkers({ region2d: () => Ok(region2d) }),
      region2d,
      library: s.library,
      toolpaths: createToolpathCache(),
      exportFiles: { write: async (target) => Ok({ filePath: target }) },
    },
  })
  const run = async (name: string, args: object) =>
    (await d.dispatch(name, args, agent)).map((o) => o.value)
  const [bottom, top] = s.plan(planId).setups
  expect([bottom?.name, top?.name]).toEqual(['Bottom', 'Top'])
  const exportSetup = (setupId: string) =>
    run('plan.export', { planId, target: `/out/${setupId}.nc`, setupId, confirm: true })
  const findings = () =>
    (expectOk(d.query('plan.warning.list', { planId }, agent)).value as { warnings: Warning[] })
      .warnings
  const generate = async () => {
    const { jobId } = expectOk(await run('plan.toolpath.generate', { planId })) as {
      jobId: string
    }
    expectOk(await d.job(jobId).unwrap().result)
  }
  return { bottom: bottom!, top: top!, exportSetup, findings, generate }
}

const travelOrMaterial = (w: Warning) =>
  w.code === 'plan.travel' || w.code === 'plan.check' || w.code === 'plan.travel.engagement'

describe('material check over a flip (DF227 SM6)', () => {
  it('a top pocket meeting the bottom one exports: its walls entry rapids into the air below', async () => {
    const t = await throughPlan('11')
    // the export alone (it generates both setups' toolpaths itself)
    const top = expectOk(await t.exportSetup(t.top.id)) as { warnings: Warning[] }
    expect(top.warnings.filter(travelOrMaterial)).toEqual([])
    expectOk(await t.exportSetup(t.bottom.id))
    // Plan's findings read the same truth
    await t.generate()
    expect(t.findings().filter(travelOrMaterial)).toEqual([])
  })

  it('the bottom pocket alone stays material: a top pocket short of it is checked as before', async () => {
    // 9 mm from each face of 20: 2 mm of material between them, no air reached from above
    const t = await throughPlan('9')
    const top = expectOk(await t.exportSetup(t.top.id)) as { warnings: Warning[] }
    expect(top.warnings.filter(travelOrMaterial)).toEqual([])
  })
})
