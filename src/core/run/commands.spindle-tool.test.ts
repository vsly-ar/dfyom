// @module-tag heavy
// The tool in the spindle (hardening DF712): a run whose first tool is not known to be in the
// spindle waits at it, also after an app restart, a crash, a pulled cable and a stop during a tool
// change; a repeated single-tool job does not. The real machine's record never mixes with the
// virtual one's. Spec: docs/modes/run.md#the-tool-in-the-spindle-hardening-df712
import { afterEach, describe, expect, it } from 'vitest'
import { expectErrCode, expectOk } from '../../shared/testing/result'
import { clients, closeClients, ui, waitFor } from './commands.fixture'
import {
  AIR,
  begin,
  check,
  connect,
  connectAgain,
  finish,
  kept,
  moving,
  part,
  run,
  stopInPocket,
  waits,
  type Run,
  type T,
} from './commands.run.fixture'
import type { SpindleRecord } from './spindle-tool'

afterEach(closeClients)

/** The record on disk: what one session saves, the next one starts with. */
const disk = (initial?: SpindleRecord) => {
  const d = { record: initial, saves: 0, recalls: 0 }
  return {
    d,
    port: () => ({
      recall: () => {
        d.recalls++
        return Promise.resolve(d.record === undefined ? undefined : structuredClone(d.record))
      },
      save: (r: SpindleRecord) => {
        d.record = structuredClone(r)
        d.saves++
      },
    }),
  }
}
type Disk = ReturnType<typeof disk>

/** A new app session on that disk, connected; the fixture's plan, tools and machine are the same. */
async function session(
  on: Disk,
  o: { two?: boolean; target?: 'serial' | 'virtual' } = {},
): Promise<T> {
  const k = kept()
  const t = await part(
    { ...k, client: { ...k.client, spindleTool: on.port() } as typeof k.client },
    o.two === true,
  )
  await connect(t, o.target ?? 'serial')
  return t
}

/** The tool the run waits at before it cuts anything; undefined: it cuts without a wait. */
async function firstWait(t: T, r: Run): Promise<number | undefined> {
  expect(await waitFor(() => r.over() || waits(t) || (t.status().job?.line ?? 0) > 25)).toBe(true)
  const j = t.status().job
  return j?.phase === 'toolChange' ? j.toolChange?.n : undefined
}

async function abort(t: T, r: Run): Promise<void> {
  expectOk(await t.run('job.abort', { jobId: r.jobId }, ui))
  await r.result
  expect(await waitFor(() => t.status().job === undefined && t.status().state === 'Idle')).toBe(
    true,
  )
}

/** Continues until the run waits at tool `n`. */
async function until(t: T, r: Run, n: number): Promise<void> {
  const here = () => t.status().job?.phase === 'toolChange' && t.status().job?.toolChange?.n === n
  while (!here()) {
    expect(await waitFor(() => r.over() || waits(t))).toBe(true)
    expect(r.over()).toBe(false)
    if (here()) return
    expectOk(await t.run('run.job.continue', { zIsRight: true }, ui))
    await waitFor(() => !waits(t) || r.over())
  }
}

const tool = (on: Disk) => on.d.record?.tool?.name

