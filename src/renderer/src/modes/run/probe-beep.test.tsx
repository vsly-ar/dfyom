// Hardening DF205: the probe beep (docs/modes/run-probing.md#probe-beep-df205)
import { describe, expect, it, vi } from 'vitest'
import { BEEP_GAP_MS, beepGate, createBeeper } from './probe-beep'

describe('beepGate', () => {
  it('beeps on open → touching only, at most once per gap, so a chattering input does not buzz', () => {
    const gate = beepGate()
    expect(gate(false, 0)).toBe(false)
    expect(gate(true, 10)).toBe(true)
    // still touching: no new beep
    expect(gate(true, 20)).toBe(false)
    // chatter: open, touching, open, touching within the gap
    expect(gate(false, 30)).toBe(false)
    expect(gate(true, 40)).toBe(false)
    expect(gate(false, 50)).toBe(false)
    expect(gate(true, 60)).toBe(false)
    // a new touch after the gap beeps again
    expect(gate(false, 100)).toBe(false)
    expect(gate(true, 10 + BEEP_GAP_MS)).toBe(true)
  })
})

describe('createBeeper', () => {
  it('plays a short oscillator tone; nothing without Web Audio', () => {
    const start = vi.fn()
    const stop = vi.fn()
    const param = () => ({
      value: 0,
      setValueAtTime: vi.fn(),
      exponentialRampToValueAtTime: vi.fn(),
    })
    class FakeContext {
      state = 'running'
      currentTime = 1
      destination = {}
      resume = vi.fn()
      createOscillator() {
        return { type: '', frequency: param(), connect: (n: unknown) => n, start, stop }
      }
      createGain() {
        return { gain: param(), connect: (n: unknown) => n }
      }
    }
    const beep = createBeeper(FakeContext as unknown as new () => AudioContext)
    beep()
    beep()
    expect(start).toHaveBeenCalledTimes(2)
    expect(stop.mock.calls[0]![0]).toBeLessThan(1.2)
    expect(() => createBeeper(undefined)()).not.toThrow()
  })
})
