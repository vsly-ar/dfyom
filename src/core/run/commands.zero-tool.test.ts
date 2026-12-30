// @module-tag heavy
// Whose tool the Z zero is (hardening DF1628): a run whose first tool waits does not take the zero
// of another tool with one click; the host asks for the word that names that tool. Through the run
// commands on a loopback serial connection and the virtual machine.
// Doc: docs/modes/run.md#the-z-zero-after-a-tool-change-uxr4
import { afterEach, describe, expect, it } from 'vitest'
import { expectErrCode, expectOk } from '../../shared/testing/result'
import { closeClients, ui, waitFor } from './commands.fixture'
import {
  begin,
  check,
  connect,
  kept,
  part,
  run,
  stopInPocket,
  waits,
  type Run,
  type T,
} from './commands.run.fixture'
import type { SpindleRecord } from './spindle-tool'
import { startZeroOther } from './zero-level'
import type { StartZero, ZeroLevelSource } from './zero-level'
import { namedTool } from './zero-tool'

afterEach(closeClients)

/** The tool and zero records on disk, which a restarted app reads. */
const disk = () => {
  const d: { spindle?: SpindleRecord; zeros: ZeroLevelSource } = { zeros: { machines: [] } }
  return {
    spindleTool: {
      recall: () => Promise.resolve(structuredClone(d.spindle)),
      save: (r: SpindleRecord) => void (d.spindle = structuredClone(r)),
    },
    zeroLevel: {
      recall: () => Promise.resolve([structuredClone(d.zeros)]),
      save: (machines: ZeroLevelSource['machines']) => void (d.zeros = { machines }),
    },
  }
}

async function session(on = disk(), files?: ReadonlyMap<string, string>): Promise<T> {
  const k = kept()
  return part(
    { ...k, client: { ...k.client, ...on } as typeof k.client },
    true,
    false,
    false,
    files,
  )
}

const next = (t: T, args: object = {}) => t.run('run.job.continue', args, ui)
const right = { zIsRight: true }

async function firstWait(t: T, r: Run) {
  expect(await waitFor(() => r.over() || waits(t))).toBe(true)
  return t.status().job!
}
async function abort(t: T, r: Run) {
  expectOk(await t.run('job.abort', { jobId: r.jobId }, ui))
  await r.result
  expect(await waitFor(() => t.status().job === undefined && t.status().state === 'Idle')).toBe(
    true,
  )
}
/** Touched off `by` mm above the live zero. */
async function touchOff(t: T, by: number) {
  const values = [0, 0, t.status().mpos[2] - (t.status().workZero[2] + by)]
  expectOk(await t.run('run.workZero.set', { axes: ['z'], values }, ui))
}

describe('a zero far from the expected one at the first wait (DF1633)', () => {
  const off = (t: T) => t.status().job?.zeroOff

  it.each(['serial', 'virtual'] as const)(
    'a resume measures it against the zero the piece was cut with: %s',
    async (target) => {
      const t = await session()
      await connect(t, target)
      if (target === 'virtual')
        expectOk(await t.run('run.simulation.stock', { practice: true }, ui))
      await stopInPocket(t)
      const set = t.status().zeroSetWith!
      const from = t.s.plan(t.planId).setups.at(-1)!.operations[1]!.id
      const r = await begin(t, { from, piece: 'same' })
      const job = await firstWait(t, r)
      expect(job.zUnset).toBe('start')
      expect(off(t)).toBeUndefined()
      // the same tool as the zero's: nothing between the stickouts
      expect(job.toolChange!.name).toBe(namedTool(set).name)
      await touchOff(t, 1)
      expect(off(t)).toBeUndefined()
      await touchOff(t, 8)
      expect(off(t)?.by).toBeCloseTo(9, 2)
      expect(off(t)?.than).toBe(namedTool(set).name)
      // never a gate
      expectOk(await next(t))
      await waitFor(() => !waits(t))
      await abort(t, r)
    },
  )

  it('a start: against a zero set since the last cut, by the two stickouts', async () => {
    const t = await session()
    await connect(t, 'serial')
    expectOk(await run(t))
    // the zero another piece was cut with: this one may be of another thickness
    const other = await begin(t, { piece: 'new' })
    await firstWait(t, other)
    await touchOff(t, 9)
    expect(off(t)).toBeUndefined()
    await abort(t, other)

    const last = namedTool(t.status().zeroSetWith!)
    // set at the wait and not cut with yet: of the stock on the machine
    const r = await begin(t, { piece: 'new' })
    const job = await firstWait(t, r)
    const by = job.toolChange!.stickout! - last.stickout!
    await touchOff(t, by)
    expect(off(t)).toBeUndefined()
    await touchOff(t, -9)
    expect(off(t)).toMatchObject({ than: last.name })
    expect(off(t)?.by).toBeCloseTo(-9, 2)
    await abort(t, r)
  })

  it('no note without practice errors', async () => {
    const t = await session()
    await connect(t, 'virtual')
    await stopInPocket(t)
    const from = t.s.plan(t.planId).setups.at(-1)!.operations[1]!.id
    const r = await begin(t, { from, piece: 'same' })
    await firstWait(t, r)
    await touchOff(t, 9)
    expect(off(t)).toBeUndefined()
    await abort(t, r)
  })
})

