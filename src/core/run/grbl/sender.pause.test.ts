// A pause that meets a program pause: an `M0` is never passed without the operator answering its
// prompt. Spec: docs/modes/run.md#a-pause-that-meets-a-program-pause-df683
import { describe, expect, it } from 'vitest'
import { expectErrCode, expectOk } from '../../../shared/testing/result'
import { clockTimers, VirtualClock } from '../clock'
import { resumeProgram } from '../recovery'
import type { EmulatorOptions } from './emulator/emulator'
import { endPointAt } from './program-pause'
import { GrblSender, REALTIME, type PhaseChange } from './sender'
import {
  answerHandshake,
  connected,
  drive,
  flush,
  machine,
  ScriptedTransport,
  start,
  until,
  type Rig,
} from './sender.fixture'

const HEAD = 'G21 G90 G54'
const M0 = 'M0 ;Set spindle to 18000 rpm'
const PROMPT = { phase: 'programPause', message: 'Set spindle to 18000 rpm' }
/** 10 mm at 600 mm/min: 1 s of motion before the `M0`. */
const CUT = [HEAD, 'G0 Z5', 'G1 X10 F600', M0, 'G1 X20', 'M30']
const withBuffer: EmulatorOptions = { settings: { 10: 3 } }

const names = (r: Rig) => r.phases.map((p) => p.phase)
const starts = (r: Rig) => r.io.realtime.filter((b) => b === REALTIME.resume).length
const press = (r: Rig, act: (e: Rig['emu']) => void) => {
  r.emu.advanceTo(r.clock.now())
  act(r.emu)
}
/** Lets `ms` of machine time pass. */
async function wait(r: Rig, ms: number): Promise<void> {
  const end = r.clock.now() + ms
  let reached = false
  r.clock.schedule(end, () => (reached = true))
  expect(await until(r.clock, () => reached)).toBe(true)
}
const reaches = async (r: Rig, done: () => boolean) =>
  expect(await until(r.clock, done, 60_000)).toBe(true)

/** The machine at the `M0`, which no report has said yet. */
async function atPause(lines: readonly string[] = CUT, options: EmulatorOptions = {}) {
  const r = await connected(machine(options))
  const p = start(r, lines)
  await reaches(r, () => r.emu.status().state === 'Hold:0')
  expect(r.sender.phase).toBe('streaming')
  return { r, p }
}

describe('Pause within one report of reaching an M0', () => {
  it.each([
    ['after a cut', CUT],
    ['after a dwell', [HEAD, 'G4 P0.5', M0, 'G1 X5 F600', 'M30']],
    ['after a spindle start', [HEAD, 'M3 S10000', M0, 'G1 X5 F600', 'M30']],
    ['with no motion before it', [M0, 'G21 G90', 'G1 X5 F600', 'M30']],
  ])('%s: the prompt shows, Continue alone goes on', async (_name, lines) => {
    for (const options of [{}, withBuffer]) {
      const { r, p } = await atPause(lines, options)
      expectOk(r.sender.hold())
      await reaches(r, () => r.sender.phase === 'programPause')
      expect(r.phases.at(-1)).toEqual(PROMPT)
      await wait(r, 1000)
      expect(starts(r)).toBe(0)
      expectOk(r.sender.continueProgram())
      expect(expectOk(await drive(r.clock, p))).toMatchObject({ pauses: 1 })
      expect(names(r)).toEqual(['streaming', 'held', 'programPause', 'streaming', 'done'])
      expect(starts(r)).toBe(1)
    }
  })

  it('Resume before any report is refused; after it, it sends nothing and the prompt stays', async () => {
    const { r, p } = await atPause()
    expectOk(r.sender.hold())
    expectErrCode(r.sender.resume(), 'run.state')
    await reaches(r, () => r.sender.phase === 'programPause')
    expectOk(r.sender.resume())
    expect(r.sender.phase).toBe('programPause')
    expect(starts(r)).toBe(0)
    expectOk(r.sender.continueProgram())
    expectOk(await drive(r.clock, p))
  })

  it('a pause while the prompt already shows still needs Resume before Continue', async () => {
    const { r, p } = await atPause()
    await reaches(r, () => r.sender.phase === 'programPause')
    expectOk(r.sender.hold())
    expectErrCode(r.sender.continueProgram(), 'run.state')
    expectOk(r.sender.resume())
    expectOk(r.sender.continueProgram())
    expectOk(await drive(r.clock, p))
  })

  it('Stop in that state resets and sends no cycle start', async () => {
    const { r, p } = await atPause()
    expectOk(r.sender.hold())
    expectOk(await drive(r.clock, r.sender.stop()))
    expectErrCode(await drive(r.clock, p), 'op.aborted')
    expect(starts(r)).toBe(0)
    expect(r.io.realtime).toContain(REALTIME.reset)
  })
})

