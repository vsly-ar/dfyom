// @module-tag heavy
// Hardening DF694: the Piece choice of the pre-flight and the setup-change prompt, against the fake
// bridge: shown on run.job.check's refusal (rule pieceUnknown) with nothing chosen, Start waits,
// choosing checks again, another start point forgets the answer, and the start carries it.
// Doc: docs/modes/run-operations.md#the-same-piece-or-a-new-one-hardening-df694
import { act, screen, waitFor, within } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { expectNoAxeViolations } from '../../test/render'
import { connectAndHome, ok, renderRun } from './run-mode.fixture'
import { runStoreOf } from './run-store'

type T = Awaited<ReturnType<typeof renderRun>>

const dialogOf = async (name: string) => within(await screen.findByRole('dialog', { name }))
type Scope = Awaited<ReturnType<typeof dialogOf>>

const piece = (d: Scope) => d.findByRole('radiogroup', { name: 'Piece' })
const option = (d: Scope, name: string) => d.getByRole('radio', { name })
const chosen = (d: Scope) =>
  within(d.getByRole('radiogroup', { name: 'Piece' }))
    .getAllByRole('radio')
    .filter((r) => r.getAttribute('aria-checked') === 'true')

describe('the same piece or a new one (DF694)', () => {
  const resume = async (t: T) => {
    const setup = t.plan().setups.at(-1)!
    const [first, second] = setup.operations.map((o) => o.id)
    t.machine.pieceStarts = [second!]
    await connectAndHome(t)
    act(() => runStoreOf(t.bridge).getState().openResume(second))
    return { d: await dialogOf('Resume run?'), first: first!, second: second!, setup }
  }

  it('Resume from: nothing chosen, Start waits; Same piece checks again and starts with it', async () => {
    const t = await renderRun()
    const { d, second, setup } = await resume(t)
    await piece(d)
    expect(chosen(d)).toEqual([])
    expect(d.getByText(/^Facing 1 finished, .*15:02$/)).toBeVisible()
    const start = d.getByRole('button', { name: 'Resume run' })
    expect(start).toBeDisabled()
    expect(start).toHaveAccessibleDescription('Choose the piece')
    // the question is no failure
    expect(d.queryByRole('alert')).toBeNull()
    await expectNoAxeViolations()
    await t.user.click(option(d, 'Same as the last run'))
    await waitFor(() => expect(start).toBeEnabled())
    expect(t.callsOf('run.job.check').at(-1)).toMatchObject({ from: second, piece: 'same' })
    expect(chosen(d)).toEqual([option(d, 'Same as the last run')])
    await t.user.click(start)
    expect(t.callsOf('run.job.start')).toEqual([
      { planId: t.plan().id, setupId: setup.id, from: second, piece: 'same' },
    ])
    // the next pre-flight asks again
    expect(runStoreOf(t.bridge).getState()).toMatchObject({
      piece: undefined,
      pieceAsk: undefined,
    })
  })

  it('New piece: the advice, Start stays disabled; another start asks for itself', async () => {
    const t = await renderRun()
    const { d, first, second, setup } = await resume(t)
    await piece(d)
    await t.user.click(option(d, 'New piece'))
    expect(await d.findByText('Earlier operation not finished')).toBeVisible()
    const start = d.getByRole('button', { name: 'Resume run' })
    expect(start).toBeDisabled()
    // the first operation counts on nothing: no question, the answer is gone
    act(() => runStoreOf(t.bridge).getState().setResumeFrom(first))
    await waitFor(() => expect(start).toBeEnabled())
    expect(d.queryByRole('radiogroup', { name: 'Piece' })).toBeNull()
    expect(t.callsOf('run.job.check').at(-1)).not.toHaveProperty('piece')
    // back: asked again, nothing chosen
    act(() => runStoreOf(t.bridge).getState().setResumeFrom(second))
    await piece(d)
    expect(chosen(d)).toEqual([])
    expect(start).toBeDisabled()
    act(() => runStoreOf(t.bridge).getState().setResumeFrom(first))
    await waitFor(() => expect(start).toBeEnabled())
    await t.user.click(start)
    expect(t.callsOf('run.job.start')).toEqual([
      { planId: t.plan().id, setupId: setup.id, from: first },
    ])
  })

  it('Start at a line: asked for that line only; the beginning asks nothing', async () => {
    const t = await renderRun()
    t.machine.pieceStarts = [15]
    await connectAndHome(t)
    const store = runStoreOf(t.bridge)
    act(() => store.getState().setPreflightOpen(true))
    const d = await dialogOf('Start run?')
    const begin = d.getByRole('button', { name: 'Start simulation' })
    await waitFor(() => expect(begin).toBeEnabled())
    expect(d.queryByRole('radiogroup', { name: 'Piece' })).toBeNull()
    act(() => store.getState().setStartAt({ kind: 'point', line: 15 }))
    await piece(d)
    expect(d.queryByText('Cannot start at this line')).toBeNull()
    // the same line chosen again: still asked
    act(() => store.getState().setStartAt({ kind: 'point', line: 15 }))
    await piece(d)
    expect(d.getByRole('button', { name: 'Start simulation' })).toBeDisabled()
    await t.user.click(option(d, 'New piece'))
    expect(await d.findByText('Cannot start at this line')).toBeVisible()
    await t.user.click(option(d, 'Same as the last run'))
    const start = await d.findByRole('button', { name: 'Start at line 15' })
    await waitFor(() => expect(start).toBeEnabled())
    await t.user.click(start)
    expect(t.callsOf('run.job.start').at(-1)).toMatchObject({ fromLine: 15, piece: 'same' })
  })

  it('asked at the beginning too (an earlier setup): "Start at" can still be changed', async () => {
    const t = await renderRun()
    t.machine.pieceStarts = ['']
    await connectAndHome(t)
    act(() => runStoreOf(t.bridge).getState().setPreflightOpen(true))
    const d = await dialogOf('Start run?')
    await piece(d)
    expect(d.getByRole('combobox', { name: 'Start at' })).toBeEnabled()
    expect(d.getByRole('button', { name: 'Start simulation' })).toBeDisabled()
  })

  it('the setup change asks before "Start setup 2"', async () => {
    const t = await renderRun({ bottom: true, bottomTool: true })
    t.bridge.handle('plan.warning.list', () =>
      ok({ warnings: [], pendingApply: false, zRefs: [], links: [], alignment: [] }),
    )
    t.machine.pieceStarts = ['']
    await connectAndHome(t)
    const top = t.plan().setups[1]!
    act(() => runStoreOf(t.bridge).getState().openSetupChange(t.plan().id, top.id))
    const d = await dialogOf('Setup change: setup 2, Top')
    await piece(d)
    const start = d.getByRole('button', { name: 'Start setup 2 at tool change 1' })
    expect(chosen(d)).toEqual([])
    expect(start).toBeDisabled()
    expect(start).toHaveAccessibleDescription('Choose the piece')
    await expectNoAxeViolations()
    await t.user.click(option(d, 'New piece'))
    expect(await d.findByText('Earlier operation not finished')).toBeVisible()
    expect(start).toBeDisabled()
    await t.user.click(option(d, 'Same as the last run'))
    await waitFor(() => expect(start).toBeEnabled())
    await t.user.click(start)
    expect(t.callsOf('run.job.start')).toEqual([
      { planId: t.plan().id, setupId: top.id, toolChangeFirst: true, piece: 'same' },
    ])
  })
})
