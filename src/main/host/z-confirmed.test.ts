// The app host tells the machine of every change of an open project's plans, so that a confirmed Z0
// (DF1675) does not outlive the plan it was confirmed for, nor the project.
// Doc: docs/modes/run.md#z0-confirmed-df1675
import { afterEach, describe, expect, it } from 'vitest'
import type { ProjectDoc } from '../../core/project/document'
import { runPlanHash } from '../../core/run/plan-hash'
import { closedStatus, type MachineService, type RunStatus } from '../../core/run/service'
import { expectOk } from '../../shared/testing/result'
import { nodeFiles } from '../workers/files'
import { buildSmallPlan, tempDir, testHost } from './host.fixture'

const cleanups: (() => unknown)[] = []
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c()
})

describe('a confirmed Z0 and the plan', () => {
  it('a plan edit, an undo of it, a removed plan and a closed project are told', async () => {
    const told: [string, string | undefined][] = []
    const live: { zConfirmed?: RunStatus['zConfirmed'] } = {}
    const machine = {
      target: undefined,
      status: () => ({ ...closedStatus(), ...live }),
      onStatus: () => () => undefined,
      planNow: (planId: string, hash: string | undefined) => void told.push([planId, hash]),
    } as unknown as MachineService
    const dir = tempDir()
    cleanups.push(dir.cleanup)
    const host = await testHost(dir.dir, { files: nodeFiles, machine })
    cleanups.push(() => host.shutdown())
    const session = host.openSession({ kind: 'ui', id: 'window-1' })
    const call = async (name: string, args: object = {}) =>
      expectOk((await session.call(name, args)).result).value
    const { key, planId } = await buildSmallPlan(call)
    const doc = (): ProjectDoc => host.project(key).unwrap().doc
    const setupId = doc().plans[planId]!.setups[0]!.id
    const hash = () => runPlanHash(doc().plans[planId]!, setupId)
    // nothing confirmed: nothing is told
    expect(told).toEqual([])

    live.zConfirmed = { tool: { key: 'k', name: 'Flat 6' }, planId, setupId }
    const before = hash()
    const planOperationId = doc().plans[planId]!.setups[0]!.operations[0]!.id
    await call('plan.operation.update', {
      planId,
      planOperationId,
      passes: [{ feeds: { overrides: { feedRate: '321' } } }],
    })
    expect(hash()).not.toBe(before)
    expect(told.at(-1)).toEqual([planId, hash()])
    await call('history.undo')
    expect(told.at(-1)).toEqual([planId, hash()])
    await call('plan.remove', { planId, confirm: true })
    expect(told.at(-1)).toEqual([planId, undefined])

    // removed as the first action after it was confirmed
    live.zConfirmed = undefined
    await call('history.undo')
    live.zConfirmed = { tool: { key: 'k', name: 'Flat 6' }, planId, setupId }
    const first = told.length
    await call('plan.remove', { planId, confirm: true })
    expect(told.slice(first)).toEqual([[planId, undefined]])

    await call('history.undo')
    const n = told.length
    await call('project.close', { confirm: true })
    expect(told.length).toBeGreaterThan(n)
    expect(told.at(-1)).toEqual([planId, undefined])
  })
})
