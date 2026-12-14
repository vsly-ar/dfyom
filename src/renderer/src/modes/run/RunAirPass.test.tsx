// @module-tag heavy
// The air pass in the window (docs/modes/run-air-pass.md#ui), against the fake bridge: what the
// pre-flight preselects and starts, the lift and its confirm, the refusal, the cut's own findings,
// and that neither a running nor an ended air pass reads as a cut or offers to resume one.
import { act, screen, waitFor, within } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { expectNoAxeViolations } from '../../test/render'
import { connectAndHome, renderRun } from './run-mode.fixture'
import { ranKey, runStoreOf, type AirPassView } from './run-store'

type T = Awaited<ReturnType<typeof renderRun>>

const store = (t: T) => runStoreOf(t.bridge).getState()
const radio = (d: HTMLElement, name: string) => within(d).getByRole('radio', { name })
const button = (d: HTMLElement, name: string) => within(d).getByRole('button', { name })

const inspectorOf = async (t: T) => {
  if (screen.queryByRole('complementary', { name: 'Inspector' }) === null)
    await t.user.click(screen.getByRole('button', { name: 'Inspector' }))
  return screen.getByRole('complementary', { name: 'Inspector' })
}

async function preflightOf(t: T): Promise<HTMLElement> {
  await t.user.click(button(await inspectorOf(t), 'Start run'))
  return screen.findByRole('dialog', { name: 'Start run?' })
}

const about = (t: T) => ({ planId: t.plan().id, setupId: t.plan().setups.at(-1)!.id })

/** An air pass of the plan, streaming, as main reports it. */
const streamAir = (t: T, phase: 'streaming' | 'toolChange' = 'streaming', extra = {}) =>
  t.machine.push({
    state: phase === 'streaming' ? 'Run' : 'Idle',
    ...t.machine.job(phase, {
      plan: about(t),
      airPass: { lift: 20.5, gap: 2 },
      ...extra,
    }),
  })

/** The job is gone from main's status. */
const toIdle = (t: T) => {
  const { job: _job, ...idle } = t.machine.status
  t.machine.status = idle
  t.machine.push({ state: 'Idle' })
}

const summary = (t: T, extra = {}) => ({ ...about(t), elapsedSeconds: 65, ...extra })

