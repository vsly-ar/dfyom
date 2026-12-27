// The leases of held jogs. Spec: docs/modes/run-machine.md#a-hold-is-leased-df1514
import { describe, expect, it } from 'vitest'
import { FakeTimers } from '../clock.fixture'
import {
  createJogLeases,
  JOG_KEY_HOLD_MS,
  JOG_LEASE_MS,
  JOG_RENEW_MS,
  type JogHoldBy,
  type JogLeaseEnd,
} from './jog-leases'

function harness() {
  const w = new FakeTimers()
  const ended: [string, JogLeaseEnd][] = []
  return { w, ended, leases: createJogLeases(w, (l, why) => ended.push([l, why])) }
}

describe('jog leases (DF1514)', () => {
  it('lives while it is renewed, and ends by itself when no renewal comes', () => {
    const { w, ended, leases } = harness()
    expect(leases.step('a', 'start', 'pointer')).toBe(true)
    expect(leases.take('a')).toBe(true)
    for (let i = 0; i < 40; i++) {
      w.advance(JOG_RENEW_MS)
      expect(leases.step('a', 'renew')).toBe(true)
    }
    w.advance(JOG_LEASE_MS - 1)
    expect(ended).toEqual([])
    w.advance(1)
    expect(ended).toEqual([['a', 'silent']])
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
    expect(ended).toEqual([['a', 'released']])
    expect(w.pending).toBe(0)
  })

  it('a host that was busy itself reads the waiting renewals before it judges', () => {
    const { w, ended, leases } = harness()
    leases.step('a', 'start', 'pointer')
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
    expect(ended).toEqual([['a', 'silent']])
  })
})

describe('a hold by key is limited (DF1513)', () => {
  /** Renews as a window does for `ms`; the last answer. */
  const renewFor = ({ w, leases }: ReturnType<typeof harness>, lease: string, ms: number) => {
    let last: unknown
    for (let t = 0; t < ms; t += JOG_RENEW_MS) {
      w.advance(JOG_RENEW_MS)
      last = leases.step(lease, 'renew')
    }
    return last
  }

  it.each([['key'], [undefined]] as [JogHoldBy | undefined][])(
    'renewed all the time, it ends after 3 s and does not start again: %s',
    (by) => {
      const h = harness()
      h.leases.step('a', 'start', by)
      h.leases.take('a')
      expect(renewFor(h, 'a', JOG_KEY_HOLD_MS - JOG_RENEW_MS)).toBe(true)
      h.w.advance(JOG_RENEW_MS - 1)
      expect(h.ended).toEqual([])
      h.w.advance(1)
      expect(h.ended).toEqual([['a', 'limit']])
      expect(h.leases.step('a', 'renew')).toBe('limit')
      expect(h.leases.step('a', 'start', 'pointer')).toBe('limit')
      expect(h.leases.take('a')).toBe(false)
      expect(h.w.pending).toBe(0)
      // released: forgotten, and nothing is cancelled again
      h.leases.step('a', 'end')
      expect(h.leases.step('a', 'renew')).toBe(false)
      expect(h.ended).toHaveLength(1)
    },
  )

  it('a second start of a running hold neither moves the limit nor lifts it', () => {
    const h = harness()
    h.leases.step('a', 'start', 'key')
    h.leases.take('a')
    renewFor(h, 'a', 2000)
    h.leases.step('a', 'start', 'pointer')
    renewFor(h, 'a', 1000)
    expect(h.ended).toEqual([['a', 'limit']])
  })

  it('a host that was busy gives the limit no grace', () => {
    const h = harness()
    h.leases.step('a', 'start', 'key')
    h.leases.take('a')
    renewFor(h, 'a', 2750)
    h.w.t += 900
    h.w.advance(0)
    expect(h.ended).toEqual([['a', 'limit']])
  })

  it('released in the same moment: cancelled once, and the next hold has its own 3 s', () => {
    for (const releaseFirst of [true, false]) {
      const h = harness()
      h.leases.step('a', 'start', 'key')
      h.leases.take('a')
      renewFor(h, 'a', 2750)
      if (releaseFirst) {
        h.w.advance(JOG_RENEW_MS - 1)
        h.leases.step('a', 'end')
        h.w.advance(1)
      } else {
        h.w.advance(JOG_RENEW_MS)
        h.leases.step('a', 'end')
      }
      expect(h.ended).toEqual([['a', releaseFirst ? 'released' : 'limit']])
      h.leases.step('b', 'start', 'key')
      h.leases.take('b')
      expect(renewFor(h, 'b', 2750)).toBe(true)
      expect(h.ended).toHaveLength(1)
      renewFor(h, 'b', 250)
      expect(h.ended).toHaveLength(2)
    }
  })
})
