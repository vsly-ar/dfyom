// Test-only: many runs on one piece in an order drawn from a seed (commands.floor-sequences.test.ts):
// at every wait for a tool Probe Z is asked for as it is. It may go down only in the run of a new
// piece, and what it finds there on the simulated stock must be the surface that the wait names.
// Not app code.
// Doc: docs/modes/run-operations.md#a-floor-the-run-has-cut
import { expect } from 'vitest'
import { expectOk } from '../../shared/testing/result'
import { systemTimerHost } from './clock'
import { ui, waitFor } from './commands.fixture'
import { check, connect, kept, part, waits, zRight, type T } from './commands.run.fixture'
import { CutLedgerSchema, type CutLedger } from './cut-ledger'
import type { ToolChangeInfo } from './grbl/sender'
import { programHash } from './recovery'

/** Another machine program over the places the plans' spots are at, 3 mm deep. */
const FILE = 'other.nc'
const OTHER = `G21 G90 G17 G94
M3 S3000
G0 Z5
G0 X4 Y30
G1 Z-3 F900
G1 X96
G0 Z5
G0 X50 Y4
G1 Z-3
G1 Y56
G0 Z5
M5
M30
`

export type PlanName = 'A' | 'B' | 'edited' | 'copy' | 'marked'
export type Said = 'new' | 'same' | 'cut' | undefined
export type From = 'beginning' | 'pocket' | 'line' | 'alone'
export type End = 'finish' | 'stopAtWait' | 'stopCutting' | 'lost' | 'zeroInRun'
export interface RunStep {
  readonly do: 'run'
  readonly plan: PlanName
  readonly piece: Said
  readonly from: From
  readonly end: End
  readonly jog?: boolean
  /** The user zeroes Z this far off (mm, < 0: too low) at every wait. */
  readonly off?: number
  /** With "New piece": said by mistake, the old one lies there. */
  readonly old?: true
  /** The wait (0, 1) it stops at, or in whose cut; absent: drawn. */
  readonly at?: 0 | 1
  /** The setup's index. */
  readonly setup?: number
}
export type Step =
  RunStep | { readonly do: 'file' | 'restart' | 'ledgerLost' | 'zeroMoved' | 'zeroBack' }

export interface Tally {
  waits: number
  asked: number
  probed: number
  named: number
  /** Runs that went on to a wait, and starts that were refused, by rule. */
  runs: number
  refused: Record<string, number>
  /** Starts right after a stop, refused until the machine is Idle, then made again. */
  early: number
  /** Stops and lost links meant for a cut that was over first: such a run finished. */
  late: number
  /** Of the named spots of runs that ask, those with another surface than named (DF1727). */
  askedAt: number
  spotWrong: number
  /** Probe Z went down unasked where it may not, or found another surface than the one named. */
  wrong: string[]
}
export const tally = (): Tally => ({
  waits: 0,
  asked: 0,
  probed: 0,
  named: 0,
  runs: 0,
  refused: {},
  early: 0,
  late: 0,
  askedAt: 0,
  spotWrong: 0,
  wrong: [],
})

/** The host's timers, faster: a pulled cable is back at once. */
const quick = {
  ...systemTimerHost,
  now: () => systemTimerHost.now() * 100,
  setTimeout: (fn: () => void, ms: number) => systemTimerHost.setTimeout(fn, ms / 100),
}

export interface World {
  readonly t: T
  readonly plans: Readonly<Record<PlanName, string>>
  /** Machine Z of the stock's top. */
  readonly top: number
}

/**
 * Facing 1 (1 mm), a pocket 3 mm under its floor, a drilling with another tool on that floor; the
 * same without the pocket; a copy with the pocket elsewhere; a copy as it is; and one whose facing
 * is marked as cut.
 */
