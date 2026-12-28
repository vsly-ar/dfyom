// DF1660: a jog whose `ok` is lost fails alone; everything else still closes the connection.
// Doc: docs/modes/run-machine.md#a-jog-without-an-answer-df1660
import { describe, expect, it } from 'vitest'
import { Ok, type AppResult, type AsyncAppResult } from '../../../shared/result'
import { expectErrCode, expectOk } from '../../../shared/testing/result'
import type { LogRecord } from '../../../shared/logging'
import { createEntryLogger } from '../../../shared/logging'
import { clockTimers, VirtualClock } from '../clock'
import { isJogUnconfirmed } from '../jog-unconfirmed'
import type { ControllerTransport } from '../transport'
import type { GrblEmulator } from './emulator/emulator'
import { GrblSender, REALTIME, type SenderEvent } from './sender'
import { drive, flush, machine, until } from './sender.fixture'
import { VirtualGrblTransport } from './virtual-transport'

const JOG = '$J=G21 G91 X1 F600'

/** A link to the emulator that loses what the test says. */
class LossyLink implements ControllerTransport {
  /** Lines written, and single bytes as `0x..`. */
  readonly written: string[] = []
  /** What of a written line reaches the controller (undefined: nothing). */
  toController: (line: string) => string | undefined = (l) => l
  /** Whether a received line reaches DFYOM. */
  toApp: (line: string) => boolean = () => true
  private readonly listeners = new Set<(b: Uint8Array) => void>()
  private rx = ''

  constructor(private readonly inner: ControllerTransport) {
    inner.onData((b) => {
      const parts = (this.rx + String.fromCharCode(...b)).split('\r\n')
      this.rx = parts.pop() ?? ''
      for (const l of parts) if (this.toApp(l)) this.say(l)
    })
  }

  write(bytes: Uint8Array): AsyncAppResult<void> {
    const t = String.fromCharCode(...bytes)
    if (!t.endsWith('\n')) {
      this.written.push(`0x${bytes[0]!.toString(16)}`)
      return this.inner.write(bytes)
    }
    this.written.push(t.trimEnd())
    const sent = this.toController(t)
    if (sent === undefined) return Promise.resolve(Ok(undefined))
    return this.inner.write(Uint8Array.from(sent, (c) => c.charCodeAt(0)))
  }

  /** A line to DFYOM as if the controller sent it now. */
  say(line: string): void {
    const b = Uint8Array.from(`${line}\r\n`, (c) => c.charCodeAt(0))
    for (const l of [...this.listeners]) l(b)
  }

