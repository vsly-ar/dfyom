// @module-tag heavy
// DF1435: commands run between the slices of an export and of a run's preparation. What is written,
// checked or streamed comes from the one state it was asked for, and a run does not start once the
// plan is another one.
// Docs: docs/architecture/workers.md#changes-during-an-export,
// docs/modes/run-v0.1.md#run-job
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AppResult } from '../../shared/result'
import { expectErrCode, expectOk } from '../../shared/testing/result'
import { keptAnswers } from '../plan/kept-by-content'
import type { MachineClient } from './host/client'
import { libraryInput, machineValues, num } from '../library/library.fixture'
import { flat6 } from '../plan/plan.fixture'
import { closeClients, setup, ui, waitFor } from './commands.fixture'
import { checkNoRunJob } from './commands'

/** Called before each sliced check of an export: 0 = the links, … */
const between = vi.hoisted(() => ({ hook: undefined as (() => unknown) | undefined }))
vi.mock('../plan/slices', async (original) => {
  const real = await original<typeof import('../plan/slices')>()
  const inSlices: typeof real.inSlices = async (steps, stop) => {
    await new Promise((r) => setTimeout(r, 0))
    await Promise.resolve(between.hook?.())
    return real.inSlices(steps, stop)
  }
  return { ...real, inSlices }
})
/** `change` once, at the `n`th check from now. */
const during = (n: number, change: () => unknown) => {
  let k = 0
  between.hook = () => (k++ === n ? change() : undefined)
  return () => k > n
}
afterEach(() => {
  keptAnswers.on = true
  between.hook = undefined
  closeClients()
})

async function opened() {
  const app = { trustSetup: false }
  const streamed: string[][] = []
  const t = await setup({
    trustSetup: () => app.trustSetup,
    wrap: (client) =>
      new Proxy(client, {
        get(target, name) {
          if (name === 'startJob')
            return (...args: Parameters<MachineClient['startJob']>) => {
              streamed.push([...args[1].lines])
              return target.startJob(...args)
            }
          const value = Reflect.get(target, name) as unknown
          return typeof value === 'function' ? (value.bind(target) as unknown) : value
        },
      }),
  })
  expectOk(await t.open({ prepare: true }))
  const { planId } = t
  const plan = () => t.d.doc.plans[planId]!
  // every toolpath cached: nothing else would give way
  const generate = async () => {
    const job = await t.job('plan.toolpath.generate', { planId })
    expectOk(await job.result)
  }
  await generate()
  return {
    ...t,
    app,
    streamed,
    generate,
    feed: (rate: string) =>
      t.run(
        'plan.operation.update',
        {
          planId,
          planOperationId: plan().setups[0]!.operations[0]!.id,
          passes: [{ feeds: { overrides: { feedRate: rate } } }],
        },
        ui,
      ),
    export: async () => {
      const answer = expectOk(await t.run('plan.export', { planId, target: '/x.nc' }))
      return { answer, text: t.written.at(-1)! }
    },
    check: async () => expectOk(await t.run('run.job.check', { planId, program: true })),
    /** Starts and stops again; what was streamed, or the refusal. */
    start: async (more: object = {}) => {
      const job = await t.job('run.job.start', {
        planId,
        setupId: plan().setups.at(-1)!.id,
        piece: 'new',
        ...more,
      })
      let ended: AppResult<unknown> | undefined
      void job.result.then((r) => (ended = r))
      await waitFor(() => ended !== undefined || t.status().job !== undefined)
      if (ended !== undefined) return ended
      expectOk(await t.run('job.abort', { jobId: job.jobId }))
      await job.result
      await waitFor(() => t.status().job === undefined && t.status().state === 'Idle')
      return streamed.at(-1)!
    },
  }
}
type Opened = Awaited<ReturnType<typeof opened>>

