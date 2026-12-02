// The emulator's stop switches at machine positions (hardening DF221): `Pn:` while the machine is
// at or beyond one, both ends of an axis on its one pin, the physical position (lost steps move
// the machine, not the switch), a hard limit with `$21=1` at the report after it closed.
// Spec: docs/architecture/grbl.md#fault-injection
import { describe, expect, it } from 'vitest'
import { emulator, send, settle, statusOf } from '../emulator.fixture'

const pins = (s: string) => /\|Pn:([A-Z]+)/.exec(s)?.[1]

describe('emulator stop switches (DF221)', () => {
  it('reports the pin at either end of the axis, none between', () => {
    const emu = emulator({ limitSwitches: { x: { min: -100, max: 0 } } })
    send(emu, '$J=G21 G53 X-50 F6000\n')
    settle(emu)
    expect(pins(statusOf(emu))).toBeUndefined()
    send(emu, '$J=G21 G53 X-100.5 F6000\n')
    settle(emu)
    expect(pins(statusOf(emu))).toBe('X')
    send(emu, '$J=G21 G53 X-60 F6000\n')
    settle(emu)
    expect(pins(statusOf(emu))).toBeUndefined()
    // MPos 0, where the emulator starts with homing off: the + end's switch
    send(emu, '$J=G21 G53 X0 F6000\n')
    settle(emu)
    expect(pins(statusOf(emu))).toBe('X')
  })

  it('follows the physical position: lost steps move the machine past the switch', () => {
    const emu = emulator({ limitSwitches: { y: { min: -100 } } })
    send(emu, '$J=G21 G53 Y-99.5 F6000\n')
    settle(emu)
    expect(pins(statusOf(emu))).toBeUndefined()
    emu.loseSteps('y', -1)
    expect(pins(statusOf(emu))).toBe('Y')
  })

  it('raises the hard limit at the next report with $21=1', () => {
    const emu = emulator({ settings: { 21: 1 }, limitSwitches: { x: { min: -100 } } })
    send(emu, '$J=G21 G53 X-150 F6000\n')
    settle(emu)
    const out = send(emu, '?')
    expect(out).toContain('ALARM:1')
    // critical: no report until the reset
    expect(out.some((l) => l.startsWith('<'))).toBe(false)
    send(emu, '\x18')
    // the switch is still pressed after the reset: GRBL's check at init locks
    expect(statusOf(emu)).toMatch(/^<Alarm/)
  })
})