  onData(listener: (bytes: Uint8Array) => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  close(): AsyncAppResult<void> {
    return this.inner.close()
  }
}

async function rig(emu: GrblEmulator = machine()) {
  const clock = new VirtualClock()
  const link = new LossyLink(new VirtualGrblTransport(emu, clock))
  const logged: LogRecord[] = []
  const log = createEntryLogger({ level: 'info', write: (r) => logged.push(r) })
  const sender = new GrblSender(link, clock, { timers: clockTimers(clock), log })
  const events: SenderEvent[] = []
  sender.onEvent((e) => events.push(e))
  expectOk(await drive(clock, sender.connect()))
  /** Drops the next `ok` only. */
  const dropOk = () => {
    link.toApp = (l) => {
      if (l !== 'ok') return true
      link.toApp = () => true
      return false
    }
  }
  /** The next line never reaches the controller (or only `part` of it). */
  const cutLine = (part?: (l: string) => string) => {
    link.toController = (l) => {
      link.toController = (x) => x
      return part?.(l)
    }
  }
  const jog = (line = JOG) => sender.command(line, { jog: true })
  const wait = (ms: number) => until(clock, () => false, ms)
  const jogsWritten = () => link.written.filter((l) => l.startsWith('$J')).length
  const checking = () => link.written.filter((l) => l === '$G').length > 1 // one in the handshake
  const x = () => emu.status().mpos[0]
  return {
    clock,
    link,
    sender,
    events,
    logged,
    emu,
    dropOk,
    cutLine,
    jog,
    wait,
    jogsWritten,
    checking,
    x,
  }
}
type LostRig = Awaited<ReturnType<typeof rig>>

const expectUnconfirmed = (r: AppResult<unknown>) => {
  expectErrCode(r, 'run.state')
  expect(isJogUnconfirmed(r.unwrapErr())).toBe(true)
}
const expectLost = (r: LostRig) => {
  expect(r.sender.isConnected).toBe(false)
  expect(r.events.filter((e) => e.kind === 'connectionLost')).toHaveLength(1)
}
/** The next jog is answered by its own `ok` and moves once. */
async function expectInStep(r: LostRig) {
  expect(r.sender.isConnected).toBe(true)
  expect(r.events.filter((e) => e.kind === 'connectionLost')).toEqual([])
  const from = r.x()
  expectOk(await drive(r.clock, r.jog()))
  await r.wait(1000)
  expect(r.x()).toBeCloseTo(from + 1, 3)
  // and its answer was its own: the next line waits for the controller
  r.link.toController = () => undefined
  let answered = false
  void r.sender.command('$#').then(() => (answered = true))
  await r.wait(1000)
  expect(answered).toBe(false)
}

describe('a jog without an answer', () => {
  it('its ok lost, the jog executed: it fails alone and is not sent again', async () => {
    const r = await rig()
    r.dropOk()
    expectUnconfirmed(await drive(r.clock, r.jog()))
    expect(r.jogsWritten()).toBe(1)
    expect(r.sender.status?.mpos[0]).toBeCloseTo(1, 3)
    await expectInStep(r)
  })

  it('the line lost, the jog not executed: the position says so', async () => {
    const r = await rig()
    r.cutLine()
    expectUnconfirmed(await drive(r.clock, r.jog()))
    expect(r.sender.status?.mpos[0]).toBe(0)
    await expectInStep(r)
  })

  it('only the line end lost: the check does not start the jog the controller still holds', async () => {
    const r = await rig()
    r.cutLine((l) => l.trimEnd())
    expectUnconfirmed(await drive(r.clock, r.jog()))
    await r.wait(1000)
    expect(r.x()).toBe(0)
    await expectInStep(r)
  })

  it('a jog longer than the reply limit is waited out', async () => {
    const r = await rig()
    r.dropOk()
    const p = r.jog('$J=G21 G91 X20 F60') // 20 s
    expectUnconfirmed(await drive(r.clock, p))
    expect(r.clock.now()).toBeGreaterThan(20_000)
    expect(r.x()).toBeCloseTo(20, 3)
    await expectInStep(r)
  })

  it('several in flight and queued: none is sent after the loss', async () => {
    const r = await rig()
    r.link.toController = (l) => (l.startsWith('$J') ? undefined : l)
    const all = Array.from({ length: 9 }, () => r.jog())
    await flush()
    const written = r.jogsWritten()
    expect(written).toBeLessThan(9) // the RX buffer is full: the rest waits here
    await until(r.clock, r.checking)
    r.link.toController = (l) => l
    expectUnconfirmed(await r.jog()) // asked during the check
    expectUnconfirmed(await r.sender.command('G10 L20 P1 Z0'))
    for (const p of all) expectUnconfirmed(await drive(r.clock, p))
    await r.wait(1000)
    expect(r.jogsWritten()).toBe(written)
    expect(r.link.written).not.toContain('G10 L20 P1 Z0')
    expect(r.x()).toBe(0)
    await expectInStep(r)
  })

  for (const [when, mark] of [
    ['before the answer to $G', false],
    ['after the answer to $G', true],
  ] as const)
    it(`a late ok during the check, ${when}, is not taken for another line's`, async () => {
      const r = await rig()
      r.dropOk()
      const p = r.jog()
      if (mark) {
        let marked = false
        r.link.toApp = (l) => {
          if (l === 'ok' && !marked) {
            r.link.toApp = (n) => {
              if (n !== 'ok') return true
              r.link.toApp = () => true
              r.clock.schedule(r.clock.now() + 50, () => r.link.say('ok'))
              return true
            }
            marked = true
            return false
          }
          return true
        }
        await until(r.clock, r.checking)
      } else {
        await until(r.clock, r.checking)
        r.link.say('ok')
      }
      expectUnconfirmed(await drive(r.clock, p))
      expect(r.logged.map((l) => l.msg)).toContain('late answer to a jog')
      await expectInStep(r)
    })

  it('a late ok after the check is dropped', async () => {
    const r = await rig()
    r.dropOk()
    expectUnconfirmed(await drive(r.clock, r.jog()))
    r.link.say('ok')
    await expectInStep(r)
  })

  it('a jog the controller starts during the check is cancelled', async () => {
    const r = await rig()
    let held: string | undefined
    r.link.toController = (l) => {
      if (l.startsWith('$J')) {
        held = l
        return undefined
      }
      const both = `${held ?? ''}${l}`
      r.link.toController = (x) => x
      return both
    }
    expectUnconfirmed(await drive(r.clock, r.jog('$J=G21 G91 X200 F2700')))
    expect(r.link.written).toContain(`0x${REALTIME.jogCancel.toString(16)}`)
    expect(r.x()).toBeLessThan(15)
    const at = r.x()
    await r.wait(2000)
    expect(r.x()).toBe(at)
    await expectInStep(r)
  })

  it('logs the line, the bytes in flight and what went over the wire around it', async () => {
    const r = await rig()
    r.dropOk()
    expectUnconfirmed(await drive(r.clock, r.jog('$J=G21 G91 X9 F600')))
    const entry = r.logged.find((l) => l.msg === 'acknowledgement missing') as
      { line?: string; bytes?: number; wire?: string[] } | undefined
    expect(entry).toMatchObject({
      line: '$J=G21 G91 X9 F600',
      bytes: JOG.length + 1,
      recover: true,
    })
    expect(entry?.wire).toContain('0 > $J=G21 G91 X9 F600')
    expect(entry?.wire?.some((w) => w.endsWith('> 0x3f'))).toBe(true)
    expect(entry?.wire?.some((w) => w.includes('< <Jog|'))).toBe(true)
  })

  it('logs whether the machine moved: the `ok` was lost, or the line never arrived', async () => {
    const missing = (r: LostRig) => r.logged.find((l) => l.msg === 'acknowledgement missing')
    const lost = await rig()
    await lost.wait(1000)
    lost.dropOk()
    expectUnconfirmed(await drive(lost.clock, lost.jog()))
    expect(missing(lost)).toMatchObject({ motion: 'moved', sentFrom: [0, 0, 0], mpos: [1, 0, 0] })

    // nothing of it, or all but its line end: the controller answers that one with `$G`
    for (const part of [undefined, (l: string) => l.trimEnd()]) {
      const r = await rig()
      await r.wait(1000)
      r.cutLine(part)
      expectUnconfirmed(await drive(r.clock, r.jog()))
      expect(missing(r)).toMatchObject({ motion: 'still', mpos: [0, 0, 0] })
      expect(r.logged.some((l) => l.msg === 'late answer to a jog')).toBe(part !== undefined)
    }
  })

  it('logs no guess when the jog before it may have moved the machine', async () => {
    const r = await rig()
    await r.wait(1000)
    expectOk(await drive(r.clock, r.jog()))
    r.cutLine()
    expectUnconfirmed(await drive(r.clock, r.jog()))
    const entry = r.logged.find((l) => l.msg === 'acknowledgement missing')
    expect(entry).toMatchObject({ motion: 'unknown' })
  })

  it('logs how many reports came damaged', async () => {
    const r = await rig()
    r.link.say('<Idle|MPos:0.0')
    r.link.say('0,0.000,0.000|FS:0,0>')
    r.dropOk()
    expectUnconfirmed(await drive(r.clock, r.jog()))
    const entry = r.logged.find((l) => l.msg === 'acknowledgement missing')
    expect(entry).toMatchObject({ damagedReports: 2 })
  })
})

describe('what still closes the connection', () => {
  it('no answer to the check, though reports come', async () => {
    const r = await rig()
    r.link.toController = () => undefined
    expectErrCode(await drive(r.clock, r.jog()), 'machine.connection')
    expectLost(r)
  })

  it('a controller that is dead, before the check or in it', async () => {
    for (const inCheck of [false, true]) {
      const r = await rig()
      r.dropOk()
      const p = r.jog()
      if (inCheck) await until(r.clock, r.checking)
      r.emu.setSilent(true)
      expectErrCode(await drive(r.clock, p), 'machine.connection')
      expectLost(r)
    }
  })

  it('a lost ok of a program line, also of a jog at its tool change', async () => {
    const r = await rig()
    r.dropOk()
    const p = r.sender.run({ lines: ['G21 G91', 'G0 X1'], sections: [] })
    expectErrCode(await drive(r.clock, p), 'machine.connection')
    expectLost(r)

    const t = await rig()
    const lines = ['G21 G90', '(DFYOM TOOL CHANGE 2: 3 mm flat)', 'M0', 'M30']
    const run = t.sender.run({ lines, sections: [] })
    await until(t.clock, () => t.sender.phase === 'toolChange')
    t.dropOk()
    expectErrCode(await drive(t.clock, t.jog()), 'machine.connection')
    expectErrCode(await run, 'machine.connection')
    expectLost(t)
  })

  for (const line of ['G38.3 Z-5 F100', 'G10 L20 P1 Z0', '$H', JOG])
    it(`a lost ok of ${line} that is not an operator's jog`, async () => {
      const r = await rig(machine({ homing: true }))
      if (line !== '$H') expectOk(await drive(r.clock, r.sender.command('$H')))
      await r.wait(500)
      r.dropOk()
      expectErrCode(await drive(r.clock, r.sender.command(line)), 'machine.connection')
      expectLost(r)
    })

  it('a jog and another line without their answers', async () => {
    const r = await rig()
    r.link.toController = (l) => (l === '$G\n' ? l : undefined)
    const jog = r.jog()
    const zero = r.sender.command('G10 L20 P1 Z0')
    expectErrCode(await drive(r.clock, jog), 'machine.connection')
    expectErrCode(await zero, 'machine.connection')
    expectLost(r)
  })
})