/** What can happen meanwhile and changes neither the plan nor its program. */
const others: [string, (t: Opened) => unknown][] = [
  [
    'a tool changed in the library, from another project',
    async ({ s }: Opened) => {
      await s.run('library.tool.update', {
        id: s.tools.flat6,
        revision: 1,
        values: libraryInput({ ...flat6(), name: 'Another name', fluteCount: num('4') }),
      })
    },
  ],
  ['toolpaths dropped', (t) => t.toolpaths.clear()],
  [
    'toolpaths dropped and generated again',
    (t) => {
      t.toolpaths.clear()
      void t.job('plan.toolpath.generate', { planId: t.planId })
    },
  ],
  [
    'another project opened and exported',
    async () => {
      const other = await opened()
      expectOk(await other.feed('333'))
      void other.export()
    },
  ],
  ['another export', (t) => void t.run('plan.export', { planId: t.planId, target: '/y.nc' })],
]

/** The connected machine follows its library entry (docs/modes/run-machine.md). */
const machineEdited = ({ s }: Opened) =>
  s.run('library.machine.update', {
    id: s.machineId,
    revision: 1,
    values: { ...libraryInput(machineValues()), maxFeedRate: { x: '100', y: '100', z: '100' } },
  })

const refused = (r: unknown) => expectErrCode(r as AppResult<unknown>, 'run.state').issues[0]?.rule

describe('an export and a check of a run', () => {
  it('an edit and closing wait for them: written and said is what was asked for', async () => {
    const t = await opened()
    const before = await t.export()
    const checked = await t.check()
    for (const [ask, same] of [
      [t.export, before],
      [t.check, checked],
    ] as const) {
      const { revision } = t.d
      const seen: number[] = []
      let edit: Promise<unknown> | undefined
      let closed: Promise<void> | undefined
      const happened = during(1, () => {
        edit = t.feed(ask === t.export ? '444' : '445')
        closed = t.d.suspend()
      })
      const change = between.hook!
      between.hook = () => {
        seen.push(t.d.revision)
        return change()
      }
      keptAnswers.on = false
      expect(await ask()).toEqual(same)
      expect(happened()).toBe(true)
      expect(seen.length).toBeGreaterThan(3)
      expect(new Set(seen)).toEqual(new Set([revision]))
      await closed
      expectOk((await edit) as AppResult<unknown>)
      expect(t.d.revision).toBeGreaterThan(revision)
      t.d.resume()
      between.hook = undefined
      // back to the plan as it was
      expectOk(await t.run('history.undo', {}, ui))
      await t.generate()
    }
  })

  it.each(others)('%s: nothing changes', async (_, change) => {
    let t = await opened()
    const before = await t.export()
    const checked = await t.check()
    keptAnswers.on = false
    const once = during(1, () => change(t))
    const now = await t.export()
    expect(once()).toBe(true)
    expect(now.text).toBe(before.text)
    expect((now.answer as { warnings: unknown }).warnings).toEqual(
      (before.answer as { warnings: unknown }).warnings,
    )
    // (a draft takes the tool at the next apply)
    t = await opened()
    keptAnswers.on = false
    const twice = during(1, () => change(t))
    const { planWarnings: _now, ...then } = (await t.check()) as Record<string, unknown>
    expect(twice()).toBe(true)
    const { planWarnings: _before, ...was } = checked as Record<string, unknown>
    expect(then).toEqual(was)
  })

  it.each<[string, (t: Opened) => unknown]>([
    ['machine', machineEdited],
    [
      'work zero',
      async (t) => expectOk(await t.client.machine({ kind: 'setWorkZero', axes: ['x'] })),
    ],
  ])('the %s changed: exported as before, a check is refused', async (_, change) => {
    const t = await opened()
    expectOk(await t.run('run.machine.jog', { by: [-5, 0, 0], feed: 3000 }, ui))
    await waitFor(() => t.status().state === 'Idle')
    const before = await t.export()
    keptAnswers.on = false
    const once = during(1, () => change(t))
    expect((await t.export()).text).toBe(before.text)
    expect(once()).toBe(true)
    const u = await opened()
    expectOk(await u.run('run.machine.jog', { by: [-5, 0, 0], feed: 3000 }, ui))
    await waitFor(() => u.status().state === 'Idle')
    keptAnswers.on = false
    const twice = during(1, () => change(u))
    expect(refused(await u.run('run.job.check', { planId: u.planId }))).toBe('changedMeanwhile')
    expect(twice()).toBe(true)
  })

  it.each([0, 2, 4])(
    'the app mode switched (%d): all of the answer is of the mode at the start',
    async (n) => {
      const t = await opened()
      const [before, checked] = [await t.export(), await t.check()]
      t.app.trustSetup = true
      await t.generate()
      const other = await t.export()
      expect(other).not.toEqual(before)
      t.app.trustSetup = false
      keptAnswers.on = false
      const once = during(n, () => void (t.app.trustSetup = true))
      expect(await t.export()).toEqual(before)
      expect(once()).toBe(true)
      t.app.trustSetup = false
      keptAnswers.on = false
      const twice = during(n, () => void (t.app.trustSetup = true))
      expect(await t.check()).toEqual(checked)
      expect(twice()).toBe(true)
    },
  )
})

