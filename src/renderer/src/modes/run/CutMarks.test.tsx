// @module-tag heavy
// Already-cut marks from Run (hardening DF135 C2) in the run section, against the fake bridge with
// a real design dispatcher: a real run to the end marks its operations in the window that started
// it, with Undo; a stopped run offers its finished operations (ticked) and, DF226 RO6 (OQ8), the
// run record's completed (stopped) ones not ticked with their percentage; a virtual run says
// nothing.
// Doc: docs/modes/cut-state.md#marking, #implementation-c2, docs/modes/run-operations.md#implementation-ro6
import { act, screen, waitFor, within } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { cutSkins } from '../../../../core/design/already-cut'
import { planSetup } from '../../../../core/plan/plan.fixture'
import { runPlanHash } from '../../../../core/run/plan-hash'
import type { OperationRecord } from '../../../../core/run/operation-record'
import { closedStatus, type LastRun } from '../../../../core/run/service'
import { App } from '../../App'
import { createShell, ShellProvider } from '../../shell/ShellContext'
import { createFakeBridge } from '../../test/bridge'
import { expectNoAxeViolations, renderUi } from '../../test/render'
import { runStoreOf } from './run-store'

async function renderRun(design?: (s: Awaited<ReturnType<typeof planSetup>>) => Promise<void>) {
  const s = await planSetup()
  if (design !== undefined) await design(s)
  const planId = await s.create()
  const bridge = createFakeBridge()
  bridge.bind(s.d)
  const shell = createShell(bridge)
  shell.ui.getState().setMode('run')
  const r = renderUi(
    <ShellProvider shell={shell}>
      <App />
    </ShellProvider>,
  )
  await screen.findByRole('navigation', { name: 'Navigator' })
  await r.user.click(screen.getByRole('button', { name: 'Inspector' }))
  const plan = () => s.plan(planId)
  const setup = plan().setups[0]!
  const ops = setup.operations.map((o) => o.id)
  /** main's status after run `jobId` ended so. */
  const ended = (over: Partial<LastRun>, virtual = false, record?: OperationRecord) =>
    act(() =>
      bridge.emitRunStatus({
        ...closedStatus(),
        ...(record === undefined ? {} : { operationRecord: record }),
        lastRun: {
          ...(virtual ? {} : { real: true as const }),
          jobId: 'job-1',
          planId,
          setupId: setup.id,
          outcome: 'done',
          planHash: runPlanHash(plan(), setup.id),
          operations: ops,
          finished: ops,
          ...over,
        },
      }),
    )
  const part = () => s.d.doc.parts[s.partId]!
  const updates = () => bridge.calls.filter((c) => c.name === 'design.part.update')
  /** DF226 RO6: the run's record, `completed` completed (stopped) at `share`, the rest done. */
  const record = (completed: string, share: number): OperationRecord => ({
    key: `plan:${planId}:${setup.id}:${runPlanHash(plan(), setup.id)}`,
    jobId: 'job-1',
    operations: ops.map((id, index) => ({
      index,
      id,
      label: id,
      status: id === completed ? 'completedStopped' : 'done',
      progress: id === completed ? share : 1,
    })),
  })
  return { ...r, s, plan, bridge, ops, ended, part, updates, planId, record }
}

