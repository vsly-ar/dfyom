// @module-tag heavy
// Hardening DF694: the Piece choice of the pre-flight and the setup-change prompt, against the fake
// bridge: shown on run.job.check's refusal (rule pieceUnknown) with "Same as the last run" chosen and
// checked (DF1223); New piece checks again and stays chosen at another start point, and the start
// carries the choice.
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
  const resume = async (t: T, at?: 'stop') => {
    const setup = t.plan().setups.at(-1)!
    const [first, second] = setup.operations.map((o) => o.id)
    t.machine.pieceStarts = [second!]
    await connectAndHome(t)
    if (at === 'stop')
      act(() =>
        t.machine.push({
          state: 'Idle',
          lastRun: {
            jobId: 'run-0',
            planId: t.plan().id,
            setupId: setup.id,
            outcome: 'stopped',
            planOperationId: second!,
          },
        }),
      )
    act(() =>
      runStoreOf(t.bridge)
        .getState()
        .openResume(at === 'stop' ? undefined : second),
    )
    return { d: await dialogOf('Resume run?'), first: first!, second: second!, setup }
  }

  it('Resume from: Same as the last run is chosen, checked and started with', async () => {
    const t = await renderRun()
    const { d, second, setup } = await resume(t)
    await piece(d)
    expect(chosen(d)).toEqual([option(d, 'Same as the last run')])
    expect(d.getByText(/^Facing 1 finished, .*15:02$/)).toBeVisible()
    const start = d.getByRole('button', { name: 'Resume run' })
    await waitFor(() => expect(start).toBeEnabled())
    // the refusal without a piece is no failure
    expect(d.queryByRole('alert')).toBeNull()
    expect(t.callsOf('run.job.check').at(-1)).toMatchObject({ from: second, piece: 'same' })
    await expectNoAxeViolations()
    await t.user.click(start)
    expect(t.callsOf('run.job.start')).toEqual([
      { planId: t.plan().id, setupId: setup.id, from: second, piece: 'same' },
    ])
    // the next pre-flight starts over
    expect(runStoreOf(t.bridge).getState()).toMatchObject({
      piece: undefined,
      pieceAsk: undefined,
      newPiece: false,
    })
  })

  it('after a finished run neither is chosen: Start waits for the answer (DF1692)', async () => {
    const t = await renderRun()
    t.machine.pieceEnded = true
    const { d } = await resume(t)
    await piece(d)
    expect(chosen(d)).toEqual([])
    const start = d.getByRole('button', { name: 'Resume run' })
    expect(start).toBeDisabled()
    expect(start).toHaveAccessibleDescription(/^Say which piece is clamped/)
    expect(d.queryByRole('alert')).toBeNull()
    expect(t.callsOf('run.job.check').filter((c) => !('piece' in (c as object)))).toHaveLength(1)
    await expectNoAxeViolations()
    await t.user.click(option(d, 'Same as the last run'))
    await waitFor(() => expect(start).toBeEnabled())
    expect(t.callsOf('run.job.check').at(-1)).toMatchObject({ piece: 'same' })
  })

  it('the work zero moved since the stop (DF1234): how far, and the start stays enabled', async () => {
    const t = await renderRun()
    t.machine.zeroMoved = { x: 2.5, y: -0.4, run: [-292.5, -179.6, -20] }
    const { d, second } = await resume(t)
    await piece(d)
    expect(await d.findByText('Work zero differs from the run')).toBeVisible()
    expect(d.getByText(/^Moved X \+2\.50* · Y −0\.40* mm$/)).toBeVisible()
    expect(d.getByText(/^Now X .* · run X −?-?292\.50* Y .*179\.60* mm$/)).toBeVisible()
    await waitFor(() => expect(d.getByRole('button', { name: 'Resume run' })).toBeEnabled())
    expect(t.callsOf('run.job.check').at(-1)).toMatchObject({ from: second })
    await expectNoAxeViolations()
    await t.user.click(option(d, 'New piece'))
    await waitFor(() => expect(d.queryByText('Work zero differs from the run')).toBeNull())
  })

  it('the X/Y zero moved during the run and put back (DF1692): said, without a distance', async () => {
    const t = await renderRun()
    t.machine.zeroMoved = { run: [-292.5, -179.6, -20], inRun: true }
    const { d } = await resume(t)
    await piece(d)
    expect(await d.findByText('X/Y zero was moved during the run')).toBeVisible()
    expect(d.queryByText('Work zero differs from the run')).toBeNull()
    expect(d.queryByText(/^Moved /)).toBeNull()
    await expectNoAxeViolations()
  })

  it('cut by an earlier version (DF1121): said, and the operator can say it is cut', async () => {
    const t = await renderRun()
    t.machine.cutChanged = 'Facing 1'
    const { d, second } = await resume(t)
    await piece(d)
    const said = 'Facing 1 counts as not cut: its toolpath changed with the app'
    expect(await d.findByText(said)).toBeVisible()
    expect(d.getByRole('button', { name: 'Resume run' })).toBeEnabled()
    await expectNoAxeViolations()
    const box = d.getByRole('checkbox', { name: 'Everything before this start is cut' })
    expect(box).not.toBeChecked()
    await t.user.click(box)
    await waitFor(() => expect(d.queryByText(said)).toBeNull())
    expect(t.callsOf('run.job.check').at(-1)).toMatchObject({ from: second, piece: 'cut' })
    expect(box).toBeChecked()
  })

  it('changed since it was cut (DF1629): Start waits for the word, or starts at it', async () => {
    const t = await renderRun()
    const setup = t.plan().setups.at(-1)!
    t.machine.edited = { id: setup.operations[0]!.id, label: 'Facing 1', setupId: setup.id }
    t.machine.unfinished = 'Facing 1'
    const { d, first, second } = await resume(t)
    await piece(d)
    expect(await d.findByText('Changed since it was cut: Facing 1')).toBeVisible()
    const start = d.getByRole('button', { name: 'Resume run' })
    expect(start).toBeDisabled()
    expect(start).toHaveAccessibleDescription(/start at the change/)
    await expectNoAxeViolations()
    const box = d.getByRole('checkbox', { name: 'Everything before this start is cut' })
    await t.user.click(box)
    await waitFor(() => expect(start).toBeEnabled())
    expect(t.callsOf('run.job.check').at(-1)).toMatchObject({ from: second, piece: 'cut' })
    await t.user.click(box)
    await t.user.click(await d.findByRole('button', { name: 'Start at Facing 1' }))
    await waitFor(() => expect(t.callsOf('run.job.check').at(-1)).toMatchObject({ from: first }))
    const again = await dialogOf('Resume run?')
    await waitFor(() => expect(again.queryByText(/^Changed since it was cut/)).toBeNull())
  })

  it('New piece: the advice, Start stays disabled; it stays chosen at another start', async () => {
    const t = await renderRun()
    const { d, first, second, setup } = await resume(t)
    await piece(d)
    await t.user.click(option(d, 'New piece'))
    expect((await d.findAllByText('Earlier operation not finished'))[0]).toBeVisible()
    const start = d.getByRole('button', { name: 'Resume run' })
    expect(start).toBeDisabled()
    // the first operation counts on nothing: no question, the answer is gone
    act(() => runStoreOf(t.bridge).getState().setResumeFrom(first))
    await waitFor(() => expect(start).toBeEnabled())
    expect(d.queryByRole('radiogroup', { name: 'Piece' })).toBeNull()
    expect(t.callsOf('run.job.check').at(-1)).not.toHaveProperty('piece')
    // back: still a new piece, never the last run's behind the user's back
    act(() => runStoreOf(t.bridge).getState().setResumeFrom(second))
    await piece(d)
    expect(chosen(d)).toEqual([option(d, 'New piece')])
    expect((await d.findAllByText('Earlier operation not finished'))[0]).toBeVisible()
    expect(start).toBeDisabled()
    expect(t.callsOf('run.job.check').at(-1)).toMatchObject({ from: second, piece: 'new' })
    act(() => runStoreOf(t.bridge).getState().setResumeFrom(first))
    await waitFor(() => expect(start).toBeEnabled())
    await t.user.click(start)
    expect(t.callsOf('run.job.start')).toEqual([
      { planId: t.plan().id, setupId: setup.id, from: first },
    ])
  })

  it('Resume from: near where it stopped comes first and is chosen (DF1222)', async () => {
    const t = await renderRun()
    t.machine.near = { line: 18, pass: 15, programHash: 'hash-1' }
    const { d, second, setup } = await resume(t, 'stop')
    const at = d.getByRole('combobox', { name: 'Resume at' })
    await waitFor(() => expect(at).toHaveTextContent('Near where it stopped · line 18'))
    const start = d.getByRole('button', { name: 'Resume run' })
    await waitFor(() => expect(start).toBeEnabled())
    expect(t.callsOf('run.job.check').at(-1)).toMatchObject({ fromLine: 18 })
    expect(t.callsOf('run.job.check').at(-1)).not.toHaveProperty('from')
    await expectNoAxeViolations()
    // the start of that pass and the operations follow
    await t.user.click(at)
    const names = (await screen.findAllByRole('option')).map((o) => o.textContent)
    expect(names.slice(0, 2)).toEqual([
      'Near where it stopped · line 18',
      'Start of that pass · line 15',
    ])
    expect(names.at(-1)).toMatch(/ · tool \d+: /)
    await t.user.click(screen.getByRole('option', { name: /^Start of that pass/ }))
    await waitFor(() => expect(t.callsOf('run.job.check').at(-1)).toMatchObject({ fromLine: 15 }))
    // an operation: as before; the line is gone
    act(() => runStoreOf(t.bridge).getState().setResumeFrom(second))
    await waitFor(() => expect(t.callsOf('run.job.check').at(-1)).toMatchObject({ from: second }))
    expect(t.callsOf('run.job.check').at(-1)).not.toHaveProperty('fromLine')
    act(() => runStoreOf(t.bridge).getState().setResumeLine(18))
    await waitFor(() => expect(t.callsOf('run.job.check').at(-1)).toMatchObject({ fromLine: 18 }))
    await waitFor(() => expect(start).toBeEnabled())
    await t.user.click(start)
    const [sent] = t.callsOf('run.job.start')
    expect(sent).toMatchObject({ setupId: setup.id, fromLine: 18, programHash: 'hash-1' })
    expect(sent).not.toHaveProperty('from')
  })

  it('an operation asked for stays chosen; near is still in the list (DF1222)', async () => {
    const t = await renderRun()
    t.machine.near = { line: 18, pass: 15, programHash: 'hash-1' }
    const { d, second } = await resume(t)
    await piece(d)
    await waitFor(() => expect(runStoreOf(t.bridge).getState().near).toBeDefined())
    expect(d.getByRole('combobox', { name: 'Resume at' })).not.toHaveTextContent('Near')
    expect(t.callsOf('run.job.check').at(-1)).toMatchObject({ from: second })
  })

  it('Start at a line: the piece for that line only; the beginning has none', async () => {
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
    expect(chosen(d)).toEqual([option(d, 'Same as the last run')])
    await d.findByRole('button', { name: 'Start at line 15' })
    // the same line chosen again: the same choice
    act(() => store.getState().setStartAt({ kind: 'point', line: 15 }))
    await piece(d)
    expect(chosen(d)).toEqual([option(d, 'Same as the last run')])
    await t.user.click(option(d, 'New piece'))
    expect(await d.findByText('Cannot start at this line')).toBeVisible()
    await t.user.click(option(d, 'Same as the last run'))
    const start = await d.findByRole('button', { name: 'Start at line 15' })
    await waitFor(() => expect(start).toBeEnabled())
    await t.user.click(start)
    expect(t.callsOf('run.job.start').at(-1)).toMatchObject({ fromLine: 15, piece: 'same' })
  })

  it('in the middle of an operation nothing shows is cut (SF6): says what is there, Start waits', async () => {
    const t = await renderRun()
    const since = 'The X/Y zero was moved since it was cut'
    t.machine.uncut = { operation: 'Pocket 1', from: 5, to: 14, z: -3, since }
    await connectAndHome(t)
    act(() => runStoreOf(t.bridge).getState().setPreflightOpen(true))
    const d = await dialogOf('Start run?')
    // the beginning asks nothing
    await waitFor(() => expect(d.getByRole('button', { name: 'Start simulation' })).toBeEnabled())
    act(() => runStoreOf(t.bridge).getState().setStartAt({ kind: 'line', line: 15 }))
    expect(
      await d.findByText(
        /^Not known to be cut: Pocket 1, lines 5–14 · the tool goes down to Z −3\.0+ mm · The X\/Y zero was moved since it was cut$/,
      ),
    ).toBeVisible()
    const start = () => d.getByRole('button', { name: 'Start at line 15' })
    expect(start()).toBeDisabled()
    expect(start()).toHaveAccessibleDescription(/^Say that it is cut/)
    await expectNoAxeViolations()
    await t.user.click(d.getByRole('checkbox', { name: 'Everything before this start is cut' }))
    await waitFor(() => expect(start()).toBeEnabled())
    // another line asks again
    act(() => runStoreOf(t.bridge).getState().setStartAt({ kind: 'line', line: 16 }))
    await waitFor(() => expect(d.getByRole('button', { name: 'Start at line 16' })).toBeDisabled())
    expect(d.getByRole('checkbox', { name: /^Everything before/ })).not.toBeChecked()
    await t.user.click(d.getByRole('checkbox', { name: /^Everything before/ }))
    await waitFor(() => expect(d.getByRole('button', { name: 'Start at line 16' })).toBeEnabled())
    await t.user.click(d.getByRole('button', { name: 'Start at line 16' }))
    expect(t.callsOf('run.job.start')).toMatchObject([{ fromLine: 16, piece: 'cut' }])
  })

  it('at the beginning too (an earlier setup), with "Start at"', async () => {
    const t = await renderRun()
    t.machine.pieceStarts = ['']
    await connectAndHome(t)
    act(() => runStoreOf(t.bridge).getState().setPreflightOpen(true))
    const d = await dialogOf('Start run?')
    await piece(d)
    expect(await d.findByRole('combobox', { name: 'Start at' })).toBeEnabled()
    await waitFor(() => expect(d.getByRole('button', { name: 'Start simulation' })).toBeEnabled())
  })

  it('the setup change: the same piece is chosen for "Start setup 2"', async () => {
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
    // UXR3: Z is touched off at the tool change
    expect(d.getByText('Last setup’s zero: X, Y')).toBeVisible()
    await t.user.click(d.getByRole('checkbox', { name: 'Already right for this setup' }))
    expect(chosen(d)).toEqual([option(d, 'Same as the last run')])
    await waitFor(() => expect(start).toBeEnabled())
    await expectNoAxeViolations()
    await t.user.click(option(d, 'New piece'))
    expect((await d.findAllByText('Earlier operation not finished'))[0]).toBeVisible()
    expect(start).toBeDisabled()
    await t.user.click(option(d, 'Same as the last run'))
    await waitFor(() => expect(start).toBeEnabled())
    await t.user.click(start)
    expect(t.callsOf('run.job.start')).toEqual([
      { planId: t.plan().id, setupId: top.id, toolChangeFirst: true, piece: 'same' },
    ])
  })
})

