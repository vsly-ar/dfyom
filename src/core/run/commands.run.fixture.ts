// Test-only: a plan's runs through the run commands on a virtual and a real-type (loopback)
// connection, started, continued and stopped as a user does (commands.air-pass.test.ts,
// commands.spindle-tool.test.ts). Not app code. Harness: commands.fixture.ts.
import { expect } from 'vitest'
import type { AppResult } from '../../shared/result'
import { expectOk } from '../../shared/testing/result'
import { setup, ui, waitFor } from './commands.fixture'
import { prepareWorkZero } from './commands'
import { CutLedgerSchema, NO_CUTS, type CutLedger } from './cut-ledger'
import { RunJournalSchema, type RunJournal } from './journal'
import { launchRecord } from './launch'
import { anywayWord } from './zero-level'
import type { ToolChangeInfo } from './grbl/sender'

export const PATH = '/dev/cu.usbmodem1101'
export type T = Awaited<ReturnType<typeof setup>>
export type Target = 'serial' | 'virtual'

/** What a real connection keeps beside the status. */
export const kept = () => {
  const journal: RunJournal[] = []
  const programs: (readonly string[])[] = []
  const awake: boolean[] = []
  return {
    journal,
    programs,
    awake,
    client: {
      journal: {
        save: (j: RunJournal) => void journal.push(structuredClone(j)),
        saveProgram: (l: readonly string[]) => void programs.push(l),
      },
      keepAwake: (on: boolean) => void awake.push(on),
    },
  }
}

/**
 * Facing 1, a pocket in its floor; with `two`, a drilling with another tool. `band`: the front
 * faced only, a drilling in it and one with the facing's tool on the stock top behind it.
 */
export const part = (
  k = kept(),
  two: boolean | 'band' = false,
  bottom = false,
  gcodeSpindle = false,
  files: ReadonlyMap<string, string> = new Map(),
  /** The facing's name, whose floor other tools touch off on. */
  facingName?: string,
  /** The machine connection of another project's setup (the same app). */
  client?: T['client'],
) =>
  setup({
    gcodeSpindle,
    files,
    region2d: true,
    client: k.client,
    ...(client === undefined ? {} : { wrap: () => client }),
    serial: (settings) => ({ emulator: { settings, trace: true }, timeScale: 50 }),
    part: async (s) => {
      const band = two === 'band' ? { region: { band: { edge: 'front', width: '30' } } } : {}
      await s.run('design.facing.add', {
        partId: s.partId,
        on: 'stock.top',
        depth: '1',
        ...(facingName === undefined ? {} : { name: facingName }),
        ...band,
      })
      if (two !== 'band')
        await s.run('design.pocket.add', {
          partId: s.partId,
          shape: { kind: 'rectangle', center: ['50', '30'], length: '30', width: '24' },
          depth: '3',
        })
      if (two !== false)
        await s.run('design.drilling.add', {
          partId: s.partId,
          center: ['15', '15'],
          diameter: '6',
          bottom: 'flat',
          depth: '4',
        })
      if (two === 'band')
        await s.run('design.drilling.add', {
          partId: s.partId,
          center: ['85', '45'],
          diameter: '10',
          bottom: 'flat',
          depth: '4',
        })
      if (bottom)
        await s.run('design.facing.add', { partId: s.partId, on: 'stock.bottom', depth: '0.5' })
    },
  })

export async function home(t: T) {
  const { jobId } = expectOk(await t.run('run.machine.home', {}, ui)) as { jobId: string }
  expectOk(await t.d.job(jobId).unwrap().result)
  expect(await waitFor(() => t.status().state === 'Idle')).toBe(true)
  const wz = expectOk(prepareWorkZero(t.s.d.doc, t.planId, 'test'))
  const values = t.status().mpos.map((v, i) => v - wz[i]!)
  expectOk(await t.run('run.workZero.set', { axes: ['x', 'y', 'z'], values }, ui))
}

