// @module-tag heavy
// The default replies of plan.get and plan.operation.list are exactly what their types say and
// stay short. Spec: docs/architecture/llm-api.md#result-size, #the-generated-api
import { afterEach, describe, expect, it } from 'vitest'
import { ResultShaper, splitDetail } from '../../core/agent/shape'
import {
  PlanGetSummarySchema,
  PlanOperationListSummarySchema,
} from '../../core/agent/summary-types'
import { nodeRegion2d } from '../../core/geometry/2d/testing/node-wasm'
import { expectOk } from '../../shared/testing/result'
import { buildSmallPlan, tempDir, testHost } from './host.fixture'

const cleanups: (() => unknown)[] = []
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c()
})

describe('plan summaries', () => {
  it('match their types, before and after the toolpaths; full on request', async () => {
    const t = tempDir()
    cleanups.push(t.cleanup)
    const host = await testHost(t.dir, { region2d: nodeRegion2d() })
    cleanups.push(() => host.shutdown())
    const session = host.openSession({ kind: 'agent', id: 'stdio-1' })
    const shaper = new ResultShaper(session)
    const call = async (name: string, args: object = {}) => {
      const split = expectOk(splitDetail(name, args))
      const r = await session.call(name, split.args)
      return expectOk(shaper.shape(r, split.args, split.view).result).value
    }
    const { planId, partId } = await buildSmallPlan(call)
    await call('design.drilling.add', { partId, center: ['10', '50'], diameter: '5' })
    await call('design.profile.add', {
      partId,
      shape: { kind: 'rectangle', center: ['50', '30'], length: '80', width: '45' },
      side: 'outside',
    })
    const check = async () => {
      PlanGetSummarySchema.parse(await call('plan.get', { planId }))
      return PlanOperationListSummarySchema.parse(await call('plan.operation.list', { planId }))
    }
    const { operations } = await check()
    const pocket = operations.find((o) => o.kind === 'pocket')!
    await call('plan.operation.update', {
      planId,
      planOperationId: pocket.id,
      stickout: '30',
      passes: [{ id: pocket.passes[0], feeds: { overrides: { feedRate: '700' } } }],
    })
    const { jobId } = (await call('plan.toolpath.generate', { planId })) as { jobId: string }
    await call('job.wait', { jobId, timeoutSeconds: 60 })
    const after = (await check()).operations.find((o) => o.id === pocket.id)!
    expect(after).toMatchObject({
      tool: 'Flat 6',
      stickout: 30,
      stickoutSource: 'set',
      feeds: { feedRate: 700 },
      entered: ['feedRate'],
    })
    const full = (await call('plan.operation.list', { planId, detail: 'full' })) as {
      operations: { id: string; feeds: { feedRate: object }; levels: unknown[] }[]
    }
    expect(full.operations.find((o) => o.id === pocket.id)!.feeds.feedRate).toMatchObject({
      value: 700,
      source: 'override',
    })
    // the full list was the default (AI14: 27,000 characters for 10 operations)
    const size = (v: unknown) => JSON.stringify(v).length
    const summary = size(await call('plan.operation.list', { planId }))
    expect(summary).toBeLessThan(size(full) / 3)
  })
})
