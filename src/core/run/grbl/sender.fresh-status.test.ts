// DF1658: a status asked for while the regular poll is unanswered comes one round trip after that
// answer, not at the next poll. Spec: docs/modes/run.md#how-far-past-a-switch-df1658
import { describe, expect, it } from 'vitest'
import { expectOk } from '../../../shared/testing/result'
import { clockTimers, VirtualClock } from '../clock'
import { isJogUnconfirmed } from '../jog-unconfirmed'
import { SEEK_POLL_MS } from '../work-area'
import type { GrblEmulator } from './emulator/emulator'
import { GrblSender, type SenderEvent } from './sender'
import { drive, machine, SlowLink, until } from './sender.fixture'
import { VirtualGrblTransport } from './virtual-transport'

/** A slow round trip on the link (ms). */
const ROUND_TRIP = 25

async function rig(emu: GrblEmulator = machine(), lagMs = ROUND_TRIP) {
  const clock = new VirtualClock()
  const link = new SlowLink(new VirtualGrblTransport(emu, clock), clock)
  const sender = new GrblSender(link, clock, { timers: clockTimers(clock) })
  const events: SenderEvent[] = []
  sender.onEvent((e) => events.push(e))
  expectOk(await drive(clock, sender.connect()))
  link.lagMs = lagMs
  const wait = (ms: number) => until(clock, () => false, ms)
  const asked = () => link.written.filter((w) => w.text === '?').length
  /** Until the regular poll has just been written: its answer is on the way. */
  const pollOut = async () => {
    await wait(lagMs + 1)
    const n = asked()
    expect(await until(clock, () => asked() > n, 1000)).toBe(true)
  }
  return { clock, link, sender, events, emu, wait, asked, pollOut }
}

describe('a fresh status with a poll unanswered (DF1658)', () => {
  it('comes a round trip after the outstanding answer, which does not count', async () => {
    const r = await rig()
    expectOk(await drive(r.clock, r.sender.command('$J=G21 G91 X100 F3000')))
    await r.pollOut()
    const asked = r.asked()
    await r.wait(10)
    const from = r.clock.now()
    const s = await drive(r.clock, r.sender.freshStatus())
    expect(r.clock.now() - from).toBeLessThanOrEqual(2 * ROUND_TRIP)
    expect(r.asked()).toBe(asked + 1)
    expect(r.link.mostOpen).toBe(1)
    // the position is one of after the request: 15 ms on at 50 mm/s from the poll's answer
    const late = r.emu.status().mpos[0] - (s?.mpos[0] ?? 0)
    expect(late).toBeLessThanOrEqual((50 * ROUND_TRIP) / 1000 + 0.05)
  })

  it('several at once share one `?`', async () => {
    const r = await rig()
    await r.pollOut()
    const asked = r.asked()
    const three = [1, 2, 3].map(() => r.sender.freshStatus())
    expect((await drive(r.clock, Promise.all(three))).map((s) => s?.state)).toEqual([
      'Idle',
      'Idle',
      'Idle',
    ])
    expect(r.asked()).toBe(asked + 1)
    expect(r.link.mostOpen).toBe(1)
  })

  it('a closing switch is seen in time wherever the regular poll falls', async () => {
    let worst = 0
    for (let phase = 0; phase < 200; phase += 5) {
      const r = await rig()
      await r.pollOut()
      await r.wait(phase)
      // closed right after a report was taken
      const first = r.sender.freshStatus()
      await until(r.clock, () => r.link.written.at(-1)?.text === '?', 1000)
      r.link.inner.controllerSide((e) => e.setLimitPin('x', true))
      const closedAt = r.clock.now()
      let s = await drive(r.clock, first)
      while (s?.pins?.includes('X') !== true) {
        await r.wait(SEEK_POLL_MS)
        s = await drive(r.clock, r.sender.freshStatus())
      }
      worst = Math.max(worst, r.clock.now() - closedAt)
      expect(r.link.mostOpen).toBe(1)
    }
    expect(worst).toBeLessThanOrEqual(SEEK_POLL_MS + 3 * ROUND_TRIP)
  })

  it('while a program streams: it runs through, one `?` at a time', async () => {
    const r = await rig()
    let ended = false
    const lines = Array.from({ length: 60 }, (_, i) => `G1 X${(i % 7) + 1} F3000`)
    const run = r.sender.run({ lines, sections: [] })
    void run.then(() => (ended = true))
    while (!ended) {
      expect(await drive(r.clock, r.sender.freshStatus())).toBeDefined()
      await r.wait(SEEK_POLL_MS)
    }
    expect(expectOk(await run).lines).toBe(60)
    expect(r.link.mostOpen).toBe(1)
  })

  it('while a lost jog is checked with `$G` (DF1660): the jog still fails alone', async () => {
    const r = await rig()
    let dropped = false
    r.link.keep = (l) => dropped || l !== 'ok' || !(dropped = true)
    const jog = r.sender.command('$J=G21 G91 X1 F600', { jog: true })
    let ended = false
    void jog.then(() => (ended = true))
    while (!ended) {
      await drive(r.clock, r.sender.freshStatus())
      await r.wait(SEEK_POLL_MS)
    }
    const e = (await jog).unwrapErr()
    expect(isJogUnconfirmed(e)).toBe(true)
    expect(r.sender.isConnected).toBe(true)
    expect(r.link.mostOpen).toBe(1)
    expectOk(await drive(r.clock, r.sender.command('$J=G21 G91 X1 F600', { jog: true })))
  })
})
