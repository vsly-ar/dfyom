// @module-tag heavy
// Alpha 1c UXR4 (SF2, DF1217): after a tool change a run goes on only with Z set for the new tool,
// or the word that it is already right; a zero far from the one the stickouts give is noted.
// Through the run commands, on the virtual machine and a real-type (loopback) connection.
// Doc: docs/modes/run.md#the-z-zero-after-a-tool-change-uxr4
import { afterEach, describe, expect, it } from 'vitest'
import { expectErrCode, expectOk } from '../../shared/testing/result'
import { agent, closeClients, sleep, ui, waitFor } from './commands.fixture'
import { begin, connect, kept, part, type T, type Target } from './commands.run.fixture'

afterEach(closeClients)

const FILE = '/files/part.nc'
const LINES = [
  'G21 G90',
  '(DFYOM TOOL CHANGE 1: Flat 6, stickout 30 mm)',
  'G0 Z5',
  'G0 X10 Y10',
  'G1 Z-1 F900',
  'G0 Z5',
  '(DFYOM TOOL CHANGE 2: Drill 3, stickout 22 mm)',
  'M0',
  'G0 X12 Y10',
  'G1 Z-2 F900',
  'G0 Z5',
  '(DFYOM TOOL CHANGE 3: Flat 4, stickout 25 mm)',
  'M0',
  'G0 X20 Y20',
  'G1 Z-1 F900',
  'G0 Z5',
  'M30',
]

async function started(target: Target, practice = false) {
  const t = await part(kept(), false, false, true, new Map([[FILE, LINES.join('\n')]]))
  await connect(t, target)
  if (practice) expectOk(await t.run('run.simulation.stock', { practice: true }, ui))
  const r = await begin(t, { file: FILE })
  await atTool(t, 2)
  return { t, r }
}
const atTool = async (t: T, n: number) =>
  expect(
    await waitFor(
      () => t.status().job?.phase === 'toolChange' && t.status().job?.toolChange?.n === n,
    ),
  ).toBe(true)
const next = (t: T, args: object = {}, source = ui) => t.run('run.job.continue', args, source)
/** Touched off `by` mm above the live zero. */
const touchOff = async (t: T, by: number) => {
  const values = [0, 0, t.status().mpos[2] - (t.status().workZero[2] + by)]
  expectOk(await t.run('run.workZero.set', { axes: ['z'], values }, ui))
}

describe('the Z zero after a tool change (UXR4)', () => {
  it('no Continue on the last tool’s zero: Z set again, or said to be right, each time', async () => {
    const { t, r } = await started('serial')
    expect(t.status().job?.zUnset).toBe('tool')
    const { mpos, job } = t.status()
    const e = expectErrCode(await next(t), 'run.state')
    expect(e.issues[0]).toMatchObject({ path: ['zIsRight'], rule: 'zUnset' })
    await sleep(50)
    expect(t.status().mpos).toEqual(mpos)
    expect(t.status().job).toMatchObject({ phase: 'toolChange', line: job!.line })
    // X and Y do not count
    expectOk(await t.run('run.workZero.set', { axes: ['x', 'y'], values: [0, 0, 0] }, ui))
    expect(t.status().job?.zUnset).toBe('tool')
    await touchOff(t, 0)
    expect(t.status().job?.zUnset).toBeUndefined()
    expectOk(await next(t))
    // the next change asks anew
    await atTool(t, 3)
    expect(t.status().job?.zUnset).toBe('tool')
    expectErrCode(await next(t), 'run.state')
    // an agent cannot say it on a real connection
    expectErrCode(await next(t, { zIsRight: true }, agent), 'permission.denied')
    expectOk(await next(t, { zIsRight: true }))
    expectOk(await r.result)
  })

  it('notes a zero far from the last tool’s and the two stickouts (DF1217)', async () => {
    const { t, r } = await started('serial')
    // 22 mm after 30 mm: 8 mm lower
    await touchOff(t, -8)
    expect(t.status().job?.zeroOff).toBeUndefined()
    // the bed touched, not the stock
    await touchOff(t, -12)
    expect(t.status().job?.zeroOff).toMatchObject({ than: 'Flat 6' })
    expect(t.status().job?.zeroOff?.by).toBeCloseTo(-12, 2)
    // never a gate
    expectOk(await next(t))
    await atTool(t, 3)
    // counted from the zero the tool before really got
    await touchOff(t, 3)
    expect(t.status().job?.zeroOff).toBeUndefined()
    expectOk(await next(t))
    expectOk(await r.result)
  })

  it('the virtual machine: tools as long as the last one go on, with practice errors they do not', async () => {
    const exact = await started('virtual')
    expect(exact.t.status().job?.zUnset).toBe('tool')
    // the last zero holds for every tool, whatever its stickout
    await touchOff(exact.t, 0)
    expect(exact.t.status().job?.zeroOff).toBeUndefined()
    expectOk(await next(exact.t))
    await atTool(exact.t, 3)
    expectOk(await next(exact.t))
    expectOk(await exact.r.result)

    const { t, r } = await started('virtual', true)
    expectErrCode(await next(t, {}, agent), 'run.state')
    expectOk(await next(t, { zIsRight: true }, agent))
    await atTool(t, 3)
    await touchOff(t, 1)
    expectOk(await next(t, {}, agent))
    expectOk(await r.result)
  })
})