describe('Run: already-cut marks (DF135 C2)', () => {
  it('DF248: by default a real run to the end marks nothing; it offers its operations with Mark cut', async () => {
    const t = await renderRun()
    expect(t.s.d.doc.settings).toBeUndefined()
    runStoreOf(t.bridge).setState({ startedHere: 'job-1' })
    t.ended({})
    const offer = await screen.findByRole('group', { name: 'Already cut' })
    expect(offer).toHaveTextContent(/^Cut: \d+ operations/)
    expect(t.updates()).toHaveLength(0)
    const boxes = within(offer).getAllByRole('checkbox')
    for (const b of boxes) expect(b).toBeChecked()
    await expectNoAxeViolations(offer)
    await t.user.click(within(offer).getByRole('button', { name: 'Mark cut' }))
    await waitFor(() => expect(t.part().alreadyCut?.length).toBeGreaterThan(0))
    expect(t.updates()[0]!.args).toMatchObject({ cutByRun: t.planId })
    for (const id of t.part().alreadyCut!) expect(t.part().alreadyCutMarks?.[id]?.by).toBe('run')
    // then the notice with Undo, as after an automatic mark
    const notice = await screen.findByRole('status', { name: 'Already cut' })
    expect(within(notice).getByRole('button', { name: 'Undo' })).toBeInTheDocument()
  })

  it('DF1652: an offer on screen goes once the machine is said to have lost power', async () => {
    const t = await renderRun()
    t.ended({ outcome: 'stopped', finished: [t.ops[0]!] })
    await screen.findByRole('group', { name: 'Already cut' })
    act(() =>
      t.bridge.emitRunStatus({
        ...closedStatus(),
        lastRun: {
          real: true,
          jobId: 'job-1',
          planId: t.planId,
          setupId: t.plan().setups[0]!.id,
          outcome: 'stopped',
          planHash: runPlanHash(t.plan(), t.plan().setups[0]!.id),
          operations: t.ops,
        },
      }),
    )
    await waitFor(() => expect(screen.queryByRole('group', { name: 'Already cut' })).toBeNull())
    expect(t.updates()).toHaveLength(0)
  })

  it('a real run to the end marks its operations in the window that started it, with Undo', async () => {
    const t = await renderRun()
    // DF248: only when the project says so (Project settings › Mark as cut after a run)
    await act(async () => {
      await t.s.run('project.settings.update', { markCutAfterRun: true })
    })
    runStoreOf(t.bridge).setState({ startedHere: 'job-1' })
    t.ended({})
    const notice = await screen.findByRole('status', { name: 'Already cut' })
    expect(notice).toHaveTextContent(
      /^Marked: \d+ operations.*Marked \d+ operations as already cut in Design\./,
    )
    await waitFor(() => expect(t.part().alreadyCut?.length).toBeGreaterThan(0))
    expect(t.updates()).toHaveLength(1)
    expect(t.updates()[0]!.args).toMatchObject({ cutByRun: t.planId })
    const marked = t.part().alreadyCut!
    for (const id of marked) expect(t.part().alreadyCutMarks?.[id]?.by).toBe('run')
    expect(within(notice).getByText(/Facing 1/)).toBeInTheDocument()
    await expectNoAxeViolations(notice)
    await t.user.click(within(notice).getByRole('button', { name: 'Undo' }))
    await waitFor(() => expect(t.part().alreadyCut).toBeUndefined())
    expect(notice).toHaveTextContent('The already-cut marks were taken back.')
    // decided once: nothing marked again for the same run
    expect(t.updates()).toHaveLength(2)
  })

  it('C4: a run that cuts a recut unit again marks it anew; Undo keeps that mark', async () => {
    const t = await renderRun()
    await act(async () => {
      await t.s.run('project.settings.update', { markCutAfterRun: true })
    })
    runStoreOf(t.bridge).setState({ startedHere: 'job-1' })
    t.ended({})
    await waitFor(() => expect(t.part().alreadyCut).toContain('facing1'))
    const first = t.part().alreadyCutMarks!['facing1']!
    // Facing 1 made deeper in Design: recut, in the program again
    await act(async () => {
      await t.s.run('design.facing.update', {
        partId: t.part().id,
        operationId: 'facing1',
        depth: '1',
      })
      await t.s.run('project.apply', {})
    })
    const facing = t
      .plan()
      .setups[0]!.operations.find((o) => o.designOperationIds.includes('facing1'))!
    runStoreOf(t.bridge).setState({ startedHere: 'job-2' })
    t.ended({ jobId: 'job-2', operations: [facing.id], finished: [facing.id] })
    const notice = await screen.findByRole('status', { name: 'Already cut' })
    await waitFor(() => expect(notice).toHaveTextContent('Marked 1 operation as already cut'))
    await waitFor(() => expect(t.updates()).toHaveLength(2))
    expect(t.updates()[1]!.args).toMatchObject({ recut: ['facing1'], cutByRun: t.planId })
    await waitFor(() => expect(t.part().alreadyCutMarks?.['facing1']).not.toEqual(first))
    expect(t.part().alreadyCutMarks?.['facing1']?.asCut?.[0]).toMatchObject({ id: 'facing1' })
    const listed = t.part().alreadyCut
    await t.user.click(within(notice).getByRole('button', { name: 'Undo' }))
    await waitFor(() => expect(t.updates()).toHaveLength(3))
    expect(t.part().alreadyCut).toEqual(listed)
  })

  it('onion skin: cut up to the skin pass says so; a run through it marks the skin cut, Undo takes it back', async () => {
    const t = await renderRun(async (s) => {
      await s.run('design.profile.add', {
        partId: s.partId,
        shape: { kind: 'circle', center: ['50', '30'], diameter: '50' },
        skin: { thickness: '0.3' },
      })
      await s.run('project.apply', {})
    })
    const profile = t.part().operations.find((o) => o.name === 'Profile 2')!.id
    const op = t
      .plan()
      .setups[0]!.operations.find((o) => o.designOperationIds.includes(profile))!.id
    // stopped at the pause: the profile is finished, its skin pass is not
    t.ended({ outcome: 'stopped', planOperationId: `${op}_skin`, finished: [op] })
    const offer = await screen.findByRole('group', { name: 'Already cut' })
    expect(within(offer).getByRole('checkbox', { name: 'Profile 2 · to the skin' })).toBeChecked()
    await t.user.click(within(offer).getByRole('button', { name: 'Mark as already cut' }))
    await waitFor(() => expect(t.part().alreadyCut).toEqual([profile]))
    expect(cutSkins(t.part())).toEqual([])
    // the next run cuts the skin
    t.ended({ jobId: 'job-2', operations: [`${op}_skin`], finished: [`${op}_skin`] })
    const next = await screen.findByRole('group', { name: 'Already cut' })
    expect(within(next).getByRole('checkbox', { name: 'Profile 2' })).toBeChecked()
    await t.user.click(within(next).getByRole('button', { name: 'Mark cut' }))
    await waitFor(() => expect(cutSkins(t.part())).toEqual([profile]))
    const notice = await screen.findByRole('status', { name: 'Already cut' })
    await t.user.click(within(notice).getByRole('button', { name: 'Undo' }))
    await waitFor(() => expect(cutSkins(t.part())).toEqual([]))
  })

  it('a stopped real run offers its finished operations only; Not now closes the offer', async () => {
    const t = await renderRun()
    t.ended({ outcome: 'stopped', planOperationId: t.ops[1]!, finished: [t.ops[0]!] })
    const offer = await screen.findByRole('group', { name: 'Already cut' })
    expect(offer).toHaveTextContent('Mark the finished operation as already cut?')
    expect(
      within(offer)
        .getAllByRole('listitem')
        .map((li) => li.textContent),
    ).toEqual(['Facing 1'])
    // RO6: the finished operation is ticked
    expect(within(offer).getByRole('checkbox', { name: 'Facing 1' })).toBeChecked()
    expect(offer).toHaveTextContent('The one in progress stays not cut')
    await expectNoAxeViolations(offer)
    // nothing marked without the user
    expect(t.updates()).toEqual([])
    await t.user.click(within(offer).getByRole('button', { name: 'Mark as already cut' }))
    await waitFor(() => expect(t.part().alreadyCut).toEqual(['facing1']))
    expect(t.part().alreadyCutMarks?.['facing1']?.by).toBe('run')
    expect(await screen.findByRole('status', { name: 'Already cut' })).toHaveTextContent(
      'Marked 1 operation as already cut in Design.',
    )
  })

  it('Not now closes the offer; a virtual run and an interrupted run say nothing', async () => {
    const t = await renderRun()
    t.ended({ outcome: 'stopped', planOperationId: t.ops[1]!, finished: [t.ops[0]!] })
    const offer = await screen.findByRole('group', { name: 'Already cut' })
    await t.user.click(within(offer).getByRole('button', { name: 'Not now' }))
    expect(screen.queryByRole('group', { name: 'Already cut' })).toBeNull()
    runStoreOf(t.bridge).setState({ startedHere: 'job-2' })
    t.ended({ jobId: 'job-2' }, true)
    t.ended({ jobId: 'job-3', outcome: 'stopped', finished: [t.ops[0]!], planHash: 'other' })
    expect(await screen.findByRole('status', { name: 'Already cut' })).toHaveTextContent(
      'The plan changed since this program was exported',
    )
    expect(t.updates()).toEqual([])
  })

  it('RO6 (OQ8): a completed (stopped) operation is offered not ticked, with its percentage', async () => {
    const t = await renderRun()
    const last = t.ops[t.ops.length - 1]!
    t.ended(
      { outcome: 'stopped', planOperationId: last, finished: t.ops.slice(0, -1) },
      false,
      t.record(last, 0.947),
    )
    const offer = await screen.findByRole('group', { name: 'Already cut' })
    const boxes = within(offer).getAllByRole('checkbox')
    const partial = boxes[boxes.length - 1]!
    expect(partial).not.toBeChecked()
    for (const box of boxes.slice(0, -1)) expect(box).toBeChecked()
    expect(partial).toHaveAccessibleDescription('Completed (stopped) · 94 %')
    expect(offer).toHaveTextContent('Their last part may be the finishing pass')
    await expectNoAxeViolations(offer)
    // Mark marks the ticked ones only
    const markedBefore = boxes.length - 1
    await t.user.click(within(offer).getByRole('button', { name: 'Mark as already cut' }))
    const notice = await screen.findByRole('status', { name: 'Already cut' })
    expect(notice).toHaveTextContent(
      markedBefore === 1 ? 'Marked: 1 operation' : `Marked: ${markedBefore} operations`,
    )
    expect(t.updates()).toHaveLength(1)
    expect(t.updates()[0]!.args).toMatchObject({ cutByRun: t.planId })
  })

  it('RO6: ticking the completed (stopped) one marks it too; nothing ticked, nothing to mark', async () => {
    const t = await renderRun()
    const last = t.ops[t.ops.length - 1]!
    t.ended(
      { outcome: 'stopped', planOperationId: last, finished: [] },
      false,
      t.record(last, 0.95),
    )
    const offer = await screen.findByRole('group', { name: 'Already cut' })
    expect(offer).toHaveTextContent(/^Completed \(stopped\): 1 operation/)
    const box = within(offer).getByRole('checkbox')
    const mark = within(offer).getByRole('button', { name: 'Mark as already cut' })
    expect(mark).toBeDisabled()
    await t.user.click(box)
    expect(box).toBeChecked()
    await t.user.click(mark)
    await waitFor(() => expect(t.part().alreadyCut?.length).toBe(1))
    expect(t.part().alreadyCutMarks?.[t.part().alreadyCut![0]!]?.by).toBe('run')
  })

  it('RO6: a done job whose record holds a completed (stopped) one offers instead of marking', async () => {
    const t = await renderRun()
    runStoreOf(t.bridge).setState({ startedHere: 'job-1' })
    const last = t.ops[t.ops.length - 1]!
    t.ended({ finished: t.ops.slice(0, -1) }, false, t.record(last, 0.93))
    const offer = await screen.findByRole('group', { name: 'Already cut' })
    expect(within(offer).getAllByRole('checkbox').at(-1)).not.toBeChecked()
    expect(t.updates()).toEqual([])
  })

  it('DF930: a run of a plan of several parts marks each part by run in one step; Undo unmarks both', async () => {
    let lid = ''
    const t = await renderRun(async (s) => {
      lid = (
        (await s.run('design.part.add', { name: 'Lid', onStockOf: s.partId })) as {
          partId: string
        }
      ).partId
      await s.run('design.pocket.add', {
        partId: lid,
        shape: { kind: 'circle', center: ['20', '20'], diameter: '10' },
        depth: '2',
      })
      await s.run('project.apply', {})
    })
    expect(t.plan().design.parts?.map((p) => p.id)).toEqual([t.s.partId, lid])
    await act(async () => {
      await t.s.run('project.settings.update', { markCutAfterRun: true })
    })
    runStoreOf(t.bridge).setState({ startedHere: 'job-1' })
    t.ended({})
    const notice = await screen.findByRole('status', { name: 'Already cut' })
    // the units named as the plan names them
    expect(within(notice).getByText(/Pocket 1 · Lid/)).toBeInTheDocument()
    const lidPart = () => t.s.d.doc.parts[lid]!
    await waitFor(() => expect(lidPart().alreadyCut).toEqual(['pocket1']))
    expect(lidPart().alreadyCutMarks?.['pocket1']?.by).toBe('run')
    expect(t.part().alreadyCut?.length).toBeGreaterThan(0)
    for (const id of t.part().alreadyCut!) expect(t.part().alreadyCutMarks?.[id]?.by).toBe('run')
    const marks = () => t.bridge.calls.filter((c) => c.name === 'design.cutMarks.update')
    expect(marks()).toHaveLength(1)
    expect(marks()[0]!.args).toMatchObject({ cutByRun: t.planId })
    expect(t.updates()).toEqual([])
    await t.user.click(within(notice).getByRole('button', { name: 'Undo' }))
    await waitFor(() => expect(lidPart().alreadyCut).toBeUndefined())
    expect(t.part().alreadyCut).toBeUndefined()
    expect(marks()).toHaveLength(2)
  })
})
