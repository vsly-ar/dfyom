// @module-tag heavy
// Alpha PF3: a program is kept by exactly what it is made of. A stale one on the machine is far
// worse than a slow dialog, so every input is changed here, one by one: each value of the document,
// each option, the app's build and mode, the part's evaluation and the services.
// Doc: docs/architecture/grbl.md#a-program-is-made-once-alpha-pf3
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AppError } from '../../shared/errors/app-error'
import { Ok } from '../../shared/result'
import { expectOk } from '../../shared/testing/result'
import { createInProcessWorkers } from '../commands/jobs'
import type { PartEvaluationState } from '../design/evaluation'
import type { ProjectDoc } from '../project/document'
import { closeClients, region2d, setup, ui, unfacedPart, waitFor } from '../run/commands.fixture'
import { programHash } from '../run/recovery'
import { keptAnswers } from '../plan/kept-by-content'
import { createToolpathCache } from '../toolpath/cache'
import {
  createKeptPrograms,
  PENDING,
  programKey,
  type ExportServices,
  type KeptPrograms,
} from './kept-programs'
import { exportPlan, type PlanExportOptions } from './plan-export'

const reads = vi.hoisted(() => ({ scans: 0, outlines: 0 }))
vi.mock('../run/recovery', async (original) => {
  const m = await original<typeof import('../run/recovery')>()
  return {
    ...m,
    scanProgram: (...a: Parameters<typeof m.scanProgram>) => {
      reads.scans++
      return m.scanProgram(...a)
    },
  }
})
vi.mock('../run/outline-trace', async (original) => {
  const m = await original<typeof import('../run/outline-trace')>()
  return {
    ...m,
    programOutline: (...a: Parameters<typeof m.programOutline>) => {
      reads.outlines++
      return m.programOutline(...a)
    },
  }
})

afterEach(closeClients)

type Mutable<T> = { -readonly [K in keyof T]: T[K] }

const services = (more: Partial<ExportServices> = {}): Mutable<ExportServices> => ({
  workers: createInProcessWorkers({ region2d: () => Ok(region2d) }),
  toolpaths: createToolpathCache(),
  region2d,
  appVersion: '0.6.1+abc',
  programs: createKeptPrograms(),
  ...more,
})

const plan = () => setup({ region2d: true, part: unfacedPart })

/** Every value in `x` in turn made another one, with its path. */
function* changes(x: unknown, path: string[] = []): Generator<[string, () => () => void]> {
  if (typeof x !== 'object' || x === null) return
  const o = x as Record<string, unknown>
  for (const k of Object.keys(o)) {
    const v = o[k]
    const at = [...path, k]
    if (typeof v === 'object' && v !== null) yield* changes(v, at)
    const other =
      typeof v === 'number' ? v + 1e-9 : typeof v === 'string' ? `${v} ` : v === null ? 0 : null
    yield [
      at.join('.'),
      () => {
        o[k] = other
        return () => (o[k] = v)
      },
    ]
  }
}

