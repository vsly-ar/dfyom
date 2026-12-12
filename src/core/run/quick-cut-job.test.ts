// @module-tag heavy
// Quick cuts on the virtual machine without a plan (hardening DF219): the check with and without a
// connection, the refusals before homing and without a work zero, a soft-limit finding, and a run
// of each cut to its end (in-process machine host, time scale max, headless).
// Spec: docs/modes/run-quick-cuts.md#checks-and-start
import { afterEach, describe, expect, it } from 'vitest'
import { expectErrCode, expectOk } from '../../shared/testing/result'
import type { AppResult } from '../../shared/result'
import { createDispatcher } from '../commands/dispatcher'
import { createInProcessWorkers } from '../commands/jobs'
import { createAppRegistry } from '../commands/registry'
import { fakeIds, uiSource } from '../commands/testing'
import { planSetup } from '../plan/plan.fixture'
import { createToolpathCache } from '../toolpath/cache'
import { systemTimerHost } from './clock'
import { MachineClient } from './host/client'
import { inProcessHostFactory } from './host/in-process'
import type { QuickCutSpecInput } from './quick-cuts'
import type { RunStatus } from './service'

const ui = uiSource()
const clients: MachineClient[] = []
afterEach(() => {
  for (const c of clients.splice(0)) c.close()
})

async function waitFor(cond: () => boolean, ms = 30_000): Promise<boolean> {
  const end = Date.now() + ms
  while (Date.now() < end) {
    if (cond()) return true
    await new Promise((r) => setTimeout(r, 20))
  }
  return cond()
}

async function setup() {
  const s = await planSetup({ part: false })
  const client = new MachineClient({
    factory: inProcessHostFactory({ timers: systemTimerHost }),
    logLevel: 'warn',
  })
  clients.push(client)
  const d = createDispatcher({
    registry: expectOk(createAppRegistry()),
    doc: s.d.doc,
    revision: s.d.revision,
    ids: fakeIds(),
    services: {
      workers: createInProcessWorkers(),
      library: s.library,
      toolpaths: createToolpathCache(),
      machine: client,
    },
  })
  const run = async (name: string, args: object = {}): Promise<AppResult<unknown>> =>
    (await d.dispatch(name, args, ui)).map((o) => o.value)
  const status = () => expectOk(d.query('run.status.get', {}, ui)).value as RunStatus
  const job = async (name: string, args: object) => {
    const { jobId } = expectOk(await run(name, args)) as { jobId: string }
    return d.job(jobId).unwrap().result
  }
  /** Runs a job to its end, continuing each pause (the fixture machine's spindle is manual). */
  const cutJob = async (args: object) => {
    const { jobId } = expectOk(await run('run.quickCut.start', args)) as { jobId: string }
    const result = d.job(jobId).unwrap().result
    let done = false
    void result.then(() => (done = true))
    let pauses = 0
    for (;;) {
      expect(await waitFor(() => done || status().job?.phase === 'programPause')).toBe(true)
      if (done) break
      const j = status().job!
      pauses++
      expectOk(await run('run.job.continue', { jobId, pause: j.pause! }))
      await waitFor(() => done || status().job?.line !== j.line)
    }
    return { result: await result, pauses }
  }
  return { s, d, run, status, job, cutJob }
}

const feeds = { spindleSpeed: 12000, feedRate: 1500, plungeRate: 400 }
const tool = { diameter: 6, name: 'Flat 6' }
const CUTS: QuickCutSpecInput[] = [
  {
    kind: 'surface',
    tool,
    ...feeds,
    corners: [
      [0, 0],
      [30, 20],
    ],
    depth: 1,
    stepdown: 0.5,
    stepover: 40,
    pattern: 'spiral',
    direction: 'climb',
  },
  { kind: 'drill', tool, ...feeds, at: [10, 10], depth: 4, method: 'peck', peck: 2 },
  {
    kind: 'drill',
    tool,
    ...feeds,
    at: [20, 10],
    depth: 2,
    method: 'helix',
    holeDiameter: 10,
    pitch: 1,
  },
  { kind: 'line', tool, ...feeds, from: [0, 30], to: [40, 30], depth: 2, stepdown: 1, ramp: true },
  // scratch outline SO2: a V-bit around a 40 × 30 stock, 0.1 mm deep
  {
    kind: 'outline',
    tool: { diameter: 6, name: 'V-bit 90', type: 'chamferMill', angle: 90 },
    ...feeds,
    depth: 0.1,
    paths: [
      {
        points: [
          [1.1, 1.1],
          [38.9, 1.1],
          [38.9, 28.9],
          [1.1, 28.9],
        ],
        closed: true,
      },
    ],
  },
]

