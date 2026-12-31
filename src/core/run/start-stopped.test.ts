// @module-tag heavy
// A start that is stopped before its first line sends nothing (DF1731): every stop, at every moment
// between the click on Start and the first line, for every kind of run. On the loopback controller,
// never a real port. Spec: docs/modes/run.md#stopped-before-its-first-line-df1731
import { afterEach, describe, expect, it } from 'vitest'
import type { AppResult } from '../../shared/result'
import { expectOk } from '../../shared/testing/result'
import { testStock } from '../design/design.fixture'
import { laserPlan } from '../plan/laser-marks.fixture'
import { planSetup } from '../plan/plan.fixture'
import { closeClients, setup, sleep, ui, waitFor } from './commands.fixture'
import { connect, home, kept, part, PATH, type T } from './commands.run.fixture'
import type { Settings } from './grbl/emulator/settings'
import { notStarted } from './not-started'

afterEach(closeClients)

const FILE = '/files/part.nc'
const FILE_LINES = ['G21 G90', 'M3 S8000', 'G4 P1', 'G0 Z5', 'G0 X10', 'G1 X40 F300', 'M30']
const files = new Map([[FILE, FILE_LINES.join('\n')]])

/** One kind of run: its connection, ready to start, and its start command. */
interface Kind {
  readonly name: string
  readonly make: () => Promise<{ t: T; start: readonly [string, object] }>
}

async function connected() {
  const t = await part(kept(), false, false, true, files)
  await connect(t, 'serial')
  return t
}

const KINDS: readonly Kind[] = [
  {
    name: 'plan',
    make: async () => {
      const t = await connected()
      return { t, start: ['run.job.start', { planId: t.planId }] }
    },
  },
  {
    name: 'file',
    make: async () => ({ t: await connected(), start: ['run.job.start', { file: FILE }] }),
  },
  {
    name: 'quick cut',
    make: async () => {
      const tool = { diameter: 6, name: 'Flat 6' }
      const feeds = { spindleSpeed: 8000, feedRate: 600, plungeRate: 200 }
      const cut = { kind: 'drill', tool, ...feeds, at: [10, 10], depth: 1 }
      return {
        t: await connected(),
        start: ['run.quickCut.start', { cut: { ...cut, method: 'peck', peck: 2 } }],
      }
    },
  },
  {
    name: 'calibration cut',
    make: async () => {
      // room beside the test part
      const s = await planSetup({ stock: { ...testStock(), length: '180' } })
      const planId = await s.create({ machineLibraryItemId: s.machineId })
      const t = await setup({
        made: { s, planId, machineId: s.machineId },
        serial: (settings) => ({ emulator: { settings, trace: true }, timeScale: 50 }),
      })
      await connect(t, 'serial')
      const of = { planId, test: 'dimension' }
      const free = expectOk(await t.run('run.calibration.check', of)) as { at: number[] }
      return { t, start: ['run.calibration.start', { ...of, at: free.at }] }
    },
  },
  {
    name: 'laser test',
    make: async () => {
      const made = await laserPlan({ marks: false })
      const t = await setup({
        made,
        serial: (settings) => ({ emulator: { settings, trace: true }, timeScale: 50 }),
      })
      const open = { target: 'serial', machineId: made.machineId, path: PATH }
      expectOk(await t.run('run.connection.open', open, ui))
      const { jobId } = expectOk(await t.run('run.machine.home', {}, ui)) as { jobId: string }
      expectOk(await t.d.job(jobId).unwrap().result)
      const values = [200, 150, 60]
      expectOk(await t.run('run.workZero.set', { axes: ['x', 'y', 'z'], values }, ui))
      return {
        t,
        start: ['run.laserTest.start', { spec: { test: 'fire' }, laserSafety: true }],
      }
    },
  },
]

const port = (t: T) => t.serial!.opened.at(-1)!

/** The lines sent since `from`, without the bytes GRBL takes in between (`?`, a hold, a reset). */
const lines = (t: T, from: number) =>
  String.fromCharCode(
    ...port(t)
      .written.slice(from)
      .filter((b) => b < 0x80 && b !== 0x18),
  )
    .replace(/[?!~]/g, '')
    .split('\n')
    .filter((l) => l !== '')

