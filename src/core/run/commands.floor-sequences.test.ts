// @module-tag heavy
// No wait for a tool lets Probe Z go down on another surface than the one it names (hardening
// DF1692), whatever ran on the piece before: sequences of runs, stops, lost links, restarts, moved
// zeros and other jobs, drawn from fixed seeds, and probed on the simulated stock at every wait.
// The everyday ones also say how often it asks. More of them: DFYOM_FLOOR_SEQUENCES=600.
// Doc: docs/modes/run-operations.md#a-floor-the-run-has-cut
import { afterEach, describe, expect, it } from 'vitest'
import { closeClients } from './commands.fixture'
import {
  bothSetups,
  drawSteps,
  seeded,
  sequence,
  tally,
  world,
  type End,
  type PlanName,
  type Said,
  type Step,
} from './floor-sequences.fixture'

afterEach(closeClients)

const { env, stdout } = (
  globalThis as unknown as {
    process: { env: Record<string, string | undefined>; stdout: { write(s: string): void } }
  }
).process
const COUNT = Number(env['DFYOM_FLOOR_SEQUENCES'] ?? 45)
const FIRST = Number(env['DFYOM_FLOOR_SEED'] ?? 1)

const run = (plan: PlanName, piece: Said, end: End = 'finish'): Step => ({
  do: 'run',
  plan,
  piece,
  from: 'beginning',
  end,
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

  it('how often it asks in everyday runs', async () => {
    const w = await world()
    const asks = async (steps: readonly Step[]) => {
      const n = tally()
      await sequence(w, steps, n, seeded(1))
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
    const both = await bothSetups()
    Object.assign(said, { setup2AfterSetup1: [both.asked, both.waits] })
    if (env['DFYOM_FLOOR_SEQUENCES'] !== undefined) stdout.write(`${JSON.stringify(said)}\n`)
    // of how many waits: none in a run of a new piece; else the first tool's, on the stock top
    expect(said).toEqual({
      newBlank: [0, 2],
      newBlankAfterOne: [0, 4],
      stoppedAndAgain: [1, 4],
      anotherNotSaid: [1, 4],
      setup2AfterSetup1: [1, 3],
      // the floor's too, once the piece has cuts that are not the plan's, or not known ones
      otherPlanThere: [2, 4],
      nothingKnown: [2, 2],
    })
  }, 180_000)

  it(`${COUNT} drawn sequences`, async () => {
    const w = await world()
    const n = tally()
    const wrong: string[] = []
    for (let seed = FIRST; seed < FIRST + COUNT; seed++) {
      const random = seeded(seed)
      await sequence(w, drawSteps(random), n, random).catch((e: Error) =>
        wrong.push(`seed ${seed}: ${e.message}`),
      )
    }
    if (env['DFYOM_FLOOR_SEQUENCES'] !== undefined) stdout.write(`${JSON.stringify(n)}\n`)
    expect(wrong).toEqual([])
    // it asked and it went down, else nothing was tried
    expect(n.asked).toBeGreaterThan(COUNT)
    expect(n.probed).toBeGreaterThan(COUNT / 4)
  }, 3_600_000)
})
