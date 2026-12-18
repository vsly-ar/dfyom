// @module-tag heavy
// DF891 PM2: Add margin on the 40_clamp (`e2e/fixtures/clamp-40.dfyom`, the user's file): Pocket 1's
// slope finish (90° V-bit on a 45° slope) is refused as Cut under uncut material, its row 2 under
// the clearing's floor at Z −2.44 (until DF903 the clearing stopped at its first level; since, it
// cuts −4.48 and −6.52 too, and the step that leaves at Y 3.14 still stands over the cone: DF904,
// the same hit and margin). The finding
// carries the least margin that clears it, on the side the search finds (the foot, Front); applied
// with the same `plan.operation.update` an agent or the fix button sends, the plan has no
// cutIntoMaterial left and the setup exports.
// Spec: docs/modes/sloped-floor.md#add-margin-df891
import { strFromU8, unzipSync } from 'fflate'
import { describe, expect, it } from 'vitest'
import { Ok } from '../../shared/result'
import { expectOk } from '../../shared/testing/result'
import { createDispatcher, type Dispatcher } from '../commands/dispatcher'
import { createInProcessWorkers } from '../commands/jobs'
import { createAppRegistry } from '../commands/registry'
import { fakeClock, fakeIds, uiSource } from '../commands/testing'
import { nodeRegion2d } from '../geometry/2d/testing/node-wasm'
import { Library } from '../library/library'
import { createMemoryLibraryStorage } from '../library/memory-storage'
import { exportPlan } from '../post/plan-export'
import { loadProjectFilesReset } from '../project/layout'
import { createToolpathCache, type ToolpathCache } from '../toolpath/cache'
import { ensureToolpath, planUpstream } from '../toolpath/generate'
import type { PlanWarning } from './checks'
import { planOperationInputs } from './inputs'

const FIXTURE = new URL('../../../e2e/fixtures/clamp-40.dfyom', import.meta.url)
const POCKET_1 = 'planOp-071645a4-5863-457d-bbf7-b5b3b6ca5644'

function files(): Map<string, string> {
  const proc = (
    globalThis as unknown as {
      process: { getBuiltinModule(id: 'node:fs'): { readFileSync(p: URL): Uint8Array } }
    }
  ).process
  const z = unzipSync(proc.getBuiltinModule('node:fs').readFileSync(FIXTURE))
  return new Map(
    Object.entries(z)
      .filter(([n]) => n !== 'manifest.json')
      .map(([n, b]) => [n, strFromU8(b)]),
  )
}

const region2d = nodeRegion2d()
const ui = uiSource()

async function open() {
  const { doc } = expectOk(loadProjectFilesReset(files()))
  const library = expectOk(await Library.open(createMemoryLibraryStorage()))
  const toolpaths = createToolpathCache()
  const workers = createInProcessWorkers({ region2d: () => Ok(region2d) })
  const services = { library, region2d, toolpaths, workers }
  const d = createDispatcher({
    registry: expectOk(createAppRegistry()),
    doc,
    ids: fakeIds(),
    clock: fakeClock(0),
    services: services as never,
  })
  return { d, planId: Object.keys(doc.plans)[0]!, toolpaths, services }
}

/** Every operation's toolpath into the cache, as Plan's generation job leaves them. */
async function generate(d: Dispatcher, planId: string, toolpaths: ToolpathCache, workers: never) {
  const up = planUpstream(d.doc, planId, region2d)
  for (const i of expectOk(planOperationInputs(d.doc, planId, undefined, region2d)))
    expectOk(
      await ensureToolpath(
        toolpaths,
        workers,
        i,
        { signal: new AbortController().signal, progress: () => undefined },
        region2d,
        up,
      ),
    )
}

const refusals = (d: Dispatcher, planId: string): PlanWarning[] =>
  (
    expectOk(d.query('plan.warning.list', { planId }, ui)) as {
      value: { warnings: PlanWarning[] }
    }
  ).value.warnings.filter((w) => w.rule === 'cutIntoMaterial')

describe('Add margin on the 40_clamp (DF891 PM2)', () => {
  it('the refusal carries the least margin that clears it; applied, the setup exports', async () => {
    const { d, planId, toolpaths, services } = await open()
    await generate(d, planId, toolpaths, services.workers as never)
    const found = refusals(d, planId)
    expect(found.map((w) => w.planOperationId)).toEqual([POCKET_1])
    // the link down to row 2 at its left end, under the clearing's floor
    expect(found[0]!.params).toMatchObject({ role: 'link', material: -2.44 })
    expect(found[0]!.params).toMatchObject({ fixMargin: 2.5, fixSides: 'vMin' })
    const setupId = found[0]!.params['setupId'] as string

    // the fix as the button sends it: one update of the slope pass's params
    await d.dispatch(
      'plan.operation.update',
      {
        planId,
        planOperationId: POCKET_1,
        passes: [{ type: 'slope', params: { margin: '2.5 mm', marginSides: 'vMin' } }],
      },
      ui,
    )
    await generate(d, planId, toolpaths, services.workers as never)
    expect(refusals(d, planId)).toEqual([])
    const all = (
      expectOk(d.query('plan.warning.list', { planId }, ui)) as {
        value: { warnings: PlanWarning[] }
      }
    ).value.warnings
    expect(
      all.filter((w) => w.rule === 'slopeMargin').map((w) => [w.severity, w.planOperationId]),
    ).toEqual([['info', POCKET_1]])
    expectOk(await exportPlan(d.doc, planId, services as never, { setupId }))
  }, 300_000)
})