describe('Pause in the motion before an M0', () => {
  it.each([
    ['Bf', withBuffer, CUT],
    ['the position', {}, CUT],
    ['Bf alone (incremental program)', withBuffer, ['G21 G91', 'G1 X10 F600', M0, 'G1 X5', 'M30']],
  ])(
    'an ordinary hold by %s: Resume finishes the motion, then the M0 prompts',
    async (_n, o, l) => {
      const r = await connected(machine(o))
      const p = start(r, l)
      await reaches(r, () => r.emu.status().mpos[0] > 4)
      expectOk(r.sender.hold())
      await reaches(r, () => r.sender.status?.state === 'Hold:0')
      await wait(r, 1000)
      expect(r.sender.phase).toBe('held')
      expectOk(r.sender.resume())
      expect(r.sender.phase).toBe('streaming')
      await reaches(r, () => r.sender.phase === 'programPause')
      expect(r.emu.status().mpos[0]).toBeCloseTo(10, 3)
      expectOk(r.sender.continueProgram())
      expect(expectOk(await drive(r.clock, p))).toMatchObject({ pauses: 1 })
    },
  )

  it('not decidable (no Bf, incremental): prompts before it sends ~, and again at the M0', async () => {
    const r = await connected(machine())
    const p = start(r, ['G21 G91', 'G1 X10 F600', M0, 'G1 X5', 'M30'])
    await reaches(r, () => r.emu.status().mpos[0] > 4)
    expectOk(r.sender.hold())
    await reaches(r, () => r.sender.phase === 'programPause')
    expect(r.sender.wait).toEqual({ pause: 1 })
    expect(starts(r)).toBe(0)
    expectOk(r.sender.continueProgram())
    await reaches(r, () => r.sender.phase === 'programPause')
    expect(r.sender.wait).toEqual({ pause: 2 })
    expect(r.emu.status().mpos[0]).toBeCloseTo(10, 3)
    expectOk(r.sender.continueProgram())
    expectOk(await drive(r.clock, p))
  })
})

