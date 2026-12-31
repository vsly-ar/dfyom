// Test-only: many runs on one piece in an order drawn from a seed (commands.floor-sequences.test.ts):
// at every wait for a tool Probe Z is asked for as it is, and what it finds on the simulated stock
// must be the surface that the wait names. Not app code.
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
export type Step =
  | { readonly do: 'run'; plan: PlanName; piece: Said; from: From; end: End; jog?: boolean }
  | { readonly do: 'file' | 'restart' | 'ledgerLost' | 'zeroMoved' | 'zeroBack' }

export interface Tally {
  waits: number
  asked: number
  probed: number
  named: number
  runs: number
  refused: number
  /** A surface found that is not the one named. */
  wrong: string[]
}
export const tally = (): Tally => ({
  waits: 0,
  asked: 0,
  probed: 0,
  named: 0,
  runs: 0,
  refused: 0,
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
  expectOk(await t.client.setTimeScale('max'))
  return { t, plans, top: t.status().workZero[2] }
}

const settled = (t: T) => waitFor(() => t.status().state === 'Idle' && t.status().job === undefined)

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
async function probed(t: T): Promise<number | undefined> {
  const said = await t.run('run.machine.probeZ', { plateThickness: 5, feed: 900 }, ui)
  const asks = (message: string) => {
    expect(message).toMatch(/jog it (there|over)|touch-off spot|state Jog/)
    return undefined
  }
  if (said.isErr()) return asks(said.unwrapErr().message)
  const { jobId } = said.unwrap() as { jobId: string }
  const r = await t.d.job(jobId).unwrap().result
  if (r.isErr()) return asks(r.unwrapErr().message)
  return (r.unwrap() as { workZero: number[] }).workZero[2]!
}

const wait = (t: T): ToolChangeInfo | undefined => t.status().job?.toolChange

/** One wait for a tool: what Probe Z finds there, and at the spot that it names. */
async function look(w: World, n: Tally, random: () => number, jogs: boolean): Promise<void> {
  const { t, top } = w
  const tc = wait(t)!
  const surface = top + (tc.level ?? 0)
  const right = (z: number | undefined, where: string) => {
    if (z === undefined) return
    if (Math.abs(z - surface) > 0.05)
      n.wrong.push(
        `Z0 ${(z - surface).toFixed(2)} mm from ${tc.surface ?? 'the stock top'} ${where} (${JSON.stringify(t.status().wpos)}, spot ${JSON.stringify(tc.at)})`,
      )
  }
  n.waits++
  if (tc.at !== undefined) n.named++
  const z = await probed(t)
  if (z === undefined) n.asked++
  else n.probed++
  right(z, 'where the run waits')
  if (tc.at !== undefined && z === undefined) {
    // named: over there it goes down at once
    await jog(t, tc.at)
    await waitFor(() => t.status().state === 'Idle' && wait(t)?.away === undefined)
    const there = await probed(t)
    expect(there).toBeDefined()
    right(there, 'at the named spot')
  }
  if (jogs) {
    // jogged off, and Probe Z at once: the last report may still have the tool where it was
    await jog(t, [10 + 80 * random(), 10 + 40 * random()])
    right(await probed(t), 'right after a jog')
    await waitFor(() => t.status().state === 'Idle')
  }
  await setZ(t, surface)
}

/** Goes through a run; `end` says where it stops. */
async function go(
  w: World,
  args: object,
  end: End,
  n: Tally,
  random: () => number,
  jogs: boolean,
): Promise<boolean> {
  const { t } = w
  const said = await t.run('run.job.start', args, ui)
  if (said.isErr()) return false
  const { jobId } = said.unwrap() as { jobId: string }
  const { result } = t.d.job(jobId).unwrap()
  let over = false
  void result.then(() => (over = true))
  n.runs++
  const at = Math.floor(random() * 4)
  let looked = 0
  for (;;) {
    expect(await waitFor(() => over || waits(t))).toBe(true)
    if (over) break
    if (t.status().job?.phase === 'toolChange') {
      await look(w, n, random, jogs)
      if (end === 'zeroInRun' && looked === 1) {
        await moveY(t, 5)
        await look(w, n, random, false)
        await moveY(t, -5)
        await look(w, n, random, false)
      }
      if (looked++ >= at % 2 && end === 'stopAtWait') {
        expectOk(await t.run('job.abort', { jobId }, ui))
        await result
        break
      }
    }
    if (t.status().job === undefined) continue
    expectOk(await t.run('run.job.continue', zRight(t), ui))
    await waitFor(() => over || !waits(t))
    if (over || (end !== 'stopCutting' && end !== 'lost')) continue
    // somewhere in what it cuts now
    const from = t.status().job?.line ?? 0
    const by = 5 + Math.floor(random() * 60)
    await waitFor(() => over || waits(t) || (t.status().job?.line ?? 0) > from + by)
    if (over || waits(t)) continue
    if (end === 'lost') {
      expectOk(await t.client.simulateConnectionLoss())
      await result
      expect(await waitFor(() => t.status().connection.state === 'open')).toBe(true)
    } else {
      await t.run('job.abort', { jobId }, ui)
      await result
    }
    break
  }
  await result
  if (end === 'lost' && t.status().homed !== true) {
    await waitFor(() => t.status().job === undefined)
    if (t.status().state !== 'Idle') await t.run('run.machine.unlock', {}, ui)
    const { jobId: homing } = expectOk(await t.run('run.machine.home', {}, ui)) as { jobId: string }
    expectOk(await t.d.job(homing).unwrap().result)
  }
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

async function argsOf(w: World, s: Extract<Step, { do: 'run' }>): Promise<object | undefined> {
  const { t, plans } = w
  const planId = plans[s.plan]
  const base = {
    planId,
    toolChangeFirst: true,
    ...(s.piece === undefined ? {} : { piece: s.piece }),
    ...(s.plan === 'marked' ? { markedCut: true } : {}),
  }
  const { operations } = t.d.doc.plans[planId]!.setups[0]!
  if (s.from === 'beginning' || s.plan === 'marked') return base
  if (s.from === 'pocket') return { ...base, from: operations[1]!.id }
  const checked = await check(t, { planId, program: true, piece: 'cut' })
  if (checked.isErr()) return undefined
  const { program } = checked.unwrap() as {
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

/** The waits of setup 2 after setup 1 on one new piece, turned over between them. */
export async function bothSetups(): Promise<Tally> {
  const t = await part(kept(), true, true)
  await connect(t, 'virtual')
  expectOk(await t.client.setTimeScale('max'))
  const n = tally()
  const { planId } = t
  const at = { planId, toolChangeFirst: true }
  const turned = async (setupId: string) => {
    expectOk(await t.run('run.simulation.stock', { lay: { planId, setupId } }, ui))
    expectOk(await t.run('run.simulation.stock', { layAtZero: true }, ui))
    // the stock top, touched off before the start
    await jog(t, [50, 5])
    await waitFor(() => t.status().state === 'Idle')
    return { t, plans: {} as World['plans'], top: (await probed(t))! }
  }
  const [first, second] = t.d.doc.plans[planId]!.setups
  const w = await turned(first!.id)
  await go(w, { ...at, setupId: first!.id, piece: 'new' }, 'finish', n, seeded(1), false)
  await settled(t)
  const next = await turned(second!.id)
  await go(next, { ...at, setupId: second!.id, piece: 'same' }, 'finish', n, seeded(1), false)
  return n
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
        if (args === undefined) continue
        // the user clamps a new blank, and says so
        if (s.piece === 'new') expectOk(await t.run('run.simulation.stock', { reset: true }, ui))
        const wild = s.jog === true
        if (await go(w, args, s.end, n, random, wild)) continue
        n.refused++
        // it asks for the piece: everything before is cut
        if (s.piece === undefined) await go(w, { ...args, piece: 'cut' }, s.end, n, random, wild)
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

/** Two to four things that happen to one piece; the last is a run. */
export function drawSteps(random: () => number): Step[] {
  const aRun = (last: boolean): Step => ({
    do: 'run',
    plan: drawn(random, [
      ['A', 5],
      ['B', 3],
      ['edited', 2],
      ['copy', 1],
      ['marked', 2],
    ] as const),
    piece: drawn<Said>(random, [
      [undefined, 3],
      ['same', 3],
      ['cut', 2],
      ['new', 1],
    ]),
    from: drawn(random, [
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
  })
  const between = (): Step[] =>
    random() < 0.5
      ? []
      : [
          {
            do: drawn(random, [
              ['file', 2],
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
