// Test-only: a plan's runs through the run commands on a virtual and a real-type (loopback)
// connection, started, continued and stopped as a user does (commands.air-pass.test.ts,
// commands.spindle-tool.test.ts). Not app code. Harness: commands.fixture.ts.
import { expect } from 'vitest'
import type { AppResult } from '../../shared/result'
import { expectOk } from '../../shared/testing/result'
import { setup, ui, waitFor } from './commands.fixture'
import { prepareWorkZero } from './commands'
import type { RunJournal } from './journal'
import { anywayWord } from './zero-level'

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
  for (const o of t.s.plan(t.planId).setups.flatMap((x) => x.operations))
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