describe('the key of a program', () => {
  it('holds every value of the document', async () => {
    const t = await plan()
    const doc = structuredClone(t.d.doc) as ProjectDoc
    const s = services()
    const opts = { setupId: 'x' }
    const base = programKey(doc, t.planId, s, opts)
    expect(typeof base).toBe('string')
    const keys = new Set([base])
    let n = 0
    for (const [path, change] of changes(doc)) {
      const undo = change()
      const key = programKey(doc, t.planId, s, opts)
      expect(keys.has(key), path).toBe(false)
      keys.add(key)
      n++
      undo()
    }
    // the plan, its setups, tools and machine copy, the design, the stock
    expect(n).toBeGreaterThan(300)
    // nothing left changed: the same content in another object is the same program
    expect(programKey(structuredClone(doc) as ProjectDoc, t.planId, s, opts)).toBe(base)
  })

  it('holds every option', async () => {
    const t = await plan()
    const s = services()
    const base = programKey(t.d.doc, t.planId, s, {})
    // a new option has to be named here
    const others: Record<keyof PlanExportOptions, PlanExportOptions[]> = {
      setupId: [{ setupId: 'a' }, { setupId: 'b' }],
      workZero: [{ workZero: [1, 2, 3] }, { workZero: [1, 2, 3.0001] }, { workZero: [1, 2, -0] }],
      travelBox: [
        { travelBox: { min: [0, 0, 0], max: [1, 1, 1] } },
        { travelBox: { min: [0, 0, 0], max: [1, 1, Infinity] } },
        { travelBox: { min: [0, 0, 0], max: [1, 1, NaN] } },
      ],
      sameZero: [{ sameZero: true }],
      generator: [{ generator: 'x' }],
      resumeFrom: [{ resumeFrom: 'a' }, { resumeFrom: 'b' }],
      firstToolLoaded: [{ firstToolLoaded: false }, { firstToolLoaded: true }],
      keepTool: [{ keepTool: true }],
      inSpindle: [{ inSpindle: { key: 'a' } as never }, { inSpindle: { key: 'b' } as never }],
      earlier: [
        { earlier: { proven: new Set() } },
        { earlier: { proven: new Set(['a']) } },
        { earlier: { proven: new Set(['b']) } },
        { earlier: { proven: new Set(), all: true } },
        { earlier: { proven: new Set(), changed: new Set(['a']) } },
      ],
      heightMap: [
        { heightMap: { map: { z: [0, null] } as never } },
        { heightMap: { map: { z: [0, 0.01] } as never } },
      ],
      split: [{ split: true }],
      airPass: [{ airPass: { lift: 5 } as never }, { airPass: { lift: 6 } as never }],
      // no part of what is made
      signal: [],
      progress: [],
      acceptOvercut: [],
    }
    const keys = Object.values(others)
      .flat()
      .map((o) => programKey(t.d.doc, t.planId, s, o))
    expect(keys.every((k) => typeof k === 'string')).toBe(true)
    expect(new Set([base, ...keys]).size).toBe(keys.length + 1)
    // what is not data is not kept
    expect(
      programKey(t.d.doc, t.planId, s, { heightMap: { map: new Float64Array(2) } as never }),
    ).toBeUndefined()
  })

  it("holds the app's build and mode, the evaluation and the services", async () => {
    const t = await plan()
    let trusted = false
    let part: PartEvaluationState = { status: 'pending' }
    const evaluations = { planState: () => part } as never
    const s = services({
      toolpaths: createToolpathCache(undefined, () => trusted),
      evaluations,
    })
    const key = (x: ExportServices = s) => programKey(t.d.doc, t.planId, x, {})
    expect(key()).toBe(PENDING)
    const seen: unknown[] = []
    const done = { breaks: [] } as never
    part = { status: 'done', inputHash: 'h', evaluation: done }
    seen.push(key())
    expect(key()).toBe(seen[0])
    part = { status: 'done', inputHash: 'h', evaluation: { breaks: [] } as never }
    seen.push(key())
    part = { status: 'failed', inputHash: 'h', error: new AppError('op.timeout', 'x') }
    seen.push(key())
    trusted = true
    seen.push(key())
    for (const other of [
      { appVersion: '0.6.1+abd' },
      { workers: createInProcessWorkers() },
      { region2d: undefined },
      { overcut: {} },
      { evaluations: { planState: () => part } },
      { toolpaths: createToolpathCache(undefined, () => trusted) },
    ])
      seen.push(key({ ...s, ...other } as ExportServices))
    expect(new Set(seen).size).toBe(seen.length)
    expect(seen.every((k) => typeof k === 'string')).toBe(true)
  })
})

describe('a kept program', () => {
  it('is what a new export makes, after each kind of edit and back', async () => {
    const t = await plan()
    const s = services()
    const { d, planId, run } = t
    const programs = s.programs as KeptPrograms
    const op = () => t.d.doc.plans[planId]!.setups[0]!.operations[0]!.id
    const machine = () => t.d.doc.plans[planId]!
    /** Exports with the kept programs and without: the same. Whether it was kept. */
    const same = async (opts: PlanExportOptions = {}): Promise<boolean> => {
      const before = programs.hits
      const kept = expectOk(await exportPlan(d.doc, planId, s, opts))
      const { programs: _, ...rest } = s
      const fresh = expectOk(
        await exportPlan(d.doc, planId, { ...rest, toolpaths: createToolpathCache() }, opts),
      )
      expect(kept.text).toBe(fresh.text)
      expect(kept.lines).toEqual(fresh.lines)
      expect(kept.warnings).toEqual(fresh.warnings)
      expect(kept.operationLines).toEqual(fresh.operationLines)
      expect(kept.cutBeforeStart()).toEqual(fresh.cutBeforeStart())
      expect(kept.ranMoves()).toEqual(fresh.ranMoves())
      return programs.hits > before
    }
    expect(await same()).toBe(false)
    expect(await same()).toBe(true)
    const edits: [string, object][] = [
      [
        'plan.operation.update',
        { planOperationId: op(), passes: [{ feeds: { overrides: { spindleSpeed: '4440' } } }] },
      ],
      ['plan.update', { name: 'Another name' }],
      ['plan.setup.update', { setupId: machine().setups[0]!.id, clearanceHeight: '17' }],
    ]
    const texts = new Set<string>()
    const text = async () => expectOk(await exportPlan(d.doc, planId, s)).text
    texts.add(await text())
    for (const [name, args] of edits) {
      expectOk(await run(name, { planId, ...args }, ui))
      expect(await same(), name).toBe(false)
      // (each edit is one the program shows)
      expect(texts.has(await text()), name).toBe(false)
      texts.add(await text())
      expect(await same(), name).toBe(true)
    }
    // back to the last state but one: found again, and it is that one's
    expectOk(await run('history.undo', {}, ui))
    expect(await same()).toBe(true)
    // the work zero, and where the program starts
    expect(await same({ workZero: [-200, -150, -40] })).toBe(false)
    expect(await same({ resumeFrom: machine().setups[0]!.operations[1]!.id })).toBe(false)
    expect(await same({ resumeFrom: machine().setups[0]!.operations[2]!.id })).toBe(false)
  })

  it('is not used once a toolpath it read is gone', async () => {
    const t = await plan()
    const s = services()
    const make = async () => expectOk(await exportPlan(t.d.doc, t.planId, s))
    const first = await make()
    expect(first.regenerated.length).toBeGreaterThan(0)
    expect((await make()).regenerated).toEqual([])
    expect(s.programs!.hits).toBe(1)
    s.toolpaths!.clear()
    expect((await make()).regenerated).toEqual(first.regenerated)
    expect(s.programs!.hits).toBe(1)
  })

  it('is one of the last few', () => {
    const any = () => true
    const kept = createKeptPrograms(2, 1000)
    const p = (text: string) => ({ made: { text }, toolpaths: new Set(), shown: [] }) as never
    kept.set('a', p('1'))
    kept.set('b', p('2'))
    expect(kept.get('a', any)).toBeDefined()
    kept.set('c', p('3'))
    expect(kept.get('b', any)).toBeUndefined()
    expect(kept.get('a', any)).toBeDefined()
    kept.set('d', p('x'.repeat(998)))
    expect(kept.get('a', any)).toBeUndefined()
    expect(kept.get('d', any)).toBeDefined()
    kept.set('e', p('x'.repeat(2000)))
    expect(kept.get('e', any)).toBeUndefined()
  })
})