export async function world(): Promise<World> {
  const k = kept()
  const t = await part(
    {
      ...k,
      client: { ...k.client, reconnect: { timers: quick }, simPreset: () => 'fast' } as never,
    },
    true,
    false,
    false,
    new Map([[FILE, OTHER]]),
  )
  await connect(t, 'virtual')
  const { partId, machineId: machineLibraryItemId } = t.s
  const [facing, pocket] = t.d.doc.parts[partId]!.operations.map((o) => o.id)
  const done = async (planId: string) => {
    for (const status of ['settledDesign', 'finalized'])
      expectOk(await t.run('plan.status.set', { planId, status }, ui))
    return planId
  }
  const made = async () =>
    (
      expectOk(await t.run('plan.create', { partId, machineLibraryItemId }, ui)) as {
        planId: string
      }
    ).planId
  const copied = async () =>
    (expectOk(await t.run('plan.duplicate', { planId: t.planId }, ui)) as { planId: string }).planId
  const edited = await copied()
  const shape = { kind: 'rectangle', center: ['78', '30'], length: '20', width: '20' }
  expectOk(
    await t.run('plan.design.operation.update', { planId: edited, operationId: pocket, shape }, ui),
  )
  await done(edited)
  const copy = await done(await copied())
  expectOk(await t.run('design.part.update', { partId, alreadyCut: [facing] }, ui))
  const marked = await done(await made())
  expectOk(await t.run('design.part.update', { partId, alreadyCut: [] }, ui))
  expectOk(await t.run('design.operation.remove', { partId, operationId: pocket }, ui))
  const plans = { A: t.planId, B: await done(await made()), edited, copy, marked }
  expectOk(await t.client.setTimeScale(FAST))
  return { t, plans, top: t.status().workZero[2] }
}

const settled = async (t: T) =>
  expect(
    await waitFor(() => t.status().state === 'Idle' && t.status().job === undefined),
    `not Idle: ${t.status().state}`,
  ).toBe(true)

/** Fast enough for hundreds of runs; a stop in a cut needs one that takes a while. */
const FAST = 'max'
const CUTTING = 20

const setZ = async (t: T, z: number) => {
  const values = [0, 0, t.status().mpos[2] - z]
  expectOk(await t.run('run.workZero.set', { axes: ['z'], values }, ui))
}
const moveY = async (t: T, by: number) => {
  const { mpos, workZero } = t.status()
  expectOk(
    await t.run(
      'run.workZero.set',
      { axes: ['y'], values: [0, mpos[1] - workZero[1] - by, 0] },
      ui,
    ),
  )
}
const jog = async (t: T, to: readonly [number, number]) => {
  const { wpos } = t.status()
  expectOk(
    await t.run('run.machine.jog', { by: [to[0] - wpos[0], to[1] - wpos[1], 0], feed: 3000 }, ui),
  )
}

/** Probe Z as it is, with nothing said of the surface; undefined: it asks first. */
async function probed(t: T, over?: true): Promise<number | undefined> {
  const args = { plateThickness: 5, feed: 900, ...(over ? { overSurface: true } : {}) }
  const said = await t.run('run.machine.probeZ', args, ui)
  const asks = (message: string) => {
    expect(message).toMatch(
      /jog it (there|over)|earlier cuts may be there|touch-off spot|state Jog/,
    )
    return undefined
  }
  if (said.isErr()) return asks(said.unwrapErr().message)
  const { jobId } = said.unwrap() as { jobId: string }
  const r = await t.d.job(jobId).unwrap().result
  if (r.isErr()) return asks(r.unwrapErr().message)
  return (r.unwrap() as { workZero: number[] }).workZero[2]!
}

const wait = (t: T): ToolChangeInfo | undefined => t.status().job?.toolChange

