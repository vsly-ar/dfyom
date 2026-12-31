// @module-tag heavy
// Probe Z goes down unasked only in the run of a new piece, and there only on the surface that the
// wait names (hardening DF1692), whatever ran on the piece before: sequences of runs, stops, lost
// links, restarts, moved and wrong zeros and other jobs, drawn from fixed seeds, and probed on the
// simulated stock at every wait.
// The everyday ones also say how often it asks. More of them: DFYOM_FLOOR_SEQUENCES=600.
// Doc: docs/modes/run-operations.md#a-floor-the-run-has-cut
import { afterEach, describe, expect, it } from 'vitest'
import { closeClients } from './commands.fixture'
import {
  drawSteps,
  seeded,
  sequence,
  tally,
  twoSetups,
  world,
  type End,
  type PlanName,
  type RunStep,
  type Said,
  type Step,
  type World,
} from './floor-sequences.fixture'

afterEach(closeClients)

const { env, stdout } = (
  globalThis as unknown as {
    process: { env: Record<string, string | undefined>; stdout: { write(s: string): void } }
  }
).process
const COUNT = Number(env['DFYOM_FLOOR_SEQUENCES'] ?? 40)
const FIRST = Number(env['DFYOM_FLOOR_SEED'] ?? 1)

const run = (
  plan: PlanName,
  piece: Said,
  end: End = 'finish',
  more: Partial<RunStep> = {},
): Step => ({
  do: 'run',
  plan,
  piece,
  from: 'beginning',
  end,
  ...more,
})

describe('Probe Z at the waits of any sequence of runs (DF1692)', () => {
  it('two wrong Z0 a review found: after a finished run, and over another plan’s pocket', async () => {
    const w = await world()
    const wrong: string[] = []
    for (const steps of [
      ...([undefined, 'same', 'cut'] as const).map((p) => [run('A', 'new'), run('A', p)]),
      [run('A', 'new'), run('marked', 'same')],
      ...([undefined, 'same', 'cut'] as const).map((p) => [run('A', 'new'), run('B', p)]),
      [run('A', 'new'), { do: 'ledgerLost' }, run('edited', 'same')] as const,
    ])
      await sequence(w, steps, tally(), seeded(1)).catch((e: Error) => wrong.push(e.message))
    expect(wrong).toEqual([])
  }, 180_000)

  // DF1727: the ledger can't tell these, so a floor's spot is named over another cut
  it('three histories the record cannot tell apart: it asks at each wait', async () => {
    const w = await world()
    const at0 = { old: true, at: 0 } as const
    const last = async (on: World, steps: readonly Step[], asking: number) => {
      const n = tally()
      await sequence(on, steps, n, seeded(1))
      expect(n.asked, JSON.stringify({ n, steps })).toBe(asking)
      return n.spotWrong
    }
    // the first setup cut at two X/Y zeros below
    const wrong = [
      // "New piece" by mistake, stopped before a cut
      await last(w, [run('A', 'new'), run('B', 'new', 'stopAtWait', at0), run('B', 'same')], 2),
      // zeroed 2 mm too low: the next facing cuts air
      await last(w, [run('A', 'new', 'finish', { off: -2 }), run('A', 'same')], 2),
    ]
    closeClients()
    const setup = (index: number, piece: Said) => run('A', piece, 'finish', { setup: index })
    wrong.push(
      await last(
        await twoSetups(),
        [
          setup(0, 'new'),
          { do: 'zeroMoved' },
          setup(0, 'same'),
          { do: 'zeroBack' },
          setup(1, 'same'),
        ],
        3,
      ),
    )
    stdout.write(`${JSON.stringify({ spotWrong: wrong })}\n`)
  }, 180_000)

  it('how often it asks in everyday runs', async () => {
    const w = await world()
    const asks = async (steps: readonly Step[]) => {
      const n = tally()
      await sequence(w, steps, n, seeded(1))
      // every run of it went on, and stopped where it should
      expect(n, JSON.stringify(steps)).toMatchObject({ refused: {}, late: 0 })
      expect(n.runs).toBe(steps.filter((s) => s.do === 'run').length)
      return [n.asked, n.waits]
    }
    const said = {
      newBlank: await asks([run('A', 'new')]),
      newBlankAfterOne: await asks([run('A', 'new'), run('A', 'new')]),
      stoppedAndAgain: await asks([run('A', 'new', 'stopCutting'), run('A', 'same')]),
      anotherNotSaid: await asks([run('A', 'new'), run('A', undefined)]),
      otherPlanThere: await asks([run('A', 'new'), run('B', 'same')]),
      nothingKnown: await asks([{ do: 'ledgerLost' }, run('A', undefined)]),
    }
    closeClients()
    const n = tally()
    const setups = [
      run('A', 'new', 'finish', { setup: 0 }),
      run('A', 'same', 'finish', { setup: 1 }),
    ]
    await sequence(await twoSetups(), setups, n, seeded(1))
    Object.assign(said, { setup2AfterSetup1: [n.asked, n.waits] })
    if (env['DFYOM_FLOOR_SEQUENCES'] !== undefined) stdout.write(`${JSON.stringify(said)}\n`)
    // of how many waits: none in a run of a new piece, each in any other
    expect(said, JSON.stringify(said)).toEqual({
      newBlank: [0, 2],
      newBlankAfterOne: [0, 4],
      stoppedAndAgain: [2, 3],
      anotherNotSaid: [2, 4],
      setup2AfterSetup1: [2, 3],
      otherPlanThere: [2, 4],
      nothingKnown: [2, 2],
    })
  }, 180_000)

  it.each([
    ['of one setup', COUNT, false],
    ['of two setups', Math.ceil(COUNT / 4), true],
  ] as const)(
    'drawn sequences %s: %i',
    async (_name, count, setups) => {
      const w = await (setups ? twoSetups() : world())
      const n = tally()
      const wrong: string[] = []
      for (let seed = FIRST; seed < FIRST + count; seed++) {
        const random = seeded(seed)
        await sequence(w, drawSteps(random, setups), n, random).catch((e: Error) =>
          wrong.push(`seed ${seed}: ${e.message}`),
        )
      }
      if (env['DFYOM_FLOOR_SEQUENCES'] !== undefined) stdout.write(`${JSON.stringify(n)}\n`)
      expect(wrong).toEqual([])
      // the runs went on, it asked and it went down: else nothing was tried
      const all = JSON.stringify(n)
      expect(n.runs, all).toBeGreaterThan(count * 1.5)
      expect(n.late, all).toBeLessThan(n.runs / 10)
      expect(n.asked, all).toBeGreaterThan(count)
      // (about one in three sequences; a few of them may have none, whatever the seed)
      expect(n.probed, all).toBeGreaterThan(count / 10 - 3)
    },
    3_600_000,
  )
})
