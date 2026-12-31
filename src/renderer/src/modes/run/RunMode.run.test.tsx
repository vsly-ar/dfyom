// @module-tag heavy
// Run mode UI: resuming, the pre-flight, tool changes, run failures, setups and alignment, against
// the fake bridge (run-mode.fixture.tsx: a project with a real plan and a scripted machine). One of
// the RunMode*.test.tsx files, split by topic so they run in parallel (hardening DF434). Doc:
// docs/conventions/ui.md#run-mode-safety-ui, #testing
import { closedStatus } from '../../../../core/run/service'
import { spindleToolKey } from '../../../../core/run/spindle-tool'
import { laterToolFindings } from '../../../../core/post/later-tools'
import { act, screen, waitFor, within } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import type { RecordEntry } from '../../../../core/run/operation-record'
import type { ZeroOther, ZeroTool } from '../../../../core/run/host/protocol'
import { runPlanHash } from '../../../../core/run/plan-hash'
import { resumePoints, resumeProgram, scanProgram } from '../../../../core/run/recovery'
import { runStoreOf } from './run-store'
import { setupFindings } from './PlanChecks'
import type { PlanWarning } from '../../../../core/plan/checks'
import { expectNoAxeViolations } from '../../test/render'
import { quickCutProgram, type QuickCutSpecInput } from '../../../../core/run/quick-cuts'
import type { CallReply } from '../../../../shared/preload-api'
import {
  connectAndHome,
  holdClock,
  infoText,
  machineGroup,
  ok,
  renderRun,
  tabTo,
  touchProbe,
  TWO_PASSES,
} from './run-mode.fixture'
import { PRIMARY_KEY_ARM_MS } from '../../ui/Dialog/primary-key'

/**
 * The fixture plan's top setup has drillings without a plunge rate (plan errors): tests of the
 * setup change that are not about plan errors read none, so Start is not refused (DF550).
 */
function noPlanErrors(t: Awaited<ReturnType<typeof renderRun>>): void {
  t.bridge.handle('plan.warning.list', () =>
    ok({ warnings: [], pendingApply: false, zRefs: [], links: [], alignment: [] }),
  )
}

