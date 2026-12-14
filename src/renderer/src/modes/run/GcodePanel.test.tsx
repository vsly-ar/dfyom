// The gCode panel (DF84): rows and section headers, the executing line, the marks, Follow and its
// end on the user's scroll (the collapse, the height and the inset are the dock's since DF228 RL1:
// shell/ViewportDock.test.tsx); the row arithmetic of a 100k-line program; the
// role marks and the executing line's role in the header (hardening DF225 U1).
// Doc: docs/modes/run.md#gcode-panel-df84, docs/conventions/ui.md#run-mode-safety-ui
import { act, fireEvent, render, screen, within } from '@testing-library/react'
import { useState } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { roleCode } from '../../../../core/post/program'
import type { RunProgram } from '../../../../core/run/service'
import { expectNoAxeViolations, renderUi } from '../../test/render'
import { UiProvider } from '../../ui/UiProvider/UiProvider'
import type { Interruption } from '../../../../core/run/interruption'
import { closedStatus } from '../../../../core/run/service'
import { GcodePanelView, GCODE_ROW_PX, interruptedRange, PHRASE_DWELL_MS } from './GcodePanel'
import {
  lineState,
  MAX_SCROLL_PX,
  ProgramRows,
  scrollGeometry,
  scrollTopFor,
  sectionParts,
  visibleRows,
  type RunIndices,
} from './gcode-rows'
import type { GcodePanelState } from './run-store'

function program(lines: number, lineRoles?: Uint8Array): RunProgram {
  return {
    ...(lineRoles === undefined ? {} : { lineRoles }),
    jobId: 'run-1',
    lines: Array.from({ length: lines }, (_, i) => `G1 X${i} Y0 F600`),
    sections: [
      { fromLine: 1, label: 'Start' },
      { fromLine: 4, label: 'facing1 · tool 1: Flat 6' },
      { fromLine: 40, label: 'pocket1 · tool 1: Flat 6' },
    ],
    operations: [],
  }
}

/** The panel's root (the dock's gCode tab panel names it, DF228 RL1). */
const gcodeRoot = (): HTMLElement => document.querySelector<HTMLElement>('[data-gcode-panel]')!

function Panel({
  initial,
  run,
  lines = 200,
  lineRoles,
}: {
  initial: Partial<GcodePanelState>
  run: RunIndices | undefined
  lines?: number
  lineRoles?: Uint8Array
}): React.JSX.Element {
  const [state, setState] = useState<GcodePanelState>({
    follow: true,
    ...initial,
  })
  return (
    <GcodePanelView
      program={{ state: 'ready', value: program(lines, lineRoles) }}
      run={run}
      state={state}
      onChange={(p) => setState((s) => ({ ...s, ...p }))}
    />
  )
}

describe('gCode rows', () => {
  it('puts a header row before each section start', () => {
    const rows = new ProgramRows(50, program(50).sections)
    expect(rows.count).toBe(53)
    expect(rows.row(0)).toEqual({ kind: 'section', section: 0, label: 'Start' })
    expect(rows.row(1)).toEqual({ kind: 'line', line: 1 })
    expect(rows.row(4)).toMatchObject({ kind: 'section', section: 1 })
    expect(rows.row(5)).toEqual({ kind: 'line', line: 4 })
    expect(rows.row(52)).toEqual({ kind: 'line', line: 50 })
    for (const line of [1, 3, 4, 39, 40, 50])
      expect(rows.row(rows.rowOfLine(line))).toEqual({ kind: 'line', line })
    expect(rows.sectionOf(39)).toBe('facing1 · tool 1: Flat 6')
  })

  it('gives each line its state from the indices', () => {
    const run = { executing: 5, acknowledged: 8, sent: 10 }
    expect([4, 5, 6, 8, 9, 10, 11].map((l) => lineState(l, run))).toEqual([
      'done',
      'executing',
      'planned',
      'planned',
      'sent',
      'sent',
      'pending',
    ])
    expect(lineState(3, { acknowledged: 3, sent: 4 })).toBe('done')
    expect(lineState(9, { ...run, finished: true })).toBe('done')
  })

  it('scales the scroll past the element height limit and renders only the visible rows', () => {
    const rows = 1_000_000
    const { spacer, scale } = scrollGeometry(rows, GCODE_ROW_PX, 300)
    expect(spacer).toBe(MAX_SCROLL_PX)
    expect(scale).toBeGreaterThan(1)
    const end = visibleRows(rows, GCODE_ROW_PX, 300, MAX_SCROLL_PX - 300, 20)
    expect(end.last).toBe(rows - 1)
    expect(end.last - end.first).toBeLessThan(60)
    const top = scrollTopFor(600_000, rows, GCODE_ROW_PX, 300)
    const at = visibleRows(rows, GCODE_ROW_PX, 300, top, 0)
    expect(at.first).toBeLessThanOrEqual(600_000)
    expect(at.last).toBeGreaterThanOrEqual(600_000)
  })
})

