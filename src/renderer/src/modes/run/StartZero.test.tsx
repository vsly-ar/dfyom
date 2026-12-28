// Start run? shows a Z zero on another surface than the first tool needs (hardening DF1572).
// Doc: docs/modes/z-reference.md#before-start-is-pressed-df1572
import { act, screen, waitFor, within } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { expectNoAxeViolations } from '../../test/render'
import { connectAndHome, renderRun } from './run-mode.fixture'
import { runStoreOf } from './run-store'

const FLOOR = 'Pocket 1 floor, 3.00 below the stock top'
const TOP = { level: 0, surface: 'the stock top' }

async function ready() {
  const t = await renderRun()
  await connectAndHome(t)
  t.machine.push({ workZero: [-9, -8, -7], workZeroSet: true })
  const store = runStoreOf(t.bridge)
  const open = async () => {
    act(() => store.getState().setPreflightOpen(true))
    const dialog = screen.getByRole('dialog', { name: 'Start run?' })
    await waitFor(() => expect(store.getState().preflightCheck.state).toBe('done'))
    return dialog
  }
  const startOf = (d: HTMLElement) => within(d).getByRole('button', { name: 'Start simulation' })
  return { ...t, store, open, startOf }
}

describe('Start run? on a Z zero of another surface (DF1572)', () => {
  it('a lower one: both surfaces, Start off, and Set Z zero… leads to the Z zero', async () => {
    const t = await ready()
    t.machine.zeroNeeded = TOP
    t.machine.push({ zeroLevel: -3, zeroSurface: FLOOR })
    const d = await t.open()
    const note = d.querySelector('[data-start-zero]')!
    expect(note).toHaveAttribute('data-start-zero', 'refused')
    expect(note).toHaveTextContent('Z0 is on another surface than the first tool needs')
    expect(note).toHaveTextContent(`Z0 is on${FLOOR}First tool needsthe stock top`)
    expect(d.querySelector('[data-preflight-reason]')).toHaveTextContent('Set Z zero')
    expect(t.startOf(d)).toBeDisabled()
    await expectNoAxeViolations()
    await t.user.click(within(d).getByRole('button', { name: 'Set Z zero…' }))
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Start run?' })).toBeNull())
    await waitFor(() => expect(screen.getByRole('button', { name: 'Set Z zero' })).toHaveFocus())
    expect(t.callsOf('run.workZero.set')).toEqual([])
    expect(t.callsOf('run.job.start')).toEqual([])
  })

  it('one not known; set meanwhile, Start is free at once', async () => {
    const t = await ready()
    t.machine.zeroNeeded = TOP
    t.machine.push({ zeroLevelUnknown: true })
    const d = await t.open()
    expect(d.querySelector('[data-start-zero]')).toHaveTextContent('Z0 is onNot known')
    expect(t.startOf(d)).toBeDisabled()
    act(() => {
      const { zeroLevelUnknown: _, ...rest } = t.machine.status
      t.machine.status = rest
    })
    t.machine.push({})
    await waitFor(() => expect(t.startOf(d)).toBeEnabled())
    expect(d.querySelector('[data-start-zero]')).toBeNull()
  })

  it('a higher one is said and never blocks; a run that waits at its tool shows nothing', async () => {
    const t = await ready()
    t.machine.zeroNeeded = { level: -3, surface: FLOOR }
    let d = await t.open()
    expect(d.querySelector('[data-start-zero="higher"]')).toHaveTextContent(
      `Z0 is onthe stock topFirst tool needs${FLOOR}`,
    )
    expect(t.startOf(d)).toBeEnabled()
    act(() => t.store.getState().setPreflightOpen(false))
    delete t.machine.zeroNeeded
    t.machine.waitsForTool = { n: 1, name: 'Flat 6' }
    t.machine.push({ zeroLevelUnknown: true })
    d = await t.open()
    expect(d.querySelector('[data-start-zero]')).toBeNull()
    expect(t.startOf(d)).toBeEnabled()
  })

  it('a zero set with another tool than a file’s first: both named, Start stays free (DF1628)', async () => {
    const t = await ready()
    t.machine.zeroNeeded = { ...TOP, tool: { name: 'Drill 6', keys: [] } }
    t.machine.push({ zeroSetWith: { key: 'x@30', name: 'Flat 6' } })
    const d = await t.open()
    expect(d.querySelector('[data-start-zero="tool"]')).toHaveTextContent(
      'Z0 set with another tool',
    )
    expect(d.querySelector('[data-start-zero]')).toHaveTextContent(
      'Z0 set withFlat 6First toolDrill 6',
    )
    expect(t.startOf(d)).toBeEnabled()
    t.machine.push({ zeroSetWith: { key: 'y@31', name: 'Drill 6' } })
    await waitFor(() => expect(d.querySelector('[data-start-zero]')).toBeNull())
  })

  it('a start refused before anything moved is not a failed run', async () => {
    const t = await ready()
    t.machine.progress = { done: 0, total: 20, label: 'started' }
    t.machine.push({ state: 'Idle', ...t.machine.job('streaming') })
    t.machine.outcome = {
      ok: false,
      error: {
        ...{ code: 'run.state', message: 'x', issues: [] },
        frames: [{ where: 'run.job.start', data: { notStarted: true } }],
      },
    }
    const { job: _job, ...idle } = t.machine.status
    t.machine.status = idle
    t.machine.push({ state: 'Idle' })
    const dialog = await screen.findByRole('dialog', { name: 'The run did not start' })
    expect(dialog).toHaveTextContent('Nothing moved.')
    await t.user.click(within(dialog).getByRole('button', { name: 'Close' }))
    await t.user.click(screen.getByRole('button', { name: 'Inspector' }))
    const inspector = screen.getByRole('complementary', { name: 'Inspector' })
    expect(inspector).toHaveTextContent('Run did not start')
    expect(inspector).not.toHaveTextContent('Run failed')
    expect(inspector).not.toHaveTextContent('started')
  })
})