// DF1483: the operator jogs, touches off or sets a new zero at a tool change; the program then moves
// only Z before the spindle's `M0`, so X and Y say nothing about where that `M0` is.
describe('an M0 after a tool change', () => {
  const CHANGE = ['(DFYOM TOOL CHANGE 2: 3 mm flat)', 'M0 ;Install T2 3 mm flat, then zero Z']
  const PROGRAM = [
    HEAD,
    'G0 Z5',
    'G0 X30 Y20',
    ...CHANGE,
    'G0 Z10',
    'M3 S18000',
    M0,
    'G0 X31 Y21',
    'M30',
  ]
  const atChange: [string, readonly string[]][] = [
    ['nothing done', []],
    ['X/Y jogged', ['$J=G21G91X-15Y-10F6000']],
    ['jogged and Z zeroed', ['$J=G21G91X-15Y-10Z-3F6000', 'G21 G10 L20 P1 Z0']],
    ['X/Y zeroed', ['G21 G10 L20 P1 X0 Y0']],
  ]
  async function changed(
    commands: readonly string[],
    options: EmulatorOptions,
    lines: readonly string[] = PROGRAM,
  ) {
    const r = await connected(machine(options))
    const p = start(r, lines)
    await reaches(r, () => r.sender.phase === 'toolChange' || r.sender.phase === 'headChange')
    for (const c of commands) {
      expectOk(await drive(r.clock, r.sender.command(c)))
      await reaches(r, () => r.emu.status().state === 'Idle')
      expect((await drive(r.clock, r.sender.freshStatus()))?.state).toBe('Idle')
    }
    expectOk(r.sender.continueProgram())
    return { r, p }
  }

  it.each(atChange)('%s: the M0 prompts by itself, no hold is shown', async (_n, commands) => {
    for (const options of [{}, withBuffer]) {
      const { r, p } = await changed(commands, options)
      await reaches(r, () => r.emu.status().state === 'Hold:0')
      await wait(r, 1000)
      expect(r.phases.at(-1)).toEqual(PROMPT)
      expect(starts(r)).toBe(0)
      expectOk(r.sender.continueProgram())
      expect(expectOk(await drive(r.clock, p))).toMatchObject({ pauses: 1, toolChanges: 1 })
      expect(names(r)).not.toContain('held')
    }
  })

  it.each(atChange)('%s at a head change, or at a start at a line: it prompts', async (_n, c) => {
    const head = PROGRAM.flatMap((l) =>
      l === CHANGE[0] ? ['(DFYOM HEAD CHANGE 1: spindle)'] : l === CHANGE[1] ? [] : [l],
    )
    const body = [HEAD, 'M3 S18000', 'G0 Z5', 'G0 X30 Y20', 'G1 Z-1 F300', 'G1 X40', 'M30']
    const manual = { topZ: 20, spinUpSeconds: 3, spindleControl: 'manual' } as const
    const resumed = expectOk(resumeProgram({ lines: body, sections: [] }, 6, manual)).program.lines
    for (const lines of [head, resumed]) {
      const { r, p } = await changed(c, {}, lines)
      await reaches(r, () => r.emu.status().state === 'Hold:0')
      await wait(r, 1000)
      expect(r.phases.at(-1)).toEqual(PROMPT)
      expectOk(r.sender.continueProgram())
      expect(expectOk(await drive(r.clock, p))).toMatchObject({ pauses: 1 })
    }
  })

  it.each(atChange)('%s: a hold in the Z move before it stays a hold', async (_n, commands) => {
    const slow = PROGRAM.map((l) => (l === 'G0 Z10' ? 'G1 Z10 F300' : l))
    const { r, p } = await changed(commands, {}, slow)
    const z = r.emu.status().mpos[2]
    await reaches(r, () => r.emu.status().mpos[2] > z + 2)
    expectOk(r.sender.hold())
    await reaches(r, () => r.sender.status?.state === 'Hold:0')
    await wait(r, 1000)
    expect(r.sender.phase).toBe('held')
    expectOk(r.sender.resume())
    await reaches(r, () => r.sender.phase === 'programPause')
    expect(r.sender.status?.wpos[2]).toBeCloseTo(10, 3)
    expectOk(r.sender.continueProgram())
    expect(expectOk(await drive(r.clock, p))).toMatchObject({ pauses: 1 })
  })
})