describe('role marks (DF225 U1)', () => {
  // lines 1–3 do not move; then per line: approach, ramp, cut …, link at 45, retract at 60
  const roles = (n: number): Uint8Array => {
    const r = new Uint8Array(n)
    for (let i = 3; i < n; i++) r[i] = roleCode('cut')
    r[3] = roleCode('approach')
    r[4] = roleCode('ramp')
    r[44] = roleCode('link')
    r[59] = roleCode('retract')
    return r
  }

  it('splits a section label into its operation and tool', () => {
    expect(sectionParts('pocket1 · tool 1: Flat 6')).toEqual({
      op: 'pocket1',
      tool: 'tool 1: Flat 6',
    })
    expect(sectionParts('tool 2: V-bit')).toEqual({ op: undefined, tool: 'tool 2: V-bit' })
    expect(sectionParts('Start')).toEqual({ op: 'Start', tool: undefined })
    expect(sectionParts(undefined)).toEqual({ op: undefined, tool: undefined })
  })

  it('marks each moving line with its role and names the executing one in the header', async () => {
    renderUi(
      <Panel
        initial={{}}
        run={{ executing: 45, acknowledged: 50, sent: 53 }}
        lineRoles={roles(200)}
      />,
    )
    const region = gcodeRoot()
    expect(
      within(region).getByText('Linking in pocket1 · tool 1: Flat 6', { selector: 'span' }),
    ).toBeInTheDocument()
    const list = within(region).getByRole('list', { name: 'Program lines' })
    expect(list).toHaveAccessibleDescription(/what the move is for: cut, plunge, ramp/)
    const row = (line: number) => list.querySelector(`[data-line="${line}"]`)!
    expect(row(45)).toHaveTextContent(/^45link/)
    expect(row(45).querySelector('[data-group]')).toHaveAttribute('data-group', 'leadLink')
    expect(row(46)).toHaveTextContent(/^46cut/)
    expect(row(60)).toHaveTextContent(/^60retract/)
    expect(row(60).querySelector('[data-group]')).toHaveAttribute('data-group', 'nonCutting')
    await expectNoAxeViolations(region)
  })

  it('an air pass: the header never says a line cuts (run-air-pass.md#ui)', () => {
    renderUi(
      <Panel
        initial={{}}
        run={{ executing: 46, acknowledged: 50, sent: 53, air: true }}
        lineRoles={roles(200)}
      />,
    )
    const region = gcodeRoot()
    expect(
      within(region).getByText('Air pass · pocket1 · tool 1: Flat 6', { selector: 'span' }),
    ).toBeInTheDocument()
    expect(within(region).queryByText(/^Cutting/)).toBeNull()
  })

  it("marks the heights a file's air pass raised, on those lines only (run-air-pass.md#files-ap2)", () => {
    const value: RunProgram = {
      jobId: 'run-1',
      lines: ['G0 X0 Z15.000 (Z5 in the file)', 'G53 G0 Z-1', 'G1 X9 Y0'],
      sections: [],
      operations: [],
      lifted: [1],
    }
    renderUi(
      <GcodePanelView
        program={{ state: 'ready', value }}
        run={undefined}
        state={{ follow: true }}
        onChange={() => undefined}
      />,
    )
    const marks = [...gcodeRoot().querySelectorAll('mark')]
    expect(marks.map((x) => x.textContent)).toEqual(['Z15.000'])
    expect(gcodeRoot().querySelector('[data-line="1"]')).toHaveTextContent(
      'G0 X0 Z15.000 (Z5 in the file)',
    )
  })

  it('the header follows the executing line: a ramp, and a line without a move', () => {
    const { unmount } = renderUi(
      <Panel
        initial={{}}
        run={{ executing: 5, acknowledged: 8, sent: 9 }}
        lineRoles={roles(200)}
      />,
    )
    expect(
      within(gcodeRoot()).getByText('Ramping into facing1 · tool 1: Flat 6', { selector: 'span' }),
    ).toBeInTheDocument()
    unmount()
    renderUi(
      <Panel
        initial={{}}
        run={{ executing: 2, acknowledged: 3, sent: 4 }}
        lineRoles={roles(200)}
      />,
    )
    expect(
      within(gcodeRoot()).getByText('Start', {
        selector: 'span',
      }),
    ).toBeInTheDocument()
  })

  it('holds each header phrase for the dwell while the executing line moves on (DF225 U1 follow-up)', () => {
    vi.useFakeTimers()
    try {
      const at = (executing: number) => ({ executing, acknowledged: executing + 3, sent: 60 })
      // rerender replaces renderUi's UiProvider: keep it (the summary button's tooltip)
      const view = (run: RunIndices) => (
        <UiProvider>
          <Panel initial={{}} run={run} lineRoles={roles(200)} />
        </UiProvider>
      )
      const { rerender } = renderUi(view(at(44)))
      const header = () => gcodeRoot().querySelector('[data-role]')?.textContent
      expect(header()).toBe('Cutting pocket1 · tool 1: Flat 6')
      act(() => {
        vi.advanceTimersByTime(PHRASE_DWELL_MS)
      })
      // up long enough: the link shows at once, the cut after it waits out the link's dwell
      rerender(view(at(45)))
      expect(header()).toBe('Linking in pocket1 · tool 1: Flat 6')
      rerender(view(at(46)))
      expect(header()).toBe('Linking in pocket1 · tool 1: Flat 6')
      act(() => {
        vi.advanceTimersByTime(PHRASE_DWELL_MS - 1)
      })
      expect(header()).toBe('Linking in pocket1 · tool 1: Flat 6')
      act(() => {
        vi.advanceTimersByTime(1)
      })
      expect(header()).toBe('Cutting pocket1 · tool 1: Flat 6')
      // a short link in between is skipped: the latest phrase shows when the dwell ends
      rerender(view(at(45)))
      rerender(view(at(46)))
      act(() => {
        vi.advanceTimersByTime(PHRASE_DWELL_MS)
      })
      expect(header()).toBe('Cutting pocket1 · tool 1: Flat 6')
      // the end of the run shows at once
      rerender(view({ ...at(45), finished: true }))
      expect(header()).toBeUndefined()
      expect(
        within(gcodeRoot()).getByText('pocket1 · tool 1: Flat 6', {
          selector: 'span',
        }),
      ).toBeInTheDocument()
    } finally {
      vi.useRealTimers()
    }
  })

  it('a program without roles (a file, a resumed run) has no marks', () => {
    renderUi(<Panel initial={{}} run={{ executing: 45, acknowledged: 50, sent: 53 }} />)
    const region = gcodeRoot()
    expect(
      within(region).getByText('pocket1 · tool 1: Flat 6', { selector: 'span' }),
    ).toBeInTheDocument()
    const list = within(region).getByRole('list', { name: 'Program lines' })
    expect(list.querySelector('[data-group]')).toBeNull()
    expect(list).not.toHaveAccessibleDescription(/what the move is for/)
  })
})