describe('a real machine', () => {
  it('nothing recorded: asks once; the same single-tool job again, also after a restart, does not', async () => {
    const on = disk()
    const t = await session(on)
    expect(t.status().toolInSpindle).toEqual({})
    expect(expectOk(await check(t))).toMatchObject({ waitsForTool: { n: 1 } })
    const r = await begin(t, {})
    expect(await firstWait(t, r)).toBe(1)
    // waiting: the old tool may be out already
    expect(tool(on)).toBeUndefined()
    expectOk(await finish(t, r))
    expect(tool(on)).toBeDefined()
    expect(expectOk(await check(t))).not.toHaveProperty('waitsForTool')
    const again = await begin(t, {})
    expect(await firstWait(t, again)).toBeUndefined()
    expectOk(await finish(t, again))

    const next = await session(on)
    const r2 = await begin(next, {})
    expect(await firstWait(next, r2)).toBeUndefined()
    expectOk(await finish(next, r2))
  })

  it.each([
    ['a cut', {}],
    ['an air pass', AIR],
  ])(
    'after %s with two tools and a restart the next run waits at its first tool',
    async (_n, args) => {
      const on = disk()
      const t = await session(on, { two: true })
      expectOk(await run(t, args))
      const left = tool(on)
      // in the same session
      expect(expectOk(await check(t, { piece: 'same' }))).toMatchObject({ waitsForTool: { n: 1 } })
      const same = await begin(t, { piece: 'same' })
      expect(await firstWait(t, same)).toBe(1)
      await abort(t, same)
      // the wait was stopped: not known now
      expect(tool(on)).toBeUndefined()
      expect(left).toBeDefined()

      const next = await session(on, { two: true })
      for (const a of [{}, AIR]) {
        const r = await begin(next, a)
        expect(await firstWait(next, r)).toBe(1)
        await abort(next, r)
      }
    },
  )

  it('the last tool is the one known after the restart, not the first', async () => {
    const on = disk()
    const t = await session(on, { two: true })
    const r = await begin(t, {})
    await until(t, r, 1)
    expectOk(await t.run('run.job.continue', { zIsRight: true }, ui))
    expect(await waitFor(() => tool(on) !== undefined)).toBe(true)
    const first = tool(on)
    expectOk(await finish(t, r))
    expect(tool(on)).not.toBe(first)
    const next = await session(on, { two: true })
    const r2 = await begin(next, {})
    expect(await firstWait(next, r2)).toBe(1)
  })

  it('a crash and a pulled cable keep the tool that cut; during a tool change they leave it unknown', async () => {
    const on = disk()
    const t = await session(on, { two: true })
    const r = await begin(t, {})
    await until(t, r, 1)
    expectOk(await t.run('run.job.continue', { zIsRight: true }, ui))
    expect(await moving(t)).toBe(true)
    const cutting = tool(on)
    expect(cutting).toBeDefined()
    // what the disk holds at this moment is what a crash leaves
    const crashed = await session(disk(structuredClone(on.d.record)), { two: true })
    const after = await begin(crashed, {})
    expect(await firstWait(crashed, after)).toBeUndefined()
    await abort(crashed, after)

    await until(t, r, 2)
    expect(on.d.record).toBeDefined()
    expect(tool(on)).toBeUndefined()
    t.serial!.opened.at(-1)!.unplug()
    expectErrCode(await r.result, 'machine.connection')
    expect(tool(on)).toBeUndefined()
  })

  it('another machine, another cable or another tool copy is not known; nor is a damaged record’s', async () => {
    const on = disk()
    const t = await session(on)
    expectOk(await run(t))
    const good = on.d.record!
    expect(good.tool).toBeDefined()
    const waitsWith = async (record: SpindleRecord | undefined) => {
      const s = await session(disk(record))
      return 'waitsForTool' in (expectOk(await check(s)) as object)
    }
    expect(await waitsWith(good)).toBe(false)
    expect(await waitsWith(undefined)).toBe(true)
    expect(await waitsWith({ ...good, machine: { ...good.machine, id: 'library:other' } })).toBe(
      true,
    )
    expect(await waitsWith({ ...good, machine: { ...good.machine, link: 'port:/dev/x' } })).toBe(
      true,
    )
    expect(await waitsWith({ ...good, tool: { ...good.tool!, key: 'changed@20' } })).toBe(true)
  })

  it('a tool changed by another copy of the app between two connections is not known (DF1536)', async () => {
    const on = disk()
    const t = await session(on)
    expectOk(await run(t))
    expect(t.status().toolInSpindle?.tool).toBeDefined()
    // the app runs on; the store finds that the record no longer counts
    expectOk(await t.run('run.connection.close', {}, ui))
    const { tool: _tool, ...unknown } = on.d.record!
    on.d.record = unknown
    await connectAgain(t)
    expect(on.d.recalls).toBe(2)
    expect(t.status().toolInSpindle).toEqual({})
    const r = await begin(t, { piece: 'same' })
    expect(await firstWait(t, r)).toBe(1)
    await abort(t, r)
  })

  it('a program that names no tool leaves it unknown, one cut with the known tool does not', async () => {
    const on = disk()
    const t = await session(on)
    expectOk(await run(t))
    const known = on.d.record!.tool!
    const cut = {
      kind: 'line',
      from: [2, 2],
      to: [12, 2],
      depth: 0.1,
      stepdown: 0.1,
      tool: { diameter: 6 },
      spindleSpeed: 3000,
      feedRate: 600,
      plungeRate: 200,
      safeZ: 5,
    }
    const quick = async (over: object) => {
      const { jobId } = expectOk(await t.run('run.quickCut.start', { cut, ...over }, ui)) as {
        jobId: string
      }
      const { result } = t.d.job(jobId).unwrap()
      let over_ = false
      void result.then(() => (over_ = true))
      expectOk(await finish(t, { jobId, result, over: () => over_ }))
    }
    await quick({ toolKey: known.key })
    expect(on.d.record!.tool).toEqual(known)
    await quick({})
    expect(tool(on)).toBeUndefined()
    expect(t.status().toolInSpindle).toEqual({})
  })

  it('keepTool counts on the record of the spindle, not only on the last cut’s', async () => {
    const on = disk()
    const t = await session(on)
    const pocket = t.s.plan(t.planId).setups.at(-1)!.operations[1]!.id
    await stopInPocket(t)
    const keep = { from: pocket, keepTool: true, piece: 'same' }
    const good = await begin(t, keep)
    expect(await firstWait(t, good)).toBeUndefined()
    await abort(t, good)
    // a change begun and stopped: nobody knows now, whatever the cut's record says
    const wait = await begin(t, { from: pocket, toolChangeFirst: true, piece: 'same' })
    expect(await firstWait(t, wait)).toBe(1)
    await abort(t, wait)
    const e = expectErrCode(await (await begin(t, keep)).result, 'run.state')
    expect(e.issues[0]?.rule).toBe('toolDiffers')
  })

  it('a start at a line numbers the program the last run streamed, waited at its tool or not', async () => {
    const on = disk()
    const t = await session(on)
    // the first run waits (its program has an M0 more than the next one's)
    const r = await begin(t, {})
    expect(await firstWait(t, r)).toBe(1)
    expectOk(await t.run('run.job.continue', { zIsRight: true }, ui))
    expect(await moving(t)).toBe(true)
    await abort(t, r)
    const hash = t.status().operationRecord!.programHash!
    const streamed = t.client.program(r.jobId)!.lines
    const c = expectOk(await check(t, { program: true, piece: 'same' })) as {
      program: { lines: string[]; points: { line: number }[] }
    }
    expect(c.program.lines).toEqual(streamed)
    const fromLine = c.program.points[0]!.line
    const at = expectOk(await check(t, { fromLine, piece: 'same' })) as {
      resume: { programHash: string }
    }
    expect(at.resume.programHash).toBe(hash)
    const resumed = await begin(t, { fromLine, programHash: hash, piece: 'same' })
    expect(await firstWait(t, resumed)).toBe(1)
    expectOk(await finish(t, resumed))
    // the lead-in's tool is confirmed as any other
    expect(on.d.record!.tool).toBeDefined()
  })
})

describe('the virtual machine', () => {
  it('takes its first tool as in, waits after a later one, and never touches the real record', async () => {
    const on = disk()
    const real = await session(on)
    expectOk(await run(real))
    const record = structuredClone(on.d.record)
    const t = await session(on, { two: true, target: 'virtual' })
    const { saves, recalls } = on.d
    expect(recalls).toBe(1)
    expect(t.status().toolInSpindle).toBeUndefined()
    const r = await begin(t, {})
    expect(await firstWait(t, r)).toBeUndefined()
    expectOk(await finish(t, r))
    const again = await begin(t, {})
    expect(await firstWait(t, again)).toBe(1)
    await abort(t, again)
    expect(on.d.record).toEqual(record)
    expect(on.d.saves).toBe(saves)
    expect(on.d.recalls).toBe(recalls)
    expect(clients.length).toBeGreaterThan(1)
  })
})
