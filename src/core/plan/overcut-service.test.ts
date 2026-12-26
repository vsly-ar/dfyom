// The kept answers of the overcut check (docs/architecture/stock-model.md#overcut-check).
import { describe, expect, it } from 'vitest'
import { fail, Ok, type AppResult } from '../../shared/result'
import { expectErrCode, expectOk } from '../../shared/testing/result'
import type { OvercutInput, OvercutResult } from '../stock/overcut'
import { createOvercutService, type OvercutAsk } from './overcut-service'

const CLEAN: OvercutResult = { cell: 0.1, overcuts: [] }

function setup() {
  const runs: { signal: AbortSignal; end: (r: AppResult<OvercutResult>) => void }[] = []
  const service = createOvercutService(
    (_, signal) =>
      new Promise((end) => {
        runs.push({ signal, end })
      }),
  )
  const ask = (key: string, slot = 's'): OvercutAsk => ({
    slot,
    key,
    input: () => Ok({} as OvercutInput),
  })
  return { runs, service, ask, on: () => new AbortController() }
}

describe('createOvercutService', () => {
  it('measures one question once, for the list and whoever waits', async () => {
    const { runs, service, ask, on } = setup()
    expect(service.peek(ask('a'))).toEqual({ state: 'pending' })
    const waited = service.wait(ask('a'), on().signal)
    expect(runs).toHaveLength(1)
    runs[0]!.end(Ok(CLEAN))
    expect(expectOk(await waited)).toEqual(CLEAN)
    expect(service.peek(ask('a'))).toEqual({ state: 'ready', value: CLEAN })
    expect(runs).toHaveLength(1)
  })

  it('a newer question of the setup ends one nobody waits for, no other', () => {
    const { runs, service, ask, on } = setup()
    service.peek(ask('a'))
    service.peek(ask('b', 'other'))
    void service.wait(ask('c'), on().signal)
    service.peek(ask('d'))
    expect(runs.map((r) => r.signal.aborted)).toEqual([true, false, false, false])
  })

  it('goes on while one of two still waits; a cancelled one is asked again', async () => {
    const { runs, service, ask, on } = setup()
    const [a, b] = [on(), on()]
    const first = service.wait(ask('a'), a.signal)
    const second = service.wait(ask('a'), b.signal)
    a.abort()
    expectErrCode(await first, 'op.aborted')
    expect(runs[0]!.signal.aborted).toBe(false)
    b.abort()
    expectErrCode(await second, 'op.aborted')
    expect(runs[0]!.signal.aborted).toBe(true)
    expect(service.peek(ask('a'))).toEqual({ state: 'pending' })
    expect(runs).toHaveLength(2)
  })

  it('keeps a failure for the list; whoever waits measures again', async () => {
    const { runs, service, ask, on } = setup()
    const waited = service.wait(ask('a'), on().signal)
    runs[0]!.end(fail('op.timeout', 'too long'))
    expectErrCode(await waited, 'op.timeout')
    expect(service.peek(ask('a')).state).toBe('failed')
    expect(runs).toHaveLength(1)
    const again = service.wait(ask('a'), on().signal)
    expect(runs).toHaveLength(2)
    runs[1]!.end(Ok(CLEAN))
    expect(expectOk(await again)).toEqual(CLEAN)
    expect(service.peek(ask('a')).state).toBe('ready')
  })
})