describe('Run mode', () => {
  describe('resume a stopped operation (DF226 RO5)', () => {
    /** Two operations: Pocket 1 (two passes, the second on a ramp), then Pocket 2 with tool 2. */
    const TWO_OPS = [
      ...TWO_PASSES,
      '(Pocket 2)',
      '(DFYOM TOOL CHANGE 2: Flat 3)',
      'M0',
      'M3 S18000',
      'G0 Z5',
      'G0 X30 Y30',
      'G1 Z-1 F150',
      'G1 X40 F600',
      'G0 Z5',
      'M5',
    ]
    /** `run.job.check` on TWO_OPS, the program hash `hash-1` as the scripted machine's. */
    const checkTwoOps = (t: Awaited<ReturnType<typeof renderRun>>) =>
      t.bridge.handle('run.job.check', (a) => {
        const { fromLine, program } = a as { fromLine?: number; program?: boolean }
        const points = resumePoints(scanProgram(TWO_OPS))
        const r =
          fromLine === undefined
            ? undefined
            : resumeProgram({ lines: TWO_OPS, sections: [] }, fromLine, {
                topZ: -1,
                spinUpSeconds: 3,
                spindleControl: 'gcode',
              }).unwrap()
        return ok({
          setupId: 's',
          findings: [],
          ...(program === true ? { program: { lines: TWO_OPS, sections: [], points } } : {}),
          ...(r === undefined
            ? {}
            : {
                resume: {
                  fromLine: r.fromLine,
                  programHash: 'hash-1',
                  leadIn: r.leadIn,
                  findings: r.findings,
                  before: points.filter((p) => p.line <= r.fromLine).at(-1)?.line,
                  after: points.find((p) => p.line > r.fromLine)?.line,
                },
              }),
        })
      })
    const record = (
      t: Awaited<ReturnType<typeof renderRun>>,
      over: { programHash?: string; stopLine?: number; later?: 'done' | 'pending' } = {},
    ) => {
      const plan = t.plan()
      const setupId = plan.setups.at(-1)!.id
      return {
        key: `plan:${plan.id}:${setupId}:h`,
        jobId: 'run-1',
        ...(over.programHash === undefined
          ? { programHash: 'hash-1' }
          : { programHash: over.programHash }),
        operations: [
          {
            index: 0,
            id: 'op-pocket-1',
            label: 'Pocket 1',
            tool: { n: 1, name: 'Flat 6' },
            status: 'stopped' as const,
            progress: 0.62,
            first: 1,
            last: 20,
            ...(over.stopLine === undefined ? { stopLine: 17 } : { stopLine: over.stopLine }),
            stoppedBy: 'user' as const,
            jobId: 'run-1',
          },
          {
            index: 1,
            id: 'op-pocket-2',
            label: 'Pocket 2',
            tool: { n: 2, name: 'Flat 3' },
            status: over.later ?? ('done' as const),
            progress: over.later === 'pending' ? 0 : 1,
            jobId: 'run-1',
          },
        ],
      }
    }

    it('opens the pre-flight at the pass start before the stop line; Stop after starts with untilOperationEnd', async () => {
      const t = await renderRun()
      checkTwoOps(t)
      await connectAndHome(t)
      const operationRecord = record(t)
      t.machine.push({ operationRecord })
      act(() => runStoreOf(t.bridge).getState().openStopResume(operationRecord.operations[0]!))
      const preflight = within(await screen.findByRole('dialog', { name: 'Start run?' }))
      // placed once the program's points are in: pass 2 (line 15), 2 lines before line 17
      expect(
        await preflight.findByText(
          'From the start of pass 2 of Pocket 1 (line 15), 2 lines before where it stopped (line 17).',
        ),
      ).toBeVisible()
      expect(t.callsOf('run.job.check')[0]).toMatchObject({ program: true })
      expect(t.callsOf('run.job.check')[0]).not.toHaveProperty('fromLine')
      await waitFor(() => expect(t.callsOf('run.job.check').at(-1)).toMatchObject({ fromLine: 15 }))
      // every later operation is done: Stop after by default (OQ9)
      const then = preflight.getByRole('radiogroup', { name: 'Then' })
      expect(within(then).getByRole('radio', { name: 'Stop after Pocket 1' })).toHaveAttribute(
        'aria-checked',
        'true',
      )
      const leadIn = within(await preflight.findByRole('region', { name: 'Lead-in' }))
      const steps = leadIn.getAllByRole('listitem').map((li) => li.textContent)
      expect(steps.slice(-2)).toEqual([
        'Runs the program from line 15 to the end of Pocket 1.',
        'Then straight up to the tool-change height, spindle and coolant off, and the program ends.',
      ])
      await expectNoAxeViolations()
      const start = preflight.getByRole('button', { name: 'Start at line 15' })
      await waitFor(() => expect(start).toBeEnabled())
      await t.user.click(start)
      expect(t.callsOf('run.job.start')).toEqual([
        {
          planId: t.plan().id,
          setupId: expect.any(String),
          fromLine: 15,
          programHash: 'hash-1',
          untilOperationEnd: true,
        },
      ])
    })

    it('Continue by default before pending operations; the stop line itself a click away', async () => {
      const t = await renderRun()
      checkTwoOps(t)
      await connectAndHome(t)
      const operationRecord = record(t, { later: 'pending' })
      t.machine.push({ operationRecord })
      act(() => runStoreOf(t.bridge).getState().openStopResume(operationRecord.operations[0]!))
      const preflight = within(await screen.findByRole('dialog', { name: 'Start run?' }))
      const then = await preflight.findByRole('radiogroup', { name: 'Then' })
      expect(
        within(then).getByRole('radio', { name: 'Continue with the program' }),
      ).toHaveAttribute('aria-checked', 'true')
      await t.user.click(
        preflight.getByRole('button', { name: 'Start at line 17 where it stopped' }),
      )
      await waitFor(() => expect(t.callsOf('run.job.check').at(-1)).toMatchObject({ fromLine: 17 }))
      // DF1551: line 17 is inside the pass that starts at line 15
      expect(
        preflight.getByText('Inside pass 2 of Pocket 1 (line 17), where it stopped.'),
      ).toBeVisible()
      const start = preflight.getByRole('button', { name: 'Start at line 17' })
      await waitFor(() => expect(start).toBeEnabled())
      await t.user.click(start)
      expect(t.callsOf('run.job.start').at(-1)).not.toHaveProperty('untilOperationEnd')
    })

    it('a changed program offers the operation start (M5); no stop line goes there at once', async () => {
      const t = await renderRun()
      checkTwoOps(t)
      await connectAndHome(t)
      const changed = record(t, { programHash: 'hash-old' })
      t.machine.push({ operationRecord: changed })
      const store = runStoreOf(t.bridge)
      act(() => store.getState().openStopResume(changed.operations[0]!))
      const preflight = within(await screen.findByRole('dialog', { name: 'Start run?' }))
      expect(
        await preflight.findByText(
          'The plan changed since the stop: resume Pocket 1 from its start instead.',
        ),
      ).toBeVisible()
      // the preview is of another program than the record's: nothing starts from the stop line
      expect(preflight.getByRole('button', { name: 'Start simulation' })).toBeDisabled()
      await t.user.click(preflight.getByRole('button', { name: 'Resume Pocket 1 from its start…' }))
      expect(store.getState()).toMatchObject({ resumeFrom: 'op-pocket-1', stopResume: undefined })
      act(() => store.getState().setPreflightOpen(false))
      // M5's gap: a re-entry before any full run keeps no stop line: the operation resume at once
      const { stopLine: _s, ...noLine } = changed.operations[0] as RecordEntry
      act(() => store.getState().openStopResume(noLine))
      expect(store.getState()).toMatchObject({
        preflightOpen: true,
        resumeFrom: 'op-pocket-1',
        stopResume: undefined,
      })
    })
  })

  it('pre-flight: a program outside the travel keeps Start run disabled and says why (DF46)', async () => {
    const t = await renderRun()
    t.machine.findings = [
      { rule: 'softLimit', params: { axis: 'x', min: -812, max: -12, travel: 800 } },
    ]
    await connectAndHome(t)
    t.machine.push({ workZeroSet: true })
    await t.user.click(screen.getByRole('button', { name: 'Inspector' }))
    const inspector = screen.getByRole('complementary', { name: 'Inspector' })
    await t.user.click(within(inspector).getByRole('button', { name: 'Start run' }))
    const preflight = screen.getByRole('dialog', { name: 'Start run?' })
    await within(preflight).findByText(
      'X leaves the travel: the program spans -812.000 to -12.000 mm, the travel is -800.000 to 0.000 mm.',
    )
    const start = within(preflight).getByRole('button', { name: 'Start simulation' })
    expect(start).toBeDisabled()
    expect(start).toHaveAccessibleDescription(/Move the work zero/)
    expect(within(preflight).getByRole('button', { name: 'Cancel' })).toHaveFocus()
    // DF656: Cmd/Ctrl+Enter presses Start only as a click would: never while the check refuses
    await t.user.keyboard('{Control>}{Enter}{/Control}')
    await new Promise((r) => setTimeout(r, 20))
    expect(t.callsOf('run.job.start')).toEqual([])
    expect(preflight).toBeInTheDocument()
    // a new work zero is checked again
    t.machine.findings = []
    t.machine.push({ workZero: [-400, -300, -60] })
    await within(preflight).findByText('Inside the travel at this work zero.')
    await waitFor(() => expect(start).toBeEnabled())
    expect(t.callsOf('run.job.check')).toHaveLength(2)
    await expectNoAxeViolations()
    // the check passed: Cmd/Ctrl+Enter is Start simulation, from any control of the dialog
    within(preflight).getByRole('button', { name: 'Cancel' }).focus()
    await t.user.keyboard('{Control>}{Enter}{/Control}')
    await waitFor(() => expect(t.callsOf('run.job.start')).toHaveLength(1))
  })

  // alpha SF8, SF9: what the plan does not know about the holding, as facts; Start stays on
  it('pre-flight: no clamps declared and cuts below a stock without a base are facts (SF8, SF9)', async () => {
    const t = await renderRun()
    t.machine.belowStock = 0.5
    await connectAndHome(t)
    act(() => runStoreOf(t.bridge).getState().setPreflightOpen(true))
    const preflight = screen.getByRole('dialog', { name: 'Start run?' })
    const below = () => preflight.querySelector('[data-preflight-below]')
    const clamps = () => preflight.querySelector('[data-preflight-clamps]')
    await waitFor(() => expect(below()).toHaveTextContent('0.500 mm · no base declared'))
    expect(clamps()).toHaveTextContent('None declared · travels at 10.000 mm')
    expect(within(preflight).getByRole('button', { name: 'Start simulation' })).toBeEnabled()
    // a base declared under the stock: nothing to say about what lies there
    const holding = (items: object[]) =>
      act(async () => {
        await t.s.run('plan.workholding.set', {
          planId: t.plan().id,
          setupId: t.plan().setups[0]!.id,
          items,
        })
      })
    const base = { kind: 'base', type: 'fixturePlate' }
    await holding([base])
    await waitFor(() => expect(below()).toBeNull())
    expect(clamps()).not.toBeNull()
    await holding([base, { kind: 'surface', type: 'tape' }])
    await waitFor(() => expect(clamps()).toBeNull())
  })

  it('pre-flight: a later tool past the Z travel is a warning in the soft limits; Start stays on (DF1587)', async () => {
    const t = await renderRun()
    t.machine.laterTools = laterToolFindings(
      [
        { op: 0, n: 1, name: '6 mm 2F', stickout: 24, waits: false, min: -5, max: 10 },
        { op: 1, n: 2, name: '3 mm 2F', stickout: 19, waits: true, min: -13, max: 10 },
      ],
      [-45, 0],
      -38,
    )
    await connectAndHome(t)
    act(() => runStoreOf(t.bridge).getState().setPreflightOpen(true))
    const preflight = screen.getByRole('dialog', { name: 'Start run?' })
    expect(
      await within(preflight).findByText('Tool 2 · 3 mm 2F: 11.000 mm past the Z bottom'),
    ).toBeVisible()
    expect(within(preflight).getByText(/^First tool: inside the travel/)).toBeVisible()
    expect(within(preflight).getByRole('button', { name: 'Start simulation' })).toBeEnabled()
    await expectNoAxeViolations()
  })

  // alpha UXR8: the check's distances mean nothing while no zero is set
  it('pre-flight: with no work zero set the reason is that, first and beside Start (UXR8)', async () => {
    const t = await renderRun()
    t.machine.findings = [
      { rule: 'softLimit', params: { axis: 'x', min: -812, max: -12, travel: 800 } },
    ]
    await connectAndHome(t)
    act(() => runStoreOf(t.bridge).getState().setPreflightOpen(true))
    const preflight = screen.getByRole('dialog', { name: 'Start run?' })
    const alert = await within(preflight).findByRole('alert')
    expect(alert).toHaveTextContent('No work zero is set: set X, Y and Z on the stock.')
    const facts = preflight.querySelector('dl')!
    expect(alert.compareDocumentPosition(facts)).toBe(Node.DOCUMENT_POSITION_FOLLOWING)
    expect(preflight.querySelector('[data-preflight-reason]')).toHaveTextContent('No work zero')
    expect(within(preflight).getByText('Not checked')).toBeVisible()
    expect(within(preflight).queryByText(/leaves the travel/)).toBeNull()
    t.machine.push({ workZeroSet: true })
    expect(await within(preflight).findByText(/leaves the travel/)).toBeVisible()
    expect(preflight.querySelector('[data-preflight-reason]')).toHaveTextContent(
      'Outside the travel',
    )
  })

  // DF259: the refusal is an error (alert, danger tone) naming each axis, its overrun and the
  // zero's move; the explanation under the (i)
  it('pre-flight: the refusal names each axis past the travel and the work zero move (DF259)', async () => {
    const t = await renderRun()
    t.machine.findings = [
      {
        rule: 'softLimit',
        params: {
          ...{ axis: 'x', min: -298.35, max: 0.65, travel: 300 },
          ...{ rangeMin: -300, rangeMax: 0, span: 299, shift: -0.65 },
        },
      },
      {
        rule: 'softLimit',
        params: {
          ...{ axis: 'y', min: -201.15, max: -101.15, travel: 200 },
          ...{ rangeMin: -200, rangeMax: 0, span: 100, shift: 1.15 },
        },
      },
      {
        rule: 'softLimit',
        params: {
          ...{ axis: 'z', min: -90, max: 0, travel: 80 },
          ...{ rangeMin: -80, rangeMax: 0, span: 90 },
        },
      },
    ]
    await connectAndHome(t)
    t.machine.push({ workZeroSet: true })
    await t.user.click(screen.getByRole('button', { name: 'Inspector' }))
    const inspector = screen.getByRole('complementary', { name: 'Inspector' })
    await t.user.click(within(inspector).getByRole('button', { name: 'Start run' }))
    const preflight = screen.getByRole('dialog', { name: 'Start run?' })
    const refusal = await within(preflight).findByRole('alert')
    expect(refusal).toHaveAttribute('data-tone', 'danger')
    expect(within(refusal).getByText('Program outside the travel')).toBeVisible()
    expect(
      within(refusal)
        .getAllByRole('listitem')
        .map((li) => li.textContent),
    ).toEqual([
      'X: 0.650 mm past the right end · move zero 0.650 mm left',
      'Y: 1.150 mm past the front end · move zero 1.150 mm to the back',
      'Z: 10.000 mm longer than the travel · no work zero fits',
    ])
    expect(
      within(refusal).getByRole('button', { name: 'About the program outside the travel' }),
    ).toBeVisible()
    // the facts row: the span of the travel, compact
    expect(within(preflight).getByText('X needs 299.000 of 300.000 mm')).toBeVisible()
    const start = within(preflight).getByRole('button', { name: 'Start simulation' })
    expect(start).toBeDisabled()
    expect(start).toHaveAccessibleDescription(/X: 0\.650 mm past the right end/)
    await expectNoAxeViolations()
  })

  it('pre-flight: everything marked already cut offers Clear marks; a draft plan then runs it all (DF135 Q199)', async () => {
    const t = await renderRun({ allCut: 'draft' })
    await connectAndHome(t)
    await t.user.click(screen.getByRole('button', { name: 'Inspector' }))
    const inspector = screen.getByRole('complementary', { name: 'Inspector' })
    await t.user.click(within(inspector).getByRole('button', { name: 'Start run' }))
    const preflight = within(screen.getByRole('dialog', { name: 'Start run?' }))
    const offer = within(preflight.getByRole('group', { name: 'Already cut' }))
    expect(
      offer.getByText(/^Everything in .* is marked already cut\. Cutting a new blank\?/),
    ).toBeVisible()
    const start = preflight.getByRole('button', { name: 'Start simulation' })
    expect(start).toBeDisabled()
    expect(start).toHaveAccessibleDescription(/^Nothing to cut in .*: every operation is marked/)
    // no program to check
    expect(t.callsOf('run.job.check')).toEqual([])
    await expectNoAxeViolations()
    await t.user.click(offer.getByRole('button', { name: 'Clear marks' }))
    await waitFor(() => expect(t.plan().design.part.alreadyCut).toBeUndefined())
    expect(t.callsOf('design.part.update').at(-1)).toMatchObject({ alreadyCut: [] })
    expect(t.callsOf('project.apply')).toHaveLength(1)
    await preflight.findByText('Inside the travel at this work zero.')
    await waitFor(() => expect(start).toBeEnabled())
    expect(preflight.queryByRole('group', { name: 'Already cut' })).toBeNull()
  })

  it('pre-flight: a plan that is not a draft keeps its copy of the marks and says so (DF135 Q199)', async () => {
    const t = await renderRun({ allCut: 'settledDesign' })
    await connectAndHome(t)
    await t.user.click(screen.getByRole('button', { name: 'Inspector' }))
    const inspector = screen.getByRole('complementary', { name: 'Inspector' })
    await t.user.click(within(inspector).getByRole('button', { name: 'Start run' }))
    const preflight = within(screen.getByRole('dialog', { name: 'Start run?' }))
    const offer = within(preflight.getByRole('group', { name: 'Already cut' }))
    expect(offer.getByText(/\(Settled design\) keeps its own copy of the marks/)).toBeVisible()
    await t.user.click(offer.getByRole('button', { name: 'Clear marks' }))
    await offer.findByText(/^The marks are cleared in Design\./)
    expect(offer.queryByRole('button', { name: 'Clear marks' })).toBeNull()
    expect(t.callsOf('project.apply')).toEqual([])
    expect(preflight.getByRole('button', { name: 'Start simulation' })).toBeDisabled()
    await expectNoAxeViolations()
  })

  it('tool change: dialog with steps, Minimize, Continue names the wait', async () => {
    const t = await renderRun()
    await connectAndHome(t)
    t.machine.push({
      state: 'Idle',
      ...t.machine.job('toolChange', { toolChange: { n: 2, name: 'Drill 6' } }),
    })
    const dialog = await screen.findByRole('dialog', { name: 'Tool change 2' })
    // DF674 (amends DF660): the dialog itself has the first focus, never the jog step; Z not set
    // for the tool yet: no key continues
    await waitFor(() => expect(dialog).toHaveFocus())
    // UXR4: no Continue then; its place says what a click would mean
    expect(within(dialog).queryByRole('button', { name: 'Continue' })).toBeNull()
    expect(within(dialog).getByRole('button', { name: 'Z is already right' })).not.toHaveAttribute(
      'aria-keyshortcuts',
    )
    await new Promise((r) => setTimeout(r, PRIMARY_KEY_ARM_MS))
    await t.user.keyboard('{Enter}')
    await new Promise((r) => setTimeout(r, 20))
    expect(t.callsOf('run.job.continue')).toEqual([])
    // DF206: the steps as cards, the important part bold; the controls on the left
    const steps = within(dialog).getByRole('list', { name: 'Steps' })
    const cards = within(steps).getAllByRole('listitem')
    expect(cards.map((c) => c.querySelector('strong')?.textContent)).toEqual([
      'Raise the spindle',
      'Change to Drill 6',
      'Touch off the new tool',
      'Continue',
    ])
    expect(cards[1]).toHaveTextContent(/^2Change to Drill 6$/)
    // DF635: title · facts on screen, the sentence behind the card's (i) and the title's
    expect(cards[3]).toHaveTextContent(/^4Continue · spindle on, the run goes on/)
    expect(
      within(cards[3]!).getByRole('button', { name: 'About step 4' }),
    ).toHaveAccessibleDescription(/Once Drill 6 is in and Z is set/)
    expect(dialog).toHaveAccessibleDescription(/Change to Drill 6, set Z zero, then continue\./)
    expect(within(dialog).getByText(/^The run waits\./)).not.toBeVisible()
    expect(within(dialog).getByText(/Click to jog one step/)).not.toBeVisible()
    // DF204: Z not set yet: said inside the last card, no dialog on top
    expect(cards[3]).toHaveTextContent('Z not set for this tool · set Z zero or probe Z')
    const controls = within(dialog).getByRole('region', { name: 'Jog and Z zero' })
    expect(within(controls).getByRole('button', { name: 'Jog Z+' })).toBeEnabled()
    expect(within(machineGroup()!).getByText('Tool change')).toHaveAttribute('data-state', 'action')
    await expectNoAxeViolations()
    await t.user.click(within(dialog).getByRole('button', { name: 'Minimize' }))
    expect(screen.queryByRole('dialog', { name: 'Tool change 2' })).toBeNull()
    // DF210: the badge brings it back, switching to Run mode from another mode
    t.shell.ui.getState().setMode('design')
    await t.user.click(
      within(machineGroup()!).getByRole('button', { name: 'Tool change: show the instructions' }),
    )
    expect(t.shell.ui.getState().mode).toBe('run')
    const back = await screen.findByRole('dialog', { name: 'Tool change 2' })
    await t.user.click(within(back).getByRole('button', { name: 'Minimize' }))
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Tool change 2' })).toBeNull())

    await t.user.click(screen.getByRole('button', { name: 'Inspector' }))
    const inspector = screen.getByRole('complementary', { name: 'Inspector' })
    // DF216: the tool's name in bold
    const waiting = within(inspector).getByText(
      (_, el) => el?.tagName === 'SPAN' && el.textContent === 'Waiting for tool change 2: Drill 6',
    )
    expect(waiting.querySelector('strong')).toHaveTextContent('Drill 6')
    await t.user.click(within(inspector).getByRole('button', { name: 'Show instructions' }))
    const again = screen.getByRole('dialog', { name: 'Tool change 2' })
    // DF674: Z set (the work zero's Z moved), the dialog shown again: focused on itself; Enter
    // continues, but only once the dialog has been open PRIMARY_KEY_ARM_MS
    t.machine.push({ state: 'Idle', workZero: [0, 0, -3] })
    const clock = holdClock()
    await t.user.click(within(again).getByRole('button', { name: 'Minimize' }))
    await t.user.click(within(inspector).getByRole('button', { name: 'Show instructions' }))
    const set = screen.getByRole('dialog', { name: 'Tool change 2' })
    await waitFor(() => expect(set).toHaveFocus())
    const go = within(set).getByRole('button', { name: 'Continue' })
    expect(go).toHaveAttribute('aria-keyshortcuts', 'Enter Control+Enter')
    await t.user.keyboard('{Enter}')
    await new Promise((r) => setTimeout(r, 20))
    expect(t.callsOf('run.job.continue')).toEqual([])
    // a focused button keeps its Enter: Set Z zero here sets Z, never continues too
    clock.pass(PRIMARY_KEY_ARM_MS)
    act(() => within(set).getByRole('button', { name: 'Set Z zero here' }).focus())
    await t.user.keyboard('{Enter}')
    await waitFor(() => expect(t.callsOf('run.workZero.set')).toHaveLength(1))
    await new Promise((r) => setTimeout(r, 20))
    expect(t.callsOf('run.job.continue')).toEqual([])
    act(() => set.focus())
    await t.user.keyboard('{Enter}')
    // DF149: the wait's line too, so a late second click cannot end a later wait at T2
    await waitFor(() =>
      expect(t.callsOf('run.job.continue')).toEqual([{ jobId: 'run-1', toolChange: 2, line: 1 }]),
    )
  })

  // docs/modes/run.md#the-z-zero-after-a-tool-change-uxr4
  it('tool change: a Z zero on another surface than the tool needs says both (DF1570)', async () => {
    const t = await renderRun()
    await connectAndHome(t)
    const toolChange = { n: 2, name: 'Drill 6' }
    const at = (zeroOther: ZeroOther) =>
      t.machine.push(t.machine.job('toolChange', { toolChange, zUnset: 'tool', zeroOther }))
    const top = { needed: 0, neededSurface: 'the stock top' }
    const floor = { level: -3, surface: 'Pocket 1 floor, 3.00 below the stock top', ...top }
    at({ ...floor, sameTool: true })
    const dialog = await screen.findByRole('dialog', { name: 'Tool change 2' })
    const says = 'Z0 is on Pocket 1 floor, 3.00 below the stock top · this tool needs the stock top'
    expect(dialog.querySelector('[data-z-unset]')).toHaveTextContent(says)
    // the tool of that zero is still in: certainly wrong
    const right = within(dialog).getByRole('button', { name: 'Z is already right' })
    expect(right).toBeDisabled()
    expect(right).toHaveAccessibleDescription(says)

    at(floor)
    const anyway = await within(dialog).findByRole('button', { name: 'Use this Z anyway' })
    expect(anyway).not.toHaveAttribute('aria-keyshortcuts')
    await t.user.click(anyway)
    const sent = { jobId: 'run-1', toolChange: 2, line: 1, zIsRight: true }
    await waitFor(() =>
      expect(t.callsOf('run.job.continue')).toEqual([
        { ...sent, zAnyway: { level: -3, needed: 0 } },
      ]),
    )
    at(top)
    await waitFor(() =>
      expect(dialog.querySelector('[data-z-unset]')).toHaveTextContent(
        'Surface of Z0 not known · this tool needs the stock top',
      ),
    )
    await t.user.click(within(dialog).getByRole('button', { name: 'Use this Z anyway' }))
    await waitFor(() =>
      expect(t.callsOf('run.job.continue').at(-1)).toEqual({
        ...sent,
        zAnyway: { needed: 0 },
      }),
    )
    // on a higher surface: said, not asked
    at({ level: 0, surface: 'the stock top', needed: -3, neededSurface: floor.surface })
    await within(dialog).findByRole('button', { name: 'Z is already right' })
    await expectNoAxeViolations()
  })

  // docs/modes/run.md#the-z-zero-after-a-tool-change-uxr4
  it('a run’s first tool: a Z zero set with another tool names both (DF1628)', async () => {
    const t = await renderRun()
    await connectAndHome(t)
    const toolChange = { n: 1, name: 'Drill 6', stickout: 31 }
    const at = (zeroTool: ZeroTool, more = {}) =>
      t.machine.push(
        t.machine.job('toolChange', { toolChange, zUnset: 'start', zeroTool, ...more }),
      )
    at({ name: 'Flat 6', stickout: 30 })
    const dialog = await screen.findByRole('dialog', { name: 'Tool change 1' })
    expect(within(dialog).queryByRole('button', { name: 'Z is already right' })).toBeNull()
    const anyway = within(dialog).getByRole('button', { name: 'Use this Z anyway' })
    expect(anyway).toHaveAccessibleDescription('Z0 set with Flat 6 · this tool is Drill 6')
    expect(anyway).not.toHaveAttribute('aria-keyshortcuts')
    await t.user.click(anyway)
    const sent = { jobId: 'run-1', toolChange: 1, line: 1, zIsRight: true }
    await waitFor(() =>
      expect(t.callsOf('run.job.continue')).toEqual([{ ...sent, zAnyway: { tool: 'Flat 6' } }]),
    )
    // the same tool at another stickout; and on a lower surface too
    at(
      { name: 'Drill 6', stickout: 30 },
      { zeroOther: { level: -3, surface: 'a floor', needed: 0, neededSurface: 'the stock top' } },
    )
    await waitFor(() =>
      expect(anyway).toHaveAccessibleDescription(
        'Z0 is on a floor · this tool needs the stock top Z0 set with Drill 6, stickout 30.000 mm · this tool is Drill 6, stickout 31.000 mm',
      ),
    )
    await t.user.click(anyway)
    await waitFor(() =>
      expect(t.callsOf('run.job.continue').at(-1)).toEqual({
        ...sent,
        zAnyway: { level: -3, needed: 0, tool: 'Drill 6' },
      }),
    )
    await expectNoAxeViolations()
  })

  // docs/modes/run.md#the-z-zero-after-a-tool-change-uxr4
  it('tool change: "Z is already right" goes on with the zero there is; a zero far off is noted (UXR4, DF1217)', async () => {
    const t = await renderRun()
    await connectAndHome(t)
    const toolChange = { n: 2, name: 'Drill 6' }
    t.machine.push({ state: 'Idle', ...t.machine.job('toolChange', { toolChange }) })
    const dialog = await screen.findByRole('dialog', { name: 'Tool change 2' })
    await t.user.click(within(dialog).getByRole('button', { name: 'Z is already right' }))
    await waitFor(() =>
      expect(t.callsOf('run.job.continue')).toEqual([
        { jobId: 'run-1', toolChange: 2, line: 1, zIsRight: true },
      ]),
    )
    // the run's first tool: the zero may well be its own
    t.machine.push(t.machine.job('toolChange', { toolChange, zUnset: 'start' }))
    await waitFor(() =>
      expect(dialog.querySelector('[data-z-unset]')).toHaveTextContent(
        'Z set before the start · right only for this tool on this stock',
      ),
    )
    const zeroOff = { by: -12, than: 'Flat 6' }
    t.machine.push(t.machine.job('toolChange', { toolChange, zUnset: undefined, zeroOff }))
    await waitFor(() =>
      expect(dialog.querySelector('[data-zero-off]')).toHaveTextContent(
        '12.000 mm lower than Flat 6 and the stickouts give · check the stickout and the touch-off surface',
      ),
    )
    // a note, never a gate
    expect(within(dialog).getByRole('button', { name: 'Continue' })).toBeEnabled()
    await expectNoAxeViolations()
  })

  // docs/modes/run-goto.md#at-a-tool-or-setup-change-df1199
  it('tool change: Go to takes the dialog’s place; no work Z to come down to until Z is set (DF1199)', async () => {
    const t = await renderRun()
    await connectAndHome(t)
    t.machine.push({
      state: 'Idle',
      envelope: { travel: [800, 600, 100], homingMask: 0, pullOff: 1, softLimits: true },
      workZero: [-400, -300, -60],
      mpos: [-10, -10, -20],
      wpos: [390, 290, 40],
      ...t.machine.job('toolChange', { toolChange: { n: 2, name: 'Drill 6' } }),
    })
    const change = await screen.findByRole('dialog', { name: 'Tool change 2' })
    await t.user.click(within(change).getByRole('button', { name: 'Go to…' }))
    const goTo = await screen.findByRole('dialog', { name: 'Go to' })
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Tool change 2' })).toBeNull())
    // no minimized panel either: the tool change comes back by itself
    expect(screen.queryByRole('button', { name: /Show instructions/ })).toBeNull()
    await expectNoAxeViolations()

    // the last tool's work Z: not down to it, and "Work zero" goes to the machine's top
    const z = within(goTo).getByRole('textbox', { name: 'Z' })
    await t.user.clear(z)
    await t.user.type(z, '5')
    expect(within(goTo).getByText(/^Z is not set for this tool yet/)).toBeInTheDocument()
    expect(within(goTo).getByRole('button', { name: 'Go' })).toBeDisabled()
    await t.user.click(within(goTo).getByRole('button', { name: 'Work zero' }))
    expect(z).toHaveValue('59.000')
    await t.user.click(within(goTo).getByRole('button', { name: 'Go' }))
    await waitFor(() =>
      expect(t.callsOf('run.machine.jog').map((c) => (c as { to: number[] }).to)).toEqual([
        [-10, -10, -1],
        [-400, -300, -1],
      ]),
    )
    t.machine.push({ state: 'Jog', mpos: [-200, -100, -1], wpos: [200, 200, 59] })
    t.machine.push({ state: 'Idle', mpos: [-400, -300, -1], wpos: [0, 0, 59] })
    // arrived: the tool change again, nothing continued
    const again = await screen.findByRole('dialog', { name: 'Tool change 2' })
    expect(t.callsOf('run.job.continue')).toEqual([])

    // Z set where the tool stands: a work Z is this tool's now
    await t.user.click(within(again).getByRole('button', { name: 'Set Z zero here' }))
    await waitFor(() => expect(t.callsOf('run.workZero.set')).toHaveLength(1))
    await t.user.click(within(again).getByRole('button', { name: 'Go to…' }))
    const second = await screen.findByRole('dialog', { name: 'Go to' })
    const z2 = within(second).getByRole('textbox', { name: 'Z' })
    await t.user.clear(z2)
    await t.user.type(z2, '-5')
    expect(within(second).getByRole('button', { name: 'Go' })).toBeEnabled()

    // the spindle off, as at any other time
    t.machine.push({
      ...t.machine.job('toolChange', { toolChange: { n: 2, name: 'Drill 6' } }),
      spindle: 5000,
    })
    expect(within(second).getByRole('button', { name: 'Go' })).toBeDisabled()
    expect(within(second).getByRole('status')).toHaveTextContent('Stop the spindle first.')
  })

  // docs/modes/run.md#the-travel-after-a-tool-change-df1216
  it('tool change: a zero that leaves the program outside the travel turns Continue off and says the fix (DF1216)', async () => {
    const t = await renderRun()
    await connectAndHome(t)
    const { job } = t.machine.job('toolChange', { toolChange: { n: 2, name: 'Drill 6' } })
    const zeroMisses = [{ axis: 'z' as const, end: 'low' as const, at: -10.2, by: 4.1299 }]
    t.machine.push({
      state: 'Idle',
      workZero: [-400, -300, -60],
      mpos: [-10, -10, -20],
      job: { ...job!, zeroMisses },
    })
    const dialog = await screen.findByRole('dialog', { name: 'Tool change 2' })
    const travel = () => dialog.querySelector('[data-tool-change-travel]')
    // the last tool's zero says nothing about this one
    expect(travel()).toBeNull()
    await t.user.click(within(dialog).getByRole('button', { name: 'Set Z zero here' }))
    await waitFor(() => expect(travel()).not.toBeNull())
    expect(travel()).toHaveTextContent('Program outside the travel')
    expect(travel()!.querySelector('li')).toHaveTextContent(
      'Goes down to Z −10.200 mm, 4.130 mm too deep · pull the tool out at least 4.130 mm, touch off again',
    )
    expect(within(dialog).getByRole('button', { name: 'Continue' })).toBeDisabled()
    expect(within(dialog).getByRole('button', { name: 'Set Z zero here' })).toBeEnabled()
    await expectNoAxeViolations()

    // a zero that fits: Continue is back
    const { zUnset: _, ...set } = job!
    t.machine.push({ job: set })
    await waitFor(() => expect(travel()).toBeNull())
    expect(within(dialog).getByRole('button', { name: 'Continue' })).toBeEnabled()
  })

  // docs/modes/z-reference.md#dfyom-run (DF69)
  it('tool change on a Z reference other than the top face names the surface and the spot', async () => {
    const t = await renderRun()
    await connectAndHome(t)
    const toolChange = {
      n: 2,
      name: 'Flat 4',
      surface: 'Facing 1 floor, 0.50 below the stock top',
      spot: 'X50 Y30',
      level: -0.5,
      at: [50, 30],
    }
    // jogged away from the spot to change the tool, Z above the clearance height
    t.machine.push({
      state: 'Idle',
      workZero: [-400, -300, -60],
      mpos: [-10, -10, -20],
      ...t.machine.job('toolChange', { toolChange }),
    })
    const dialog = await screen.findByRole('dialog', { name: 'Tool change 2' })
    expect(within(dialog).getByRole('list', { name: 'Steps' })).toHaveTextContent(
      'Touch off the new tool · on Facing 1 floor, 0.50 below the stock top at X50 Y30 · set Z zero',
    )
    await expectNoAxeViolations()
    // back over the spot: confirmed, X Y at the current (higher) Z, never down
    await t.user.click(within(dialog).getByRole('button', { name: 'Move to touch-off spot' }))
    const confirm = await screen.findByRole('alertdialog', { name: 'Move to the touch-off spot?' })
    expect(within(confirm).getByText(/moves to X50 Y30 over Facing 1 floor\./)).toBeInTheDocument()
    await t.user.click(within(confirm).getByRole('button', { name: 'Move' }))
    await waitFor(() =>
      expect(t.callsOf('run.machine.jog')).toEqual([{ to: [-350, -270, -20], feed: 2000 }]),
    )
    // at the spot: no button
    t.machine.push({ mpos: [-350, -270, -20] })
    await waitFor(() =>
      expect(within(dialog).queryByRole('button', { name: 'Move to touch-off spot' })).toBeNull(),
    )
  })

  // docs/modes/z-reference.md#the-place-on-the-stock-top-df978
  it('a part faced inside its stock: the dialog names the uncut spot and the surface it is not', async () => {
    const t = await renderRun({ plate: '10' })
    await connectAndHome(t)
    const at = [100, 20] as const
    const faced = { label: 'Facing 2 floor', lower: 0.4 }
    const push = (place: object) =>
      t.machine.push({
        state: 'Idle',
        workZero: [-400, -300, -60],
        mpos: [-10, -10, -20],
        ...t.machine.job('toolChange', {
          toolChange: { n: 2, name: 'V-bit', at, spot: 'X100 Y20', place },
        }),
      })
    push({ at, uncut: true, faced })
    const dialog = await screen.findByRole('dialog', { name: 'Tool change 2' })
    const steps = within(dialog).getByRole('list', { name: 'Steps' })
    expect(steps).toHaveTextContent(
      'Touch off the new tool · on the uncut stock top at X100 Y20 · not Facing 2 floor, 0.4 mm lower · set Z zero',
    )
    // Probe Z's plate and the move name the same place
    expect(dialog).toHaveTextContent(
      /Put the touch plate on the uncut stock top at X100 Y20 \(not Facing 2 floor, 0\.4 mm lower\) under the bit/,
    )
    await expectNoAxeViolations()
    await t.user.click(within(dialog).getByRole('button', { name: 'Move to touch-off spot' }))
    const confirm = await screen.findByRole('alertdialog', { name: 'Move to the touch-off spot?' })
    expect(confirm).toHaveTextContent(
      /moves to X100 Y20 over the uncut stock top \(not Facing 2 floor, 0\.4 mm lower\)\./,
    )
    await t.user.keyboard('{Escape}')
    // nothing faced: just the stock top
    push({ at, uncut: true })
    await waitFor(() =>
      expect(within(dialog).getByRole('list', { name: 'Steps' })).toHaveTextContent(
        'Touch off the new tool · on the stock top at X100 Y20 · set Z zero',
      ),
    )
    // DF1132: an uneven stock's raw top says how far it may be off, more behind the (i)
    push({ at, raw: { off: 0.2 } })
    await waitFor(() =>
      expect(within(dialog).getByRole('list', { name: 'Steps' })).toHaveTextContent(
        'Touch off the new tool · on the stock top at X100 Y20 · uneven up to 0.2 mm · set Z zero',
      ),
    )
    expect(dialog).toHaveTextContent(
      /Put the touch plate on the stock top at X100 Y20 \(uneven up to 0\.2 mm\) under the bit/,
    )
    // DF1692: not in the run of a new piece
    t.machine.push(
      t.machine.job('toolChange', { toolChange: { n: 2, name: 'V-bit', place: { faced } } }),
    )
    await waitFor(() =>
      expect(within(dialog).getByRole('list', { name: 'Steps' })).toHaveTextContent(
        'on the stock top · find a spot that is still uncut · not Facing 2 floor, 0.4 mm lower · set Z zero',
      ),
    )
    push({ at, uncut: true, faced, raw: { off: 0.5, over: true } })
    await waitFor(() =>
      expect(within(dialog).getByRole('list', { name: 'Steps' })).toHaveTextContent(
        'on the uncut stock top at X100 Y20 · not Facing 2 floor, 0.4 mm lower · uneven over 0.5 mm · set Z zero',
      ),
    )
    await expectNoAxeViolations()
  })

  // docs/modes/z-reference.md#an-uneven-stock-df1132
  it('the pre-flight says how uneven the raw top is that the first tool touches off on', async () => {
    const t = await renderRun({ bottom: true, plate: '10' })
    const [bottom] = t.plan().setups
    const zRefs = (raw?: object) => ({
      warnings: [],
      pendingApply: false,
      links: [],
      alignment: [],
      zRefs: [
        {
          setupId: bottom!.id,
          toolNumber: 1,
          zRef: null,
          candidates: [],
          // (as the app gives it: no spot before a start, DF1692)
          place: { ...(raw === undefined ? {} : { raw }) },
        },
      ],
    })
    let raw: object | undefined = { off: 0.5 }
    t.bridge.handle('plan.warning.list', () => ok(zRefs(raw)))
    await connectAndHome(t)
    await t.user.click(screen.getByRole('button', { name: 'Inspector' }))
    const inspector = screen.getByRole('complementary', { name: 'Inspector' })
    const open = async () => {
      await t.user.click(within(inspector).getByRole('button', { name: 'Start run' }))
      return screen.findByRole('dialog', { name: 'Start run?' })
    }
    const preflight = await open()
    await waitFor(() =>
      expect(preflight.querySelector('[data-touch-off]')).toHaveTextContent(
        'Stock top · find a spot that is still uncut · uneven up to 0.5 mm',
      ),
    )
    expect(
      within(preflight).getByRole('button', { name: 'About Touch off Z' }),
    ).toHaveAccessibleDescription(/may be up to 0\.5 mm higher or lower/)
    await t.user.click(within(preflight).getByRole('button', { name: 'Cancel' }))
    // a flat or unknown stock: no such line
    raw = undefined
    const again = await open()
    await within(again).findByText('Inside the travel at this work zero.')
    expect(again.querySelector('[data-touch-off]')).toBeNull()
  })

  it('a setup change names where the first tool touches off', async () => {
    const t = await renderRun({ bottom: true, plate: '10' })
    const [bottom, top] = t.plan().setups
    t.bridge.handle('plan.warning.list', () =>
      ok({
        warnings: [],
        pendingApply: false,
        links: [],
        alignment: [],
        zRefs: [
          { setupId: bottom!.id, toolNumber: 1, zRef: null, candidates: [], place: {} },
          {
            setupId: top!.id,
            toolNumber: 1,
            zRef: null,
            candidates: [],
            place: { faced: { label: 'Facing 1 floor', lower: 0.4 } },
          },
        ],
      }),
    )
    await connectAndHome(t)
    await t.user.click(screen.getByRole('button', { name: 'Inspector' }))
    const inspector = screen.getByRole('complementary', { name: 'Inspector' })
    await t.user.click(within(inspector).getByRole('button', { name: 'Start run' }))
    const preflight = screen.getByRole('dialog', { name: 'Start run?' })
    await within(preflight).findByText('Inside the travel at this work zero.')
    await t.user.click(within(preflight).getByRole('button', { name: 'Start simulation' }))
    t.machine.outcome = {
      ok: true,
      value: {
        lines: 20,
        seconds: 60,
        elapsedSeconds: 65,
        toolChanges: 0,
        pauses: 0,
        warnings: [],
        setupId: bottom!.id,
        next: { setupId: top!.id, name: 'Top', direction: '+z', rotation: 0 },
      },
    }
    t.machine.push({ state: 'Idle', ...t.machine.job('done') })
    const prompt = await screen.findByRole('dialog', { name: 'Setup change: setup 2, Top' })
    await waitFor(() =>
      expect(prompt.querySelector('[data-touch-off]')).toHaveTextContent(
        'Stock top · find a spot that is still uncut · not Facing 1 floor, 0.4 mm lower',
      ),
    )
    expect(prompt).toHaveTextContent(/Put the touch plate on the stock top/)
    await expectNoAxeViolations()
    // DF1692: nothing says where the tool stands: Probe Z asks
    touchProbe(t)
    await t.user.click(within(prompt).getByRole('button', { name: 'Probe Z' }))
    const asks = await screen.findByRole('alertdialog', { name: 'Probe Z here?' })
    expect(t.callsOf('run.machine.probeZ')).toEqual([])
    await t.user.click(within(asks).getByRole('button', { name: 'It is over it: probe' }))
    expect(t.callsOf('run.machine.probeZ')).toEqual([{ plateThickness: 10, overSurface: true }])
  })

  // docs/architecture/grbl.md#tool-change-position-hardening-df166
  it('tool change raised to the tool-change height says so; a stock-top spot moves back over it', async () => {
    const t = await renderRun()
    await connectAndHome(t)
    const dialogOf = async () => screen.findByRole('dialog', { name: 'Tool change 2' })
    // an external file: not raised by the program
    t.machine.push({
      state: 'Idle',
      ...t.machine.job('toolChange', { toolChange: { n: 2, name: 'Drill 6' } }),
    })
    expect(
      within(within(await dialogOf()).getByRole('list', { name: 'Steps' })).getAllByRole(
        'listitem',
      )[0],
    ).toHaveTextContent(/^1Raise the spindle · jog Z\+/)
    // DFYOM's program: G53 to the tool-change position, away from the stock-top spot
    t.machine.push({
      state: 'Idle',
      workZero: [-400, -300, -60],
      mpos: [-700, -50, -1],
      ...t.machine.job('toolChange', {
        toolChange: { n: 2, name: 'Drill 6', spot: 'X50 Y30', at: [50, 30], raisedTo: -1 },
      }),
    })
    const dialog = await dialogOf()
    // DF206: raised: no raise card; the last card says where it waits and that Continue goes down
    await waitFor(() =>
      expect(within(dialog).getByRole('list', { name: 'Steps' })).toHaveTextContent(
        'Continue · spindle on, down from machine Z −1.000 mm',
      ),
    )
    const steps = within(dialog).getByRole('list', { name: 'Steps' })
    expect(within(steps).getAllByRole('listitem')).toHaveLength(3)
    expect(steps).toHaveTextContent(
      'Touch off the new tool · on the stock top at X50 Y30 · set Z zero',
    )
    await expectNoAxeViolations()
    await t.user.click(within(dialog).getByRole('button', { name: 'Move to touch-off spot' }))
    const confirm = await screen.findByRole('alertdialog', { name: 'Move to the touch-off spot?' })
    expect(within(confirm).getByText(/moves to X50 Y30 over the stock top\./)).toBeInTheDocument()
  })

  // docs/modes/tool-holder.md#run-mode (DF945)
  it('a tool change shows the stickout of the new tool on its card, exact for a laser', async () => {
    const t = await renderRun()
    await connectAndHome(t)
    const at = (toolChange: { stickout?: number; exact?: true }) =>
      t.machine.push({
        state: 'Idle',
        ...t.machine.job('toolChange', {
          toolChange: { n: 2, name: 'Flat 6, 6 mm flat', ...toolChange },
        }),
      })
    at({ stickout: 27 })
    const dialog = await screen.findByRole('dialog', { name: 'Tool change 2' })
    const card = within(dialog).getByText('Change to Flat 6, 6 mm flat').closest('li')!
    expect(card).toHaveTextContent('Stickout 27 mm')
    expect(card).not.toHaveTextContent('exact')
    expect(within(card).getByRole('button', { name: 'About Stickout' })).toBeInTheDocument()
    expect(within(dialog).queryByText(/must clear/)).toBeNull()
    await expectNoAxeViolations()
    at({ stickout: 27, exact: true })
    await waitFor(() => expect(card).toHaveTextContent('Stickout 27 mm · exact'))
    // DF1204: the diameter from the run's plan, not of a tool the plan no longer has there
    const plan = t.plan()
    const run = { planId: plan.id, setupId: plan.setups[0]!.id }
    const change = (name: string, extra: object = {}) =>
      t.machine.push({
        state: 'Idle',
        ...t.machine.job('toolChange', { plan: run, toolChange: { n: 1, name, ...extra } }),
      })
    const first = () => screen.getByRole('dialog', { name: 'Tool change 1' })
    change('Flat 6, 6 mm flat', { stickout: 27 })
    await waitFor(() => expect(first()).toHaveTextContent('Ø6 mm · Stickout 27 mm'))
    change('Flat 6, 6 mm flat')
    await waitFor(() => expect(first()).not.toHaveTextContent('Stickout'))
    expect(first()).toHaveTextContent('Ø6 mm')
    change('Another tool')
    await waitFor(() => expect(first().querySelector('[data-tool-diameter]')).toBeNull())
    // a program that does not say it: no figure
    at({})
    await waitFor(() => expect(dialog.querySelector('[data-tool-stickout]')).toBeNull())
  })

  it.each([
    ['virtual', /A simulated run is not saved/],
    ['serial', /start again\.$/],
  ] as const)('DF1632: a stopped run on %s says whether it is saved', async (target, says) => {
    const t = await renderRun()
    await connectAndHome(t)
    if (target === 'serial') t.machine.push({ connection: { state: 'open', target, timeScale: 1 } })
    t.machine.push({ state: 'Run', ...t.machine.job('streaming') })
    t.machine.outcome = {
      ok: false,
      error: { code: 'op.aborted', message: 'x', issues: [], frames: [] },
    }
    const { job: _job, ...idle } = t.machine.status
    t.machine.status = idle
    t.machine.push({ state: 'Idle' })
    await t.user.click(screen.getByRole('button', { name: 'Inspector' }))
    expect(await screen.findByText('Run stopped')).toBeVisible()
    expect(infoText(screen.getByTestId('end-info'))).toMatch(says)
  })

  it('a failed run opens a blocking dialog with what happened and what to do next', async () => {
    const t = await renderRun()
    await connectAndHome(t)
    t.machine.push({ state: 'Run', ...t.machine.job('streaming') })
    t.machine.outcome = {
      ok: false,
      error: {
        code: 'machine.alarm',
        message: 'ALARM:2',
        issues: [],
        frames: [{ where: 'run', data: { code: 2, line: 42 } }],
      },
    }
    t.machine.push({ state: 'Alarm', homed: false, alarm: { code: 2, text: 'Soft limit.' } })
    const dialog = await screen.findByRole('dialog', { name: 'Machine alarm 2' })
    expect(within(dialog).getByText('At line 42.')).toBeInTheDocument()
    expect(within(dialog).getByText(/Home the machine again/)).toBeInTheDocument()
    expect(within(machineGroup()!).getByText('Alarm 2: soft limit')).toBeInTheDocument()
    await t.user.click(within(dialog).getByRole('button', { name: 'Close' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  })

  // alpha UXR6
  it('a hard limit in a run: what the controller did, and Reset and unlock in the dialog', async () => {
    const t = await renderRun()
    await connectAndHome(t)
    t.machine.push({ state: 'Run', ...t.machine.job('streaming') })
    t.machine.outcome = {
      ok: false,
      error: {
        code: 'machine.alarm',
        message: 'ALARM:1',
        issues: [],
        frames: [{ where: 'run', data: { code: 1, line: 42 } }],
      },
    }
    t.machine.push({
      state: 'Alarm',
      ...t.machine.job('failed'),
      alarm: { code: 1, text: 'Hard limit' },
    })
    const dialog = within(await screen.findByRole('dialog', { name: 'Machine alarm 1' }))
    expect(dialog.queryByText(/DFYOM held the feed/)).toBeNull()
    expect(dialog.getByText(/^A limit switch tripped; the controller stopped/)).toBeVisible()
    expect(dialog.getByText(/^The controller takes no command until it is reset\./)).toBeVisible()
    await expectNoAxeViolations()
    await t.user.click(dialog.getByRole('button', { name: 'Reset and unlock' }))
    expect(t.callsOf('run.machine.resetUnlock')).toHaveLength(1)
    const { alarm: _, ...cleared } = t.machine.status
    t.machine.status = cleared
    t.machine.push({ state: 'Idle', positionUnverified: true })
    await waitFor(() =>
      expect(dialog.queryByRole('button', { name: 'Reset and unlock' })).toBeNull(),
    )
    expect(dialog.queryByText(/takes no command/)).toBeNull()
    expect(dialog.getByText(/^Home the machine again/)).toBeVisible()
  })

  it('the alarm badge leads to Reset and unlock, from another mode too (alpha UXR6)', async () => {
    const t = await renderRun()
    await connectAndHome(t)
    t.machine.push({ state: 'Alarm', alarm: { code: 1, text: 'Hard limit' } })
    await t.user.click(screen.getByRole('radio', { name: 'Plan' }))
    await t.user.click(
      screen.getByRole('button', { name: 'Alarm 1: hard limit: show the way out' }),
    )
    const out = await within(t.nav()).findByRole('button', { name: 'Reset and unlock' })
    await waitFor(() => expect(out).toHaveFocus())
  })

  it('every run dialog carries its own Stop, reachable by keyboard while the dialog is modal', async () => {
    const t = await renderRun()
    await connectAndHome(t)

    // pre-flight: Stop leads the footer; with a jog under way it cancels the jog
    await t.user.click(screen.getByRole('button', { name: 'Inspector' }))
    const inspector = screen.getByRole('complementary', { name: 'Inspector' })
    await t.user.click(within(inspector).getByRole('button', { name: 'Start run' }))
    const preflight = screen.getByRole('dialog', { name: 'Start run?' })
    await waitFor(() =>
      expect(within(preflight).getByRole('button', { name: 'Start simulation' })).toHaveFocus(),
    )
    t.machine.push({ state: 'Jog' })
    await tabTo(t, within(preflight).getByRole('button', { name: 'Stop' }))
    await t.user.keyboard('{Enter}')
    expect(t.callsOf('run.machine.jogCancel')).toHaveLength(1)
    await expectNoAxeViolations()
    await t.user.click(within(preflight).getByRole('button', { name: 'Cancel' }))
    t.machine.push({ state: 'Idle' })

    // program pause: the dialog itself has the first focus (DF674; never Stop or Continue); Stop
    // aborts the run. No bare M0 jargon: the badge says "Paused by program" (DF46)
    t.machine.push({ state: 'Hold:0', ...t.machine.job('programPause', { pause: 1 }) })
    const pause = await screen.findByRole('dialog', { name: /Program pause/ })
    await waitFor(() => expect(pause).toHaveFocus())
    expect(within(pause).getByText(/^Program pause \(M0\) in the gCode/)).toBeInTheDocument()
    expect(within(machineGroup()!).getByText('Paused by program')).toBeInTheDocument()
    await tabTo(t, within(pause).getByRole('button', { name: 'Stop' }))
    await t.user.keyboard('{Enter}')
    expect(t.callsOf('job.abort')).toEqual([{ jobId: 'run-1' }])
    await expectNoAxeViolations()

    // tool change: the same Stop, pressed with Space
    t.machine.push({
      state: 'Idle',
      ...t.machine.job('toolChange', { toolChange: { n: 2, name: 'Drill 6' } }),
    })
    const change = await screen.findByRole('dialog', { name: 'Tool change 2' })
    await tabTo(t, within(change).getByRole('button', { name: 'Stop' }))
    await t.user.keyboard(' ')
    expect(t.callsOf('job.abort')).toEqual([{ jobId: 'run-1' }, { jobId: 'run-1' }])
  })

  it('the failure dialog carries Stop too and focuses Close first', async () => {
    const t = await renderRun()
    await connectAndHome(t)
    t.machine.push({ state: 'Run', ...t.machine.job('streaming') })
    t.machine.outcome = {
      ok: false,
      error: { code: 'machine.error', message: 'error:20', issues: [], frames: [] },
    }
    t.machine.push({ state: 'Idle' })
    const dialog = await screen.findByRole('dialog', { name: /stopped with an error/ })
    expect(within(dialog).getByRole('button', { name: 'Close' })).toHaveFocus()
    await tabTo(t, within(dialog).getByRole('button', { name: 'Stop' }))
    await expectNoAxeViolations()
  })

  // docs/modes/z-reference.md#the-zero-level-over-connections-df1558
  it('a start refused for the surface Z0 is on names both surfaces', async () => {
    const t = await renderRun()
    await connectAndHome(t)
    const params = { deeper: 3, on: 'Pocket 1 floor, 3.00 below the stock top' }
    const issue = { path: ['workZero', 'z'], rule: 'zeroLevelOther', message: 'x' }
    t.machine.push({ state: 'Idle', ...t.machine.job('streaming') })
    t.machine.outcome = {
      ok: false,
      error: {
        ...{ code: 'run.state', message: 'x', frames: [] },
        issues: [{ ...issue, params: { ...params, needed: 'the stock top' } }],
      },
    }
    t.machine.push({ state: 'Idle' })
    const dialog = await screen.findByRole('dialog', { name: 'The run did not start' })
    expect(dialog).toHaveTextContent(
      'Z0 is still on Pocket 1 floor, 3.00 below the stock top. The next tool needs it on the stock top, so it would cut too deep. Set Z zero first.',
    )
    expect(dialog).toHaveTextContent('Nothing moved.')
    await expectNoAxeViolations()
  })

  it('DF1616: Start run? counts the notes when there is nothing else', async () => {
    const t = await renderRun()
    const note = {
      code: 'plan.someNote',
      severity: 'info',
      message: 'x',
      params: { setupId: t.plan().setups[0]!.id },
    }
    t.bridge.handle('plan.warning.list', () => ({
      ok: true,
      value: { warnings: [note] },
      revision: 1,
    }))
    await connectAndHome(t)
    await t.user.click(screen.getByRole('button', { name: 'Inspector' }))
    const inspector = screen.getByRole('complementary', { name: 'Inspector' })
    await t.user.click(within(inspector).getByRole('button', { name: 'Start run' }))
    const row = screen
      .getByRole('dialog', { name: 'Start run?' })
      .querySelector('[data-plan-checks]')!
    await waitFor(() => expect(row).toHaveTextContent('1 note'))
    expect(row).not.toHaveTextContent('None open')
  })

  // DF292: docs/modes/run.md#plan-checks-before-a-run-df292
  it('Start run? lists the setup’s open Plan checks; a subject opens Plan on it', async () => {
    const t = await renderRun({ spindleOver: true })
    const [bottom] = t.plan().setups
    // the plan's own findings, as Plan lists them: the setup's errors and warnings
    const all = (
      (await t.bridge.call('plan.warning.list', { planId: t.plan().id })) as {
        ok: true
        value: { warnings: PlanWarning[] }
      }
    ).value.warnings
    const own = setupFindings(all, t.plan(), bottom!.id)
    expect(own.every((w) => w.severity !== 'info')).toBe(true)
    expect(own.length, 'the setup has open checks').toBeGreaterThan(0)
    await connectAndHome(t)
    await t.user.click(screen.getByRole('button', { name: 'Inspector' }))
    const inspector = screen.getByRole('complementary', { name: 'Inspector' })
    await t.user.click(within(inspector).getByRole('button', { name: 'Start run' }))
    const preflight = screen.getByRole('dialog', { name: 'Start run?' })
    const row = preflight.querySelector('[data-plan-checks]')!
    await waitFor(() => expect(row).toHaveAttribute('data-plan-checks', String(own.length)))
    expect(within(preflight).getByText('Plan checks')).toBeInTheDocument()
    expect(row).not.toHaveTextContent('None open')
    const list = within(preflight).getByRole('region', { name: 'Plan checks of this setup' })
    expect(within(list).getAllByRole('listitem').length).toBeGreaterThan(0)
    await expectNoAxeViolations()
    // Show in Plan: Plan mode, the setup selected, the dialog closed
    await t.user.click(within(preflight).getByRole('button', { name: 'Show in Plan' }))
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Start run?' })).toBeNull())
    expect(t.shell.ui.getState().mode).toBe('plan')
    expect(t.shell.ui.getState().selection.plan).toBe(bottom!.id)
  })

  // DF550 (UX audit 3 H5): docs/modes/run.md#plan-checks-before-a-run-df292
  describe('errors in a later setup (DF550)', () => {
    /** The plan's findings: one error on the top setup's first operation ("No tool"). */
    const withTopError = (t: Awaited<ReturnType<typeof renderRun>>) => {
      const top = t.plan().setups[1]!
      const error: PlanWarning = {
        code: 'plan.check',
        severity: 'error',
        rule: 'noTool',
        message: 'no tool assigned',
        planOperationId: top.operations[0]!.id,
        params: {},
      }
      t.bridge.handle('plan.warning.list', () =>
        ok({ warnings: [error], pendingApply: false, zRefs: [], links: [], alignment: [] }),
      )
      return { top, error }
    }
    const endSetup1 = (t: Awaited<ReturnType<typeof renderRun>>) => {
      const [bottom, top] = t.plan().setups
      t.machine.outcome = {
        ok: true,
        value: {
          lines: 20,
          seconds: 60,
          elapsedSeconds: 65,
          toolChanges: 0,
          pauses: 0,
          warnings: [],
          setupId: bottom!.id,
          next: { setupId: top!.id, name: 'Top', direction: '+z', rotation: 0 },
        },
      }
      t.machine.push({ state: 'Run', ...t.machine.job('streaming') })
      t.machine.push({ state: 'Idle', ...t.machine.job('done') })
    }

    it('Start run? for setup 1 lists setup 2’s errors before anything is cut', async () => {
      const t = await renderRun({ bottom: true })
      const { top } = withTopError(t)
      await connectAndHome(t)
      await t.user.click(screen.getByRole('button', { name: 'Inspector' }))
      const inspector = screen.getByRole('complementary', { name: 'Inspector' })
      await t.user.click(within(inspector).getByRole('button', { name: 'Start run' }))
      const preflight = screen.getByRole('dialog', { name: 'Start run?' })
      const row = await waitFor(() => {
        const r = preflight.querySelector('[data-later-setups]')!
        expect(r).toHaveAttribute('data-later-setups', '1')
        return r
      })
      expect(row).toHaveTextContent('Setup 2: 1 error')
      // the current setup's own checks don't count it
      expect(preflight.querySelector('[data-plan-checks]')).toHaveAttribute('data-plan-checks', '0')
      const list = within(preflight).getByRole('region', { name: 'Errors in later setups' })
      expect(within(list).getByRole('heading', { name: 'Setup 2 · Top' })).toBeInTheDocument()
      expect(list).toHaveTextContent('No tool')
      await expectNoAxeViolations()
      // Show in Plan selects setup 2
      await t.user.click(within(row as HTMLElement).getByRole('button', { name: 'Show in Plan' }))
      await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Start run?' })).toBeNull())
      expect(t.shell.ui.getState().mode).toBe('plan')
      expect(t.shell.ui.getState().selection.plan).toBe(top.id)
    })

    it('one setup only: no later-setups row', async () => {
      const t = await renderRun()
      await connectAndHome(t)
      await t.user.click(screen.getByRole('button', { name: 'Inspector' }))
      const inspector = screen.getByRole('complementary', { name: 'Inspector' })
      await t.user.click(within(inspector).getByRole('button', { name: 'Start run' }))
      const preflight = screen.getByRole('dialog', { name: 'Start run?' })
      await waitFor(() =>
        expect(preflight.querySelector('[data-plan-checks]')).not.toHaveAttribute(
          'data-plan-checks',
          'reading',
        ),
      )
      expect(preflight.querySelector('[data-later-setups]')).toBeNull()
    })

    it('the setup change keeps Start disabled with the reason and lists the errors', async () => {
      const t = await renderRun({ bottom: true })
      withTopError(t)
      await connectAndHome(t)
      endSetup1(t)
      const prompt = await screen.findByRole('dialog', { name: 'Setup change: setup 2, Top' })
      const start = within(prompt).getByRole('button', { name: 'Start cutting setup 2' })
      await waitFor(() => expect(start).toBeDisabled())
      expect(start).toHaveAccessibleDescription(
        'Setup 2 has an error in the plan: fix it in Plan, then start.',
      )
      const list = within(prompt).getByRole('region', { name: 'Errors in setup 2' })
      expect(list).toHaveTextContent('No tool')
      await expectNoAxeViolations()
    })

    it('a run refused for a plan error names the setup and its errors, and points to Plan', async () => {
      const t = await renderRun({ bottom: true })
      const { top } = withTopError(t)
      await connectAndHome(t)
      endSetup1(t)
      await screen.findByRole('dialog', { name: 'Setup change: setup 2, Top' })
      // started anyway (an agent, or before the errors were read): the export refuses
      t.machine.outcome = {
        ok: false,
        error: {
          code: 'plan.check',
          message: 'Pocket 1: no tool assigned',
          issues: [{ path: [top.operations[0]!.id], rule: 'noTool', message: 'no tool assigned' }],
          frames: [],
        },
      }
      t.machine.push({ state: 'Run', ...t.machine.job('streaming', { jobId: 'run-2' }) })
      t.machine.push({ state: 'Idle', ...t.machine.job('failed', { jobId: 'run-2' }) })
      const dialog = await screen.findByRole('dialog', { name: 'Setup 2 did not start' })
      const list = await within(dialog).findByRole('region', { name: 'Errors in the plan' })
      expect(list).toHaveTextContent('No tool')
      expect(dialog).toHaveTextContent(
        'Nothing moved. Fix the plan in Plan, then start the run again.',
      )
      expect(dialog).not.toHaveTextContent('Check the work zero')
      await expectNoAxeViolations()
      await t.user.click(within(dialog).getByRole('button', { name: 'Show in Plan' }))
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
      expect(t.shell.ui.getState().mode).toBe('plan')
      expect(t.shell.ui.getState().selection.plan).toBe(top.id)
    })
  })

  // DF702: docs/modes/run.md#plan-checks-before-a-run-df292
  describe('the part has another stock than the plan (DF702)', () => {
    const withChange = (t: Awaited<ReturnType<typeof renderRun>>) =>
      t.bridge.handle('plan.warning.list', () =>
        ok({
          warnings: [
            {
              code: 'plan.stockChanged',
              severity: 'warning',
              rule: 'stockSize',
              message: 'changed',
              params: {
                status: 'finalized',
                planLength: 100,
                planWidth: 60,
                planThickness: 18,
                designLength: 100,
                designWidth: 60,
                designThickness: 12,
              },
            } satisfies PlanWarning,
          ],
          pendingApply: false,
          zRefs: [],
          links: [],
          alignment: [],
        }),
      )
    const SENTENCE = 'This plan cuts 100 × 60 × 18 mm; the stock in Design is now 100 × 60 × 12 mm.'

    it('Start run? says both sizes in sight, once, and still starts', async () => {
      const t = await renderRun()
      withChange(t)
      await connectAndHome(t)
      await t.user.click(screen.getByRole('button', { name: 'Inspector' }))
      const inspector = screen.getByRole('complementary', { name: 'Inspector' })
      await t.user.click(within(inspector).getByRole('button', { name: 'Start run' }))
      const preflight = screen.getByRole('dialog', { name: 'Start run?' })
      const own = await within(preflight).findByRole('region', { name: 'Plan’s stock' })
      expect(own).toHaveTextContent('Stock changed')
      expect(own).toHaveTextContent(SENTENCE)
      expect(within(preflight).getAllByText('Stock changed')).toHaveLength(1)
      expect(preflight.querySelector('[data-plan-checks]')).toHaveAttribute('data-plan-checks', '1')
      await waitFor(() =>
        expect(within(preflight).getByRole('button', { name: 'Start simulation' })).toBeEnabled(),
      )
      await expectNoAxeViolations()
      await t.user.click(within(own).getByRole('button', { name: 'Show in Plan' }))
      await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Start run?' })).toBeNull())
      expect(t.shell.ui.getState().mode).toBe('plan')
    })

    it('the setup change says it too, and still starts', async () => {
      const t = await renderRun({ bottom: true })
      withChange(t)
      await connectAndHome(t)
      const [bottom, top] = t.plan().setups
      t.machine.outcome = {
        ok: true,
        value: {
          lines: 20,
          seconds: 60,
          elapsedSeconds: 65,
          toolChanges: 0,
          pauses: 0,
          warnings: [],
          setupId: bottom!.id,
          next: { setupId: top!.id, name: 'Top', direction: '+z', rotation: 0 },
        },
      }
      t.machine.push({ state: 'Run', ...t.machine.job('streaming') })
      t.machine.push({ state: 'Idle', ...t.machine.job('done') })
      const prompt = await screen.findByRole('dialog', { name: 'Setup change: setup 2, Top' })
      const own = await within(prompt).findByRole('region', { name: 'Plan’s stock' })
      expect(own).toHaveTextContent(SENTENCE)
      await t.user.click(
        within(prompt).getByRole('checkbox', { name: 'Already right for this setup' }),
      )
      await waitFor(() =>
        expect(within(prompt).getByRole('button', { name: /^Start .*setup 2/ })).toBeEnabled(),
      )
      await expectNoAxeViolations()
    })
  })

  it('several setups: one run per setup, the setup-change prompt between them (E2)', async () => {
    const t = await renderRun({ bottom: true })
    noPlanErrors(t)
    const [bottom, top] = t.plan().setups
    expect([bottom?.name, top?.name]).toEqual(['Bottom', 'Top'])
    await connectAndHome(t)
    expect(within(t.nav()).getByRole('combobox', { name: 'Setup' })).toHaveTextContent('1. Bottom')
    await t.user.click(screen.getByRole('button', { name: 'Inspector' }))
    const inspector = screen.getByRole('complementary', { name: 'Inspector' })
    await t.user.click(within(inspector).getByRole('button', { name: 'Start run' }))
    const preflight = screen.getByRole('dialog', { name: 'Start run?' })
    expect(within(preflight).getByText('Bottom (1 of 2)')).toBeInTheDocument()
    // DF1605: the zero's place on the machine first, then the part's corner there
    expect(
      within(preflight).getByText(
        'front left on the machine (the back-left corner of the bottom face)',
      ),
    ).toBeInTheDocument()
    await within(preflight).findByText('Inside the travel at this work zero.')
    await t.user.click(within(preflight).getByRole('button', { name: 'Start simulation' }))
    expect(t.callsOf('run.job.start')).toEqual([{ planId: t.plan().id, setupId: bottom!.id }])

    // the bottom setup's run ends: the prompt for the top setup opens, never continuing by itself
    t.machine.outcome = {
      ok: true,
      value: {
        lines: 20,
        seconds: 60,
        elapsedSeconds: 65,
        toolChanges: 0,
        pauses: 0,
        warnings: [],
        setupId: bottom!.id,
        next: { setupId: top!.id, name: 'Top', direction: '+z', rotation: 0 },
      },
    }
    t.machine.push({ state: 'Idle', ...t.machine.job('done') })
    const prompt = await screen.findByRole('dialog', { name: 'Setup change: setup 2, Top' })
    expect(within(prompt).getByRole('img', { name: /top face up/ })).toBeInTheDocument()
    // DF1604: how the stock is turned from setup 1, with its picture; the cards in the right column
    expect(prompt).toHaveAccessibleDescription(
      'Setup 1 is done. Setup 2 cuts the top face: check the stock, set the work zero, then start.',
    )
    const cards = within(within(prompt).getByRole('list', { name: 'Steps' })).getAllByRole(
      'listitem',
    )
    expect(cards[0]).toHaveTextContent(
      /^1Turn it over: front edge to the back \(from setup 1\)\. Top face up, clamped\./,
    )
    expect(
      within(cards[0]!).getByRole('img', { name: 'Picture: Turn it over: front edge to the back' }),
    ).toBeInTheDocument()
    // DF291: the corner and the face as the export's header names them
    expect(cards[1]).toHaveTextContent(
      /^2Set the work zero: X0 Y0 front left on the machine \(the front-left corner of the top face\), Z0 on that face\.$/,
    )
    // DF208: the same tool stays in: Start says it cuts at once
    expect(prompt.querySelector('[data-first-tool]')).toHaveTextContent('Flat 6 · Ø6 mm')
    // DF216: the tool names in bold
    expect(prompt.querySelector('[data-first-tool] strong')).toHaveTextContent('Flat 6')
    expect(prompt.querySelector('[data-spindle-tool]')).toHaveTextContent(
      'Flat 6 (last tool of setup 1)',
    )
    expect(prompt.querySelector('[data-spindle-tool] strong')).toHaveTextContent('Flat 6')
    // SO5: the optional scratch card before the start card
    expect(cards[2]).toHaveTextContent(/^3Check the zero \(optional\)Scratch outline…/)
    expect(cards[3]).toHaveTextContent(
      /^4Start cutting setup 2 with Flat 6 in the spindle: cutting starts at once, no tool change\./,
    )
    // the zero to set and the part corner it is (M7)
    expect(within(prompt).getByText('Zero to set')).toBeInTheDocument()
    expect(prompt.querySelector('[data-zero-to-set]')).toHaveTextContent(
      'X0 Y0 front left on the machine (the front-left corner of the top face) · Z0 on the top face',
    )
    expect(within(prompt).getByText('Stock on the machine')).toBeInTheDocument()
    // DF88: "Zero X Y Z" is gone; the per-axis buttons stay in the prompt
    expect(within(prompt).getByRole('button', { name: 'Zero X' })).toBeEnabled()
    expect(within(prompt).queryByRole('button', { name: 'Zero X Y Z' })).toBeNull()
    expect(within(prompt).getByRole('button', { name: 'Stop' })).toBeInTheDocument()
    expect(within(machineGroup()!).getByText('Setup change')).toBeInTheDocument()
    expect(t.callsOf('run.job.start')).toHaveLength(1)
    await expectNoAxeViolations()

    // DF673: the prompt opens focused on itself, not on the jog step: Space jogs Z+ (videogame
    // keys), the step stays; DF674: Enter starts, once the prompt has been open a moment (below)
    await waitFor(() => expect(prompt).toHaveFocus())
    await t.user.keyboard(' ')
    await waitFor(() =>
      expect(t.callsOf('run.machine.jog')).toEqual([expect.objectContaining({ by: [0, 0, 10] })]),
    )
    expect(within(prompt).getByRole('radio', { name: '10 mm' })).toBeChecked()
    expect(within(prompt).getByRole('button', { name: 'Start cutting setup 2' })).toHaveAttribute(
      'aria-keyshortcuts',
      'Enter Control+Enter',
    )
    expect(t.callsOf('run.job.start')).toHaveLength(1)

    // Minimize puts it off; Show instructions brings it back
    await t.user.click(within(prompt).getByRole('button', { name: 'Minimize' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    await t.user.click(within(inspector).getByRole('button', { name: 'Show instructions' }))
    const again = await screen.findByRole('dialog', { name: 'Setup change: setup 2, Top' })
    await waitFor(() => expect(again).toHaveFocus())
    await new Promise((r) => setTimeout(r, PRIMARY_KEY_ARM_MS))
    // UXR3: the work zero is still the last setup's: neither the button nor Enter starts
    const zeroNote = () => again.querySelector('[data-last-zero]')
    const start = within(again).getByRole('button', { name: 'Start cutting setup 2' })
    expect(zeroNote()).toHaveTextContent('Last setup’s zero: X, Y, Z')
    expect(start).toBeDisabled()
    await t.user.keyboard('{Enter}')
    await new Promise((r) => setTimeout(r, 20))
    expect(t.callsOf('run.job.start')).toHaveLength(1)
    await expectNoAxeViolations()
    // the zero still fits: said for the axes left
    t.machine.push({ workZero: [0, 0, -3] })
    await waitFor(() => expect(zeroNote()).toHaveTextContent('Last setup’s zero: X, Y'))
    const tick = within(again).getByRole('checkbox', { name: 'Already right for this setup' })
    await t.user.click(tick)
    await waitFor(() => expect(start).toBeEnabled())
    await t.user.click(tick)
    await waitFor(() => expect(start).toBeDisabled())
    // each axis set again: nothing left to say
    await t.user.click(within(again).getByRole('button', { name: 'Zero X' }))
    await t.user.click(within(again).getByRole('button', { name: 'Zero Y' }))
    await waitFor(() => expect(zeroNote()).toBeNull())
    await waitFor(() => expect(start).toBeEnabled())
    act(() => again.focus())
    await t.user.keyboard('{Enter}')
    await waitFor(() => expect(t.callsOf('run.job.start')).toHaveLength(2))
    expect(t.callsOf('run.job.start').at(-1)).toEqual({ planId: t.plan().id, setupId: top!.id })
  })

  // SO5: docs/plans/proposal-scratch-outline.md#setup-change-dialog
  it('the setup change offers Scratch outline once X, Y and Z are zeroed; Back returns, the start card notes it (SO5)', async () => {
    const t = await renderRun({ bottom: true, bottomTool: true, ownMachine: true })
    noPlanErrors(t)
    const [bottom, top] = t.plan().setups
    // the check answered by the real generator, the travel checked
    t.bridge.handle('run.quickCut.check', (args) => {
      const r = quickCutProgram((args as { cut: QuickCutSpecInput }).cut, { generator: 'test' })
      if (r.isErr()) return { ok: false, error: r.unwrapErr().toJSON() } as CallReply
      const p = r.unwrap()
      return ok({ ...p, findings: [], travelChecked: true })
    })
    t.bridge.handle('run.quickCut.start', () => ok({ jobId: 'qc-1' }))
    await connectAndHome(t)
    // setup 1 ran at a zero on the machine's position (Zero X etc. below keep the same G54)
    t.machine.push({ workZero: [-1, -1, -1], wpos: [0, 0, 0] })
    t.machine.outcome = {
      ok: true,
      value: {
        lines: 20,
        seconds: 60,
        elapsedSeconds: 65,
        toolChanges: 0,
        pauses: 0,
        warnings: [],
        setupId: bottom!.id,
        next: { setupId: top!.id, name: 'Top', direction: '+z', rotation: 0 },
      },
    }
    t.machine.push({ state: 'Run', ...t.machine.job('streaming') })
    t.machine.push({ state: 'Idle', ...t.machine.job('done') })
    const prompt = await screen.findByRole('dialog', { name: 'Setup change: setup 2, Top' })
    const card = () =>
      within(within(prompt).getByRole('list', { name: 'Steps' })).getAllByRole('listitem')[2]!
    expect(card()).toHaveAttribute('data-optional')
    const scratch = () => within(card()).getByRole('button', { name: 'Scratch outline…' })
    // the gate: X, Y and Z zeroed since the prompt opened (SOQ11)
    expect(scratch()).toBeDisabled()
    expect(scratch()).toHaveAccessibleDescription(/Set X, Y and Z zero on the turned stock first/)
    // DF633: the chip names the cause (the zero is the last setup's), not "not set"
    expect(within(card()).getByText('Last setup’s zero')).toBeInTheDocument()
    await t.user.click(within(prompt).getByRole('button', { name: 'Zero X' }))
    await t.user.click(within(prompt).getByRole('button', { name: 'Zero Y' }))
    await waitFor(() => expect(t.callsOf('run.workZero.set')).toHaveLength(2))
    expect(scratch()).toBeDisabled()
    await t.user.click(within(prompt).getByRole('button', { name: 'Zero Z' }))
    await waitFor(() => expect(scratch()).toBeEnabled())
    expect(within(card()).queryByText('Last setup’s zero')).toBeNull()
    await expectNoAxeViolations()

    // the hand-over: the prompt closes (the change stays pending), the scratch dialog opens with
    // the next setup's stock and the last tool of setup 1 in the spindle (DF208)
    await t.user.click(scratch())
    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: 'Setup change: setup 2, Top' })).toBeNull(),
    )
    const d = screen.getByRole('dialog', { name: 'Scratch outline' })
    expect(within(d).getByRole('combobox', { name: 'Tool' })).toHaveTextContent(
      'Flat 4 · in the spindle',
    )
    expect(within(machineGroup()!).getByText('Setup change')).toBeInTheDocument()
    expect(within(d).queryByRole('button', { name: 'Close' })).toBeNull()
    // Scratch (a simulation: no confirmation) runs to its end
    const go = within(d).getByRole('button', { name: 'Scratch' })
    await waitFor(() => expect(go).toBeEnabled())
    await t.user.click(go)
    await within(d).findByRole('button', { name: 'Scratch again' })
    expect(t.callsOf('run.quickCut.start')).toHaveLength(1)
    // Back to setup change: the prompt again, its start card notes the scratch; Start unchanged
    // DF632: "Back" on screen (the footer fits the 420 px dialog), the whole name for the reader
    const back = within(d).getByRole('button', { name: 'Back to setup change' })
    expect(back).toHaveTextContent(/^Back$/)
    await t.user.click(back)
    const again = await screen.findByRole('dialog', { name: 'Setup change: setup 2, Top' })
    expect(screen.queryByRole('dialog', { name: 'Scratch outline' })).toBeNull()
    const steps = within(again).getByRole('list', { name: 'Steps' })
    expect(
      within(steps).getAllByRole('listitem').at(-1)!.querySelector('[data-scratched]'),
    ).toHaveTextContent(/^Scratched \d\d:\d\d$/)
    await t.user.click(
      within(again).getByRole('button', { name: 'Start setup 2 at tool change 1' }),
    )
    expect(t.callsOf('run.job.start').at(-1)).toEqual({
      planId: t.plan().id,
      setupId: top!.id,
      toolChangeFirst: true,
    })
  })

  // DF208: docs/modes/run.md#tool-and-setup-change-dialogs-df206
  it('a setup change to another tool names both tools and starts the setup at tool change 1', async () => {
    const t = await renderRun({ bottom: true, bottomTool: true })
    noPlanErrors(t)
    const [bottom, top] = t.plan().setups
    await connectAndHome(t)
    await t.user.click(screen.getByRole('button', { name: 'Inspector' }))
    t.machine.outcome = {
      ok: true,
      value: {
        lines: 20,
        seconds: 60,
        elapsedSeconds: 65,
        toolChanges: 0,
        pauses: 0,
        warnings: [],
        setupId: bottom!.id,
        next: { setupId: top!.id, name: 'Top', direction: '+z', rotation: 0 },
      },
    }
    t.machine.push({ state: 'Run', ...t.machine.job('streaming') })
    t.machine.push({ state: 'Idle', ...t.machine.job('done') })
    const prompt = await screen.findByRole('dialog', { name: 'Setup change: setup 2, Top' })
    expect(prompt.querySelector('[data-first-tool]')).toHaveTextContent('Flat 6')
    expect(prompt.querySelector('[data-spindle-tool]')).toHaveTextContent(
      'Flat 4 (last tool of setup 1)',
    )
    // DF1607: until the change, the tool in the spindle, without the next program's number
    expect(document.querySelector('[data-current-tool]')).toHaveTextContent(/^Current tool Flat 4$/)
    // DF1621: jogs count with it too (the guard's tool), not with the Flat 6 that goes in next
    expect(within(prompt).getByRole('radio', { name: '1/2 D, 2 mm' })).toBeInTheDocument()
    const steps = within(prompt).getByRole('list', { name: 'Steps' })
    expect(within(steps).getAllByRole('listitem').at(-1)).toHaveTextContent(
      /Start setup 2 at tool change 1: Flat 6 first, not the Flat 4 in the spindle\. The run waits at the tool-change height for the change and touch-off\./,
    )
    await expectNoAxeViolations()
    await t.user.click(
      within(prompt).getByRole('checkbox', { name: 'Already right for this setup' }),
    )
    await t.user.click(
      within(prompt).getByRole('button', { name: 'Start setup 2 at tool change 1' }),
    )
    expect(t.callsOf('run.job.start').at(-1)).toEqual({
      planId: t.plan().id,
      setupId: top!.id,
      toolChangeFirst: true,
    })
  })

  // DF1631: docs/modes/run-workholding.md#trust-what-the-guard-knows
  it('after a lost connection the current tool is the one last confirmed, no line without one', async () => {
    const t = await renderRun({ bottom: true, bottomTool: true })
    await connectAndHome(t)
    await t.user.click(screen.getByRole('button', { name: 'Inspector' }))
    const line = () => document.querySelector('[data-current-tool]')
    const first = line()!.textContent
    const other = t
      .plan()
      .snapshots.find((s) => s.kind === 'tool' && !first.includes(String(s.values['name'])))!
    const name = String(other.values['name'])
    const { connection } = t.machine.status
    t.machine.push({ connection: closedStatus().connection })
    await waitFor(() => expect(line()).toBeNull())
    t.machine.push({
      connection,
      toolInSpindle: { tool: { key: spindleToolKey(other, [23]), name } },
    })
    await waitFor(() => expect(line()).toHaveTextContent(`Current tool ${name} · stickout 23 mm`))
    // the jog steps take its diameter (the guard's tool)
    expect(
      within(t.nav()).getByRole('radio', {
        name: name === 'Flat 4' ? '1/2 D, 2 mm' : '1/2 D, 3 mm',
      }),
    ).toBeInTheDocument()
  })

  // DF712: docs/modes/run.md#the-tool-in-the-spindle-hardening-df712
  it.each([
    ['main does not know the tool in the spindle', { toolInSpindle: {} }, undefined, 'Unknown'],
    ['the check waits at it (another stickout)', {}, { n: 1, name: 'Flat 6' }, 'Flat 6'],
  ])(
    'the same tool in both setups, but %s: starts at tool change 1',
    async (_name, status, waitsForTool, shown) => {
      const t = await renderRun({ bottom: true })
      noPlanErrors(t)
      const [bottom, top] = t.plan().setups
      await connectAndHome(t)
      t.machine.outcome = {
        ok: true,
        value: {
          lines: 20,
          seconds: 60,
          elapsedSeconds: 65,
          toolChanges: 0,
          pauses: 0,
          warnings: [],
          setupId: bottom!.id,
          next: { setupId: top!.id, name: 'Top', direction: '+z', rotation: 0 },
        },
      }
      if (waitsForTool !== undefined) t.machine.waitsForTool = waitsForTool
      t.machine.push({ state: 'Run', ...t.machine.job('streaming') })
      t.machine.push({ state: 'Idle', ...status, ...t.machine.job('done') })
      const prompt = await screen.findByRole('dialog', { name: 'Setup change: setup 2, Top' })
      expect(prompt.querySelector('[data-spindle-tool]')).toHaveTextContent(shown)
      const start = await within(prompt).findByRole('button', {
        name: 'Start setup 2 at tool change 1',
      })
      await t.user.click(
        within(prompt).getByRole('checkbox', { name: 'Already right for this setup' }),
      )
      await waitFor(() => expect(start).toBeEnabled())
      await t.user.click(start)
      expect(t.callsOf('run.job.start').at(-1)).toMatchObject({ toolChangeFirst: true })
    },
  )

  it('the Setup change badge opens the closed prompt again, in Run mode (DF210)', async () => {
    const t = await renderRun({ bottom: true })
    const [bottom, top] = t.plan().setups
    await connectAndHome(t)
    t.machine.outcome = {
      ok: true,
      value: {
        lines: 20,
        seconds: 60,
        elapsedSeconds: 65,
        toolChanges: 0,
        pauses: 0,
        warnings: [],
        setupId: bottom!.id,
        next: { setupId: top!.id, name: 'Top', direction: '+z', rotation: 0 },
      },
    }
    t.machine.push({ state: 'Run', ...t.machine.job('streaming') })
    t.machine.push({ state: 'Idle', ...t.machine.job('done') })
    const prompt = await screen.findByRole('dialog', { name: 'Setup change: setup 2, Top' })
    await t.user.click(within(prompt).getByRole('button', { name: 'Minimize' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    t.shell.ui.getState().setMode('plan')
    await t.user.click(
      within(machineGroup()!).getByRole('button', { name: 'Setup change: show the instructions' }),
    )
    expect(t.shell.ui.getState().mode).toBe('run')
    expect(
      await screen.findByRole('dialog', { name: 'Setup change: setup 2, Top' }),
    ).toBeInTheDocument()
  })

  // DF78: docs/modes/alignment.md#run-the-alignment-step; Q107 (assumed): the step is docked in
  // the Run inspector, the prompt points to it and keeps its start gate
  it('the alignment step runs in the docked Run panel; the prompt hands over and Start waits', async () => {
    const t = await renderRun({ bottom: true, points: true })
    noPlanErrors(t)
    const [bottom, top] = t.plan().setups
    await connectAndHome(t)
    await t.user.click(screen.getByRole('button', { name: 'Inspector' }))
    const inspector = screen.getByRole('complementary', { name: 'Inspector' })
    await t.user.click(within(inspector).getByRole('button', { name: 'Start run' }))
    const preflight = screen.getByRole('dialog', { name: 'Start run?' })
    await within(preflight).findByText('Inside the travel at this work zero.')
    await t.user.click(within(preflight).getByRole('button', { name: 'Start simulation' }))
    t.machine.outcome = {
      ok: true,
      value: {
        lines: 20,
        seconds: 60,
        elapsedSeconds: 65,
        toolChanges: 0,
        pauses: 0,
        warnings: [],
        setupId: bottom!.id,
        next: { setupId: top!.id, name: 'Top', direction: '+z', rotation: 0 },
      },
    }
    t.machine.push({ state: 'Idle', ...t.machine.job('done') })
    const prompt = await screen.findByRole('dialog', { name: 'Setup change: setup 2, Top' })
    const start = within(prompt).getByRole('button', { name: 'Start cutting setup 2' })
    expect(start).toBeDisabled()
    expect(start).toHaveAccessibleDescription('Confirm the alignment first.')
    // the prompt points to the panel; no step inside it
    const handover = within(prompt).getByRole('region', { name: 'Alignment' })
    expect(within(handover).getByText(/in the Alignment panel beside the DRO/)).toBeInTheDocument()
    expect(within(prompt).queryByRole('button', { name: 'Start alignment' })).toBeNull()
    await expectNoAxeViolations()
    await t.user.click(within(handover).getByRole('button', { name: 'Align in the Run panel' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())

    // the panel beside the DRO takes the focus; the DRO stays in view
    const panel = within(inspector).getByRole('region', { name: 'Alignment of Top' })
    await waitFor(() => expect(panel).toHaveFocus())
    expect(within(inspector).getAllByText('Position').length).toBeGreaterThan(0)
    expect(
      within(panel).getByRole('img', { name: /^The stock on the machine/ }),
    ).toBeInTheDocument()
    const step = within(panel).getByRole('region', { name: 'Alignment' })
    expect(within(step).getByText(/the alignment point in turn/)).toBeInTheDocument()

    // Start alignment asks once, then sends the pointer to the work zero
    await t.user.click(within(step).getByRole('button', { name: 'Start alignment' }))
    const ask = screen.getByRole('alertdialog', {
      name: 'Move the spindle over the alignment points?',
    })
    await t.user.click(within(ask).getByRole('button', { name: 'Start alignment' }))
    expect(t.callsOf('run.align.goto')).toEqual([
      { planId: t.plan().id, setupId: top!.id, to: 'zero' },
    ])
    const list = await within(step).findByRole('list', { name: 'Alignment points' })
    const zero = within(list).getByRole('checkbox', { name: 'Work zero lines up' })
    expect(within(list).getByRole('checkbox', { name: 'Back right lines up' })).toBeDisabled()
    // Q108: the side mark's entry names the one axis it checks
    expect(within(list).getByText('Y only')).toBeInTheDocument()
    expect(within(step).getByRole('button', { name: 'Set zero here' })).toBeEnabled()
    await expectNoAxeViolations()
    await t.user.click(zero)
    expect(t.callsOf('run.align.tick')).toEqual([{ entry: 'zero', ticked: true }])

    // Next: the point; the picture and "pointer here" show it once the spindle is there; no
    // "Zero on this point" (DF212)
    await t.user.click(within(step).getByRole('button', { name: 'Next' }))
    expect(t.callsOf('run.align.goto').at(-1)).toMatchObject({ to: 'next' })
    await waitFor(() =>
      expect(within(list).getByRole('checkbox', { name: 'Back right lines up' })).toBeEnabled(),
    )
    expect(within(step).queryByRole('button', { name: 'Zero on this point' })).toBeNull()
    expect(panel.querySelector('[data-align-point][data-current]')).not.toBeNull()
    expect(within(list).getByText('pointer here')).toBeInTheDocument()
    // DF212: jogged off the point: no "pointer here", the picture's highlight goes too
    t.machine.push({ wpos: [80.5, 50, 5] })
    await waitFor(() => expect(within(list).queryByText('pointer here')).toBeNull())
    expect(panel.querySelector('[data-align-point][data-current]')).toBeNull()
    // DF212: a click on a row moves the pointer there; a click on its checkbox only ticks
    const goes = t.callsOf('run.align.goto').length
    await t.user.click(list.querySelector('[data-align-entry="zero"]')!)
    expect(t.callsOf('run.align.goto').at(-1)).toMatchObject({ to: 'zero' })
    await waitFor(() => expect(within(list).getByText('pointer here')).toBeInTheDocument())
    await t.user.click(within(list).getByRole('checkbox', { name: 'Work zero lines up' }))
    expect(t.callsOf('run.align.goto')).toHaveLength(goes + 1)
    expect(t.callsOf('run.align.tick').at(-1)).toEqual({ entry: 'zero', ticked: false })
    // the row's button: the keyboard's way to the same move
    await t.user.click(
      within(list).getByRole('button', { name: /^Move the pointer to Back right/ }),
    )
    expect(t.callsOf('run.align.goto')).toHaveLength(goes + 2)
    expect(t.callsOf('run.align.goto').at(-1)).toMatchObject({ to: 'al1' })
    await waitFor(() => expect(within(list).getByText('pointer here')).toBeInTheDocument())

    // confirming with an unchecked point asks once; then back to the prompt, Start enabled
    await t.user.click(within(step).getByRole('button', { name: 'Confirm alignment' }))
    const skip = screen.getByRole('alertdialog', {
      name: '2 of 2 points not checked. Continue anyway?',
    })
    await t.user.click(within(skip).getByRole('button', { name: 'Continue' }))
    expect(t.callsOf('run.align.tick').at(-1)).toEqual({ confirm: true, skipUnticked: true })
    await within(step).findByText('Alignment confirmed · 2 not checked')
    await t.user.click(
      within(panel).getByRole('button', { name: 'Back to the setup change (start setup 2)' }),
    )
    const again = await screen.findByRole('dialog', { name: 'Setup change: setup 2, Top' })
    expect(within(again).getByText('Alignment confirmed · 2 not checked')).toBeInTheDocument()
    await t.user.click(
      within(again).getByRole('checkbox', { name: 'Already right for this setup' }),
    )
    expect(within(again).getByRole('button', { name: 'Start cutting setup 2' })).toBeEnabled()
  })

  // DF1656: docs/modes/alignment.md#skip-the-step-df1656
  it('Skip alignment frees the start from the window; a new X/Y zero takes it back', async () => {
    const t = await renderRun({ bottom: true, points: true })
    noPlanErrors(t)
    const [bottom, top] = t.plan().setups
    await connectAndHome(t)
    await t.user.click(screen.getByRole('button', { name: 'Inspector' }))
    t.machine.outcome = {
      ok: true,
      value: {
        lines: 20,
        seconds: 60,
        elapsedSeconds: 65,
        toolChanges: 0,
        pauses: 0,
        warnings: [],
        setupId: bottom!.id,
        next: { setupId: top!.id, name: 'Top', direction: '+z', rotation: 0 },
      },
    }
    t.machine.push({ state: 'Run', ...t.machine.job('streaming') })
    t.machine.push({ state: 'Idle', ...t.machine.job('done') })
    const prompt = await screen.findByRole('dialog', { name: 'Setup change: setup 2, Top' })
    await t.user.click(
      within(prompt).getByRole('checkbox', { name: 'Already right for this setup' }),
    )
    const start = within(prompt).getByRole('button', { name: 'Start cutting setup 2' })
    expect(start).toBeDisabled()
    // Start's reason leads to the section that waits
    const section = within(prompt).getByRole('region', { name: 'Alignment' })
    await t.user.click(within(prompt).getByRole('button', { name: 'Confirm the alignment' }))
    expect(section).toHaveFocus()

    // cancelled: nothing changes
    const ask = async () => {
      await t.user.click(within(section).getByRole('button', { name: 'Skip alignment' }))
      return screen.findByRole('alertdialog', {
        name: '2 of 2 points not checked. Continue anyway?',
      })
    }
    const gone = () => waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
    await t.user.click(within(await ask()).getByRole('button', { name: 'Cancel' }))
    await gone()
    expect(t.callsOf('run.align.skip')).toEqual([])
    expect(start).toBeDisabled()

    // Enter confirms the question only; nothing moves and nothing starts
    await ask()
    await expectNoAxeViolations()
    await t.user.keyboard('{Enter}')
    await gone()
    expect(t.callsOf('run.align.skip')).toEqual([{ planId: t.plan().id, setupId: top!.id }])
    expect(t.callsOf('run.align.goto')).toEqual([])
    expect(await within(section).findByText('Alignment confirmed · 2 not checked')).toBeVisible()
    await waitFor(() => expect(start).toBeEnabled())
    expect(t.callsOf('run.job.start')).toEqual([])

    // the panel says it too, and the pointer's first move still asks
    const panel = screen.getByRole('region', { name: 'Alignment of Top', hidden: true })
    expect(within(panel).getByText('Alignment confirmed · 2 not checked')).toBeInTheDocument()
    expect(within(panel).queryByRole('button', { name: 'Next', hidden: true })).toBeNull()
    expect(
      within(panel).getByRole('button', { name: 'Start alignment', hidden: true }),
    ).toBeInTheDocument()

    // main clears the step when G54 X/Y changes
    const step = t.machine.status.alignment!
    t.machine.push({ alignment: { ...step, confirmed: false, skipped: [], zeroAt: [3, 0] } })
    await waitFor(() => expect(start).toBeDisabled())
    expect(within(section).getByRole('button', { name: 'Skip alignment' })).toBeEnabled()
    expect(
      within(panel).getByRole('button', { name: 'Start alignment', hidden: true }),
    ).toBeInTheDocument()
  })

  // DF1669: docs/modes/alignment.md#going-on-with-a-stopped-run-df1669
  it('Start run? waits for the alignment and skips it; resuming a stopped run only suggests it', async () => {
    const t = await renderRun({ points: true })
    noPlanErrors(t)
    await connectAndHome(t)
    const plan = t.plan()
    const setup = plan.setups[0]!
    await t.user.click(screen.getByRole('button', { name: 'Inspector' }))
    const inspector = screen.getByRole('complementary', { name: 'Inspector' })
    await t.user.click(within(inspector).getByRole('button', { name: 'Start run' }))
    let dialog = await screen.findByRole('dialog', { name: 'Start run?' })
    const start = within(dialog).getByRole('button', { name: 'Start simulation' })
    expect(
      await within(dialog).findByRole('button', { name: 'Confirm the alignment' }),
    ).toBeVisible()
    expect(start).toBeDisabled()
    await expectNoAxeViolations()
    await t.user.click(within(dialog).getByRole('button', { name: 'Skip alignment' }))
    const ask = await screen.findByRole('alertdialog', {
      name: '2 of 2 points not checked. Continue anyway?',
    })
    await t.user.click(within(ask).getByRole('button', { name: 'Skip alignment' }))
    expect(t.callsOf('run.align.skip')).toEqual([{ planId: plan.id, setupId: setup.id }])
    expect(t.callsOf('run.align.goto')).toEqual([])
    expect(await within(dialog).findByText('Alignment confirmed · 2 not checked')).toBeVisible()
    await waitFor(() => expect(start).toBeEnabled())
    await t.user.click(within(dialog).getByRole('button', { name: 'Cancel' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())

    // an alarm stopped the run in its second operation, and dropped the step
    const { alignment: _gone, ...rest } = t.machine.status
    t.machine.status = rest
    t.machine.push({
      state: 'Idle',
      lastRun: {
        jobId: 'run-0',
        planId: plan.id,
        setupId: setup.id,
        outcome: 'failed',
        planOperationId: setup.operations[1]!.id,
      },
    })
    await t.user.click(await within(inspector).findByRole('button', { name: 'Resume from…' }))
    dialog = await screen.findByRole('dialog', { name: 'Resume run?' })
    const section = within(dialog).getByRole('region', { name: 'Alignment' })
    expect(within(section).getByText('Not checked since the run stopped')).toBeVisible()
    expect(within(section).getByRole('button', { name: 'Align in the Run panel' })).toBeEnabled()
    const resume = within(dialog).getByRole('button', { name: 'Resume run' })
    await waitFor(() => expect(resume).toBeEnabled())
    await expectNoAxeViolations()
    await t.user.click(resume)
    expect(t.callsOf('run.job.start')).toEqual([
      { planId: plan.id, setupId: setup.id, from: setup.operations[1]!.id },
    ])
  })

  it('a run started elsewhere names its plan; once stopped, "Resume from…" restarts at an operation (M5, M7)', async () => {
    const t = await renderRun()
    await connectAndHome(t)
    const plan = t.plan()
    const setup = plan.setups[0]!
    const ops = setup.operations
    await t.user.click(screen.getByRole('button', { name: 'Inspector' }))
    const inspector = screen.getByRole('complementary', { name: 'Inspector' })
    // another window (or an agent) starts a run: the status names its plan
    t.machine.push({
      state: 'Run',
      ...t.machine.job('streaming', {
        jobId: 'other-1',
        plan: {
          planId: plan.id,
          planName: plan.name,
          setupId: setup.id,
          setupName: setup.name,
          setup: 1,
          setups: 1,
        },
        planOperationId: ops[1]!.id,
      }),
    })
    expect(await within(inspector).findByText(plan.name)).toBeInTheDocument()
    // DF228 RL4: a short phrase, the sentence behind its (i)
    expect(within(inspector).getByText(/Started elsewhere/)).toBeVisible()
    expect(
      within(inspector).getByRole('button', {
        name: 'About Started elsewhere',
        description: 'Started in another window or by an agent.',
      }),
    ).toBeInTheDocument()
    expect(within(inspector).queryByRole('button', { name: 'Resume from…' })).toBeNull()
    // it is stopped in the second operation
    t.machine.outcome = {
      ok: false,
      error: { code: 'op.aborted', message: 'aborted', issues: [], frames: [] },
    }
    const { job: _job, ...idle } = t.machine.status
    t.machine.status = idle
    t.machine.push({
      state: 'Idle',
      lastRun: {
        jobId: 'other-1',
        planId: plan.id,
        setupId: setup.id,
        outcome: 'stopped',
        planOperationId: ops[1]!.id,
      },
    })
    const resume = await within(inspector).findByRole('button', { name: 'Resume from…' })
    await t.user.click(resume)
    const dialog = await screen.findByRole('dialog', { name: 'Resume run?' })
    const at = within(dialog).getByRole('combobox', { name: 'Resume at' })
    expect(at).toHaveTextContent(/\(stopped here\)/)
    expect(within(dialog).getByText(/The run waits at the tool first/)).toBeInTheDocument()
    await expectNoAxeViolations()
    await t.user.click(within(dialog).getByRole('button', { name: 'Resume run' }))
    expect(t.callsOf('run.job.start')).toEqual([
      { planId: plan.id, setupId: setup.id, from: ops[1]!.id },
    ])
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  })

  it('"Resume from…" after the plan was edited: the stopped operation by id, the change said (DF85)', async () => {
    const t = await renderRun()
    await connectAndHome(t)
    const plan = t.plan()
    const setup = plan.setups[0]!
    const ids = setup.operations.map((o) => o.id)
    await t.user.click(screen.getByRole('button', { name: 'Inspector' }))
    const inspector = screen.getByRole('complementary', { name: 'Inspector' })
    const stopped = (over: object) =>
      t.machine.push({
        state: 'Idle',
        lastRun: {
          jobId: 'run-0',
          planId: plan.id,
          setupId: setup.id,
          outcome: 'stopped',
          planOperationId: ids[1]!,
          ...over,
        },
      })
    t.machine.placeOps = ids
    // the plan as the run had it: no notes
    stopped({ planHash: runPlanHash(plan, setup.id), operations: ids })
    await t.user.click(await within(inspector).findByRole('button', { name: 'Resume from…' }))
    let dialog = await screen.findByRole('dialog', { name: 'Resume run?' })
    expect(within(dialog).queryByText(/The plan changed since the stop/)).toBeNull()
    // DF248: where it starts in the program, and how it was found
    const facts = () => dialog.querySelector('[data-resume-start]')!
    await waitFor(() => expect(facts()).toHaveTextContent(/Starts at.* · line \d/))
    expect(facts()).toHaveTextContent('MappedSame program')
    await t.user.click(within(dialog).getByRole('button', { name: 'Cancel' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    // edited and in another order since: the stopped operation is still preselected by id
    stopped({ planHash: 'another', operations: [...ids].reverse() })
    await t.user.click(within(inspector).getByRole('button', { name: 'Resume from…' }))
    dialog = await screen.findByRole('dialog', { name: 'Resume run?' })
    expect(
      within(dialog).getByText(
        'The plan changed since the stop: the resumed program is exported from the current plan.',
      ),
    ).toBeInTheDocument()
    expect(
      within(dialog).getByText(
        'The operations were reordered since the stop. Check where to resume.',
      ),
    ).toBeInTheDocument()
    expect(within(dialog).getByRole('combobox', { name: 'Resume at' })).toHaveTextContent(
      /\(stopped here\)/,
    )
    // DF248: a changed plan maps by operation, at its line in the new program
    await waitFor(() => expect(facts()).toHaveTextContent(/Starts at.* · line \d/))
    expect(facts()).toHaveTextContent('MappedBy operation')
    await expectNoAxeViolations()
    await t.user.click(within(dialog).getByRole('button', { name: 'Cancel' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    // the stopped operation was removed: said, and the first one offered
    stopped({ planHash: 'another', operations: ids, planOperationId: 'planOp-gone' })
    await t.user.click(within(inspector).getByRole('button', { name: 'Resume from…' }))
    dialog = await screen.findByRole('dialog', { name: 'Resume run?' })
    expect(
      within(dialog).getByText(
        'The operation the run stopped in is no longer in this setup. Choose where to resume.',
      ),
    ).toBeInTheDocument()
    expect(within(dialog).getByRole('combobox', { name: 'Resume at' })).not.toHaveTextContent(
      /stopped here/,
    )
    // DF248: nothing maps: refused until a start is chosen
    expect(facts()).toHaveTextContent('MappedNot mapped')
    expect(within(dialog).getByRole('button', { name: 'Resume run' })).toBeDisabled()
    await t.user.click(within(dialog).getByRole('combobox', { name: 'Resume at' }))
    await t.user.click(screen.getAllByRole('option')[0]!)
    await waitFor(() => expect(facts()).toHaveTextContent('MappedBy operation'))
    await waitFor(() =>
      expect(within(dialog).getByRole('button', { name: 'Resume run' })).toBeEnabled(),
    )
    await t.user.click(within(dialog).getByRole('button', { name: 'Resume run' }))
    expect(t.callsOf('run.job.start').at(-1)).toEqual({
      planId: plan.id,
      setupId: setup.id,
      from: ids[0],
    })
  })

  it('"Resume from…" on the duplicate of the plan that ran (an inUse plan is changed in a copy, DF85)', async () => {
    const t = await renderRun()
    const plan = t.plan()
    const setup = plan.setups[0]!
    const ids = setup.operations.map((o) => o.id)
    const { planId: copy } = (await t.s.run('plan.duplicate', { planId: plan.id })) as {
      planId: string
    }
    // the copy is chosen in Run (before connecting: no simulation to restart)
    const choose = within(t.nav()).getByRole('combobox', { name: 'Plan' })
    const pick = async (name: string) => {
      choose.focus()
      await t.user.keyboard('{Enter}')
      const option = await screen.findByRole('option', { name })
      act(() => option.focus())
      await t.user.keyboard('{Enter}')
      await waitFor(() => expect(choose).toHaveTextContent(name))
    }
    await pick(`${plan.name} (copy)`)
    await connectAndHome(t)
    await t.user.click(screen.getByRole('button', { name: 'Inspector' }))
    const inspector = screen.getByRole('complementary', { name: 'Inspector' })
    // the run stopped on the plan the copy was made from
    t.machine.push({
      state: 'Idle',
      lastRun: {
        jobId: 'run-0',
        planId: plan.id,
        setupId: setup.id,
        outcome: 'stopped',
        planOperationId: ids[1]!,
        planHash: runPlanHash(plan, setup.id),
        operations: ids,
      },
    })
    // the copy keeps the setup and operation ids: the stopped one preselected
    await t.user.click(await within(inspector).findByRole('button', { name: 'Resume from…' }))
    const dialog = await screen.findByRole('dialog', { name: 'Resume run?' })
    expect(within(dialog).getByRole('combobox', { name: 'Resume at' })).toHaveTextContent(
      /\(stopped here\)/,
    )
    expect(within(dialog).queryByText(/The plan changed since the stop/)).toBeNull()
    await expectNoAxeViolations()
    await t.user.click(within(dialog).getByRole('button', { name: 'Resume run' }))
    expect(t.callsOf('run.job.start').at(-1)).toEqual({
      planId: copy,
      setupId: setup.id,
      from: ids[1],
    })
  })

  it('the failure dialog offers "Resume from…" after a failed run (M5)', async () => {
    const t = await renderRun()
    await connectAndHome(t)
    const plan = t.plan()
    const setup = plan.setups[0]!
    await t.user.click(screen.getByRole('button', { name: 'Inspector' }))
    const inspector = screen.getByRole('complementary', { name: 'Inspector' })
    await t.user.click(within(inspector).getByRole('button', { name: 'Start run' }))
    const preflight = screen.getByRole('dialog', { name: 'Start run?' })
    await t.user.click(within(preflight).getByRole('button', { name: 'Start simulation' }))
    await within(machineGroup()!).findByText('Running')
    t.machine.outcome = {
      ok: false,
      error: { code: 'machine.error', message: 'error:20', issues: [], frames: [] },
    }
    const { job: _job, ...idle } = t.machine.status
    t.machine.status = idle
    t.machine.push({
      state: 'Idle',
      lastRun: { jobId: 'run-1', planId: plan.id, setupId: setup.id, outcome: 'failed' },
    })
    const dialog = await screen.findByRole('dialog', { name: /stopped with an error/ })
    await t.user.click(within(dialog).getByRole('button', { name: 'Resume from…' }))
    const resume = await screen.findByRole('dialog', { name: 'Resume run?' })
    // no operation known: the first is offered
    expect(within(resume).getByRole('combobox', { name: 'Resume at' })).not.toHaveTextContent(
      /stopped here/,
    )
    await t.user.click(within(resume).getByRole('button', { name: 'Resume run' }))
    expect(t.callsOf('run.job.start').at(-1)).toEqual({
      planId: plan.id,
      setupId: setup.id,
      from: setup.operations[0]!.id,
    })
  })
})