interface Checked {
  lines: string[]
  summary: { safeZ: number; lines: number; seconds: number }
  findings: { rule: string }[]
  travelChecked: boolean
}

describe('run.quickCut.*', () => {
  it('checks without a connection, refuses before homing and without a work zero, then runs each cut', async () => {
    const t = await setup()
    // no connection: the program, no travel check
    const off = expectOk(await t.run('run.quickCut.check', { cut: CUTS[0] })) as Checked
    expect(off.travelChecked).toBe(false)
    expect(off.summary.safeZ).toBe(5)
    expect(off.lines.at(-1)).toBe('M30')
    // a bad spec is refused at the field
    const bad = expectErrCode(
      await t.run('run.quickCut.check', { cut: { ...CUTS[3], to: [0, 30] } }),
      'input.malformed',
    )
    expect(bad.issues[0]?.rule).toBe('zeroLength')

    expectOk(
      await t.run('run.connection.open', {
        target: 'virtual',
        machineId: t.s.machineId,
        timeScale: 'max',
      }),
    )
    expect(await waitFor(() => t.status().connection.state === 'open')).toBe(true)
    // not homed: refused before anything moves
    expectErrCode(await t.job('run.quickCut.start', { cut: CUTS[1] }), 'run.state')
    expectOk(await t.job('run.machine.home', {}))
    expect(t.status().homed).toBe(true)
    // homed, no work zero: refused
    const unset = expectErrCode(await t.job('run.quickCut.start', { cut: CUTS[1] }), 'run.state')
    expect(unset.issues[0]?.rule).toBe('zeroUnset')
    // the work zero 300 mm in from the home corner, Z0 30 mm below the top
    expectOk(await t.run('run.workZero.set', { axes: ['x', 'y', 'z'], values: [300, 300, 30] }))
    // outside the travel: a finding, and start refuses it
    const far = { ...CUTS[1], at: [400, 10] }
    const outside = expectOk(await t.run('run.quickCut.check', { cut: far })) as Checked
    expect(outside.travelChecked).toBe(true)
    expect(outside.findings.map((f) => f.rule)).toContain('softLimit')
    expectErrCode(await t.job('run.quickCut.start', { cut: far }), 'run.softLimit')

    for (const cut of CUTS) {
      const checked = expectOk(await t.run('run.quickCut.check', { cut })) as Checked
      expect(checked.findings, cut.kind).toEqual([])
      const ran = await t.cutJob({ cut })
      const summary = expectOk(ran.result) as { lines: number; toolChanges: number }
      expect(summary, cut.kind).toMatchObject({ lines: checked.lines.length, toolChanges: 0 })
      // the manual spindle's pauses: "Set spindle to 12000 rpm" and "Stop the spindle"
      expect(ran.pauses, cut.kind).toBe(2)
      expect(checked.lines).toContain('M0 ;Set spindle to 12000 rpm')
      // back at the safe height, spindle off, idle; nothing to resume
      const s = t.status()
      expect(s.state).toBe('Idle')
      expect(s.wpos[2]).toBeCloseTo(5, 2)
      expect(s.lastRun).toBeUndefined()
    }
  })

  it('lowers the safe height to the machine top at the live work zero', async () => {
    const t = await setup()
    expectOk(
      await t.run('run.connection.open', {
        target: 'virtual',
        machineId: t.s.machineId,
        timeScale: 'max',
      }),
    )
    expect(await waitFor(() => t.status().connection.state === 'open')).toBe(true)
    expectOk(await t.job('run.machine.home', {}))
    // Z0 only 3 mm below where homing leaves Z
    expectOk(await t.run('run.workZero.set', { axes: ['x', 'y', 'z'], values: [300, 300, 3] }))
    const c = expectOk(await t.run('run.quickCut.check', { cut: CUTS[1] })) as Checked & {
      warnings: { rule: string }[]
    }
    expect(c.summary.safeZ).toBeCloseTo(3, 3)
    expect(c.warnings.map((w) => w.rule)).toEqual(['safeZClamped'])
    expect(c.findings).toEqual([])
    expectOk((await t.cutJob({ cut: CUTS[1] })).result)
    expect(t.status().wpos[2]).toBeCloseTo(3, 2)
  })
})
