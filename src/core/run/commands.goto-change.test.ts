// @module-tag heavy
// DF1199: Go to coordinates while a run waits at a tool change, on a real-type (loopback)
// connection: wherever the move ends, low inside the cut pocket too, the run goes on from its own
// first moves: up to the clearance height, the spindle, then across and down into the same hole.
// Doc: docs/modes/run-goto.md#at-a-tool-or-setup-change-df1199
import { afterEach, describe, expect, it } from 'vitest'
import { expectErrCode, expectOk } from '../../shared/testing/result'
import { closeClients, ui, waitFor } from './commands.fixture'
import { begin, connect, kept, part, waits, type T } from './commands.run.fixture'
import { goToMoves, goToSafeZ, machineTopZ, type GoToLift, type Vec3 } from './goto'

afterEach(closeClients)

const wcoOf = (t: T): Vec3 => {
  const s = t.status()
  return [s.mpos[0] - s.wpos[0], s.mpos[1] - s.wpos[1], s.mpos[2] - s.wpos[2]]
}
const near = (a: readonly number[], b: readonly number[]) =>
  a.every((v, i) => Math.abs(v - b[i]!) < 2e-3)

/** Goes to a work point as the dialog does: its steps as jogs, then Idle there. */
async function goTo(t: T, target: Vec3, lift: GoToLift): Promise<void> {
  const s = t.status()
  const envelope = s.envelope
  const steps = expectOk(
    goToMoves({
      from: s.mpos,
      wco: wcoOf(t),
      target,
      frame: 'work',
      mode: 'absolute',
      safeZ: goToSafeZ({ wcoZ: wcoOf(t)[2], envelope }),
      lift,
      top: machineTopZ(envelope),
      envelope,
    }),
  )
  for (const { to } of steps)
    expectOk(await t.run('run.machine.jog', { to: [...to], feed: 2000 }, ui))
  const end = steps.at(-1)!.to
  expect(await waitFor(() => t.status().state === 'Idle' && near(t.status().mpos, end))).toBe(true)
}

describe('Go to at a tool change (DF1199)', () => {
  it.each([
    ['low inside the pocket the last tool cut', [55, 32, -2], 'top'],
    ['across the part at the height it waited at, beside it', [-8, 70, 20], 'none'],
    ['down on the stock where the zero is probed', [5, 5, 0], 'top'],
  ] as const)('%s: the run goes on as without the move', async (_name, target, lift) => {
    const t = await part(kept(), true, false, true)
    await connect(t, 'serial')
    const r = await begin(t, {})
    const n = () => t.status().job?.toolChange?.n
    while (n() !== 2) {
      expect(await waitFor(() => r.over() || waits(t))).toBe(true)
      expect(r.over()).toBe(false)
      if (n() === 2) break
      expectOk(await t.run('run.job.continue', { zIsRight: true }, ui))
      await waitFor(() => !waits(t))
    }
    expect(t.status().spindle).toBe(0)
    // the new tool is 3 mm longer: its zero is set, then the move
    const [x, y, z] = t.status().wpos
    expectOk(await t.run('run.workZero.set', { axes: ['z'], values: [x, y, z - 3] }, ui))
    expect(await waitFor(() => Math.abs(t.status().wpos[2] - (z - 3)) < 2e-3)).toBe(true)
    await goTo(t, target, lift)
    expect(t.status().job?.phase).toBe('toolChange')
    expect(near(t.status().wpos, target)).toBe(true)

    const wco = wcoOf(t)
    const { samples, lines } = t.serial!.opened[0]!.emulator.trace
    const [from, sent] = [samples.length, lines.length]
    expectOk(await t.run('run.job.continue', { zIsRight: true }, ui))
    expect(await waitFor(() => r.over() || waits(t))).toBe(true)
    expectOk(await r.result)

    const path = samples.slice(from).map((p) => p.mpos.map((v, i) => v - wco[i]!))
    const at = (p: readonly number[], q: readonly number[]) =>
      Math.hypot(p[0]! - q[0]!, p[1]! - q[1]!) < 0.05
    const HOLE = [15, 15]
    // straight up out of the pocket, over the stock on the way, down only at the hole
    const between = path.filter((p) => !at(p, target))
    const toHole = between.slice(
      0,
      between.findIndex((p) => Math.hypot(p[0]! - 15, p[1]! - 15) < 3),
    )
    for (const p of toHole) expect(p[2]).toBeGreaterThan(0.5)
    for (const p of path)
      if (p[2]! < -0.01 && !at(p, target))
        expect(Math.hypot(p[0]! - HOLE[0]!, p[1]! - HOLE[1]!)).toBeLessThan(3)
    expect(Math.min(...path.filter((p) => !at(p, target)).map((p) => p[2]!))).toBeCloseTo(-4, 1)
    // the spindle runs before the first cut
    const after = lines.slice(sent).map((l) => l.text)
    const m3 = after.findIndex((l) => /^M3/.test(l))
    expect(m3).toBeGreaterThanOrEqual(0)
    expect(
      after.findIndex((l) => /(^|[^\w.])G[123](?!\d)/.test(l.replace(/\(.*?\)/g, ''))),
    ).toBeGreaterThan(m3)
  })

  it('nothing moves once the run goes on', async () => {
    const t = await part(kept(), true)
    await connect(t, 'virtual')
    const r = await begin(t, {})
    expect(await waitFor(() => waits(t))).toBe(true)
    expectOk(await t.run('run.job.continue', { zIsRight: true }, ui))
    expectErrCode(
      await t.run('run.machine.jog', { to: [...t.status().mpos], feed: 500 }, ui),
      'run.state',
    )
    expectOk(await t.run('job.abort', { jobId: r.jobId }, ui))
    await r.result
  })
})