describe('passes marked as cut on a new piece (DF1238)', () => {
  /** Every enabled pass of the operation marked as cut, then the plan in `status`. */
  const mark = async (t: T, setup: number, op: number, status?: 'finalized') => {
    const s = t.plan().setups.at(setup)!
    const id = s.operations[op]!.id
    const planId = t.plan().id
    const passes = s.passes
      .filter((p) => p.enabled && p.targets.some((x) => x.op === id))
      .map((p) => ({ id: p.id, cut: true }))
    await act(() => t.s.run('plan.operation.update', { planId, planOperationId: id, passes }))
    if (status !== undefined) await act(() => t.s.run('plan.status.set', { planId, status }))
  }
  const marks = (t: T) =>
    t.plan().setups.flatMap((s) => s.passes.flatMap((p) => p.targets.filter((x) => x.cut))).length

  it.each([undefined, 'finalized'] as const)(
    'New piece refuses the start; Clear marks beside the warning makes it whole (%s)',
    async (status) => {
      const t = await renderRun()
      await mark(t, -1, 0, status)
      const [first, second] = t.plan().setups.at(-1)!.operations
      t.machine.pieceStarts = [second!.id]
      await connectAndHome(t)
      act(() => runStoreOf(t.bridge).getState().openResume(second!.id))
      const d = await dialogOf('Resume run?')
      await piece(d)
      const start = d.getByRole('button', { name: 'Resume run' })
      // the same piece: said, never refused
      await waitFor(() => expect(start).toBeEnabled())
      const group = within(d.getByRole('region', { name: 'Marked as cut' }))
      expect(group.getByText('Counts as cut')).toBeVisible()
      await t.user.click(option(d, 'New piece'))
      expect((await d.findAllByText('Marked as cut on a new piece'))[0]).toBeVisible()
      expect(start).toBeDisabled()
      await expectNoAxeViolations()
      await t.user.click(group.getByRole('button', { name: 'Clear marks' }))
      await waitFor(() => expect(marks(t)).toBe(0))
      expect(t.callsOf('plan.cutMarks.clear')).toEqual([{ planId: t.plan().id }])
      await waitFor(() => expect(d.queryByText('Marked as cut on a new piece')).toBeNull())
      expect(d.queryByRole('region', { name: 'Marked as cut' })).toBeNull()
      // still a new piece: now the first operation has to be cut
      expect(chosen(d)).toEqual([option(d, 'New piece')])
      expect((await d.findAllByText('Earlier operation not finished'))[0]).toBeVisible()
      act(() => runStoreOf(t.bridge).getState().setResumeFrom(first!.id))
      await waitFor(() => expect(start).toBeEnabled())
    },
  )

  it('Start run?: everything marked by pass is cleared there too, and the program is read again', async () => {
    const t = await renderRun()
    const n = t.plan().setups.at(-1)!.operations.length
    for (let i = 0; i < n; i += 1) await mark(t, -1, i)
    await connectAndHome(t)
    act(() => runStoreOf(t.bridge).getState().setPreflightOpen(true))
    const d = await dialogOf('Start run?')
    const start = d.getByRole('button', { name: 'Start simulation' })
    expect(start).toBeDisabled()
    // one offer: the marks are the plan's, not the design's
    expect(d.queryByRole('group', { name: 'Already cut' })).toBeNull()
    await t.user.click(d.getByRole('button', { name: 'Clear marks' }))
    await waitFor(() => expect(start).toBeEnabled())
    expect(t.callsOf('design.part.update')).toEqual([])
    expect(t.callsOf('run.job.check').at(-1)).toMatchObject({ program: true })
  })

  it('a program read with a mark is read again without it', async () => {
    const t = await renderRun()
    await mark(t, -1, 0)
    await connectAndHome(t)
    act(() => runStoreOf(t.bridge).getState().setPreflightOpen(true))
    const d = await dialogOf('Start run?')
    const start = d.getByRole('button', { name: 'Start simulation' })
    await waitFor(() => expect(start).toBeEnabled())
    const before = t.callsOf('run.job.check').length
    await t.user.click(d.getByRole('button', { name: 'Clear marks' }))
    await waitFor(() => expect(t.callsOf('run.job.check').length).toBeGreaterThan(before))
    expect(t.callsOf('run.job.check').at(-1)).toMatchObject({ program: true })
    await waitFor(() => expect(start).toBeEnabled())
  })

  it('the setup change: a mark of the setup before refuses a new piece; Clear marks is there', async () => {
    const t = await renderRun({ bottom: true, bottomTool: true })
    t.bridge.handle('plan.warning.list', () =>
      ok({ warnings: [], pendingApply: false, zRefs: [], links: [], alignment: [] }),
    )
    await mark(t, 0, 0)
    t.machine.pieceStarts = ['']
    await connectAndHome(t)
    const top = t.plan().setups[1]!
    act(() => runStoreOf(t.bridge).getState().openSetupChange(t.plan().id, top.id))
    const d = await dialogOf('Setup change: setup 2, Top')
    await piece(d)
    await t.user.click(option(d, 'New piece'))
    expect((await d.findAllByText('Marked as cut on a new piece'))[0]).toBeVisible()
    expect(d.getByRole('button', { name: 'Start setup 2 at tool change 1' })).toBeDisabled()
    await t.user.click(d.getByRole('button', { name: 'Clear marks' }))
    await waitFor(() => expect(marks(t)).toBe(0))
    // checked again: a new piece still needs setup 1 cut
    expect((await d.findAllByText('Earlier operation not finished'))[0]).toBeVisible()
  })
})
