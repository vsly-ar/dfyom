// Spec: docs/architecture/commands.md#kept-per-plan-record (hardening DF1212): what the store asks
// for after an edit, and what it keeps.
import { describe, expect, it, vi } from 'vitest'
import type { CallOpts, CallReply, PreloadApi } from '../../../../shared/preload-api'
import { createPlanStore } from './plan-store'

/** A main process with two operations; `tags` are their current toolpaths. */
function fakeMain(tags: Record<string, string>) {
  const calls: string[] = []
  let sent = 0
  const answer = (name: string, args: unknown, opts?: CallOpts): CallReply => {
    const ok = (value: unknown, more = {}): CallReply => ({ ok: true, value, revision: 1, ...more })
    if (name === 'plan.operation.list')
      return ok({ operations: Object.keys(tags).map((id) => ({ id })) })
    if (name !== 'plan.toolpath.get') return ok({})
    const tag = tags[(args as { planOperationId: string }).planOperationId]!
    if (opts?.toolpathTag === tag)
      return ok({ toolpath: null, stale: true }, { toolpathTag: tag, toolpathKept: true })
    sent++
    return ok({ toolpath: { made: tag }, stale: false }, { toolpathTag: tag })
  }
  const call = (name: string, args?: unknown, opts?: CallOpts) => {
    calls.push(name)
    return Promise.resolve(answer(name, args, opts))
  }
  const store = createPlanStore({ call } as unknown as Pick<PreloadApi, 'call' | 'files'>)
  return { store, calls, sent: () => sent }
}

describe('plan store loading (DF1212)', () => {
  it('receives a changed toolpath only, and keeps the others as they are', async () => {
    const tags: Record<string, string> = { a: 'tp1', b: 'tp2' }
    const main = fakeMain(tags)
    const { store } = main
    store.getState().want('r1', 'plan')
    await vi.waitFor(() => expect(store.getState().data?.toolpaths['b']).toBeDefined())
    const first = store.getState().data!
    expect(main.sent()).toBe(2)
    tags['b'] = 'tp3'
    store.getState().want('r2', 'plan')
    await vi.waitFor(() => expect(store.getState().data).not.toBe(first))
    const second = store.getState().data!
    expect(main.sent()).toBe(3)
    expect(second.toolpaths['a']!.toolpath).toBe(first.toolpaths['a']!.toolpath)
    // the rest of the answer is the new one's
    expect(second.toolpaths['a']!.stale).toBe(true)
    expect(second.toolpaths['b']!.toolpath).toEqual({ made: 'tp3' })
  })

  it('asks for no toolpath of a revision that a newer one replaced', async () => {
    const { store, calls } = fakeMain({ a: 'tp1', b: 'tp2' })
    store.getState().want('r1', 'plan')
    store.getState().want('r2', 'plan')
    store.getState().want('r3', 'plan')
    await vi.waitFor(() => expect(store.getState().data).toBeDefined())
    expect(calls.filter((c) => c === 'plan.toolpath.get')).toHaveLength(2)
  })
})

describe('generating (DF1352)', () => {
  /** `job`: what `job.get` answers; `calls`: every command sent, in order. */
  function generation(job: { value: Record<string, unknown> }) {
    const calls: string[] = []
    const call = (name: string): Promise<CallReply> => {
      calls.push(name)
      const value =
        name === 'plan.toolpath.generate'
          ? { jobId: 'j1' }
          : name === 'job.get'
            ? job.value
            : name === 'plan.operation.list'
              ? { operations: [{ id: 'a' }] }
              : {}
      return Promise.resolve({ ok: true, value, revision: 1 } as CallReply)
    }
    const store = createPlanStore({ call } as unknown as Pick<PreloadApi, 'call' | 'files'>)
    return { store, calls }
  }

  it('ends when the toolpaths are ready, with what failed, not with the compared cuts', async () => {
    const job = { value: { state: 'running', progress: { done: 1, total: 2 } } as object }
    const { store } = generation(job as { value: Record<string, unknown> })
    store.getState().want('r1', 'plan')
    const done = store.getState().generate('plan')
    await vi.waitFor(() => expect(store.getState().progress).toEqual({ done: 1, total: 2 }))
    expect(store.getState().generating).toEqual({ planId: 'plan', jobId: 'j1' })
    const error = { code: 'geometry.evaluation', message: 'no rings' }
    job.value = {
      state: 'running',
      ready: { operations: [{ planOperationId: 'a', status: 'failed', error }], trials: 'running' },
    }
    await done
    expect(store.getState().generating).toBeUndefined()
    expect(store.getState().failures).toEqual({ a: error })
  })

  it('reads the findings after the toolpaths: never toolpaths newer than their checks', async () => {
    const { store, calls } = generation({ value: {} })
    store.getState().want('r1', 'plan')
    await vi.waitFor(() => expect(store.getState().data).toBeDefined())
    expect(calls.indexOf('plan.warning.list')).toBeGreaterThan(calls.indexOf('plan.toolpath.get'))
  })
})