describe('the first tool of a run and the zero of another tool (DF1628)', () => {
  it('real machine: the zero of the last run’s tool needs the word that names it', async () => {
    const t = await session()
    await connect(t, 'serial')
    // nothing is known of the first zero: today's one word
    const first = await begin(t, {})
    expect((await firstWait(t, first)).zeroTool).toBeUndefined()
    await abort(t, first)

    expectOk(await run(t))
    const last = t.status().toolInSpindle!.tool!
    // on the stock top, with the last tool still in
    await touchOff(t, 1)
    expect(t.status().zeroLevel).toBeUndefined()
    const r = await begin(t, { piece: 'same' })
    const job = await firstWait(t, r)
    expect(job.zUnset).toBe('start')
    expect(job.toolChange!.name).not.toBe(last.name)
    expect(job.zeroTool).toMatchObject({ name: last.name })
    const e = expectErrCode(await next(t, right), 'run.state')
    expect(e.issues[0]).toMatchObject({ path: ['zAnyway'], rule: 'zAnyway' })
    expect(e.message).toContain(last.name)
    expect(e.message).toContain(job.toolChange!.name)
    for (const zAnyway of [{ tool: 'Other' }, { needed: 0 }])
      expectErrCode(await next(t, { ...right, zAnyway }), 'run.state')
    expect(t.status().job).toMatchObject({ phase: 'toolChange', line: job.line })
    expectOk(await next(t, { ...right, zAnyway: { tool: last.name } }))
    await waitFor(() => !waits(t))
    await abort(t, r)
  })

  it('Z set at the wait is this tool’s, also after a stop there', async () => {
    const t = await session()
    await connect(t, 'serial')
    expectOk(await run(t))
    const r = await begin(t, { piece: 'same' })
    await firstWait(t, r)
    await touchOff(t, 1)
    expect(t.status().job?.zeroTool).toBeUndefined()
    await abort(t, r)
    const again = await begin(t, { piece: 'same' })
    expect((await firstWait(t, again)).zeroTool).toBeUndefined()
    expectOk(await next(t, right))
    await waitFor(() => !waits(t))
    await abort(t, again)
  })

  it('stopped at the wait with nothing set: still the other tool’s', async () => {
    const t = await session()
    await connect(t, 'serial')
    expectOk(await run(t))
    const last = t.status().toolInSpindle!.tool!
    await abort(
      t,
      await (async (r) => (await firstWait(t, r), r))(await begin(t, { piece: 'same' })),
    )
    expect(t.status().toolInSpindle).toEqual({})
    const r = await begin(t, { piece: 'same' })
    expect((await firstWait(t, r)).zeroTool).toMatchObject({ name: last.name })
    // its zero is on the facing's floor too: the word names both
    const level = { level: -1, needed: 0 }
    for (const zAnyway of [level, { tool: last.name }])
      expectErrCode(await next(t, { ...right, zAnyway }), 'run.state')
    expectOk(await next(t, { ...right, zAnyway: { ...level, tool: last.name } }))
    await waitFor(() => !waits(t))
    await abort(t, r)
  })

  it('after a restart: known from the tool and the zero on record', async () => {
    const on = disk()
    const t = await session(on)
    await connect(t, 'serial')
    expectOk(await run(t))
    const last = t.status().toolInSpindle!.tool!
    const z = t.status().workZero[2]
    const later = await session(on)
    // the fixture's own homing sets a zero: with the recorded tool in
    await connect(later, 'serial')
    expect(later.status().workZero[2]).toBeCloseTo(z, 3)
    const r = await begin(later, {})
    expect((await firstWait(later, r)).zeroTool).toMatchObject({ name: last.name })
    await abort(later, r)
  })

  it('the virtual machine asks only with practice errors', async () => {
    const t = await session()
    await connect(t, 'virtual')
    expectOk(await run(t))
    const exact = await begin(t, {})
    expect((await firstWait(t, exact)).zeroTool).toBeUndefined()
    await abort(t, exact)
    expectOk(await t.run('run.simulation.stock', { practice: true }, ui))
    expectOk(await run(t))
    const r = await begin(t, {})
    expect((await firstWait(t, r)).zeroTool).toBeDefined()
    expectErrCode(await next(t, right), 'run.state')
    await abort(t, r)
  })

  it('a file that starts at once: the check names both tools, the start is free', async () => {
    const lines = [
      'G21 G90',
      '(DFYOM TOOL CHANGE 1: Other cutter, stickout 30 mm)',
      'G0 Z5',
      'G0 X10 Y10',
      'G1 Z-1 F900',
      'G0 Z5',
      'M30',
    ]
    const file = '/files/part.nc'
    const t = await session(disk(), new Map([[file, lines.join('\n')]]))
    await connect(t, 'serial')
    const zero = async () =>
      startZeroOther(
        (expectOk(await check(t, { file })) as { zeroNeeded?: StartZero }).zeroNeeded,
        t.status(),
      )
    expect(await zero()).toBeUndefined()
    expectOk(await run(t))
    await touchOff(t, 1)
    expect(await zero()).toMatchObject({
      refused: false,
      tool: {
        set: { name: t.status().toolInSpindle!.tool!.name },
        needed: { name: 'Other cutter' },
      },
    })
  })
})