/** One wait for a tool: whether Probe Z asks, and what it finds there and at the spot it names. */
async function look(
  w: World,
  n: Tally,
  random: () => number,
  run: Pick<RunStep, 'piece' | 'old' | 'jog' | 'off'>,
): Promise<void> {
  const { t, top } = w
  const { off = 0 } = run
  const tc = wait(t)!
  // a floor of this run is as far off as its Z0
  const surface = top + (tc.surface === undefined ? 0 : (tc.level ?? 0) + off)
  const missed = (z: number) => Math.abs(z - surface) > 0.05
  const silent = (z: number | undefined, where: string) => {
    if (z === undefined) return
    const said = `${where} (${JSON.stringify(t.status().wpos)}, spot ${JSON.stringify(tc.at)})`
    if (run.piece !== 'new') n.wrong.push(`unasked, though not a new piece ${said}`)
    // (said by mistake, nobody can know)
    if (run.old !== true && missed(z))
      n.wrong.push(
        `Z0 ${(z - surface).toFixed(2)} mm from ${tc.surface ?? 'the stock top'} ${said}`,
      )
  }
  n.waits++
  if (tc.at !== undefined) n.named++
  const z = await probed(t)
  if (z === undefined) n.asked++
  else n.probed++
  silent(z, 'where the run waits')
  if (tc.at !== undefined && z === undefined) {
    // named: over there it goes down at once on a new piece, else it still asks
    await jog(t, tc.at)
    await waitFor(() => t.status().state === 'Idle' && wait(t)?.away === undefined)
    const there = await probed(t)
    silent(there, 'at the named spot')
    expect(there !== undefined).toBe(run.piece === 'new')
    if (there === undefined) {
      n.askedAt++
      if (missed((await probed(t, true))!)) n.spotWrong++
    }
  }
  if (run.jog === true) {
    // jogged off, and Probe Z at once: the last report may still have the tool where it was
    await jog(t, [10 + 80 * random(), 10 + 40 * random()])
    silent(await probed(t), 'right after a jog')
    await waitFor(() => t.status().state === 'Idle')
  }
  await setZ(t, tc.surface === undefined ? surface + off : surface)
}

/** The rules a start may be refused by here: it asks for the piece, or counts on cuts not known. */
const REFUSALS = /^(earlierUnfinished|uncutUnknown|pieceUnknown)$/

/**
 * Goes through a run; `end` says where it stops. False: the start was refused, by a rule of the
 * piece. Any other refusal, and a run without a wait, is an error: nothing was tried then.
 */
async function go(
  w: World,
  args: object,
  step: Omit<RunStep, 'do' | 'plan' | 'from'>,
  n: Tally,
  random: () => number,
  again = false,
): Promise<boolean> {
  const { t } = w
  const { end } = step
  const { jobId } = expectOk(await t.run('run.job.start', args, ui)) as { jobId: string }
  const { result } = t.d.job(jobId).unwrap()
  let over = false
  void result.then(() => (over = true))
  // the wait it stops at, or in whose cut, and how far in that
  const drawnAt = random() < 0.7 ? 0 : 1
  const at = step.at ?? drawnAt
  const far = 0.1 + 0.3 * random()
  const inCut = end === 'stopCutting' || end === 'lost'
  let looked = 0
  let stopped = false
  for (;;) {
    expect(await waitFor(() => over || waits(t))).toBe(true)
    if (over) break
    if (t.status().job?.phase === 'toolChange') {
      await look(w, n, random, step)
      if (end === 'zeroInRun' && looked === 1) {
        await moveY(t, 5)
        await look(w, n, random, { ...step, jog: false })
        await moveY(t, -5)
        await look(w, n, random, { ...step, jog: false })
      }
      if (looked++ === at && end === 'stopAtWait') {
        stopped = true
        expectOk(await t.run('job.abort', { jobId }, ui))
        break
      }
    }
    if (t.status().job === undefined) continue
    const cuts = inCut && looked === at + 1
    if (cuts) expectOk(await t.client.setTimeScale(CUTTING))
    expectOk(await t.run('run.job.continue', zRight(t), ui))
    await waitFor(() => over || !waits(t))
    if (!cuts) continue
    const inside = () => (t.status().job?.operation?.progress ?? 0) > far
    expect(await waitFor(() => over || waits(t) || inside())).toBe(true)
    if (!over && !waits(t)) {
      stopped = true
      if (end === 'lost') expectOk(await t.client.simulateConnectionLoss())
      else await t.run('job.abort', { jobId }, ui)
      break
    }
    // (a pause for the spindle: on to the cut)
    if (over || t.status().job?.phase === 'toolChange') expectOk(await t.client.setTimeScale(FAST))
  }
  const r = await result
  if (looked === 0) {
    if (r.isOk()) throw new Error('a run that ended without a wait')
    const e = r.unwrapErr()
    if (!again && /must be Idle/.test(e.message)) {
      // at once after a stop: the machine still holds
      n.early++
      await settled(t)
      return go(w, args, step, n, random, true)
    }
    const rule = e.issues[0]?.rule ?? e.message
    expect(rule, e.message).toMatch(REFUSALS)
    n.refused[rule] = (n.refused[rule] ?? 0) + 1
    return false
  }
  n.runs++
  // stopped in time or not: what it was stopped for is all that may end it
  if (!stopped) expectOk(r)
  // (a run may have fewer waits than the one it was to stop at)
  if (!stopped && inCut && looked > at) n.late++
  if (end === 'lost' && stopped) {
    expect(await waitFor(() => t.status().connection.state === 'open')).toBe(true)
    await waitFor(() => t.status().job === undefined)
    if (t.status().state !== 'Idle') await t.run('run.machine.unlock', {}, ui)
    if (t.status().homed !== true) {
      const { jobId: homing } = expectOk(await t.run('run.machine.home', {}, ui)) as {
        jobId: string
      }
      expectOk(await t.d.job(homing).unwrap().result)
    }
  }
  if (inCut) expectOk(await t.client.setTimeScale(FAST))
  return true
}

