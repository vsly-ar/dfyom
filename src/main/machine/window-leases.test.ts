// The leases of held jogs by window. Spec: docs/modes/run-machine.md#a-hold-is-leased-df1514
import { describe, expect, it } from 'vitest'
import type { JogLeaseStep } from '../../core/run/host/jog-leases'
import { fail, Ok } from '../../shared/result'
import { createWindowLeases, windowLease } from './window-leases'

function harness() {
  const sent: [string, JogLeaseStep][] = []
  const leases = createWindowLeases((lease, step) => {
    sent.push([lease, step])
    return Promise.resolve(Ok(step !== 'end'))
  })
  return { sent, leases }
}

describe('window leases (DF1514)', () => {
  it('a window that is gone ends its own holds, once, and no other window’s', async () => {
    const { sent, leases } = harness()
    expect(await leases.step(1, 'x', 'start')).toBe(true)
    await leases.step(2, 'x', 'start')
    sent.length = 0
    leases.gone(1)
    leases.gone(1)
    expect(sent).toEqual([['1:x', 'end']])
  })

  it('a hold already released is not ended again', async () => {
    const { sent, leases } = harness()
    await leases.step(1, 'x', 'start')
    expect(await leases.step(1, 'x', 'end')).toBe(false)
    sent.length = 0
    leases.gone(1)
    expect(sent).toEqual([])
  })

  it('malformed steps are not sent; without a connection the answer is unknown, not ended', async () => {
    const { sent, leases } = harness()
    expect(await leases.step(1, 7, 'start')).toBeNull()
    expect(await leases.step(1, '', 'start')).toBeNull()
    expect(await leases.step(1, 'x', 'stop')).toBeNull()
    expect(sent).toEqual([])
    expect(windowLease(3, 'x'.repeat(101))).toBeUndefined()
    const off = createWindowLeases(() =>
      Promise.resolve(fail('run.notConnected', 'no machine connection', { where: 'test' })),
    )
    expect(await off.step(1, 'x', 'renew')).toBeNull()
  })
})
