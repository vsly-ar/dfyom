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

  // DF1570: the zero a tool left on a lower surface, at the wait of a tool that needs a higher one
  describe('"Z is already right" with the zero on another surface', () => {
    const FLOOR = '(Z0 for tool 2: Pocket 1 floor, 3.00 below the stock top)'
    const ON = 'Pocket 1 floor, 3.00 below the stock top'
    /** Tool 2 on the floor, then `third` on the stock top; waits at the third change. */
    async function atThird(third: string, target: Target = 'serial') {
      const lines = LINES.flatMap((l) =>
        l.startsWith('(DFYOM TOOL CHANGE 2')
          ? [FLOOR, l]
          : [l.startsWith('(DFYOM TOOL CHANGE 3') ? third : l],
      )
      const t = await part(kept(), false, false, true, new Map([[FILE, lines.join('\n')]]))
      await connect(t, target)
      const r = await begin(t, { file: FILE })
      await atTool(t, 2)
      return { t, r }
    }
    const OTHER = LINES.find((l) => l.startsWith('(DFYOM TOOL CHANGE 3'))!

    it('higher than needed: goes on; lower: only with a word that names both', async () => {
      const { t, r } = await atThird(OTHER)
      // the stock top, 3 mm above the floor: too shallow at worst
      expect(t.status().job?.zeroOther).toEqual({
        ...{ level: 0, surface: 'the stock top', needed: -3, neededSurface: ON },
      })
      expectOk(await next(t, { zIsRight: true }))
      await waitFor(() => t.status().job?.toolChange?.n === 3)
      await atTool(t, 3)
      expect(t.status().job?.zeroOther).toEqual({
        ...{ level: -3, surface: ON, needed: 0, neededSurface: 'the stock top' },
      })
      const e = expectErrCode(await next(t, { zIsRight: true }), 'run.state')
      expect(e.issues[0]).toMatchObject({ path: ['zAnyway'], rule: 'zAnyway' })
      expect(e.message).toContain(ON)
      expect(e.message).toContain('the stock top')
      // the word for another zero, or alone, is none for this one
      for (const zAnyway of [{ level: -2, needed: 0 }, { needed: 0 }, { level: -3, needed: -3 }])
        expectErrCode(await next(t, { zIsRight: true, zAnyway }), 'run.state')
      expectErrCode(await next(t, { zAnyway: { level: -3, needed: 0 } }), 'run.state')
      expect(t.status().job?.phase).toBe('toolChange')
      expectOk(await next(t, { zIsRight: true, zAnyway: { level: -3, needed: 0 } }))
      expectOk(await r.result)
      expect(t.status().zeroLevel, 'said to be the stock top').toBeUndefined()
    })

    it('Z set at the wait: no word needed', async () => {
      const { t, r } = await atThird(OTHER)
      await touchOff(t, -3)
      expect(t.status().job?.zeroOther).toBeUndefined()
      expectOk(await next(t))
      await waitFor(() => t.status().job?.toolChange?.n === 3)
      await atTool(t, 3)
      await touchOff(t, 3)
      expect(t.status().job?.zeroOther).toBeUndefined()
      expectOk(await next(t))
      expectOk(await r.result)
    })

    it('the exact virtual machine: its tools all reach alike, nothing is asked', async () => {
      const { t, r } = await atThird(OTHER, 'virtual')
      expect(t.status().job?.zeroOther).toBeUndefined()
      expectOk(await next(t))
      await waitFor(() => t.status().job?.toolChange?.n === 3)
      await atTool(t, 3)
      expectOk(await next(t))
      expectOk(await r.result)
    })
  })
})
