// @module-tag heavy
// Hardening DF906: what the Run panels do with a push. The inspector, the navigator and the 3D
// view's host do not render for a push that only moves the machine or counts lines, and nothing
// that matters waits: each assertion here follows its push directly, with no wait in between.
// Doc: docs/modes/run-v0.1.md#the-windows-pace-df690
import { screen, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { expectNoAxeViolations } from '../../test/render'
import { connectAndHome, machineGroup, renderRun } from './run-mode.fixture'

/** Renders of each reader, counted by a hook or component only it uses. */
const renders = vi.hoisted(() => ({ inspector: 0, navigator: 0, scene: 0 }))
vi.mock('./RunTools', async (load) => {
  const real = await load<typeof import('./RunTools')>()
  return {
    ...real,
    RunTools: (props: Parameters<typeof real.RunTools>[0]) => {
      renders.inspector++
      return <real.RunTools {...props} />
    },
  }
})
vi.mock('./useRunCoordinates', async (load) => {
  const real = await load<typeof import('./useRunCoordinates')>()
  return {
    ...real,
    useRunCoordinates: (...a: Parameters<typeof real.useRunCoordinates>) => {
      renders.scene++
      return real.useRunCoordinates(...a)
    },
  }
})
vi.mock('./runInfoViews', async (load) => {
  const real = await load<typeof import('./runInfoViews')>()
  return {
    ...real,
    useHomingViews: (...a: Parameters<typeof real.useHomingViews>) => {
      renders.navigator++
      return real.useHomingViews(...a)
    },
  }
})
const reset = () => Object.assign(renders, { inspector: 0, navigator: 0, scene: 0 })
beforeEach(reset)

const JOB = {
  jobId: 'run-1',
  phase: 'streaming' as const,
  line: 5,
  startedAt: '2026-12-27T10:00:00Z',
  elapsedSeconds: 65,
}

async function running() {
  const t = await renderRun()
  await connectAndHome(t)
  await t.user.click(screen.getByRole('button', { name: 'Inspector' }))
  const inspector = screen.getByRole('complementary', { name: 'Inspector' })
  t.machine.push({ workZero: [-100, -100, -20] })
  t.machine.push({
    state: 'Run',
    mpos: [-90, -90, -20],
    wpos: [10, 10, 0],
    feed: 600,
    spindle: 18000,
    job: JOB,
  })
  return { ...t, inspector }
}

describe('a push in Run (DF906)', () => {
  it('that only moves the machine shows at once in the position, and renders neither panel', async () => {
    const t = await running()
    const dro = within(t.inspector).getByRole('table', { name: 'Position' })
    const x = within(dro).getByRole('cell', { name: 'Machine position X' })
    reset()
    for (let i = 1; i <= 5; i++) {
      t.machine.push({
        mpos: [-90 + i, -90, -20],
        wpos: [10 + i, 10, 0],
        feed: 600 + i,
        job: { ...JOB, line: 5 + i, elapsedSeconds: 65 + i },
      })
      expect(x).toHaveTextContent(`${(-90 + i).toFixed(3)}`)
      expect(within(t.inspector).getByText(`01:${String(5 + i).padStart(2, '0')}`)).toBeVisible()
    }
    expect(renders.inspector).toBe(0)
    expect(renders.navigator).toBe(0)
  })

  // docs/modes/run-recovery.md#sleep-keys-and-menus-df1668
  it('that says the sleep lock was refused shows it in the run, and goes when it is had', async () => {
    const t = await running()
    const said = () => within(t.inspector).queryByText('Sleep key not blocked')
    expect(said()).toBeNull()
    t.machine.push({ job: { ...JOB, canSleep: true } })
    expect(said()).toBeVisible()
    await expectNoAxeViolations()
    t.machine.push({ job: JOB })
    expect(said()).toBeNull()
  })

  it('that only counts lines and time leaves the 3D view alone; a move does not', async () => {
    const t = await running()
    reset()
    for (let i = 1; i <= 5; i++)
      t.machine.push({ job: { ...JOB, line: 5 + i, elapsedSeconds: 65 + i } })
    expect(renders.scene).toBe(0)
    t.machine.push({ mpos: [-80, -90, -20], wpos: [20, 10, 0] })
    expect(renders.scene).toBeGreaterThan(0)
  })

  it('that holds, resumes or stops the run shows at once, and Feed hold and Stop go out', async () => {
    const t = await running()
    const group = within(machineGroup()!)
    await t.user.click(group.getByRole('button', { name: 'Feed hold' }))
    expect(t.callsOf('job.pause')).toHaveLength(1)
    t.machine.push({ state: 'Hold:0', job: { ...JOB, phase: 'held' } })
    expect(group.getByRole('button', { name: 'Resume' })).toBeEnabled()
    await t.user.click(group.getByRole('button', { name: 'Stop' }))
    expect(t.callsOf('job.abort')).toHaveLength(1)
    const { job: _job, ...idle } = t.machine.status
    t.machine.status = idle
    t.machine.push({ state: 'Idle', spindle: 0 })
    // nothing runs: Home and the zero are allowed again
    expect(within(t.nav()).getByRole('button', { name: 'Home' })).toBeEnabled()
    expect(within(t.inspector).getByRole('button', { name: 'Set X zero' })).toBeEnabled()
  })

  it('that brings an alarm or loses the position shows at once', async () => {
    const t = await running()
    const { job: _job, ...idle } = t.machine.status
    t.machine.status = idle
    t.machine.push({ state: 'Alarm', homed: false, alarm: { code: 1, text: 'Hard limit' } })
    expect(within(t.nav()).getByRole('button', { name: 'Reset and unlock' })).toBeEnabled()
    expect(within(t.nav()).getByRole('button', { name: 'Jog X+' })).toBeDisabled()
    expect(within(t.inspector).getByRole('button', { name: 'Set X zero' })).toBeDisabled()
    expect(within(t.inspector).getByRole('table', { name: 'Position' })).toHaveAttribute(
      'data-known',
      'false',
    )
  })
})