describe('Cut or Air pass in the pre-flight', () => {
  it('a plan never run: Air pass is chosen; the button, the check and the start say so', async () => {
    const t = await renderRun({ neverRun: true })
    await connectAndHome(t)
    const d = await preflightOf(t)
    expect(radio(d, 'Air pass')).toBeChecked()
    expect(within(d).queryByRole('button', { name: 'Start simulation' })).toBeNull()
    const start = button(d, 'Start air pass')
    await waitFor(() => expect(start).toBeEnabled())
    expect(within(d).getByText('Lowest point 2.000 mm over the stock')).toBeVisible()
    expect(within(d).getByRole('textbox', { name: 'Lift' })).toHaveValue('20.500')
    expect(within(d).getByText('Spindle off')).toBeVisible()
    // it may start at a line too, but always runs to the end (AP2)
    expect(await within(d).findByRole('combobox', { name: 'Start at' })).toBeVisible()
    expect(within(d).queryByText('Then')).toBeNull()
    expect(t.callsOf('run.job.check').at(-1)).toMatchObject({ airPass: {} })
    await expectNoAxeViolations()
    await t.user.click(start)
    expect(t.callsOf('run.job.start')).toEqual([{ ...about(t), airPass: {} }])
  })

  it('Cut instead: checked again, and started without any air pass', async () => {
    const t = await renderRun({ neverRun: true })
    await connectAndHome(t)
    const d = await preflightOf(t)
    await waitFor(() => expect(button(d, 'Start air pass')).toBeEnabled())
    await t.user.click(radio(d, 'Cut'))
    const start = button(d, 'Start simulation')
    await waitFor(() => expect(start).toBeEnabled())
    expect(within(d).queryByRole('button', { name: 'Start air pass' })).toBeNull()
    expect(t.callsOf('run.job.check').at(-1)).not.toHaveProperty('airPass')
    await t.user.click(start)
    expect(t.callsOf('run.job.start')).toHaveLength(1)
    expect(t.callsOf('run.job.start')[0]).not.toHaveProperty('airPass')
  })

  it('DF712: says that the run waits for its first tool when it is not known to be in', async () => {
    const t = await renderRun()
    await connectAndHome(t)
    const d = await preflightOf(t)
    await waitFor(() => expect(button(d, 'Start simulation')).toBeEnabled())
    expect(d.querySelector('[data-preflight-waits-tool]')).toBeNull()
    await t.user.keyboard('{Escape}')
    t.machine.waitsForTool = { n: 1, name: 'Flat 6' }
    const again = await preflightOf(t)
    expect(await within(again).findByText('Waits for the first tool')).toBeVisible()
    await expectNoAxeViolations()
  })

  it('the check of a cut never lets an air pass start, nor the reverse', async () => {
    const t = await renderRun()
    await connectAndHome(t)
    const d = await preflightOf(t)
    expect(radio(d, 'Cut')).toBeChecked()
    await waitFor(() => expect(button(d, 'Start simulation')).toBeEnabled())
    // the next check does not answer
    t.bridge.handle('run.job.check', () => new Promise(() => undefined) as never)
    await t.user.click(radio(d, 'Air pass'))
    expect(button(d, 'Start air pass')).toBeDisabled()
    expect(t.callsOf('run.job.start')).toEqual([])
  })

  it('what counts as run on this machine: its own last run, not a simulation’s', async () => {
    const t = await renderRun({ neverRun: true })
    await connectAndHome(t)
    const { planId, setupId } = about(t)
    const chosen = () => {
      act(() => store(t).setPreflightOpen(true))
      const kind = store(t).runKind
      act(() => store(t).setPreflightOpen(false))
      return kind
    }
    const last = { jobId: 'run-0', planId, setupId, outcome: 'done' } as const
    expect(chosen()).toBe('airPass')
    t.machine.push({ lastRun: { ...last, real: true } })
    expect(chosen()).toBe('airPass')
    t.machine.push({ lastRun: last })
    expect(chosen()).toBe('cut')
    const { lastRun: _last, ...none } = t.machine.status
    t.machine.status = none
    t.machine.push({})
    act(() =>
      runStoreOf(t.bridge).setState({
        ranPlans: new Set([ranKey(planId, { connection: { target: 'serial' } } as never)]),
      }),
    )
    expect(chosen()).toBe('airPass')
  })

  it('Start the cut chooses Cut also on a machine the plan never ran on', async () => {
    const t = await renderRun({ neverRun: true })
    await connectAndHome(t)
    const { planId, setupId } = about(t)
    act(() => store(t).openCut(planId, setupId))
    expect(store(t)).toMatchObject({ preflightOpen: true, runKind: 'cut' })
  })

  it('AP2: a start at a line as an air pass: the raised program is read, checked and started there', async () => {
    const t = await renderRun({ neverRun: true })
    await connectAndHome(t)
    const d = await preflightOf(t)
    await waitFor(() => expect(button(d, 'Start air pass')).toBeEnabled())
    // its lines are read as the air pass has them, not as the cut does
    expect(t.callsOf('run.job.check').at(-1)).toMatchObject({ program: true, airPass: {} })
    // another lift is another program: read again
    act(() => store(t).setAirLift(21))
    await waitFor(() =>
      expect(t.callsOf('run.job.check').at(-1)).toMatchObject({
        program: true,
        airPass: { lift: 21 },
      }),
    )
    act(() => store(t).setAirLift(undefined))
    await waitFor(() => expect(button(d, 'Start air pass')).toBeEnabled())
    act(() => store(t).setStartAt({ kind: 'line', line: 15 }))
    const start = await within(d).findByRole('button', { name: 'Start air pass at line 15' })
    await waitFor(() => expect(start).toBeEnabled())
    await t.user.click(start)
    expect(t.callsOf('run.job.start')).toEqual([
      { ...about(t), fromLine: 15, programHash: 'hash-1', airPass: {} },
    ])
  })

  it('AP2: "Start from here" offers the choice with Cut chosen; another kind starts over', async () => {
    const t = await renderRun({ neverRun: true })
    await connectAndHome(t)
    act(() => store(t).startFromHere(15, []))
    const d = await screen.findByRole('dialog', { name: 'Start run?' })
    expect(radio(d, 'Cut')).toBeChecked()
    expect(store(t).startAt).toMatchObject({ kind: 'line', line: 15 })
    // a plan's air pass is another program: its lines are not the cut's
    await t.user.click(radio(d, 'Air pass'))
    expect(store(t).startAt).toEqual({ kind: 'beginning' })
  })

  it('a resume offers no air pass', async () => {
    const t = await renderRun({ neverRun: true })
    await connectAndHome(t)
    act(() => store(t).openResume(t.plan().setups.at(-1)!.operations[1]!.id))
    const d = await screen.findByRole('dialog', { name: 'Resume run?' })
    expect(within(d).queryByRole('radiogroup', { name: 'Run' })).toBeNull()
    expect(store(t).runKind).toBeUndefined()
  })

  it('a lift below the default one waits for its confirm; another lift asks again', async () => {
    const t = await renderRun({ neverRun: true })
    await connectAndHome(t)
    const d = await preflightOf(t)
    await waitFor(() => expect(button(d, 'Start air pass')).toBeEnabled())
    const lift = async (text: string) => {
      const field = within(d).getByRole('textbox', { name: 'Lift' })
      await t.user.clear(field)
      await t.user.type(field, `${text}{Enter}`)
    }
    await lift('18')
    await within(d).findByText('Lowest point 0.500 mm into the stock')
    const start = button(d, 'Start air pass')
    expect(start).toBeDisabled()
    expect(start).toHaveAccessibleDescription('Confirm the low lift')
    // Enter in the field took the lift and started nothing
    expect(t.callsOf('run.job.start')).toEqual([])
    await t.user.click(within(d).getByRole('checkbox', { name: 'Run with this lift' }))
    await waitFor(() => expect(button(d, 'Start air pass')).toBeEnabled())
    await lift('19')
    await within(d).findByText('Lowest point 0.500 mm over the stock')
    expect(button(d, 'Start air pass')).toBeDisabled()
    await t.user.click(within(d).getByRole('checkbox', { name: 'Run with this lift' }))
    await expectNoAxeViolations()
    await t.user.click(button(d, 'Start air pass'))
    expect(t.callsOf('run.job.start')).toEqual([
      { ...about(t), airPass: { lift: 19, lowLift: true } },
    ])
  })

  it('no room: refused with the lift that fits; lowered retracts and the cut’s findings are told', async () => {
    const t = await renderRun({ neverRun: true })
    const normal = t.machine.air
    t.machine.air = () => ({
      code: 'run.airPass',
      message: 'raw',
      issues: [
        {
          path: ['airPass', 'lift'],
          rule: 'airPassNoRoom',
          message: 'raw',
          params: { lift: 20.5, fits: 18.75, missing: 1.75 },
        },
      ],
      frames: [],
    })
    await connectAndHome(t)
    const d = await preflightOf(t)
    expect(await within(d).findByText('Not enough Z travel for the air pass')).toBeVisible()
    expect(d).toHaveTextContent(/needs 1\.750 mm more above the stock.*18\.750 mm fits/)
    expect(button(d, 'Start air pass')).toBeDisabled()
    t.machine.air = (lift) => ({
      ...(normal(lift) as AirPassView),
      lowered: 3,
      cut: [{ rule: 'softLimit', params: { axis: 'z', min: -104, max: -20, travel: 100 } }],
    })
    await t.user.click(radio(d, 'Cut'))
    await t.user.click(radio(d, 'Air pass'))
    expect(await within(d).findByText('3 retracts lowered to the Z top')).toBeVisible()
    expect(within(d).getByText('The cut does not fit')).toBeVisible()
    // told, not blocking
    await waitFor(() => expect(button(d, 'Start air pass')).toBeEnabled())
  })
})

