// Hardening DF205, DF986, DF997: the probe tone and its mute
// (docs/modes/run-probing.md#probe-tone-df205-df986)
import { act, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createProbeTone, TONE_FADE_S, TONE_MIN_S } from './probe-beep'
import { expectNoAxeViolations } from '../../test/render'
import { connectAndHome, machineGroup, renderRun } from './run-mode.fixture'
import { runStoreOf } from './run-store'

/** Web Audio's parts the tone uses, with a clock of our own and the gain's automation. */
class FakeContext {
  static all: FakeContext[] = []
  state = 'running'
  currentTime = 1
  destination = {}
  oscillators: { playing: boolean }[] = []
  events: { value: number; at: number }[] = []
  resume = () => Promise.resolve()
  closed = false
  constructor() {
    FakeContext.all.push(this)
  }
  close() {
    this.closed = true
    return Promise.resolve()
  }
  createOscillator() {
    const o = { playing: false }
    this.oscillators.push(o)
    return {
      type: '',
      frequency: { value: 0 },
      connect: (n: unknown) => n,
      disconnect: () => undefined,
      start: () => void (o.playing = true),
      stop: () => void (o.playing = false),
    }
  }
  createGain() {
    const { events } = this
    const add = (value: number, at: number) => void events.push({ value, at })
    return {
      connect: (n: unknown) => n,
      disconnect: () => undefined,
      gain: {
        value: 0,
        setValueAtTime: add,
        linearRampToValueAtTime: add,
        cancelScheduledValues: (t: number) => {
          this.events.splice(0, events.length, ...events.filter((e) => e.at < t))
        },
      },
    }
  }
  /** The time of the scheduled silence; undefined: none, it goes on. */
  get silentAt() {
    const last = this.events.at(-1)
    return last?.value === 0 ? last.at : undefined
  }
  get playing() {
    return this.oscillators.filter((o) => o.playing).length
  }
}
const Ctor = FakeContext as unknown as new () => AudioContext

describe('createProbeTone', () => {
  beforeEach(() => {
    FakeContext.all = []
    vi.useFakeTimers()
  })
  afterEach(() => void vi.useRealTimers())

  it('sounds as long as the contact lasts, then fades and stops', () => {
    const tone = createProbeTone(Ctor)
    tone.on()
    const ctx = FakeContext.all[0]!
    ctx.currentTime = 6
    vi.advanceTimersByTime(5000)
    tone.on()
    expect(ctx.playing).toBe(1)
    expect(ctx.silentAt).toBeUndefined()
    tone.off()
    expect(ctx.silentAt).toBeCloseTo(6 + TONE_FADE_S)
    vi.advanceTimersByTime(100)
    expect(ctx.playing).toBe(0)
    expect(ctx.oscillators).toHaveLength(1)
  })

  it('a short touch sounds at least 100 ms', () => {
    const tone = createProbeTone(Ctor)
    tone.on()
    const ctx = FakeContext.all[0]!
    ctx.currentTime = 1.02
    tone.off()
    tone.off()
    expect(TONE_MIN_S).toBe(0.1)
    expect(ctx.silentAt).toBeCloseTo(1 + TONE_MIN_S + TONE_FADE_S)
    vi.advanceTimersByTime(80)
    expect(ctx.playing).toBe(1)
    vi.advanceTimersByTime(60)
    expect(ctx.playing).toBe(0)
  })

  it('a chattering input holds one oscillator', () => {
    const tone = createProbeTone(Ctor)
    for (let i = 0; i < 50; i++) {
      tone.on()
      tone.off()
      vi.advanceTimersByTime(5)
      FakeContext.all[0]!.currentTime += 0.005
    }
    const ctx = FakeContext.all[0]!
    expect(FakeContext.all).toHaveLength(1)
    expect(ctx.oscillators).toHaveLength(1)
    expect(ctx.playing).toBe(1)
    vi.advanceTimersByTime(200)
    expect(ctx.playing).toBe(0)
  })

  it('dispose is silent at once, for good; nothing without Web Audio', () => {
    const tone = createProbeTone(Ctor)
    tone.on()
    tone.dispose()
    tone.on()
    const ctx = FakeContext.all[0]!
    expect(ctx.playing).toBe(0)
    expect(ctx.closed).toBe(true)
    expect(FakeContext.all).toHaveLength(1)
    const none = createProbeTone(undefined)
    expect(() => (none.on(), none.off(), none.dispose())).not.toThrow()
  })
})

describe('useProbeBeep', () => {
  beforeEach(() => {
    FakeContext.all = []
    vi.stubGlobal('AudioContext', FakeContext)
  })
  afterEach(() => void vi.unstubAllGlobals())

  const playing = () => FakeContext.all.reduce((n, c) => n + c.playing, 0)
  const faded = () => vi.waitFor(() => expect(playing()).toBe(0))

  it('follows the input; a lost connection, a reset of the status and unmounting stop it', async () => {
    const t = await renderRun()
    await connectAndHome(t)
    expect(playing()).toBe(0)
    t.machine.push({ pins: 'P' })
    expect(playing()).toBe(1)
    t.machine.push({ state: 'Run' })
    expect(playing()).toBe(1)
    t.machine.push({ pins: '' })
    await faded()
    // a lost connection whose last report still reads touching
    t.machine.push({ pins: 'P' })
    expect(playing()).toBe(1)
    t.machine.push({ connection: { state: 'closed', timeScale: 1 } })
    await faded()
    t.machine.push({ connection: { state: 'open', target: 'virtual', timeScale: 1 } })
    expect(playing()).toBe(1)
    // a status set back, without the input
    act(() => {
      const run = runStoreOf(t.bridge)
      const { pins: _pins, ...status } = run.getState().status
      run.setState({ status })
    })
    await faded()
    t.machine.push({ pins: 'P' })
    expect(playing()).toBe(1)
    act(() => t.unmount())
    expect(playing()).toBe(0)
  })

  it('DF997: a mute silences an input stuck closed until it reads open', async () => {
    const t = await renderRun()
    await connectAndHome(t)
    const mute = () => within(machineGroup()!).queryByRole('button', { name: 'Mute probe tone' })
    expect(mute()).toBeNull()
    t.machine.push({ pins: 'P' })
    expect(playing()).toBe(1)
    expect(mute()).toHaveAttribute('aria-pressed', 'false')
    await expectNoAxeViolations(machineGroup()!)
    await t.user.click(mute()!)
    await faded()
    expect(mute()).toHaveAttribute('aria-pressed', 'true')
    expect(t.bridge.settingsPatches).toContainEqual({ probeToneMuted: true })
    // still closed: stays silent; another report changes nothing
    t.machine.push({ state: 'Idle', pins: 'P' })
    expect(playing()).toBe(0)
    // unmuted by hand: it sounds again
    await t.user.click(mute()!)
    expect(playing()).toBe(1)
    await t.user.click(mute()!)
    await faded()
    // a lost connection keeps the mute
    t.machine.push({ connection: { state: 'closed', timeScale: 1 } })
    expect(t.shell.settings.getState().settings.probeToneMuted).toBe(true)
    t.machine.push({ connection: { state: 'open', target: 'virtual', timeScale: 1 } })
    expect(playing()).toBe(0)
    // put right: the input opens, the mute ends, the next touch sounds
    t.machine.push({ pins: '' })
    expect(t.shell.settings.getState().settings.probeToneMuted).toBe(false)
    expect(mute()).toBeNull()
    t.machine.push({ pins: 'P' })
    expect(playing()).toBe(1)
    expect(screen.getByRole('button', { name: 'Mute probe tone' })).toBeVisible()
  })
})