it('Start runs the program that was checked, and never the one before an edit', async () => {
  const t = await plan()
  expectOk(await t.open({ prepare: true }))
  for (const status of ['settledDesign', 'finalized'])
    expectOk(await t.run('plan.status.set', { planId: t.planId, status }, ui))
  const check = async () =>
    expectOk(await t.run('run.job.check', { planId: t.planId, program: true })) as {
      program: { lines: string[] }
    }
  /** The hash of the program a run streamed, which is then stopped. */
  const start = async () => {
    const run = await t.job('run.job.start', { planId: t.planId })
    // (the record of the run before is there until this one has its own)
    const own = () => t.status().operationRecord?.jobId === run.jobId
    expect(await waitFor(own)).toBe(true)
    const hash = t.status().operationRecord!.programHash
    expectOk(await t.run('job.abort', { jobId: run.jobId }, ui))
    await run.result
    expect(await waitFor(() => t.status().state === 'Idle' && t.status().job === undefined)).toBe(
      true,
    )
    return hash
  }
  const first = await check()
  const hits = t.programs.hits
  const ran = await start()
  expect(t.programs.hits).toBeGreaterThan(hits)
  expect(ran).toBe(await programHash(first.program.lines))
  // another speed after the check: the run is the plan's, not the checked program
  const { id } = t.d.doc.plans[t.planId]!.setups.at(-1)!.operations[0]!
  await check()
  expectOk(await t.run('plan.status.set', { planId: t.planId, status: 'settledDesign' }, ui))
  expectOk(
    await t.run(
      'plan.operation.update',
      {
        planId: t.planId,
        planOperationId: id,
        passes: [{ feeds: { overrides: { spindleSpeed: '3210' } } }],
      },
      ui,
    ),
  )
  const again = await start()
  expect(again).not.toBe(ran)
  expect(again).toBe(await programHash((await check()).program.lines))
})

it('DF1502: a check again reads the program once, and says what is true now', async () => {
  const t = await plan()
  expectOk(await t.open({ prepare: true }))
  const check = async () =>
    expectOk(await t.run('run.job.check', { planId: t.planId, program: true }))
  /** What a check that keeps nothing says. */
  const fresh = async () => {
    keptAnswers.on = false
    try {
      return await check()
    } finally {
      keptAnswers.on = true
    }
  }
  const first = await check()
  reads.scans = reads.outlines = 0
  expect(await check()).toEqual(first)
  expect(reads).toEqual({ scans: 0, outlines: 0 })

  // the machine stands elsewhere: the outline is read from there
  const at = t.status().mpos[0]
  expectOk(await t.run('run.machine.jog', { by: [-5, 0, 0], feed: 1000 }, ui))
  expect(await waitFor(() => t.status().state === 'Idle' && t.status().mpos[0] !== at)).toBe(true)
  const moved = await check()
  expect(reads).toEqual({ scans: 0, outlines: 1 })
  expect(moved).toEqual(await fresh())

  // another work zero, too close to the end of the travel: the check finds it
  expectOk(await t.run('run.workZero.set', { axes: ['x'], values: [0, 0, 0] }, ui))
  const zeroed = await check()
  expect(zeroed).toEqual(await fresh())
  expect((zeroed as { findings: unknown[] }).findings).not.toEqual([])

  // an operation changed
  const { id } = t.d.doc.plans[t.planId]!.setups.at(-1)!.operations[0]!
  expectOk(
    await t.run(
      'plan.operation.update',
      {
        planId: t.planId,
        planOperationId: id,
        passes: [{ feeds: { overrides: { spindleSpeed: '3210' } } }],
      },
      ui,
    ),
  )
  const edited = await check()
  expect(edited).toEqual(await fresh())
  expect(edited).not.toEqual(zeroed)
})