/** `draft`: the plan is not finalized (a simulation), so it follows the design. */
export async function connect(t: T, target: Target, draft = false) {
  // (one marked as cut in Design cannot be changed, and is not in the program)
  const { alreadyCut = [] } = t.d.doc.parts[t.s.partId]!
  const cuts = t.s
    .plan(t.planId)
    .setups.flatMap((x) => x.operations)
    .filter((o) => !o.designOperationIds.every((id) => alreadyCut.includes(id)))
  for (const o of cuts)
    expectOk(
      await t.run(
        'plan.operation.update',
        {
          planId: t.planId,
          planOperationId: o.id,
          passes: [
            { feeds: { overrides: { spindleSpeed: '3000', feedRate: '900', plungeRate: '300' } } },
          ],
        },
        ui,
      ),
    )
  for (const status of draft ? [] : ['settledDesign', 'finalized'])
    expectOk(await t.run('plan.status.set', { planId: t.planId, status }, ui))
  if (target === 'virtual') return void expectOk(await t.open({ prepare: true, timeScale: 50 }))
  await connectAgain(t)
}

/** A real connection with the plan as it is: also a second one in the same session. */
export async function connectAgain(t: T) {
  expectOk(
    await t.run('run.connection.open', { target: 'serial', path: PATH, planId: t.planId }, ui),
  )
  await home(t)
}

export interface Run {
  readonly jobId: string
  readonly result: Promise<AppResult<unknown>>
  readonly over: () => boolean
}

export async function begin(t: T, args: object): Promise<Run> {
  const of = 'file' in args ? {} : { planId: t.planId }
  const { jobId } = expectOk(await t.run('run.job.start', { ...of, ...args }, ui)) as {
    jobId: string
  }
  const { result } = t.d.job(jobId).unwrap()
  let done = false
  void result.then(() => (done = true))
  return { jobId, result, over: () => done }
}

export const waits = (t: T) => ['toolChange', 'programPause'].includes(t.status().job?.phase ?? '')

/** The operator's word that the live Z zero is right, whatever surface or tool it is of. */
export function zRight(t: T) {
  const { zeroOther, zeroTool } = t.status().job ?? {}
  return { zIsRight: true, zAnyway: anywayWord(zeroOther, zeroTool) }
}

/** Runs to the end through every wait. */
export async function finish(t: T, r: Run): Promise<AppResult<unknown>> {
  for (;;) {
    expect(await waitFor(() => r.over() || waits(t))).toBe(true)
    if (r.over()) break
    expectOk(await t.run('run.job.continue', zRight(t), ui))
    await waitFor(() => r.over() || !waits(t))
  }
  expect(await waitFor(() => t.status().job === undefined)).toBe(true)
  return r.result
}
export const run = async (t: T, args: object = {}) => finish(t, await begin(t, args))

/** Cuts the facing and stops inside the pocket. */
export async function stopInPocket(t: T): Promise<Run> {
  const cut = await begin(t, {})
  const pocket = t.s.plan(t.planId).setups.at(-1)!.operations[1]!.id
  const inPocket = () => {
    const o = t.status().job?.operation
    return o?.id === pocket && o.phase === 'running'
  }
  while (!inPocket()) {
    expect(await waitFor(() => cut.over() || inPocket() || waits(t))).toBe(true)
    expect(cut.over()).toBe(false)
    if (waits(t)) {
      expectOk(await t.run('run.job.continue', zRight(t), ui))
      await waitFor(() => !waits(t))
    }
  }
  expectOk(await t.run('job.abort', { jobId: cut.jobId }, ui))
  await cut.result
  expect(await waitFor(() => t.status().state === 'Idle' && t.status().job === undefined)).toBe(
    true,
  )
  return cut
}