describe('an air pass that runs or ended', () => {
  it('the toolbar and the card say Air pass in every state; passed rows are not Done', async () => {
    const t = await renderRun()
    await connectAndHome(t)
    const inspector = await inspectorOf(t)
    streamAir(t)
    const toolbar = screen.getByRole('group', { name: 'Machine' })
    expect(within(toolbar).getByText('Air pass')).toBeVisible()
    expect(await within(inspector).findByText('Air pass · Z +20.500 mm')).toBeVisible()
    t.machine.push({
      state: 'Hold:0',
      ...t.machine.job('held', { plan: about(t), airPass: { lift: 20.5, gap: 2 } }),
    })
    expect(within(toolbar).getByText('Air pass')).toBeVisible()
    await expectNoAxeViolations()
    // a cut never shows it
    t.machine.push({ state: 'Run', ...t.machine.job('streaming', { plan: about(t) }) })
    expect(within(toolbar).queryByText('Air pass')).toBeNull()
  })

  it('a tool change says the spindle stays off', async () => {
    const t = await renderRun()
    await connectAndHome(t)
    streamAir(t, 'toolChange', { toolChange: { n: 2, name: 'Drill 6' } })
    const d = await screen.findByRole('dialog', { name: 'Tool change 2 · Air pass' })
    expect(d).toHaveTextContent('spindle off, the air pass goes on')
    expect(d).not.toHaveTextContent('spindle on')
  })

  it('AP2: Keep this tool is there only where main offers it, and says so to main', async () => {
    const t = await renderRun()
    await connectAndHome(t)
    const toolChange = { n: 2, name: 'Drill 6' }
    streamAir(t, 'toolChange', { toolChange })
    const d = await screen.findByRole('dialog', { name: 'Tool change 2 · Air pass' })
    expect(within(d).queryByRole('button', { name: 'Keep this tool' })).toBeNull()
    streamAir(t, 'toolChange', { toolChange, mayKeepTool: true })
    const keep = await within(d).findByRole('button', { name: 'Keep this tool' })
    await expectNoAxeViolations()
    await t.user.click(keep)
    expect(t.callsOf('run.job.continue')).toEqual([
      expect.objectContaining({ jobId: 'run-1', toolChange: 2, keepTool: true }),
    ])
  })

  it('complete: Start the cut opens the checks with Cut chosen; nothing reads Run complete', async () => {
    const t = await renderRun({ neverRun: true })
    await connectAndHome(t)
    const d = await preflightOf(t)
    await waitFor(() => expect(button(d, 'Start air pass')).toBeEnabled())
    await t.user.click(button(d, 'Start air pass'))
    streamAir(t)
    t.machine.outcome = { ok: true, value: summary(t, { airPass: true }) } as never
    toIdle(t)
    const inspector = await inspectorOf(t)
    const cut = await within(inspector).findByRole('button', { name: 'Start the cut' })
    expect(within(inspector).getByText(/^Air pass complete/)).toBeVisible()
    expect(within(inspector).queryByText(/Run complete/)).toBeNull()
    expect(within(inspector).queryByRole('button', { name: 'Start run' })).toBeNull()
    const checks = t.callsOf('run.job.check').length
    await t.user.click(cut)
    const again = await screen.findByRole('dialog', { name: 'Start run?' })
    expect(radio(again, 'Cut')).toBeChecked()
    await waitFor(() => expect(button(again, 'Start simulation')).toBeEnabled())
    expect(t.callsOf('run.job.check').length).toBeGreaterThan(checks)
    expect(t.callsOf('run.job.check').at(-1)).not.toHaveProperty('airPass')
    await t.user.click(button(again, 'Start simulation'))
    expect(t.callsOf('run.job.start').at(-1)).not.toHaveProperty('airPass')
  })

  it.each([
    ['stopped', { code: 'op.aborted', message: 'x', issues: [], frames: [] }],
    ['failed', { code: 'machine.error', message: 'error:20', issues: [], frames: [] }],
  ])('%s: an earlier cut that could resume is not offered after it', async (kind, error) => {
    const t = await renderRun()
    await connectAndHome(t)
    const [first] = t.plan().setups.at(-1)!.operations
    const lastRun = {
      jobId: 'run-0',
      ...about(t),
      outcome: 'stopped',
      planOperationId: first!.id,
    } as const
    t.machine.push({ lastRun })
    const inspector = await inspectorOf(t)
    // the cut before it offers it
    const resume = () => within(inspector).queryByRole('button', { name: /^Resume from/ })
    await waitFor(() => expect(resume()).not.toBeNull())
    streamAir(t)
    t.machine.outcome = { ok: false, error } as never
    toIdle(t)
    await waitFor(() => expect(store(t).ended).toMatchObject({ kind, airPass: true }))
    if (kind === 'failed') {
      const d = await screen.findByRole('dialog', { name: 'Air pass failed' })
      expect(within(d).queryByRole('button', { name: /Resume/ })).toBeNull()
      act(() => store(t).closeFailure())
    }
    expect(within(inspector).getByText(`Air pass ${kind}`)).toBeVisible()
    expect(resume()).toBeNull()
    // it did not run to its end: no cut is put forward
    expect(within(inspector).queryByRole('button', { name: 'Start the cut' })).toBeNull()
  })

  it('a setup change that waits still waits after an air pass started elsewhere', async () => {
    const t = await renderRun({ bottom: true })
    await connectAndHome(t)
    const waiting = { setupId: about(t).setupId, name: 'Top' }
    act(() => runStoreOf(t.bridge).setState({ setupChange: waiting as never }))
    streamAir(t)
    expect(store(t).jobId).toBe('run-1')
    expect(store(t).setupChange).toEqual(waiting)
  })
})