/** The app closed and opened again on a piece that stays: only what the ledger's file keeps is left. */
const relaunch = (t: T, ledger: CutLedger) =>
  Object.assign(t.client, {
    lastRun: undefined,
    record: undefined,
    opRecord: undefined,
    ledgers: {
      serial: { format: 1, records: [] },
      virtual: CutLedgerSchema.parse(JSON.parse(JSON.stringify(ledger))),
    },
    onDisk: undefined,
    lastAbout: undefined,
    lastProgram: undefined,
  })

async function argsOf(w: World, s: Extract<Step, { do: 'run' }>): Promise<object> {
  const { t, plans } = w
  const planId = plans[s.plan]
  const base = {
    planId,
    ...(s.setup === undefined ? {} : { setupId: t.d.doc.plans[planId]!.setups[s.setup]!.id }),
    toolChangeFirst: true,
    ...(s.piece === undefined ? {} : { piece: s.piece }),
    ...(s.plan === 'marked' ? { markedCut: true } : {}),
  }
  const { operations } = t.d.doc.plans[planId]!.setups[0]!
  if (s.from === 'beginning' || s.plan === 'marked') return base
  if (s.from === 'pocket') return { ...base, from: operations[1]!.id }
  await settled(t)
  const { program } = expectOk(await check(t, { planId, program: true, piece: 'cut' })) as {
    program: { lines: string[]; points: { line: number }[] }
  }
  const { points } = program
  const line = points[Math.floor(points.length * (s.from === 'line' ? 0.2 : 0.6))]!.line
  return {
    ...base,
    toolChangeFirst: undefined,
    fromLine: line,
    programHash: await programHash(program.lines),
    ...(s.from === 'alone' ? { untilOperationEnd: true } : {}),
  }
}

/** A plan with two setups; the stock is turned over for the one that runs (`setup`). */
export async function twoSetups(): Promise<World> {
  const t = await part(kept(), true, true)
  await connect(t, 'virtual')
  expectOk(await t.client.setTimeScale(FAST))
  const { planId } = t
  const at = { t, plans: { A: planId } as World['plans'] }
  await lay({ ...at, top: 0 }, 0)
  // the raw top: as high for both, for the stock is as thick
  await jog(t, [50, 5])
  await waitFor(() => t.status().state === 'Idle')
  return { ...at, top: (await probed(t))! }
}

/** The stock, as cut so far, as setup `index` has it, at the work zero. */
async function lay({ t, plans }: World, index: number): Promise<void> {
  const setupId = t.d.doc.plans[plans.A]!.setups[index]!.id
  expectOk(await t.run('run.simulation.stock', { lay: { planId: plans.A, setupId } }, ui))
  expectOk(await t.run('run.simulation.stock', { layAtZero: true }, ui))
}