/** Runs until the tool moves inside the program, past its first lines and its first tool's wait. */
export async function moving(t: T): Promise<boolean> {
  const at = () => t.status().job?.phase === 'streaming' && (t.status().job?.line ?? 0) > 25
  for (;;) {
    if (!(await waitFor(() => at() || waits(t)))) return false
    if (at()) return true
    expectOk(await t.run('run.job.continue', zRight(t), ui))
    await waitFor(() => !waits(t))
  }
}

export const check = (t: T, args: object = {}) =>
  t.run('run.job.check', { ...('file' in args ? {} : { planId: t.planId }), ...args }, ui)

export const AIR = { airPass: {} }

/**
 * The app closed and opened again: only what is on disk is left, the ledger and the run journal
 * (none: dismissed). `ledger` undefined: an older version ran.
 */
export function restart(
  t: T,
  journal: RunJournal | undefined,
  ledger: CutLedger | undefined = disk(t),
) {
  Object.assign(t.client, {
    lastRun: undefined,
    record: undefined,
    opRecord: undefined,
    ledgers: {
      serial:
        ledger === undefined ? NO_CUTS : CutLedgerSchema.parse(JSON.parse(JSON.stringify(ledger))),
      virtual: NO_CUTS,
    },
    onDisk: undefined,
    lastAbout: undefined,
    lastProgram: undefined,
  })
  if (journal === undefined) return
  const read = RunJournalSchema.parse(JSON.parse(JSON.stringify(journal)))
  const found = launchRecord({ journal: read })
  if (found !== undefined) t.client.restoreLaunch(found)
}
/** What the ledger on disk has. */
export const disk = (t: T): CutLedger => t.client.cutLedger()

/** Aborts the run, and waits until the machine is idle. */
export async function stop(t: T, r: Run) {
  expectOk(await t.run('job.abort', { jobId: r.jobId }, ui))
  await r.result
  await waitFor(() => t.status().job === undefined && t.status().state === 'Idle')
}

/** Another plan of the same part, run once on the same machine; `first`: its first setup only. */
export async function runsB(t: T, first = false): Promise<string> {
  const { machineId: machineLibraryItemId, partId } = t.s
  const { planId } = expectOk(await t.run('plan.create', { partId, machineLibraryItemId }, ui)) as {
    planId: string
  }
  for (const status of ['settledDesign', 'finalized'])
    expectOk(await t.run('plan.status.set', { planId, status }, ui))
  const setupId = t.d.doc.plans[planId]!.setups[0]!.id
  expectOk((await run(t, { planId, ...(first ? { setupId } : {}) })) as never)
  return planId
}

/** No coordinates and no "uncut" in any field of a wait; on the stock top it says to find a spot. */
export function noSpot(tc: ToolChangeInfo) {
  expect(tc.at).toBeUndefined()
  expect(tc.spot).toBeUndefined()
  expect(tc.place?.at).toBeUndefined()
  expect(tc.place?.uncut).toBeUndefined()
  expect(JSON.stringify(tc)).not.toMatch(/X-?\d|Y-?\d/)
}

/** The next wait for a tool of the run; false: it is over. */
export async function next(t: T, r: Run): Promise<boolean> {
  for (;;) {
    expect(await waitFor(() => r.over() || waits(t))).toBe(true)
    if (r.over()) return false
    if (t.status().job?.phase === 'toolChange') return true
    await goOn(t, r)
  }
}
export async function goOn(t: T, r: Run) {
  expectOk(await t.run('run.job.continue', zRight(t), ui))
  await waitFor(() => r.over() || !waits(t))
}

/** The zero `by` mm further along Y, as the operator sets it. */
export async function shift(t: T, by: number) {
  const { mpos, workZero } = t.status()
  const values = [0, mpos[1] - workZero[1] - by, 0]
  expectOk(await t.run('run.workZero.set', { axes: ['y'], values }, ui))
  expect(await waitFor(() => Math.abs(t.status().workZero[1] - workZero[1] - by) < 0.01)).toBe(true)
}
