// The leases of held jogs. Spec: docs/modes/run-machine.md#a-hold-is-leased-df1514
import { describe, expect, it } from 'vitest'
import { FakeTimers } from '../clock.fixture'
import { createJogLeases, JOG_LEASE_MS, JOG_RENEW_MS } from './jog-leases'

function harness() {
  const w = new FakeTimers()
  const ended: [string, boolean][] = []
  return { w, ended, leases: createJogLeases(w, (l, expired) => ended.push([l, expired])) }
}

describe('jog leases (DF1514)', () => {
  it('lives while it is renewed, and ends by itself when no renewal comes', () => {
    const { w, ended, leases } = harness()
    expect(leases.step('a', 'start')).toBe(true)
    expect(leases.take('a')).toBe(true)
    for (let i = 0; i < 40; i++) {
      w.advance(JOG_RENEW_MS)
      expect(leases.step('a', 'renew')).toBe(true)
    }
    w.advance(JOG_LEASE_MS - 1)
    expect(ended).toEqual([])
    w.advance(1)
    expect(ended).toEqual([['a', true]])
    // too late: it does not come back, and no jog goes under it
    expect(leases.step('a', 'renew')).toBe(false)
    expect(leases.take('a')).toBe(false)
    expect(w.pending).toBe(0)
  })

  it('an end cancels at once, once, and only what was sent under this lease', () => {
    const { w, ended, leases } = harness()
    leases.step('a', 'start')
    leases.step('b', 'start')
    leases.take('a')
    // no jog went under b: nothing of its own to cancel
    expect(leases.step('b', 'end')).toBe(false)
    expect(ended).toEqual([])
    expect(leases.live('a')).toBe(true)
    leases.step('a', 'end')
    leases.step('a', 'end')
    expect(ended).toEqual([['a', false]])
    expect(w.pending).toBe(0)
  })

  it('a host that was busy itself reads the waiting renewals before it judges', () => {
    const { w, ended, leases } = harness()
    leases.step('a', 'start')
    leases.take('a')
    // the deadline's timer comes 600 ms late; the renewal that waited is read right after it
    w.t = JOG_LEASE_MS + 600
    w.advance(0)
    expect(ended).toEqual([])
    expect(leases.step('a', 'renew')).toBe(true)
    w.advance(JOG_LEASE_MS - 1)
    expect(ended).toEqual([])
    // and with none waiting it ends soon after
    w.t += 600
    w.advance(50)
    expect(ended).toEqual([['a', true]])
  })
})