/** What the start asks before its first line, and what the app sends by itself after a restart. */
const ASKED = /^\$[G#IN$]?$/

type Stop = (t: T, jobId: Promise<string>) => unknown
const STOPS: Readonly<Record<string, Stop>> = {
  Reset: (t) => t.run('run.machine.reset', {}, ui),
  'jog cancel': (t) => t.run('run.machine.jogCancel', {}, ui),
  Stop: async (t, id) => t.run('job.abort', { jobId: await id }, ui),
  disconnect: (t) => t.run('run.connection.close', {}, ui),
  'an alarm, unlocked at once': async (t) => {
    // hard limits on, as set in the controller behind the app
    const { settings } = port(t).emulator as unknown as { settings: Settings }
    settings.store(21, 1)
    port(t).limitPin('x', true)
    await waitFor(() => t.status().alarm !== undefined, 1000)
    port(t).limitPin('x', false)
    await t.run('run.machine.resetUnlock', {}, ui)
  },
  "the machine's own reset": (t) => port(t).pendant('\x18'),
  'the cable pulled': (t) => port(t).unplug(),
}
/** When the stop comes; the last two in the host's checks, the zero's being the last of them. */
const MOMENTS = ['with the click', 'preparing', '$G', '$#', '$# answered'] as const
type Moment = (typeof MOMENTS)[number]

const LAG = 15

async function stopped(t: T, start: readonly [string, object], moment: Moment, stop: Stop) {
  const from = port(t).written.length
  const p = port(t)
  p.lagMs = LAG
  let gave: unknown
  let done = false
  let began = () => {}
  const id = new Promise<string>((resolve) => {
    began = () =>
      void t.run(start[0], start[1], ui).then((r) => {
        resolve((expectOk(r) as { jobId: string }).jobId)
      })
  })
  const now = () => {
    if (done) return
    done = true
    gave = stop(t, id)
  }
  if (moment.startsWith('$'))
    p.answer = (line) => {
      if (line !== moment.slice(0, 2)) return undefined
      if (moment.endsWith('answered')) setTimeout(now, LAG - 1)
      else now()
      return undefined
    }
  began()
  if (moment === 'with the click') now()
  const jobId = await id
  if (moment === 'preparing') now()
  const { result } = t.d.job(jobId).unwrap()
  // one that ran all the same waits for the operator somewhere: said, not waited for
  let over = false
  void result.then(() => (over = true))
  await waitFor(() => over, 5000)
  if (!over) await t.run('job.abort', { jobId }, ui)
  const r = await result
  await gave
  await sleep(60)
  p.answer = undefined
  p.lagMs = 0
  return { r, done, sent: lines(t, from) }
}

/** What Run knows of the last cut, which a start that sent nothing leaves alone. */
const known = (t: T) => {
  const { lastRun, operationRecord, toolInSpindle } = t.status()
  return JSON.stringify({ lastRun, operationRecord, toolInSpindle })
}

/** The same start again goes to its first line; it is stopped there. */
async function startsAgain(t: T, start: readonly [string, object]) {
  const from = port(t).written.length
  const { jobId } = expectOk(await t.run(start[0], start[1], ui)) as { jobId: string }
  const { result } = t.d.job(jobId).unwrap()
  let over: AppResult<unknown> | undefined
  void result.then((r) => (over = r))
  await waitFor(() => over !== undefined || lines(t, from).some((l) => !ASKED.test(l)), 10_000)
  expect(over === undefined || over.isOk() ? '' : over.unwrapErr().message).toBe('')
  await t.run('job.abort', { jobId }, ui)
  await result
  expect(await waitFor(() => t.status().state === 'Idle' && t.status().job === undefined)).toBe(
    true,
  )
}

describe.each(KINDS)('$name', ({ make }) => {
  it('stopped by the operator before the first line: nothing goes out, and the next start does', async () => {
    const { t, start } = await make()
    const bad: string[] = []
    for (const name of ['Reset', 'jog cancel', 'Stop'])
      for (const moment of MOMENTS) {
        const before = known(t)
        const { r, done, sent } = await stopped(t, start, moment, STOPS[name]!)
        const at = `${name}, ${moment}`
        // a quick start may be past its preparation: the moments after it are tested by themselves
        if (!done) bad.push(`${at}: the moment never came`)
        const out = sent.filter((l) => !ASKED.test(l))
        if (out.length > 0) bad.push(`${at}: sent ${out.slice(0, 4).join(' | ')}`)
        if (r.isOk()) bad.push(`${at}: ran`)
        else {
          const e = r.unwrapErr()
          if (e.code !== 'op.aborted' || !/stopped before it started/.test(e.message))
            bad.push(`${at}: ${e.code} ${e.message}`)
          if (start[0] !== 'run.laserTest.start' && !notStarted(e.toJSON()))
            bad.push(`${at}: not said to have not started`)
        }
        if (known(t) !== before) bad.push(`${at}: noted as a run`)
        if (t.status().state !== 'Idle' || t.status().job !== undefined)
          bad.push(`${at}: left in ${t.status().state}`)
      }
    expect(bad).toEqual([])
    await startsAgain(t, start)
  }, 180_000)

  it.each([
    'disconnect',
    'an alarm, unlocked at once',
    "the machine's own reset",
    'the cable pulled',
  ])(
    '%s before the first line: nothing goes out',
    async (name) => {
      const bad: string[] = []
      for (const moment of MOMENTS) {
        const { t, start } = await make()
        const { r, sent } = await stopped(t, start, moment, STOPS[name]!)
        const out = sent.filter((l) => !ASKED.test(l) && l !== '$X' && !l.startsWith('G10 '))
        if (out.length > 0) bad.push(`${moment}: sent ${out.slice(0, 4).join(' | ')}`)
        if (r.isOk()) bad.push(`${moment}: ran`)
        t.client.close()
      }
      expect(bad).toEqual([])
    },
    180_000,
  )
})

describe('Stop passed on while the start is in flight', () => {
  const start = ['run.job.start', { file: FILE }] as const
  const abort = (t: T, jobId: string) => t.run('job.abort', { jobId }, ui)
  /** Starts the file and calls `then` with its id when `line` is written. */
  async function atLine(t: T, line: string, then: (jobId: string) => void) {
    const p = port(t)
    p.lagMs = LAG
    let id = ''
    p.answer = (l) => {
      if (l === line) {
        p.answer = undefined
        then(id)
      }
      return undefined
    }
    id = (expectOk(await t.run(start[0], start[1], ui)) as { jobId: string }).jobId
    const { result } = t.d.job(id).unwrap()
    return { id, result }
  }

  it('a start refused for another reason: its Stop does not reach the next one', async () => {
    const t = await connected()
    // Stop as the refusal is on its way, after it, and once more while the next start is checked
    for (const wait of [0, LAG - 1, LAG + 1, 2 * LAG]) {
      const { workZero } = t.status()
      const run = await atLine(t, '$G', (id) => {
        port(t).setWorkZero([workZero[0] - 5, workZero[1], workZero[2]])
        setTimeout(() => void abort(t, id), LAG + wait)
      })
      const e = (await run.result).unwrapErr()
      expect(['op.aborted', 'run.state']).toContain(e.code)
      expect(await waitFor(() => t.status().workZero[0] === workZero[0] - 5)).toBe(true)
      const next = await atLine(t, '$#', () => void abort(t, run.id))
      expect(await waitFor(() => t.status().job?.phase === 'streaming')).toBe(true)
      expectOk(await next.result)
      expect(await waitFor(() => t.status().state === 'Idle')).toBe(true)
    }
  }, 60_000)

  it.each(['$G', '$#', FILE_LINES[0]!, 'G0 X10'])(
    'Stop at %s and again after it: one clean stop, no alarm, and the next start runs',
    async (line) => {
      const t = await connected()
      for (const again of [1, LAG, 3 * LAG]) {
        const run = await atLine(t, line, (id) => {
          void abort(t, id)
          setTimeout(() => {
            void abort(t, id)
            // the second press as the host would get it, whatever the job made of it
            void t.client.controlJob(id, 'stop')
          }, again)
        })
        expect((await run.result).unwrapErr().code).toBe('op.aborted')
        await sleep(4 * LAG)
        expect(await waitFor(() => t.status().state === 'Idle')).toBe(true)
        expect(t.status().alarm).toBeUndefined()
        expect(t.status().homed).toBe(true)
        port(t).lagMs = 0
        await startsAgain(t, start)
      }
    },
    60_000,
  )

  it('Stop once the first line is out stops the run as ever', async () => {
    const t = await connected()
    for (const line of [FILE_LINES[0]!, 'G0 Z5']) {
      const run = await atLine(t, line, (id) => void abort(t, id))
      const e = (await run.result).unwrapErr()
      expect([e.code, e.message]).toEqual(['op.aborted', 'the run was stopped'])
      expect(notStarted(e.toJSON())).toBe(false)
      expect(await waitFor(() => t.status().state === 'Idle')).toBe(true)
      expect(t.status().alarm).toBeUndefined()
      expect(t.status().homed).toBe(true)
    }
  }, 60_000)
})

describe('everyday starts', () => {
  it('a file without a stop: asked and sent as before', async () => {
    const t = await connected()
    const from = port(t).written.length
    const { jobId } = expectOk(await t.run('run.job.start', { file: FILE }, ui)) as {
      jobId: string
    }
    expectOk(await t.d.job(jobId).unwrap().result)
    const sent = lines(t, from)
    expect(sent.slice(0, 2 + FILE_LINES.length)).toEqual(['$G', '$#', ...FILE_LINES])
  }, 60_000)

  it('a plan started right after a Reset, a jog cancel and a new connection: runs', async () => {
    const t = await connected()
    const start = ['run.job.start', { planId: t.planId }] as const
    for (const stop of ['run.machine.reset', 'run.machine.jogCancel']) {
      expectOk(await t.run(stop, {}, ui))
      expect(await waitFor(() => t.status().state === 'Idle')).toBe(true)
      await startsAgain(t, start)
    }
    expectOk(await t.run('run.connection.close', {}, ui))
    const open = { target: 'serial', path: PATH, planId: t.planId }
    expectOk(await t.run('run.connection.open', open, ui))
    await home(t)
    await startsAgain(t, start)
  }, 60_000)
})