// Every moment around the arrival at the M0, by every way to hold and every kind of evidence: a
// prompt is answered with the machine standing at the M0 (X10), not only one shown before it.
describe('the race, swept in steps around the M0', () => {
  const ways = {
    app: (r: Rig) => void expectOk(r.sender.hold()),
    button: (r: Rig) => press(r, (e) => e.pressButton('feedHold')),
    door: (r: Rig) => {
      press(r, (e) => e.setDoorPin(true))
      r.clock.schedule(r.clock.now() + 700, () => press(r, (e) => e.setDoorPin(false)))
    },
  }
  it.each([
    ['app', 'Bf', withBuffer],
    ['app', 'no Bf', {}],
    ['button', 'Bf', withBuffer],
    ['button', 'no Bf', {}],
    ['door', 'Bf', withBuffer],
    ['door', 'no Bf', {}],
  ] as const)('held by the %s, %s', async (way, _name, options) => {
    const probe = await atPause(CUT, options)
    const arrival = probe.r.clock.now()
    for (let dt = -260; dt <= 220; dt += 13) {
      const r = await connected(machine(options))
      const p = start(r, CUT)
      let ended = false
      void p.then(() => (ended = true))
      let answers = 0
      let answeredThere = false
      await reaches(r, () => r.clock.now() >= arrival + dt)
      if (r.sender.phase === 'streaming') ways[way](r)
      while (!ended) {
        await until(r.clock, () => ended || r.sender.phase !== 'streaming', 60_000)
        if (ended) break
        if (r.sender.phase === 'programPause') {
          answers++
          answeredThere ||= Math.abs(r.emu.status().mpos[0] - 10) < 1e-6
          expectOk(r.sender.continueProgram())
        } else if (r.sender.phase === 'held') {
          await wait(r, 900) // a report of the standstill, the door closed
          if (r.sender.phase === 'held') expectOk(r.sender.resume())
        }
      }
      expect(answeredThere, `${dt} ms`).toBe(true)
      expect(answers, `${dt} ms`).toBeLessThanOrEqual(2)
      expectOk(await p)
      expect(r.emu.status().mpos[0]).toBeCloseTo(20, 3)
    }
  })
})

describe("the machine's own door and buttons at an M0", () => {
  it('the door opened at the M0 before its report: Resume shows the prompt instead of ~', async () => {
    const { r, p } = await atPause()
    press(r, (e) => e.setDoorPin(true))
    await reaches(r, () => r.sender.phase === 'held')
    press(r, (e) => e.setDoorPin(false))
    await reaches(r, () => r.sender.status?.state === 'Door:0')
    expectOk(r.sender.resume())
    expect(r.phases.at(-1)).toEqual(PROMPT)
    expect(starts(r)).toBe(0)
    expectOk(r.sender.continueProgram())
    expectOk(await drive(r.clock, p))
  })

  it('the cycle-start button answers an open prompt: it closes and the run streams on', async () => {
    const { r, p } = await atPause()
    await reaches(r, () => r.sender.phase === 'programPause')
    press(r, (e) => e.pressButton('cycleStart'))
    await reaches(r, () => r.sender.phase === 'streaming')
    expect(expectOk(await drive(r.clock, p))).toMatchObject({ pauses: 1 })
    expect(starts(r)).toBe(0)
  })

  it('the cycle-start button, then the next M0 before a report: that one prompts by itself', async () => {
    const { r, p } = await atPause([HEAD, 'M0 ;first', 'G4 P0.01', 'M0 ;second', 'M30'])
    await reaches(r, () => r.sender.phase === 'programPause')
    press(r, (e) => e.pressButton('cycleStart'))
    await reaches(r, () => r.sender.wait !== undefined && r.phases.at(-1)?.message === 'second')
    expect(r.sender.wait).toEqual({ pause: 2 })
    expectOk(r.sender.continueProgram())
    expectOk(await drive(r.clock, p))
  })
})