/** Runs the steps on one piece, a raw one at first; an error names the steps so far. */
export async function sequence(
  w: World,
  steps: readonly Step[],
  n: Tally,
  random: () => number,
): Promise<void> {
  const { t, top } = w
  await settled(t)
  expectOk(await t.run('run.simulation.stock', { reset: true }, ui))
  t.client.newPiece()
  await setZ(t, top)
  let moved = 0
  try {
    for (const s of steps) {
      if (s.do === 'run') {
        const args = await argsOf(w, s)
        // the user clamps a new blank, and says so
        if (s.piece === 'new' && s.old !== true)
          expectOk(await t.run('run.simulation.stock', { reset: true }, ui))
        if (s.setup !== undefined) {
          await settled(t)
          if (moved !== 0) await moveY(t, -moved)
          await lay(w, s.setup)
          if (moved !== 0) await moveY(t, moved)
        }
        if (await go(w, args, s, n, random)) continue
        // it asks for the piece: everything before is cut
        if (s.piece !== 'new' && s.piece !== 'cut')
          expect(await go(w, { ...args, piece: 'cut' }, { ...s, piece: 'cut' }, n, random)).toBe(
            true,
          )
        continue
      }
      await settled(t)
      if (s.do === 'file') {
        await setZ(t, top)
        const said = expectOk(await t.run('run.job.start', { file: FILE }, ui)) as {
          jobId: string
        }
        const { result } = t.d.job(said.jobId).unwrap()
        let over = false
        void result.then(() => (over = true))
        while (!over) {
          await waitFor(() => over || waits(t))
          if (!over) await t.run('run.job.continue', zRight(t), ui)
          await waitFor(() => over || !waits(t))
        }
        expectOk((await result) as never)
      } else if (s.do === 'restart') relaunch(t, t.client.cutLedger())
      else if (s.do === 'ledgerLost') relaunch(t, { format: 1, records: [] })
      else if (s.do === 'zeroMoved' && moved === 0) await moveY(t, (moved = 6))
      else if (s.do === 'zeroBack' && moved !== 0) {
        await moveY(t, -moved)
        moved = 0
      }
    }
    if (n.wrong.length > 0) throw new Error(n.wrong.splice(0).join('\n'))
  } catch (e) {
    const said = steps.map((s) => JSON.stringify(s)).join('\n')
    throw new Error(`${(e as Error).message}\n${said}`, { cause: e })
  } finally {
    const { job } = t.status()
    if (job !== undefined) {
      await t.run('job.abort', { jobId: job.jobId }, ui)
      await settled(t)
    }
    if (moved !== 0) {
      await settled(t)
      await moveY(t, -moved)
    }
  }
}

/** Numbers in [0, 1) that depend on the seed alone (mulberry32). */
export function seeded(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let x = Math.imul(a ^ (a >>> 15), 1 | a)
    x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x
    return ((x ^ (x >>> 14)) >>> 0) / 4294967296
  }
}

const drawn = <X>(random: () => number, of: readonly (readonly [X, number])[]): X => {
  let at = random() * of.reduce((sum, [, k]) => sum + k, 0)
  for (const [x, k] of of) if ((at -= k) < 0) return x
  return of[0]![0]
}

/** Two to four things that happen to one piece; the last is a run. `setups`: of `twoSetups`. */
export function drawSteps(random: () => number, setups = false): Step[] {
  const aRun = (last: boolean): Step => {
    const piece = drawn<Said>(random, [
      [undefined, 3],
      ['same', 3],
      ['cut', 2],
      ['new', 2],
    ])
    return {
      do: 'run',
      plan: setups
        ? 'A'
        : drawn(random, [
            ['A', 5],
            ['B', 3],
            ['edited', 2],
            ['copy', 1],
            ['marked', 2],
          ] as const),
      piece,
      from: setups
        ? 'beginning'
        : drawn(random, [
            ['beginning', 6],
            ['pocket', 1],
            ['line', 1],
            ['alone', 1],
          ] as const),
      end: last
        ? 'stopAtWait'
        : drawn(random, [
            ['finish', 4],
            ['stopAtWait', 2],
            ['stopCutting', 3],
            ['lost', 1],
            ['zeroInRun', 1],
          ] as const),
      ...(random() < 0.2 ? { jog: true } : {}),
      ...(random() < 0.15 ? { off: -2 } : {}),
      ...(piece === 'new' && random() < 0.4 ? { old: true } : {}),
      ...(setups ? { setup: random() < 0.5 ? 0 : 1 } : {}),
    }
  }
  const between = (): Step[] =>
    random() < 0.5
      ? []
      : [
          {
            do: drawn(random, [
              ['file', setups ? 0 : 2],
              ['restart', 2],
              ['ledgerLost', 1],
              ['zeroMoved', 2],
              ['zeroBack', 2],
            ] as const),
          },
        ]
  const more = 1 + Math.floor(random() * 2)
  return [...Array.from({ length: more }, () => [aRun(false), ...between()]).flat(), aRun(true)]
}
