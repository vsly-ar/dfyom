// The virtual machine's motion budget, outside `npm run check` (`npm run perf`): a huge arc's
// chords run in linear time (≈ 0.07 s idle). Spec: docs/architecture/grbl.md#motion-timing,
// docs/conventions/testing.md (wall-clock budgets live in perf files only).
import { describe, expect, it } from 'vitest'
import { emulator, send, settle } from '../emulator.fixture'

describe('emulator motion budget', () => {
  it('executes an arc of ~22 000 chords in linear time', () => {
    const emu = emulator({ settings: { 12: 0.001, 120: 1e6, 121: 1e6 }, trace: false })
    const start = Date.now()
    send(emu, 'G2 X0 Y0 I100000 J0 F6000\n')
    settle(emu, 1e12)
    expect(Date.now() - start).toBeLessThan(2000)
    expect(emu.status()).toMatchObject({ state: 'Idle', plannerFree: 15 })
  })
})