// GRBL reads lines while a hold decelerates; the emulator does not model the merge, so by hand.
describe('an M0 GRBL merged into a hold (acknowledged without a stop of its own)', () => {
  async function scripted(lines: readonly string[]) {
    const clock = new VirtualClock()
    const t = new ScriptedTransport()
    answerHandshake(t)
    const handshake = t.onWrite
    let state = 'Idle'
    t.onWrite = (w) => {
      if (w === '?') t.reply(`<${state}|MPos:10.000,0.000,0.000|FS:0,0|WCO:0.000,0.000,0.000>\r\n`)
      else handshake?.(w)
    }
    const s = new GrblSender(t, clock, { timers: clockTimers(clock) })
    const c = s.connect()
    t.reply("\r\nGrbl 1.1h ['$' for help]\r\n")
    expectOk(await drive(clock, c))
    const phases: PhaseChange[] = []
    const run = s.run({ lines, sections: [] }, { phase: (p) => phases.push(p) })
    await flush()
    const cycleStarts = () => t.writes.filter((w) => w === '~').length
    return { clock, t, s, run, phases, cycleStarts, set: (v: string) => (state = v) }
  }

  it.each(['app', 'button'])('held by the %s: its prompt comes before ~', async (who) => {
    const x = await scripted([HEAD, 'G1 X10 F600', M0, 'G1 X20', 'M30'])
    x.t.reply('ok\r\nok\r\n')
    x.set('Run')
    await until(x.clock, () => x.s.status?.state === 'Run')
    if (who === 'app') expectOk(x.s.hold())
    x.set('Hold:1')
    await until(x.clock, () => x.s.status?.state === 'Hold:1')
    x.t.reply('ok\r\n') // the M0
    x.set('Hold:0')
    expect(await until(x.clock, () => x.s.phase === 'programPause', 1000)).toBe(true)
    expect(x.phases.at(-1)).toEqual(PROMPT)
    expect(x.cycleStarts()).toBe(0)
    expectOk(x.s.continueProgram())
    expect(x.cycleStarts()).toBe(1)
    x.set('Run')
    await until(x.clock, () => x.s.status?.state === 'Run')
    x.t.reply('ok\r\nok\r\n')
    x.set('Idle')
    expect(expectOk(await drive(x.clock, x.run))).toMatchObject({ pauses: 1 })
  })

  it('an M0 passed at the machine while it runs on is not prompted at a later hold', async () => {
    const x = await scripted([HEAD, M0, 'G1 X20 F600', 'G1 X30', 'M30'])
    x.t.reply('ok\r\nok\r\n')
    x.set('Run')
    await until(x.clock, () => x.s.status?.state === 'Run')
    expectOk(x.s.hold())
    x.set('Hold:0')
    await until(x.clock, () => x.s.status?.state === 'Hold:0')
    expectOk(x.s.resume())
    expect(x.cycleStarts()).toBe(1)
    expect(x.phases.map((p) => p.phase)).toEqual(['streaming', 'held', 'streaming'])
  })
})

describe('endPointAt', () => {
  const at = (...lines: string[]) => endPointAt(lines, lines.length - 1)
  it('takes the last absolute word of each axis, in mm', () => {
    expect(at('(x)', 'G21 G90', 'G0 X1 Y2', 'G1 Z-1.5 F100', 'G2 X3 Y4 I1 J0 ;Z9', M0)).toEqual([
      3, 4, -1.5,
    ])
    expect(at('G20 G90', 'G0 X1')[0]).toBeCloseTo(25.4)
  })
  it('leaves an axis out after G53, without units or G90', () => {
    const end = at('G21 G90', 'G0 X1 Z2', 'G53 G0 Z-5', M0)
    expect([end[0], end[2]]).toEqual([1, undefined])
    expect(at('G90', 'G0 X1')[0]).toBeUndefined()
    expect(at('G21', 'G0 X1')[0]).toBeUndefined()
  })
  it('knows only the axes moved since the operator could jog or zero (DF1483)', () => {
    const lines = ['G21 G90', 'G0 X1 Y2 Z3', '(change)', 'G0 Z4', M0]
    expect(endPointAt(lines, 4, 2)).toEqual([undefined, undefined, 4])
    expect(endPointAt(lines, 4)).toEqual([1, 2, 4])
  })
  it.each(['G91', 'G92 X0', 'G10 L20 P1 X0', 'G28', 'G55', 'G43.1 Z1', 'G93', '$H', 'X1 ?'])(
    '%s: no evidence',
    (line) => expect(at('G21 G90', 'G0 X1', line, M0)).toEqual([]),
  )
})
