// @module-tag heavy
// DF891 PM2: Add margin on the 40_clamp (`e2e/fixtures/clamp-40.dfyom`, the user's file): Pocket 1's
// slope finish (90° V-bit on a 45° slope). Until DF904 it was refused as Cut under uncut material
// as the fixture stands (its clearing's entered 2.13 mm stepdown left steps whose corners stood
// over the cone, 2.5 mm at Front cleared it); since DF904 the slope pass takes those steps in
// layers first, so the fixture plans clean with the stepdown kept. The refusal and Add margin
// stay for a clearing that leaves more than the cone takes even so: an entered 6 mm stepdown (the
// clearing then cuts almost nothing of the slope). The finding carries the least margin that
// clears it, on the side the search finds (the foot, Front); applied with the same
// `plan.operation.update` an agent or the fix button sends, the plan has no cutIntoMaterial left
// and the setup exports.
// Spec: docs/modes/sloped-floor.md#add-margin-df891, docs/modes/sloped-floor.md#taking-the-steps-df904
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
import { toGeneratorInputs } from '../toolpath/inputs'
import type { Toolpath } from '../toolpath/model'
import { rapidsBesideStock } from '../toolpath/testing/beside-stock-oracle'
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

const warnings = (d: Dispatcher, planId: string): PlanWarning[] =>
  (
    expectOk(d.query('plan.warning.list', { planId }, ui)) as {
      value: { warnings: PlanWarning[] }
    }
  ).value.warnings

/** The clearing's resolved stepdown of Pocket 1: its value and where it comes from. */
const stepdown = (d: Dispatcher, planId: string) =>
  (
    expectOk(d.query('plan.operation.feeds.get', { planId, planOperationId: POCKET_1 }, ui)) as {
      value: { fields: { stepdown: { value: number; source: string } } }
    }
  ).value.fields.stepdown

describe('the slope finish takes the clearing’s steps on the 40_clamp (DF904)', () => {
  it('the entered stepdown is kept; no refusal, no margin; the note says so; the setup exports', async () => {
    const { d, planId, toolpaths, services } = await open()
    await generate(d, planId, toolpaths, services.workers as never)
    // the clearing keeps its entered 2.13 mm (levels 2.04 apart): steps up to 2.32 mm over the slope
    expect(stepdown(d, planId)).toMatchObject({ value: 2.13, source: 'override' })
    expect(refusals(d, planId)).toEqual([])
    const all = warnings(d, planId)
    expect(all.filter((w) => w.rule === 'slopeMargin')).toEqual([])
    const note = all.filter((w) => w.rule === 'slopeLayers')
    expect(note.map((w) => [w.severity, w.planOperationId, w.params['layers']])).toEqual([
      ['info', POCKET_1, 4],
    ])
    const slope = expectOk(planOperationInputs(d.doc, planId, undefined, region2d)).find(
      (i) => i.decor?.type === 'slope',
    )!
    expectOk(await exportPlan(d.doc, planId, services as never, { setupId: slope.setup.id }))
  }, 300_000)

  it('with the calculator’s stepdown as well', async () => {
    const { d, planId, toolpaths, services } = await open()
    await d.dispatch(
      'plan.operation.update',
      {
        planId,
        planOperationId: POCKET_1,
        passes: [{ type: 'clear', feeds: { overrides: { stepdown: null } } }],
      },
      ui,
    )
    await generate(d, planId, toolpaths, services.workers as never)
    expect(stepdown(d, planId).source).toBe('calculator')
    expect(refusals(d, planId)).toEqual([])
  }, 300_000)
})

describe('the slope’s levels come down clear of the standing stock on the 40_clamp (DF987)', () => {
  it('no rapid within 1 mm of the stock’s side; the runs past the edge go down at the plunge feed', async () => {
    const { d, planId, toolpaths, services } = await open()
    await generate(d, planId, toolpaths, services.workers as never)
    const input = expectOk(planOperationInputs(d.doc, planId, [POCKET_1], region2d))[0]!
    const req = expectOk(toGeneratorInputs(input, region2d))
    if (req.kind !== 'regionPocket') throw new Error('not a region pocket')
    const { tool, stock, cutting } = req.inputs[0]!
    // zeroed at the stock's corner, not turned: the WCS is the face frame
    expect(req.wcs).toBeUndefined()
    const { toolpath: tp } = (
      expectOk(d.query('plan.toolpath.get', { planId, planOperationId: POCKET_1 }, ui)) as {
        value: { toolpath: Toolpath }
      }
    ).value
    expect(rapidsBesideStock(tp, tool.diameter / 2, [stock.length, stock.width])).toEqual([])
    // the run past the edge goes down at the plunge feed from just over the stock's top
    const moves = tp.passes.flatMap((p) => p.moves)
    const fed = moves.filter((m, i) => {
      const before = moves[i - 1]
      return (
        m.kind === 'line' &&
        m.role === 'approach' &&
        m.to[2] < 0 &&
        m.to[1] < -2 &&
        before?.kind === 'rapid' &&
        before.to[2] === 0.5
      )
    })
    expect(fed.length).toBeGreaterThan(0)
    for (const m of fed) expect(m.kind === 'line' && m.feed).toBeCloseTo(cutting.plungeRate, 9)
    expect(warnings(d, planId).filter((w) => w.code === 'plan.travel')).toEqual([])
  }, 300_000)
})

describe('Add margin on the 40_clamp (DF891 PM2)', () => {
  it('the refusal carries the least margin that clears it; applied, the setup exports', async () => {
    const { d, planId, toolpaths, services } = await open()
    // DF904: an entered stepdown deeper than the slope: the clearing leaves the slope to the V-bit,
    // more than its cone takes even in layers
    await d.dispatch(
      'plan.operation.update',
      {
        planId,
        planOperationId: POCKET_1,
        passes: [{ type: 'clear', feeds: { overrides: { stepdown: '6 mm' } } }],
      },
      ui,
    )
    await generate(d, planId, toolpaths, services.workers as never)
    expect(stepdown(d, planId)).toMatchObject({ value: 6, source: 'override' })
    const found = refusals(d, planId)
    expect(found.map((w) => w.planOperationId)).toEqual([POCKET_1])
    expect(found[0]!.params).toMatchObject({ fixMargin: 4, fixSides: 'vMin' })
    const setupId = found[0]!.params['setupId'] as string

    // the fix as the button sends it: one update of the slope pass's params
    await d.dispatch(
      'plan.operation.update',
      {
        planId,
        planOperationId: POCKET_1,
        passes: [{ type: 'slope', params: { margin: '4 mm', marginSides: 'vMin' } }],
      },
      ui,
    )
    await generate(d, planId, toolpaths, services.workers as never)
    expect(refusals(d, planId)).toEqual([])
    expect(
      warnings(d, planId)
        .filter((w) => w.rule === 'slopeMargin')
        .map((w) => [w.severity, w.planOperationId]),
    ).toEqual([['info', POCKET_1]])
    expectOk(await exportPlan(d.doc, planId, services as never, { setupId }))
  }, 300_000)
})