describe('GcodePanelView', () => {
  it('shows the program with the executing line, the marks and headers, and is accessible', async () => {
    renderUi(<Panel initial={{}} run={{ executing: 42, acknowledged: 50, sent: 53 }} />)
    const region = gcodeRoot()
    expect(within(region).getByText('Line 42 / 200')).toBeInTheDocument()
    expect(
      within(region).getByText('pocket1 · tool 1: Flat 6', { selector: 'span' }),
    ).toBeInTheDocument()
    const list = within(region).getByRole('list', { name: 'Program lines' })
    expect(list).toHaveAccessibleDescription(/highlighted line is the one the machine executes/)
    const current = within(list)
      .getAllByRole('listitem')
      .find((e) => e.getAttribute('aria-current') === 'step')!
    expect(current).toHaveTextContent('G1 X41 Y0 F600')
    expect(current).toHaveAttribute('data-state', 'executing')
    const state = (line: number) =>
      within(list)
        .getByText(`G1 X${line - 1} Y0 F600`)
        .closest('[data-state]')!
        .getAttribute('data-state')
    expect([state(41), state(50), state(52), state(60)]).toEqual([
      'done',
      'planned',
      'sent',
      'pending',
    ])
    // virtualized: far fewer rows than lines
    expect(within(list).getAllByRole('listitem').length).toBeLessThan(80)
    expect(screen.getByRole('button', { name: 'Follow' })).toHaveAttribute('aria-pressed', 'true')
    await expectNoAxeViolations()
  })

  it('follows the executing line until the user scrolls; Follow jumps back', async () => {
    // the run advances on each "Next status" click, as main's status pushes would
    const runs: RunIndices[] = [
      { executing: 2, acknowledged: 4, sent: 5 },
      { executing: 1500, acknowledged: 1510, sent: 1512 },
      { executing: 1600, acknowledged: 1610, sent: 1612 },
    ]
    function Harness(): React.JSX.Element {
      const [i, setI] = useState(0)
      return (
        <>
          <button type="button" onClick={() => setI((n) => n + 1)}>
            Next status
          </button>
          <Panel initial={{}} run={runs[i]} lines={2000} />
        </>
      )
    }
    const { user } = renderUi(<Harness />)
    const setRun = () => fireEvent.click(screen.getByRole('button', { name: 'Next status' }))
    const list = screen.getByRole('list', { name: 'Program lines' })
    const at = (line: number) =>
      within(list)
        .queryByText(`G1 X${line - 1} Y0 F600`)
        ?.closest('[role="listitem"]') ?? null
    setRun()
    expect(at(1500)).toHaveAttribute('aria-current', 'step')
    expect(at(2)).toBeNull()
    // the user's wheel turns Follow off: the list stays where it is
    fireEvent.wheel(list, { deltaY: -100 })
    const follow = screen.getByRole('button', { name: 'Follow' })
    expect(follow).toHaveAttribute('aria-pressed', 'false')
    // the user scrolls back to the top
    list.scrollTop = 0
    fireEvent.scroll(list)
    setRun()
    expect(at(1)).toBeInTheDocument()
    expect(at(1600)).toBeNull()
    await user.click(follow)
    expect(follow).toHaveAttribute('aria-pressed', 'true')
    expect(at(1600)).toHaveAttribute('aria-current', 'step')
    // a scroll key in the list ends it too
    fireEvent.keyDown(list, { key: 'PageUp' })
    expect(follow).toHaveAttribute('aria-pressed', 'false')
  })

  it('scrolls to a revealed line when a hidden list shows again at the same height (DF687)', () => {
    // a collapsed dock: no box, so no height, and a set scroll position is not taken
    let height = 300
    let top = 0
    const spies = [
      vi.spyOn(Element.prototype, 'clientHeight', 'get').mockImplementation(() => height),
      vi.spyOn(Element.prototype, 'scrollTop', 'get').mockImplementation(() => height && top),
      vi.spyOn(Element.prototype, 'scrollTop', 'set').mockImplementation((v) => {
        if (height > 0) top = v
      }),
    ]
    // as the browser's: a frame reports a height other than the last one reported, 0 at first
    const observers = new Set<{ last: number; report: () => void }>()
    vi.stubGlobal(
      'ResizeObserver',
      class {
        private readonly o: { last: number; report: () => void }
        constructor(report: () => void) {
          this.o = { last: 0, report }
        }
        observe(): void {
          this.o.last = 0
          observers.add(this.o)
        }
        unobserve(): void {
          observers.delete(this.o)
        }
        disconnect(): void {
          observers.delete(this.o)
        }
      },
    )
    const frame = (): void =>
      act(() => {
        for (const o of observers)
          if (o.last !== height) {
            o.last = height
            o.report()
          }
      })
    try {
      const view = (reveal?: { line: number; seq: number }) => (
        <UiProvider>
          <GcodePanelView
            program={loaded}
            run={{ executing: 42, acknowledged: 50, sent: 53 }}
            state={{ follow: reveal === undefined }}
            onChange={() => undefined}
            {...(reveal === undefined ? {} : { reveal })}
          />
        </UiProvider>
      )
      const loaded = { state: 'ready', value: program(2000) } as const
      const { rerender } = render(view())
      frame()
      const followed = top
      // collapsed, the row clicked and the dock expanded again, all before the next frame
      height = 0
      rerender(view({ line: 1500, seq: 1 }))
      height = 300
      frame()
      expect(top).toBeGreaterThan(followed)
      expect(top).toBe(
        scrollTopFor(
          new ProgramRows(2000, program(2000).sections).rowOfLine(1500),
          2003,
          GCODE_ROW_PX,
          300,
        ),
      )
      expect(document.querySelector('[data-revealed]')).toHaveAttribute('data-line', '1500')
    } finally {
      for (const s of spies) s.mockRestore()
      vi.unstubAllGlobals()
    }
  })

  it('shows the line count before a run, and Follow', async () => {
    renderUi(<Panel initial={{}} run={undefined} />)
    expect(within(gcodeRoot()).getByText('200 lines')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Follow' })).toBeInTheDocument()
    expect(screen.queryByRole('separator')).toBeNull()
    await expectNoAxeViolations()
  })

  it('a label, not a sentence, before a run (DF228)', async () => {
    renderUi(
      <GcodePanelView
        program={{ state: 'none' }}
        run={undefined}
        state={{ follow: true }}
        onChange={() => {}}
      />,
    )
    expect(screen.getByText('No program')).toBeInTheDocument()
    await expectNoAxeViolations()
  })

  it('before a start at a line: earlier lines skipped, the start line marked; "Start from here…" (DF129 RC3)', async () => {
    const asked: number[] = []
    const { user } = renderUi(
      <GcodePanelView
        program={{ state: 'ready', value: program(60) }}
        run={undefined}
        start={45}
        state={{ follow: true }}
        onChange={() => {}}
        onStartFromHere={(line) => asked.push(line)}
      />,
    )
    const region = gcodeRoot()
    expect(within(region).getByText('Starts at line 45')).toBeInTheDocument()
    const list = within(region).getByRole('list', { name: 'Program lines' })
    expect(list).toHaveAccessibleDescription(/Muted lines are skipped/)
    const start = list.querySelector('[aria-current="location"]')!
    expect(start.getAttribute('data-line')).toBe('45')
    expect(list.querySelector('[data-line="44"]')).toHaveAttribute('data-state', 'skipped')
    expect(list.querySelector('[data-line="46"]')).toHaveAttribute('data-state', 'pending')
    await expectNoAxeViolations()
    // the row's context menu
    fireEvent.contextMenu(list.querySelector('[data-line="50"]')!)
    await user.click(await screen.findByRole('menuitem', { name: 'Start from here…' }))
    expect(asked).toEqual([50])
  })

  it("mutes a resumed run's lead-in until it runs (DF129 RC3)", () => {
    const p = program(30)
    renderUi(
      <GcodePanelView
        program={{
          state: 'ready',
          value: {
            ...p,
            sections: [
              { fromLine: 1, label: 'Lead-in' },
              { fromLine: 12, label: 'pocket1 · tool 1: Flat 6' },
            ],
          },
        }}
        run={{ acknowledged: 0, sent: 0 }}
        state={{ follow: true }}
        onChange={() => {}}
      />,
    )
    const list = screen.getByRole('list', { name: 'Program lines' })
    expect(list.querySelector('[data-line="11"]')).toHaveAttribute('data-lead-in', '')
    expect(list.querySelector('[data-line="12"]')).not.toHaveAttribute('data-lead-in')
    expect(screen.queryByRole('menuitem')).toBeNull()
  })

  it("marks an interrupted run's lines and starts there (DF129 RC6)", async () => {
    renderUi(
      <GcodePanelView
        program={{ state: 'ready', value: program(60) }}
        run={undefined}
        interrupted={{ from: 45, to: 47, sent: 50 }}
        state={{ follow: true }}
        onChange={() => {}}
      />,
    )
    const region = gcodeRoot()
    expect(within(region).getByText('Interrupted at lines 45–47')).toBeInTheDocument()
    const list = within(region).getByRole('list', { name: 'Program lines' })
    expect(list).toHaveAccessibleDescription(/where the run was interrupted/)
    expect(list.querySelector('[aria-current="location"]')?.getAttribute('data-line')).toBe('45')
    expect(list.querySelector('[data-line="44"]')).toHaveAttribute('data-state', 'done')
    expect(list.querySelector('[data-line="47"]')).toHaveAttribute('data-state', 'interrupted')
    expect(list.querySelector('[data-line="50"]')).toHaveAttribute('data-state', 'sent')
    expect(list.querySelector('[data-line="51"]')).toHaveAttribute('data-state', 'pending')
    await expectNoAxeViolations()
  })

  it("the range in the original program or past a resumed run's lead-in (DF129 RC6)", () => {
    const i = {
      reason: 'appCrashed',
      at: '2026-11-27T10:05:00.000Z',
      startedAt: '2026-11-27T10:00:00.000Z',
      lines: 60,
      sent: 50,
      acknowledged: 47,
      executing: 45,
      executingFrom: 'estimate',
      workZero: { start: [0, 0, 0], last: [0, 0, 0] },
      spindle: { dir: 'off', rpm: 0 },
      resumedRun: { fromLine: 40, leadIn: 5 },
    } satisfies Interruption
    const status = {
      ...closedStatus(),
      lastRun: { jobId: 'run-1', outcome: 'failed' as const, interruption: i },
    }
    // the original program (restored at launch): the lines as they are
    expect(interruptedRange(status, program(60))).toEqual({ from: 45, to: 47, sent: 50 })
    // the streamed program behind a lead-in: original 45 is streamed 45 − 40 + 1 + 5 = 11
    const streamed = { ...program(30), sections: [{ fromLine: 1, label: 'Lead-in' }] }
    expect(interruptedRange(status, streamed)).toEqual({ from: 11, to: 13, sent: 16 })
    // nothing while a run streams, nor without a record
    expect(interruptedRange({ ...closedStatus() }, program(60))).toBeUndefined()
  })
})