describe('the start of a run', () => {
  it.each(others)('%s: streams the same program', async (_, change) => {
    const t = await opened()
    const lines = await t.start()
    keptAnswers.on = false
    const once = during(1, () => change(t))
    expect(await t.start()).toEqual(lines)
    expect(once()).toBe(true)
  })

  it.each<[string, (t: Opened) => unknown, object?]>([
    ['the plan is edited', (t) => t.feed('444')],
    ['the plan is edited after Continue anyway', (t) => t.feed('444'), { acceptOvercut: true }],
    [
      'the design is edited',
      async (t) =>
        expectOk(
          await t.run(
            'design.facing.add',
            {
              partId: t.s.partId,
              on: 'stock.bottom',
              depth: '0.5',
            },
            ui,
          ),
        ),
    ],
    ['the app mode is switched', (t) => void (t.app.trustSetup = true)],
  ])('%s: refused, and the next start runs the plan as it is now', async (_, change, more) => {
    for (const n of [0, 4]) {
      const t = await opened()
      const old = await t.start()
      keptAnswers.on = false
      const once = during(n, () => change(t))
      expect(refused(await t.start(more))).toBe('changedMeanwhile')
      expect(once()).toBe(true)
      expect(t.streamed).toHaveLength(1)
      expect(t.status()).toMatchObject({ state: 'Idle' })
      expect(t.status().job).toBeUndefined()
      between.hook = undefined
      const now = await t.start()
      expect(now).toBeInstanceOf(Array)
      if (_.startsWith('the plan')) expect(now).not.toEqual(old)
    }
  })

  it('an edit while the start is paused before the stream: refused', async () => {
    const t = await opened()
    const held = during(4, async () => {
      const id = t.d.jobs.list().at(-1)!.id
      void t.run('job.pause', { jobId: id }).then(async () => {
        await t.feed('444')
        await t.run('job.resume', { jobId: id })
      })
    })
    expect(refused(await t.start())).toBe('changedMeanwhile')
    expect(held()).toBe(true)
    expect(t.streamed).toEqual([])
  })

  it('the machine changed in the library: taken after the run, the same program streams', async () => {
    const t = await opened()
    const lines = await t.start()
    keptAnswers.on = false
    const once = during(1, () => machineEdited(t))
    expect(await t.start()).toEqual(lines)
    expect(once()).toBe(true)
  })

  it('a second start is refused and closing too: the first one runs', async () => {
    const t = await opened()
    const lines = await t.start()
    keptAnswers.on = false
    let second: unknown
    const once = during(2, async () => {
      expectErrCode(checkNoRunJob(t.d.jobs), 'run.busy')
      second = await (await t.job('run.job.start', { planId: t.planId, piece: 'new' })).result
    })
    expect(await t.start()).toEqual(lines)
    expect(once()).toBe(true)
    expectErrCode(second as AppResult<unknown>, 'run.busy')
    expect(t.streamed).toHaveLength(2)
  })
})
