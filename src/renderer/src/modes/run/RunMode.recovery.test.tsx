// @module-tag heavy
// Run mode UI: without a project or a machine, external gCode files, recovery, the tool setter and
// the navigator, against the fake bridge (run-mode.fixture.tsx: a project with a real plan and a
// scripted machine). One of the RunMode*.test.tsx files, split by topic so they run in parallel
// (hardening DF434). Doc: docs/conventions/ui.md#run-mode-safety-ui, #testing
import type { Interruption } from '../../../../core/run/interruption'
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { libraryInput, machineValues } from '../../../../core/library/library.fixture'
import { addRoughPass, flat6 } from '../../../../core/plan/plan.fixture'
import { closedStatus, type RunStatus } from '../../../../core/run/service'
import { resumePoints, scanProgram } from '../../../../core/run/recovery'
import { prepareGcodeFile } from '../../../../core/run/gcode-file'
import type { AppErrorData } from '../../../../shared/errors/app-error'
import { App } from '../../App'
import { createShell, ShellProvider } from '../../shell/ShellContext'
import { runStoreOf } from './run-store'
import { resumePoints as planResumePoints } from './plan-info'
import { createFakeBridge, designDispatcher } from '../../test/bridge'
import { Library } from '../../../../core/library/library'
import { createMemoryLibraryStorage } from '../../../../core/library/memory-storage'
import { expectNoAxeViolations, renderUi } from '../../test/render'
import {
  ok,
  type Machine,
  scriptMachine,
  renderRun,
  machineGroup,
  infoText,
  openSettings,
  connectAndHome,
  touchProbe,
} from './run-mode.fixture'

/**
 * Run without a project (DF80): no project bound, the app-scope dispatcher answers the library
 * (a machine with a touch plate), the scripted machine the run commands.
 */
async function renderNoProject(mode: 'run' | 'design' = 'run') {
  const library = (await Library.open(createMemoryLibraryStorage())).unwrap()
  const d = await designDispatcher('App', 'mm', { library })
  const add = await d.dispatch(
    'library.machine.add',
    { values: { ...libraryInput(machineValues()), name: 'Router', probePlateThickness: '10' } },
    { kind: 'ui', id: 'test' },
  )
  const machineId = (add.unwrap().value as { id: string }).id
  const bridge = createFakeBridge()
  bridge.appScope(d, library)
  const machine = scriptMachine(bridge) as Machine & {
    job: (phase: NonNullable<RunStatus['job']>['phase'], extra?: object) => Partial<RunStatus>
  }
  const shell = createShell(bridge)
  shell.ui.getState().setMode(mode)
  const r = renderUi(
    <ShellProvider shell={shell}>
      <App />
    </ShellProvider>,
  )
  const nav = () => screen.getByRole('navigation', { name: 'Navigator' })
  // the virtual machine, not the default serial port (DF101)
  if (mode === 'run')
    await r.user.click(await within(nav()).findByRole('radio', { name: 'Simulation' }))
  const callsOf = (name: string) => bridge.calls.filter((c) => c.name === name).map((c) => c.args)
  const dock = () => screen.getByRole('region', { name: 'Dock' })
  return { ...r, bridge, machine, nav, dock, callsOf, machineId, shell }
}

describe('Run mode without a project (DF80)', () => {
  it('controls the machine: library machine, connect, home, jog, zero, probe, overrides, disconnect', async () => {
    const t = await renderNoProject()
    const nav = within(t.nav())
    // no plan to choose: the machine select, with the library's machine chosen
    const connect = await nav.findByRole('button', { name: 'Connect' })
    expect(nav.queryByRole('combobox', { name: 'Plan' })).toBeNull()
    await waitFor(() =>
      expect(nav.getByRole('combobox', { name: 'Machine' })).toHaveTextContent('Router'),
    )
    expect(
      nav.getByText(/^The Library machine Run drives: it sets the travel, the soft limits/),
    ).toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: 'No project open' })).toBeNull()
    // the inspector: the DRO, and the run part as an empty state with Open project
    await t.user.click(screen.getByRole('button', { name: 'Inspector' }))
    const inspector = within(screen.getByRole('complementary', { name: 'Inspector' }))
    expect(inspector.getByRole('table', { name: 'Position' })).toBeInTheDocument()
    expect(
      inspector.getByRole('heading', { name: 'Open a project to run a plan' }),
    ).toBeInTheDocument()
    expect(inspector.getByRole('button', { name: 'Open project' })).toBeEnabled()
    expect(inspector.queryByRole('button', { name: 'Start run' })).toBeNull()
    await expectNoAxeViolations(t.container)

    await waitFor(() => expect(connect).toBeEnabled())
    await t.user.click(connect)
    expect(t.callsOf('run.connection.open')).toEqual([
      { target: 'virtual', machineId: t.machineId, timeScale: 1 },
    ])
    await screen.findByRole('group', { name: 'Machine' })
    await t.user.click(nav.getByRole('button', { name: 'Home' }))
    await within(machineGroup()!).findByText('Idle')
    await t.user.click(nav.getByRole('button', { name: 'Jog X+' }))
    expect(t.callsOf('run.machine.jog')).toEqual([{ by: [10, 0, 0], feed: expect.any(Number) }])
    await t.user.click(inspector.getByRole('button', { name: 'Set Z zero' }))
    expect(t.callsOf('run.workZero.set')).toEqual([{ axes: ['z'] }])
    // the plate thickness comes from the machine profile
    expect(within(t.dock()).getByText(/Touch plate 10(\.0+)? mm/)).toBeInTheDocument()
    touchProbe(t)
    await t.user.click(within(t.dock()).getByRole('button', { name: 'Probe Z' }))
    touchProbe(t)
    await t.user.click(
      within(screen.getByRole('alertdialog', { name: 'Probe Z?' })).getByRole('button', {
        name: 'Probe',
      }),
    )
    expect(t.callsOf('run.machine.probeZ')).toEqual([{ plateThickness: 10 }])
    const overrides = within(within(t.nav()).getByRole('region', { name: 'Overrides' }))
    await t.user.click(overrides.getByRole('button', { name: /^Overrides/ }))
    await t.user.click(
      within(overrides.getByRole('group', { name: 'Feed' })).getByRole('button', {
        name: 'Increase feed override by 10 %',
      }),
    )
    expect(t.callsOf('run.override.set')).toEqual([{ feed: '+10' }])
    await expectNoAxeViolations(t.container)
    await t.user.click(nav.getByRole('button', { name: 'Stop simulation' }))
    await waitFor(() => expect(machineGroup()).toBeNull())
    expect(t.callsOf('run.job.start')).toEqual([])
  })

  it('a run started elsewhere shows from the status; no Start run here (M7)', async () => {
    const t = await renderNoProject()
    await within(t.nav()).findByRole('button', { name: 'Connect' })
    t.machine.push({
      connection: { state: 'open', target: 'virtual', timeScale: 1 },
      state: 'Run',
      homed: true,
      ...t.machine.job('streaming', {
        plan: {
          planId: 'p1',
          planName: 'Plan 1',
          setupId: 's1',
          setupName: 'Top',
          setup: 1,
          setups: 1,
        },
      }),
    })
    await t.user.click(screen.getByRole('button', { name: 'Inspector' }))
    const inspector = within(screen.getByRole('complementary', { name: 'Inspector' }))
    expect(await inspector.findByText(/Plan 1/)).toBeInTheDocument()
    expect(inspector.getByText('Started in another window or by an agent.')).toBeInTheDocument()
    expect(inspector.queryByRole('heading', { name: 'Open a project to run a plan' })).toBeNull()
    expect(within(machineGroup()!).getByRole('button', { name: 'Stop' })).toBeEnabled()
  })

  it('the start panel goes to Run without creating a project', async () => {
    const t = await renderNoProject('design')
    const nav = within(t.nav())
    await nav.findByRole('heading', { name: 'No project open' })
    await t.user.click(nav.getByRole('button', { name: 'Go to Run' }))
    expect(screen.getByRole('radio', { name: 'Run' })).toBeChecked()
    expect(await within(t.nav()).findByRole('combobox', { name: 'Machine' })).toBeInTheDocument()
    await expectNoAxeViolations(t.container)
  })

  it('the start panel opens the library’s machines and tools (DF1596)', async () => {
    const t = await renderNoProject('design')
    const library = within(within(t.nav()).getByRole('region', { name: 'Library' }))
    await t.user.click(library.getByRole('button', { name: 'Machines' }))
    await t.user.click(library.getByRole('button', { name: 'Tools' }))
    expect(t.bridge.libraryOpens).toEqual([{ kind: 'machine' }, { kind: 'tool' }])
  })
})

const FUSION = [
  '%',
  '(T1 D=6 CR=0 - flat end mill)',
  '(T2 D=3 CR=0 - flat end mill)',
  'G90 G94 G17',
  'G21',
  'T1 M6',
  'S12000 M3',
  'G0 X5 Y5 Z15',
  'G1 Z-1 F300',
  'G1 X40 F800',
  'G0 Z15',
  'T2 M6',
  'S16000 M3',
  'G1 Z-2 F200',
  'G0 Z15',
  'M30',
  '%',
].join('\n')

// Hardening DF293: docs/modes/run.md#no-machine-yet-df293
describe('Run with no machine in the library (DF293)', () => {
  it('New machine… adds one and Run chooses it: no dead end', async () => {
    const library = (await Library.open(createMemoryLibraryStorage())).unwrap()
    const d = await designDispatcher('App', 'mm', { library })
    const bridge = createFakeBridge()
    bridge.appScope(d, library)
    scriptMachine(bridge)
    const shell = createShell(bridge)
    shell.ui.getState().setMode('run')
    const r = renderUi(
      <ShellProvider shell={shell}>
        <App />
      </ShellProvider>,
    )
    const nav = within(screen.getByRole('navigation', { name: 'Navigator' }))
    expect(await nav.findByText('No machines')).toBeInTheDocument()
    await r.user.click(nav.getByRole('button', { name: 'New machine…' }))
    const dialog = await screen.findByRole('dialog', { name: 'New machine' })
    await expectNoAxeViolations()
    const name = within(dialog).getByRole('textbox', { name: 'Name' })
    await r.user.clear(name)
    await r.user.type(name, 'Router')
    await r.user.click(within(dialog).getByRole('button', { name: 'Add machine' }))
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'New machine' })).toBeNull())
    await waitFor(() =>
      expect(nav.getByRole('combobox', { name: 'Machine' })).toHaveTextContent('Router'),
    )
    expect(nav.queryByText('No machines')).toBeNull()
  })
})

describe('an external gCode file without a project (DF93)', () => {
  it('main hands the window a file: Run mode, its card and lines, pre-flight, run, status', async () => {
    const t = await renderNoProject('design')
    t.bridge.setRunFile('/cam/fusion.nc', FUSION)
    act(() => t.bridge.emitShowRunFile('/cam/fusion.nc'))
    await waitFor(() => expect(screen.getByRole('radio', { name: 'Run' })).toBeChecked())
    await t.user.click(screen.getByRole('button', { name: 'Inspector' }))
    const inspector = within(screen.getByRole('complementary', { name: 'Inspector' }))
    expect(await inspector.findByText('File fusion.nc')).toBeInTheDocument()
    expect(inspector.getByText('1: D=6 CR=0 - flat end mill')).toBeInTheDocument()
    expect(inspector.getByText('2: D=3 CR=0 - flat end mill')).toBeInTheDocument()
    expect(inspector.getByText('X 5.000 to 40.000 mm')).toBeInTheDocument()
    expect(inspector.queryByRole('heading', { name: 'Open a project to run a plan' })).toBeNull()
    // the dock's gCode tab shows the prepared program before the run: M6 became the marker and M0
    const panel = within(screen.getByRole('tabpanel', { name: 'gCode' }))
    expect(
      await panel.findByText('(DFYOM TOOL CHANGE 1: D=6 CR=0 - flat end mill)'),
    ).toBeInTheDocument()
    await expectNoAxeViolations(t.container)

    // connect (the virtual machine, not the default serial port, DF101), home: Start run opens the
    // file's pre-flight
    const nav = within(t.nav())
    await t.user.click(await nav.findByRole('radio', { name: 'Simulation' }))
    const connect = await nav.findByRole('button', { name: 'Connect' })
    await waitFor(() => expect(connect).toBeEnabled())
    await t.user.click(connect)
    await screen.findByRole('group', { name: 'Machine' })
    await t.user.click(nav.getByRole('button', { name: 'Home' }))
    await within(machineGroup()!).findByText('Idle')
    await t.user.click(inspector.getByRole('button', { name: 'Start run' }))
    const preflight = within(await screen.findByRole('dialog', { name: 'Start run?' }))
    expect(preflight.getByText('fusion.nc')).toBeInTheDocument()
    expect(await preflight.findByText('Inside the travel at this work zero.')).toBeInTheDocument()
    expect(t.callsOf('run.job.check')).toEqual([{ file: '/cam/fusion.nc' }])
    await expectNoAxeViolations(t.container)
    await t.user.click(preflight.getByRole('button', { name: 'Start simulation' }))
    expect(t.callsOf('run.job.start')).toEqual([{ file: '/cam/fusion.nc' }])
    // the status names the file (M7 for files)
    t.machine.push(
      t.machine.job('streaming', { file: { name: 'fusion.nc', path: '/cam/fusion.nc' } }),
    )
    expect(await inspector.findByText('File fusion.nc')).toBeInTheDocument()
    expect(inspector.getByRole('progressbar', { name: 'Run progress' })).toBeInTheDocument()
  })

  it('refused lines keep Start disabled; the open button and the recent files ask main', async () => {
    const t = await renderNoProject()
    t.bridge.setRunFile('/cam/g28.nc', 'G21 G90\nG28 G91 Z0\nG0 X1\n')
    await t.user.click(screen.getByRole('button', { name: 'Inspector' }))
    const inspector = within(screen.getByRole('complementary', { name: 'Inspector' }))
    t.bridge.setRunFileChoice('/cam/g28.nc')
    await t.user.click(await inspector.findByRole('button', { name: 'Run gCode file…' }))
    expect(t.bridge.runFileOpens).toEqual([undefined])
    expect(await inspector.findByText('1 line cannot run')).toBeInTheDocument()
    expect(inspector.getByText(/^Line 2: G28/)).toBeInTheDocument()
    expect(inspector.getByRole('button', { name: 'Start run' })).toBeDisabled()
    // close it: the recent files offer it again
    await t.user.click(inspector.getByRole('button', { name: 'Close file' }))
    const recent = within(await inspector.findByRole('navigation', { name: 'Recent files' }))
    await t.user.click(recent.getByRole('button', { name: 'g28.nc' }))
    expect(t.bridge.runFileOpens).toEqual([undefined, '/cam/g28.nc'])
    await inspector.findByText('1 line cannot run')
    await expectNoAxeViolations(t.container)
  })

  it('DF1573: a surface depth that cannot be read asks for a new export, not for the CAM post', async () => {
    const t = await renderNoProject()
    const cut = '(Z0 for tool 1: A floor with a name that took the whole line, 3.00 bel)'
    const file = (...lines: string[]) =>
      ['G21 G90', ...lines, '(DFYOM TOOL CHANGE 1: Flat 6)', 'M0', 'G0 X1', ''].join('\n')
    t.bridge.setRunFile('/cam/a.nc', file(cut))
    act(() => t.bridge.emitShowRunFile('/cam/a.nc'))
    await t.user.click(screen.getByRole('button', { name: 'Inspector' }))
    const inspector = within(screen.getByRole('complementary', { name: 'Inspector' }))
    await inspector.findByText('1 line cannot run')
    await t.user.click(inspector.getByRole('button', { name: 'About 1 line cannot run' }))
    expect(
      (await screen.findAllByText(/^Export the program from its project again/)).length,
    ).toBeGreaterThan(0)
    expect(screen.queryByText(/CAM post/)).toBeNull()
  })

  it('an air pass of a file: its stock top, the start, and Start the cut after it (AP2)', async () => {
    const t = await renderNoProject()
    t.machine.fileLines = prepareGcodeFile(FUSION).lines
    t.bridge.setRunFile('/cam/fusion.nc', FUSION)
    act(() => t.bridge.emitShowRunFile('/cam/fusion.nc'))
    await t.user.click(screen.getByRole('button', { name: 'Inspector' }))
    const inspector = within(screen.getByRole('complementary', { name: 'Inspector' }))
    const nav = within(t.nav())
    const connect = await nav.findByRole('button', { name: 'Connect' })
    await waitFor(() => expect(connect).toBeEnabled())
    await t.user.click(connect)
    await screen.findByRole('group', { name: 'Machine' })
    await t.user.click(nav.getByRole('button', { name: 'Home' }))
    await within(machineGroup()!).findByText('Idle')
    await t.user.click(inspector.getByRole('button', { name: 'Start run' }))
    const d = within(await screen.findByRole('dialog', { name: 'Start run?' }))
    // a file says nothing of its stock: Cut is chosen, the air pass is the user's choice
    expect(d.getByRole('radio', { name: 'Cut' })).toBeChecked()
    await t.user.click(d.getByRole('radio', { name: 'Air pass' }))
    await waitFor(() => expect(d.getByRole('button', { name: 'Start air pass' })).toBeEnabled())
    expect(d.getByRole('textbox', { name: 'Stock top' })).toHaveValue('0.000')
    await t.user.clear(d.getByRole('textbox', { name: 'Stock top' }))
    await t.user.type(d.getByRole('textbox', { name: 'Stock top' }), '3{Enter}')
    await waitFor(() =>
      expect(t.callsOf('run.job.check').at(-1)).toMatchObject({
        file: '/cam/fusion.nc',
        airPass: { stockTop: 3 },
      }),
    )
    const start = d.getByRole('button', { name: 'Start air pass' })
    await waitFor(() => expect(start).toBeEnabled())
    await expectNoAxeViolations(t.container)
    await t.user.click(start)
    expect(t.callsOf('run.job.start')).toEqual([
      { file: '/cam/fusion.nc', airPass: { stockTop: 3 } },
    ])
    const file = { name: 'fusion.nc', path: '/cam/fusion.nc' }
    t.machine.push(t.machine.job('streaming', { file, airPass: { lift: 5, gap: 2 } }))
    expect(within(machineGroup()!).getByText('Air pass')).toBeVisible()
    t.machine.outcome = {
      ok: true,
      value: { file: file.path, elapsedSeconds: 65, airPass: true },
    } as never
    const { job: _job, ...idle } = t.machine.status
    t.machine.status = idle
    t.machine.push({ state: 'Idle' })
    await t.user.click(await inspector.findByRole('button', { name: 'Start the cut' }))
    const again = within(await screen.findByRole('dialog', { name: 'Start run?' }))
    expect(again.getByRole('radio', { name: 'Cut' })).toBeChecked()
    await waitFor(() =>
      expect(again.getByRole('button', { name: 'Start simulation' })).toBeEnabled(),
    )
    expect(t.callsOf('run.job.check').at(-1)).not.toHaveProperty('airPass')
    // another air pass of the open file knows its stock top still
    await t.user.click(again.getByRole('radio', { name: 'Air pass' }))
    expect(again.getByRole('textbox', { name: 'Stock top' })).toHaveValue('3.000')
  })

  it('"Start from here…" on a file\'s line opens the pre-flight at the resume point before it (DF129 RC3)', async () => {
    const t = await renderNoProject()
    const lines = prepareGcodeFile(FUSION).lines
    t.machine.fileLines = lines
    t.bridge.setRunFile('/cam/fusion.nc', FUSION)
    act(() => t.bridge.emitShowRunFile('/cam/fusion.nc'))
    const nav = within(t.nav())
    const connect = await nav.findByRole('button', { name: 'Connect' })
    await waitFor(() => expect(connect).toBeEnabled())
    await t.user.click(connect)
    await screen.findByRole('group', { name: 'Machine' })
    await t.user.click(nav.getByRole('button', { name: 'Home' }))
    await within(machineGroup()!).findByText('Idle')
    const asked = lines.indexOf('G1 X40 F800') + 1
    const point = resumePoints(scanProgram(lines))
      .filter((p) => p.line < asked)
      .at(-1)!.line
    const panel = screen.getByRole('tabpanel', { name: 'gCode' })
    const row = await waitFor(() => panel.querySelector(`[data-line="${asked}"]`)!)
    fireEvent.contextMenu(row)
    await t.user.click(await screen.findByRole('menuitem', { name: 'Start from here…' }))
    const preflight = within(await screen.findByRole('dialog', { name: 'Start run?' }))
    expect(
      preflight.getByText(
        `Line ${asked} is not a resume point: the run starts at the pass start on line ${point} before it.`,
      ),
    ).toBeInTheDocument()
    expect(
      await preflight.findByText(/^The run first waits at tool 1: D=6 CR=0 - flat end mill$/),
    ).toBeInTheDocument()
    expect(t.callsOf('run.job.check').at(-1)).toEqual({ file: '/cam/fusion.nc', fromLine: point })
    // the asked line anyway: inside the cut
    await t.user.click(preflight.getByRole('button', { name: `Start at line ${asked} anyway` }))
    expect(await preflight.findByText(/^The line starts in the material/)).toBeInTheDocument()
    const start = preflight.getByRole('button', { name: `Start at line ${asked}` })
    await waitFor(() => expect(start).toBeEnabled())
    await expectNoAxeViolations(t.container)
    await t.user.click(start)
    expect(t.callsOf('run.job.start')).toEqual([
      { file: '/cam/fusion.nc', fromLine: asked, programHash: 'hash-1' },
    ])
  })

  it('a file that cannot be read says so', async () => {
    const t = await renderNoProject()
    t.bridge.setRunFile('/cam/gone.nc', null)
    act(() => t.bridge.emitShowRunFile('/cam/gone.nc'))
    await t.user.click(screen.getByRole('button', { name: 'Inspector' }))
    const inspector = within(screen.getByRole('complementary', { name: 'Inspector' }))
    expect(await inspector.findByText('Cannot read gone.nc')).toBeInTheDocument()
    // DF228: one banner titled by the file, its reason behind the (i); no box inside a box
    expect(inspector.getAllByRole('alert')).toHaveLength(1)
    expect(inspector.getByRole('alert')).toHaveTextContent(/^Cannot read gone\.nc/)
    expect(inspector.getByRole('button', { name: 'About Cannot read gone.nc' })).toBeInTheDocument()
    expect(inspector.getByRole('button', { name: 'Details' })).toBeInTheDocument()
    expect(inspector.queryByText('File gone.nc')).toBeNull()
    expect(inspector.getByRole('button', { name: 'Close file' })).toBeEnabled()
    await expectNoAxeViolations(t.container)
  })
})

// DF129 RC5: the recovery panel (docs/modes/run-recovery.md#implementation-rc5)
describe('Recovery panel (DF129 RC5)', () => {
  /** A plan run streaming, then lost: the status main pushes with the interruption. */
  async function interrupted(
    t: Awaited<ReturnType<typeof renderRun>>,
    patch: {
      programHash?: string
      reason?: 'connectionLost' | 'controllerReset'
      suggestion?: NonNullable<Interruption['suggestion']>
      pass?: NonNullable<Interruption['pass']>
    } = {},
  ) {
    const plan = t.plan()
    const setup = plan.setups[0]!
    const ops = setup.operations
    if (t.machine.status.job === undefined) await streaming(t)
    t.machine.outcome = {
      ok: false,
      error: { code: 'machine.connection', message: 'connection lost', issues: [], frames: [] },
    }
    const lost = patch.reason !== 'controllerReset'
    t.machine.status = {
      ...closedStatus(),
      connection: {
        state: lost ? 'closed' : 'open',
        timeScale: 1,
        ...(lost
          ? {
              lost: { target: 'virtual' as const },
              reconnect: { phase: 'waiting' as const, attempt: 1, nextAt: Date.now() + 4000 },
            }
          : { target: 'virtual' as const }),
      },
      ...(lost ? {} : { state: 'Alarm', homed: false }),
    }
    t.machine.push({
      lastRun: {
        jobId: 'run-1',
        planId: plan.id,
        setupId: setup.id,
        outcome: 'failed',
        operations: ops.map((o) => o.id),
        interruption: {
          reason: patch.reason ?? 'connectionLost',
          at: '2026-11-27T14:32:07Z',
          startedAt: '2026-11-27T14:09:07Z',
          lines: 20,
          sent: 19,
          acknowledged: 17,
          executing: 16,
          executingFrom: 'estimate',
          lastReport: {
            at: '2026-11-27T14:32:06.800Z',
            state: 'Run',
            mpos: [-290, -190, -51],
            wpos: [12, 10, -1.5],
            feed: 600,
            spindle: 18000,
          },
          workZero: { start: [0, 0, 0], last: [0, 0, 0] },
          tool: { n: 1, name: 'Flat 6' },
          operation: { planOperationId: ops[0]!.id, label: 'Pocket 1' },
          spindle: { dir: 'cw', rpm: 18000 },
          programHash: patch.programHash ?? 'hash-1',
          suggestion: patch.suggestion ?? { line: 15, kind: 'pass' },
          ...(patch.pass === undefined ? {} : { pass: patch.pass }),
          safest: { line: 10, kind: 'operation', label: 'Pocket 1 · tool 1: Flat 6' },
        },
      },
    })
  }

  async function streaming(t: Awaited<ReturnType<typeof renderRun>>) {
    const plan = t.plan()
    const setup = plan.setups[0]!
    t.machine.push({
      state: 'Run',
      ...t.machine.job('streaming', {
        plan: {
          planId: plan.id,
          planName: plan.name,
          setupId: setup.id,
          setupName: setup.name,
          setup: 1,
          setups: 1,
        },
      }),
    })
    const inspector = screen.getByRole('complementary', { name: 'Inspector' })
    await within(inspector).findByText(plan.name)
  }

  /** The sheet's headline: the emergency-stop advice while the connection is lost (alpha UXR5). */
  const SHEET = /^(May still be moving: use the emergency stop|Run interrupted)$/

  /** The sheet, then its "Show the steps": the recovery panel in the Inspector. */
  async function showSteps(t: Awaited<ReturnType<typeof renderRun>>) {
    const sheet = await screen.findByRole('dialog', { name: SHEET })
    await t.user.click(within(sheet).getByRole('button', { name: 'Show the steps' }))
    const inspector = screen.getByRole('complementary', { name: 'Inspector' })
    const panel = within(inspector).getByRole('region', { name: 'Run interrupted' })
    return { sheet, inspector, panel, steps: within(panel).getByRole('list', { name: 'Steps' }) }
  }

  /** Reconnected after the loss: locked, not homed (the status main pushes). */
  function reconnected(t: Awaited<ReturnType<typeof renderRun>>) {
    t.machine.push({
      connection: {
        state: 'open',
        target: 'virtual',
        timeScale: 1,
        reconnect: { phase: 'reconnected', attempt: 2 },
      },
      state: 'Alarm',
      homed: false,
    })
  }

  // Hardening DF623: the countdown is `nextAt` (wall time) less the window's `Date.now()`; on a
  // loaded machine more than 4 s passed between the push and the check ("next in 0 s"). The
  // clock stands still here (only `Date`: timers, user-event and waitFor stay real).
  afterEach(() => {
    vi.useRealTimers()
  })

  // Hardening DF623: one flow per test, so each fits its budget on a loaded machine (the whole
  // flow was one 2.6 s test, 60 s under load 100–200); a11y checked on the panel, not the app.
  it('the sheet, then one step at a time: reconnect, check, home, the work zero, resume near where it stopped', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const t = await renderRun()
    await connectAndHome(t)
    await t.user.click(screen.getByRole('button', { name: 'Inspector' }))
    await interrupted(t)
    // the failure dialog is the short, calm sheet
    // (alpha UXR5: its headline is the advice while the machine may still move)
    const sheet = await screen.findByRole('dialog', {
      name: 'May still be moving: use the emergency stop',
    })
    expect(within(sheet).getByText(/23 min into the run/)).toBeInTheDocument()
    expect(screen.queryByRole('dialog', { name: /stopped with an error/ })).toBeNull()
    const { inspector, panel, steps } = await showSteps(t)
    // no "Start run" while the panel shows, nor "No run yet…" (RC6 screenshots)
    expect(within(inspector).queryByRole('button', { name: 'Start run' })).toBeNull()
    expect(within(inspector).queryByText(/^No run yet/)).toBeNull()
    // the run scene asks once for the plan's missing toolpaths, to draw them with the ghost (RC6)
    await waitFor(() =>
      expect(t.callsOf('plan.toolpath.generate')).toEqual([{ planId: t.plan().id }]),
    )
    // where the job was, each with its source
    expect(panel).toHaveTextContent('Pocket 1 (operation 1 of')
    expect(panel).toHaveTextContent('Tool 1: Flat 6')
    expect(panel).toHaveTextContent('X 12.000 Y 10.000 Z -1.500')
    expect(panel).toHaveTextContent('0.2 s before the run ended')
    expect(panel).toHaveTextContent('Around lines 16–17 · up to 19 sent')
    expect(panel).toHaveTextContent('may have continued up to line 19')
    expect(panel).toHaveTextContent('Estimated from the last status report.')
    // step 1: the safety line and the live reconnect state
    expect(within(steps).getByRole('button', { name: /Make it safe/ })).toHaveAttribute(
      'aria-expanded',
      'true',
    )
    expect(panel).toHaveTextContent('May still be moving · spindle may be on')
    expect(panel).toHaveTextContent('Reconnecting… attempt 1 failed, next in 4 s')
    await expectNoAxeViolations(panel)
    await t.user.click(within(panel).getByRole('button', { name: 'Reconnect now' }))
    expect(t.bridge.recoveries).toEqual(['reconnectNow'])
    // reconnected: locked, not homed; step 1 ticks itself, step 2 opens
    reconnected(t)
    expect(await within(steps).findByRole('button', { name: /Check the machine/ })).toHaveAttribute(
      'aria-expanded',
      'true',
    )
    expect(panel).toHaveTextContent('Reconnected · spindle output off')
  })

  it('"Connection lost" stays in the toolbar until connected again or confirmed stopped (alpha UXR5)', async () => {
    const t = await renderRun()
    await connectAndHome(t)
    await t.user.click(screen.getByRole('button', { name: 'Inspector' }))
    await interrupted(t)
    const { panel } = await showSteps(t)
    const badge = () => screen.queryByText('Connection lost', { selector: '[data-state="alarm"]' })
    expect(badge()).toBeVisible()
    // an attempt under way: still lost
    const { connection } = t.machine.status
    t.machine.push({ connection: { ...connection, state: 'connecting' } })
    expect(badge()).toBeVisible()
    t.machine.push({ connection })
    await t.user.click(within(panel).getByRole('button', { name: 'The machine is stopped' }))
    expect(badge()).toBeNull()
    // said of this loss only
    reconnected(t)
    t.machine.push({ connection })
    await waitFor(() => expect(badge()).toBeVisible())
  })

  it('reconnected, one step at a time: check, home, the work zero, resume near where it stopped', async () => {
    const t = await renderRun()
    await connectAndHome(t)
    await t.user.click(screen.getByRole('button', { name: 'Inspector' }))
    await interrupted(t)
    reconnected(t)
    const { panel, steps } = await showSteps(t)
    expect(await within(steps).findByRole('button', { name: /Check the machine/ })).toHaveAttribute(
      'aria-expanded',
      'true',
    )
    expect(panel).toHaveTextContent('Reconnected · spindle output off')
    await t.user.click(within(panel).getByRole('checkbox', { name: 'Bit intact and tight' }))
    await t.user.click(within(panel).getByRole('checkbox', { name: 'Chips cleared' }))
    await t.user.click(within(panel).getByRole('button', { name: 'Checked' }))
    expect(panel).toHaveTextContent('2 of 3 checked')
    // step 3: home (the virtual machine: no confirmation)
    await t.user.click(await within(panel).findByRole('button', { name: 'Home the machine' }))
    expect(t.callsOf('run.machine.home').length).toBeGreaterThanOrEqual(2)
    // step 4: the work zero as during the run; the stock was not ticked: re-zero X/Y
    expect(await within(panel).findByText(/^Same as the run · X /)).toBeVisible()
    expect(panel).toHaveTextContent('Stock moved · set X and Y zero')
    // DF1234: another one says how far, on every axis, with the way back
    const ran = t.machine.status.workZero
    t.machine.push({ workZero: [ran[0] + 1.5, ran[1], ran[2] - 0.25] })
    expect(await within(panel).findByText('Work zero differs from the run')).toBeVisible()
    expect(panel).toHaveTextContent(/Moved X \+1\.50* · Z −0\.250* mm/)
    expect(within(panel).getByRole('button', { name: /^Restore the run/ })).toBeVisible()
    t.machine.push({ workZero: ran })
    expect(await within(panel).findByText(/^Same as the run · X /)).toBeVisible()
    // Go to the last position: GoTo's safe order, confirmed first
    await t.user.click(within(panel).getByRole('button', { name: 'Go to the last position' }))
    const go = await screen.findByRole('dialog', { name: 'Go to the last position?' })
    // DF214: homed at the top (no envelope: GRBL's default pull-off, Z −1): no lift to MPos 0,
    // the Z switch, as before; across at the top
    expect(within(go).getByRole('list')).toHaveTextContent(/Across to X/)
    expect(within(go).getByRole('list')).not.toHaveTextContent('Up to Z')
    await t.user.click(within(go).getByRole('button', { name: 'Move' }))
    await waitFor(() =>
      expect(t.callsOf('run.machine.jog').map((a) => (a as { to?: number[] }).to?.[0])).toContain(
        -290,
      ),
    )
    await t.user.click(within(panel).getByRole('button', { name: 'The work zero is right' }))
    // step 5: the options, the suggestion first and marked
    const near = await within(panel).findByRole('button', { name: /Resume near where it stopped/ })
    expect(near).toHaveTextContent('Recommended')
    expect(near).toHaveTextContent('line 15')
    expect(
      within(panel).getByRole('button', { name: /Resume from the operation’s start/ }),
    ).toHaveTextContent('line 10')
    await expectNoAxeViolations(panel)
    await t.user.click(near)
    // the RC3 pre-flight at the suggested line, bound to the run's program
    const preflight = await screen.findByRole('dialog', { name: 'Start run?' })
    const start = await within(preflight).findByRole('button', { name: 'Start at line 15' })
    await waitFor(() => expect(start).toBeEnabled())
    await t.user.click(start)
    expect(t.callsOf('run.job.start').at(-1)).toMatchObject({
      planId: t.plan().id,
      fromLine: 15,
      programHash: 'hash-1',
    })
  })

  it('a stop inside a pass (DF1222): near it, the start of the pass, the operation’s start', async () => {
    const t = await renderRun()
    await connectAndHome(t)
    await t.user.click(screen.getByRole('button', { name: 'Inspector' }))
    await interrupted(t, {
      reason: 'controllerReset',
      suggestion: { line: 18, kind: 'near' },
      pass: { line: 15, kind: 'pass' },
    })
    await t.user.click(await screen.findByRole('button', { name: 'Later' }))
    const inspector = screen.getByRole('complementary', { name: 'Inspector' })
    const panel = within(inspector).getByRole('region', { name: 'Run interrupted' })
    t.machine.push({ state: 'Idle', homed: true })
    await t.user.click(within(panel).getByRole('button', { name: /Choose how to continue/ }))
    const near = within(panel).getByRole('button', { name: /Resume near where it stopped/ })
    expect(near).toHaveTextContent('Recommended')
    expect(near).toHaveTextContent('line 18')
    expect(
      within(panel).getByRole('button', { name: /Resume from the pass’s start/ }),
    ).toHaveTextContent('line 15')
    expect(
      within(panel).getByRole('button', { name: /Resume from the operation’s start/ }),
    ).toHaveTextContent('line 10')
    await t.user.click(near)
    const preflight = await screen.findByRole('dialog', { name: 'Start run?' })
    expect(await within(preflight).findByRole('combobox', { name: 'Start at' })).toHaveTextContent(
      'Near where it stopped · line 18',
    )
    const start = await within(preflight).findByRole('button', { name: 'Start at line 18' })
    await waitFor(() => expect(start).toBeEnabled())
    await t.user.click(start)
    expect(t.callsOf('run.job.start').at(-1)).toMatchObject({
      fromLine: 18,
      programHash: 'hash-1',
    })
  })

  it('a quick cut beside it (DF1232): its end by its name, and the steps are to be checked again', async () => {
    const t = await renderRun()
    await connectAndHome(t)
    await t.user.click(screen.getByRole('button', { name: 'Inspector' }))
    await interrupted(t, { reason: 'controllerReset' })
    await t.user.click(await screen.findByRole('button', { name: 'Later' }))
    const inspector = screen.getByRole('complementary', { name: 'Inspector' })
    const panel = () => within(inspector).getByRole('region', { name: 'Run interrupted' })
    t.machine.push({ state: 'Idle', homed: true })
    await t.user.click(within(panel()).getByRole('button', { name: 'Checked' }))
    await t.user.click(within(panel()).getByRole('button', { name: 'The work zero is right' }))
    expect(within(panel()).getByRole('button', { name: /Choose how to continue/ })).toHaveAttribute(
      'aria-expanded',
      'true',
    )
    const quickCut = async (jobId: string, outcome: NonNullable<typeof t.machine.outcome>) => {
      t.machine.jobName = 'run.quickCut.start'
      t.machine.outcome = undefined
      t.machine.push({ state: 'Run', ...t.machine.job('streaming', { jobId }) })
      await waitFor(() =>
        expect(within(inspector).queryByRole('region', { name: 'Run interrupted' })).toBeNull(),
      )
      t.machine.outcome = outcome
      const { job: _job, ...idle } = t.machine.status
      t.machine.status = idle
      t.machine.push({ state: 'Idle' })
    }
    const error = { code: 'op.aborted', message: 'aborted', issues: [], frames: [] } as const
    await quickCut('quick-1', { ok: false, error })
    expect(await within(inspector).findByText('Quick cut stopped')).toBeVisible()
    expect(within(inspector).queryByText('Run stopped')).toBeNull()
    // the machine's power may have gone during it
    expect(within(inspector).getByRole('button', { name: 'The machine lost power…' })).toBeVisible()
    // it may have moved the zero, the tool or the stock
    expect(within(panel()).getByRole('button', { name: /Check the machine/ })).toHaveAttribute(
      'aria-expanded',
      'true',
    )
    await quickCut('quick-2', { ok: true, value: { lines: 20, elapsedSeconds: 5 } })
    expect(await within(inspector).findByText(/^Quick cut complete in 00:05/)).toBeVisible()
    expect(panel()).toBeVisible()
    // failed: nothing of it, nor the run before it, is offered as its resume
    await quickCut('quick-3', { ok: false, error: { ...error, code: 'machine.error' } })
    const failed = await screen.findByRole('dialog', { name: 'Quick cut failed' })
    expect(within(failed).queryByRole('button', { name: /Resume/ })).toBeNull()
  })

  it('a program changed since the run: the pre-flight says so and does not start at the line', async () => {
    const t = await renderRun()
    await connectAndHome(t)
    await t.user.click(screen.getByRole('button', { name: 'Inspector' }))
    await interrupted(t, { programHash: 'another', reason: 'controllerReset' })
    await t.user.click(await screen.findByRole('button', { name: 'Later' }))
    const inspector = screen.getByRole('complementary', { name: 'Inspector' })
    const panel = within(inspector).getByRole('region', { name: 'Run interrupted' })
    // a controller reset: no "Make it safe" step (the reset stopped it)
    expect(within(panel).queryByRole('button', { name: /Make it safe/ })).toBeNull()
    expect(panel).toHaveTextContent('The controller restarted by itself')
    t.machine.push({ state: 'Idle', homed: true })
    await t.user.click(within(panel).getByRole('button', { name: /Choose how to continue/ }))
    await t.user.click(within(panel).getByRole('button', { name: /Resume near where it stopped/ }))
    const preflight = await screen.findByRole('dialog', { name: 'Start run?' })
    expect(
      await within(preflight).findByText(
        'The plan changed since the run: resume from an operation instead.',
      ),
    ).toBeVisible()
    expect(within(preflight).getByRole('button', { name: /Start/ })).toBeDisabled()
  })

  it('"The machine lost power" after a Stop; "Dismiss…" asks once (Q171)', async () => {
    const t = await renderRun()
    await connectAndHome(t)
    await t.user.click(screen.getByRole('button', { name: 'Inspector' }))
    const inspector = screen.getByRole('complementary', { name: 'Inspector' })
    await streaming(t)
    t.machine.outcome = {
      ok: false,
      error: { code: 'op.aborted', message: 'aborted', issues: [], frames: [] },
    }
    const { job: _job, ...idle } = t.machine.status
    t.machine.status = idle
    t.machine.push({ state: 'Idle' })
    // DF228 RL4: a quiet option with a confirmation, no "The machine lost power" help block
    const power = await within(inspector).findByRole('button', { name: 'The machine lost power…' })
    expect(power).toHaveAccessibleDescription(/marks the position lost/)
    await t.user.click(power)
    expect(t.bridge.recoveries).toEqual([])
    const ask = screen.getByRole('alertdialog', { name: 'The machine lost power?' })
    await t.user.click(within(ask).getByRole('button', { name: 'Mark the position lost' }))
    expect(t.bridge.recoveries).toEqual(['powerLost'])
    // main answers with the record: the panel takes the run section
    await interrupted(t, { reason: 'controllerReset' })
    const panel = await within(inspector).findByRole('region', { name: 'Run interrupted' })
    await t.user.click(within(panel).getByRole('button', { name: 'Dismiss…' }))
    expect(panel).toHaveTextContent('Forget where the job stopped?')
    await t.user.click(within(panel).getByRole('button', { name: 'Forget it' }))
    expect(t.bridge.recoveries).toEqual(['powerLost', 'dismiss'])
  })
})

describe('After a crash (DF129 RC6)', () => {
  const lines = ['G21 G90', 'G0 Z5', 'G0 X0 Y0', 'G1 Z-1 F300', 'G1 X10 F600', 'G1 X20', 'G1 X30']
  /** The record main restores at launch from a leftover journal: a file run on `machine`. */
  function launched(
    t: Awaited<ReturnType<typeof renderRun>>,
    machine: { target: 'virtual' | 'serial'; port?: { path: string; baud: number } },
    file: 'same' | 'changed' | 'missing' = 'same',
  ) {
    t.machine.push({
      lastRun: {
        jobId: 'run-9',
        file: { name: 'lid.nc', path: '/w/lid.nc' },
        outcome: 'failed',
        interruption: {
          reason: 'appCrashed',
          at: '2026-11-27T14:32:07Z',
          startedAt: '2026-11-27T14:09:07Z',
          lines: lines.length,
          sent: 7,
          acknowledged: 6,
          executing: 5,
          executingFrom: 'estimate',
          lastReport: {
            at: '2026-11-27T14:32:06.800Z',
            state: 'Run',
            mpos: [-290.123456, -190.654321, -51.5],
            wpos: [-1234.567, -2345.678, -101.5],
            feed: 600,
            spindle: 18000,
          },
          workZero: { start: [0, 0, 0], last: [0, 0, 0] },
          spindle: { dir: 'cw', rpm: 18000 },
          programHash: 'hash-9',
          suggestion: { line: 4, kind: 'pass' },
          launch: { machine, file, program: true },
        },
      },
    })
  }

  it('offered at launch: Run mode, open the file, connect to the virtual machine; axe-clean', async () => {
    const t = await renderRun()
    t.bridge.setRunFile('/w/lid.nc', lines.join('\n'))
    t.shell.ui.getState().setMode('design')
    launched(t, { target: 'virtual' })
    // main asks the first window to show the panel: Run mode
    t.bridge.emitShowRecovery()
    await waitFor(() => expect(t.shell.ui.getState().mode).toBe('run'))
    await t.user.click(await screen.findByRole('button', { name: 'Inspector' }))
    const inspector = await screen.findByRole('complementary', { name: 'Inspector' })
    const panel = await within(inspector).findByRole('region', { name: 'Run interrupted' })
    expect(panel).toHaveTextContent('DFYOM was closed unexpectedly while the run was streaming')
    expect(panel).toHaveTextContent('File lid.nc')
    // the long coordinates: each axis one unbreakable piece
    expect(within(panel).getAllByText(/^(X -1234\.567|Y -2345\.678)$/)).toHaveLength(2)
    // the virtual machine: no "Make it safe" step (nothing ran on after the app went)
    expect(within(panel).queryByRole('button', { name: /Make it safe/ })).toBeNull()
    await expectNoAxeViolations()
    await t.user.click(within(panel).getByRole('button', { name: 'Open file' }))
    await waitFor(() =>
      expect(within(panel).queryByRole('button', { name: 'Open file' })).toBeNull(),
    )
    // the file is ready, but an interrupted run is not "No run yet…"
    expect(within(inspector).queryByText(/^No run yet/)).toBeNull()
    // the checklist, then connect: never by itself after a restart (Q158)
    await t.user.click(within(panel).getByRole('button', { name: 'Checked' }))
    // DF228 RL10: a label; the reason is its (i)
    expect(await within(panel).findByText('Only on your click')).toBeVisible()
    expect(within(panel).getByRole('button', { name: 'Why by hand' })).toHaveAccessibleDescription(
      /DFYOM does not connect by itself after a restart/,
    )
    expect(t.callsOf('run.connection.open')).toHaveLength(0)
    await t.user.click(within(panel).getByRole('button', { name: 'Start the simulation' }))
    await waitFor(() => expect(t.callsOf('run.connection.open')).toHaveLength(1))
    expect(t.callsOf('run.connection.open')[0]).toMatchObject({ target: 'virtual' })
  })

  it('a serial machine: Make it safe first; a port that is not listed says so; a changed file', async () => {
    const t = await renderRun()
    await t.user.click(screen.getByRole('button', { name: 'Inspector' }))
    launched(
      t,
      { target: 'serial', port: { path: '/dev/cu.usbmodem1101', baud: 115_200 } },
      'changed',
    )
    const inspector = screen.getByRole('complementary', { name: 'Inspector' })
    const panel = await within(inspector).findByRole('region', { name: 'Run interrupted' })
    expect(within(panel).getByRole('button', { name: /Make it safe/ })).toHaveAttribute(
      'aria-expanded',
      'true',
    )
    expect(panel).toHaveTextContent('the spindle may still be on')
    expect(panel).toHaveTextContent('The file changed since the run')
    expect(within(panel).getByRole('button', { name: 'Locate file…' })).toBeVisible()
    await t.user.click(
      within(panel).getByRole('button', { name: 'Connect to /dev/cu.usbmodem1101' }),
    )
    expect(await within(panel).findByText('/dev/cu.usbmodem1101 not listed')).toBeVisible()
    expect(within(panel).getByRole('status')).toHaveTextContent(
      '/dev/cu.usbmodem1101 is not listed: plug the machine in, then connect.',
    )
    expect(t.callsOf('run.connection.open')).toHaveLength(0)
    await expectNoAxeViolations()
  })

  it('the Position menu: "The machine lost power…" while idle, confirmed (Q171)', async () => {
    const t = await renderRun()
    await t.user.click(screen.getByRole('button', { name: 'Inspector' }))
    const inspector = screen.getByRole('complementary', { name: 'Inspector' })
    const openMenu = async () => {
      within(inspector).getByRole('button', { name: 'Position options' }).focus()
      await t.user.keyboard('{Enter}')
      return screen.findByRole('menuitem', { name: /The machine lost power/ })
    }
    // not connected: the entry says when it is offered
    const off = await openMenu()
    expect(off).toHaveAttribute('aria-disabled', 'true')
    expect(off).toHaveTextContent('Only while the machine is connected, homed and idle.')
    await t.user.keyboard('{Escape}')
    await connectAndHome(t)
    await t.user.click(await openMenu())
    const ask = await screen.findByRole('alertdialog', { name: 'The machine lost power?' })
    await expectNoAxeViolations()
    await t.user.click(within(ask).getByRole('button', { name: 'Mark the position lost' }))
    expect(t.bridge.recoveries).toEqual(['powerLost'])
  })
})

describe('Saved at a change, reopened at launch (DF203, DF209)', () => {
  it('closed while it waited at a tool change: the wait, not "cutting", and the change suggested', async () => {
    const t = await renderRun()
    await t.user.click(screen.getByRole('button', { name: 'Inspector' }))
    const plan = t.plan()
    const setup = plan.setups[0]!
    t.machine.push({
      lastRun: {
        jobId: 'run-7',
        planId: plan.id,
        setupId: setup.id,
        outcome: 'failed',
        operations: setup.operations.map((o) => o.id),
        interruption: {
          reason: 'appClosed',
          at: '2026-12-01T14:32:07Z',
          startedAt: '2026-12-01T13:09:07Z',
          lines: 4780,
          sent: 4154,
          acknowledged: 4154,
          executing: 4151,
          executingFrom: 'estimate',
          lastReport: {
            at: '2026-12-01T14:32:06.800Z',
            state: 'Hold:0',
            mpos: [-290, -190, -1],
            wpos: [12, 10, 40],
            feed: 0,
            spindle: 0,
          },
          workZero: { start: [0, 0, 0], last: [0, 0, 0] },
          tool: { n: 1, name: 'V 60' },
          operation: { planOperationId: setup.operations[0]!.id, label: 'Chamfer 1' },
          waiting: { kind: 'toolChange', tool: { n: 2, name: '3 mm flat' } },
          spindle: { dir: 'off', rpm: 0 },
          programHash: 'hash-7',
          suggestion: { line: 4160, kind: 'operation', label: 'Pocket 2 · tool 2: 3 mm flat' },
          safest: { line: 4160, kind: 'operation', label: 'Pocket 2 · tool 2: 3 mm flat' },
          launch: {
            machine: { target: 'serial', port: { path: '/dev/cu.usbmodem1101', baud: 115_200 } },
            program: true,
          },
        },
      },
    })
    const inspector = screen.getByRole('complementary', { name: 'Inspector' })
    const panel = await within(inspector).findByRole('region', { name: 'Run interrupted' })
    expect(panel).toHaveTextContent(
      /DFYOM was closed at \d\d:\d\d:\d\d while the run waited at the tool change to tool 2: 3 mm flat\./,
    )
    expect(panel).toHaveTextContent(
      'It was waiting at the tool change to tool 2: 3 mm flat. Nothing was cutting: the lines before it (up to 4154) were done.',
    )
    expect(panel).toHaveTextContent('Tool 2: 3 mm flat (tool 1 done)')
    expect(panel).not.toHaveTextContent('cutting around')
    expect(panel).not.toHaveTextContent('into the program')
    expect(panel).not.toHaveTextContent('Chamfer 1')
    // quitting stopped the machine under control: no "Make it safe"
    expect(within(panel).queryByRole('button', { name: /Make it safe/ })).toBeNull()
    await t.user.click(within(panel).getByRole('button', { name: /Choose how to continue/ }))
    const card = within(panel).getByRole('button', { name: /Resume at the change it waited at/ })
    expect(card).toHaveTextContent('From line 4160')
    // the option's sentence (and the reason it waits) is the card's description
    expect(card).toHaveAccessibleDescription(
      /^From line 4160: the run waits for tool 2 first, as it did\. Nothing is cut again\./,
    )
    await expectNoAxeViolations()
  })

  it('the run the last session finished: said, and the next setup’s change once connected; the dialog says it is saved', async () => {
    const t = await renderRun({ bottom: true })
    const [bottom] = t.plan().setups
    await t.user.click(screen.getByRole('button', { name: 'Inspector' }))
    const inspector = screen.getByRole('complementary', { name: 'Inspector' })
    t.machine.push({
      lastRun: {
        jobId: 'run-8',
        planId: t.plan().id,
        setupId: bottom!.id,
        outcome: 'done',
        operations: bottom!.operations.map((o) => o.id),
        completed: {
          at: '2026-12-01T14:32:07Z',
          plan: { planName: t.plan().name, setupName: 'Bottom', setup: 1, setups: 2 },
        },
      },
    })
    const note = await within(inspector).findByText(/^Finished /)
    expect(note).toHaveTextContent(`${t.plan().name}, setup 1 of 2 (Bottom) · Next: setup 2 (Top)`)
    expect(within(inspector).queryByRole('list', { name: 'Ready to run' })).toBeNull()
    const go = within(inspector).getByRole('button', { name: 'Continue with setup 2' })
    expect(go).toBeDisabled()
    expect(go).toHaveAccessibleDescription('Connect the machine to continue.')
    await expectNoAxeViolations()
    await connectAndHome(t)
    // a real connection: the setup-change dialog says the run is saved there
    t.machine.push({
      connection: {
        state: 'open',
        target: 'serial',
        port: { path: '/dev/cu.usbmodem1101', baud: 115_200 },
        timeScale: 1,
      },
    })
    await t.user.click(within(inspector).getByRole('button', { name: 'Continue with setup 2' }))
    const prompt = await screen.findByRole('dialog', { name: 'Setup change: setup 2, Top' })
    expect(
      within(prompt).getByText(
        'DFYOM saved the run here. If the app closes, it reopens at this change.',
      ),
    ).toBeVisible()
  })
})

// docs/modes/run-tool-setter-outline.md#ui-sketch (DF172 TS2)
describe('tool setter (DF172 TS2)', () => {
  const SPOT = { x: '-700', y: '-20' }
  /** The scripted machine moves where it is jogged and answers the setter probe. */
  function scriptSetter(
    t: Awaited<ReturnType<typeof renderRun>>,
    outcome: (step: string) => { ok: true; value: unknown } | { ok: false; error: AppErrorData },
  ) {
    t.bridge.handle('run.machine.jog', (a) => {
      const { to } = a as { to: [number, number, number] }
      setTimeout(() => t.machine.push({ state: 'Idle', mpos: to, wpos: to }), 0)
      return ok({})
    })
    let step = ''
    t.bridge.handle('run.machine.probeSetter', (a) => {
      step = (a as { step: string }).step
      return ok({ jobId: `setter-${step}` })
    })
    t.bridge.handle('job.wait', (a) => {
      const { jobId } = a as { jobId: string }
      if (!jobId.startsWith('setter-'))
        return ok({ state: 'finished', outcome: { ok: true, value: {} } })
      return ok({ state: 'finished', outcome: outcome(step) })
    })
  }

  it('Machine settings › Tool setter: Use current position, Wait here too, the Z work-area warning', async () => {
    const t = await renderRun({ plate: '10' })
    await connectAndHome(t)
    t.machine.push({ mpos: [-512.5, -18.25, -1] })
    const inspector = openSettings(t)
    // DF228 copy sweep: the group's explanation is its (i), not a sentence under the title
    const setter = within(inspector.getByRole('region', { name: 'Tool setter' }))
    expect(infoText(setter.getByRole('button', { name: 'About Tool setter' }))).toMatch(
      /^Where the plate lies as a tool setter/,
    )
    expect(setter.queryByText(/Where the plate lies/, { ignore: '[hidden]' })).toBeNull()
    const x = inspector.getByRole('combobox', { name: 'Setter X (machine)' })
    expect(x).toHaveValue('')
    const use = inspector.getByRole('button', { name: 'Use current position' })
    await t.user.click(use)
    await waitFor(() => expect(x).toHaveValue('-512.5'))
    expect(inspector.getByRole('combobox', { name: 'Setter Y (machine)' })).toHaveValue('-18.25')
    // no Z far side marked: a missed probe could reach the Z bottom switch
    expect(setter.getByText('Z work area not marked')).toBeInTheDocument()
    expect(infoText(setter.getByRole('button', { name: 'About Z work area not marked' }))).toMatch(
      /^Calibrate the Z work area first/,
    )
    // the wait right above the setter (the tool-change X/Y unset)
    await t.user.click(inspector.getByRole('button', { name: 'Wait for tool changes here too' }))
    expect(inspector.getByRole('combobox', { name: 'Tool-change X (machine)' })).toHaveValue(
      '-512.5',
    )
    await t.user.click(inspector.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(t.callsOf('library.machine.update')).toHaveLength(1))
    const update = t.callsOf('library.machine.update')[0] as {
      values: { toolSetter?: object; toolChange?: object }
    }
    expect(update.values.toolSetter).toEqual({ x: '-512.5', y: '-18.25' })
    expect(update.values.toolChange).toEqual({ x: '-512.5', y: '-18.25' })
    await expectNoAxeViolations()
  })

  it('Use current position is refused before homing', async () => {
    const t = await renderRun({ plate: '10' })
    await t.user.click(within(t.nav()).getByRole('button', { name: 'Connect' }))
    await screen.findByRole('group', { name: 'Machine' })
    const inspector = openSettings(t)
    const use = inspector.getByRole('button', { name: 'Use current position' })
    expect(use).toBeDisabled()
    // DF228 copy sweep: a chip, the sentence in its (i) and the button's description
    const setter = within(inspector.getByRole('region', { name: 'Tool setter' }))
    expect(setter.getByText('Home first')).toBeInTheDocument()
    expect(infoText(setter.getByRole('button', { name: 'About Home first' }))).toBe(
      'Home the machine first: the tool setter is a machine position.',
    )
    expect(use).toHaveAccessibleDescription(
      'Home the machine first: the tool setter is a machine position.',
    )
    expect(
      setter.queryByText('Home the machine first: the tool setter is a machine position.', {
        ignore: '[hidden]',
      }),
    ).toBeNull()
    await expectNoAxeViolations()
  })

  it('tool change without a reference: Measure first, its steps, the DF168 touch, then back', async () => {
    const t = await renderRun({ plate: '10', toolSetter: SPOT })
    await connectAndHome(t)
    scriptSetter(t, () => ({ ok: true, value: { contact: -58, height: -8 } }))
    t.machine.push({
      state: 'Idle',
      mpos: [-100, -100, -1],
      ...t.machine.job('toolChange', { toolChange: { n: 2, name: 'Drill 6' } }),
    })
    const dialog = await screen.findByRole('dialog', { name: 'Tool change 2' })
    const cards = within(
      within(dialog).getAllByRole('list', { name: 'Steps' }).at(-1)!,
    ).getAllByRole('listitem')
    // DF635: title · facts, the sentence behind the card's (i)
    expect(cards[0]).toHaveTextContent(
      'Measure the tool in the spindle on the tool setter · before the change',
    )
    expect(
      within(cards[0]!).getByRole('button', {
        name: 'About step 1',
      }),
    ).toHaveAccessibleDescription(/before you take it out/)
    const block = within(dialog).getByRole('region', { name: 'Tool setter' })
    expect(within(block).getByText('No setter reference')).toBeInTheDocument()
    // the setter block leads; today's surface touch-off stays below it
    const probeZ = within(dialog).getByRole('button', { name: 'Probe Z' })
    expect(block.compareDocumentPosition(probeZ) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(within(dialog).getByText('Or touch off on the surface')).toBeInTheDocument()
    // the steps before the press (machine coordinates, the setter at the tool-change height)
    const steps = within(block).getByRole('list', { name: 'Steps' })
    expect(
      within(steps)
        .getAllByRole('listitem')
        .map((li) => li.textContent),
    ).toEqual([
      '1 · To the setter X -700.000 Y -20.000',
      '2 · Probe down, at most to the bottom of the Z travel',
      '3 · Back to where the move started',
    ])
    const measure = within(block).getByRole('button', { name: 'Measure on the setter' })
    expect(measure).toBeDisabled()
    // no Re-zero or Check without a reference
    expect(within(block).queryByRole('button', { name: 'Re-zero on the setter' })).toBeNull()
    await expectNoAxeViolations()
    // DF168: a touch of the plate to the bit since the dialog opened (DF244: the only check)
    touchProbe(t)
    await waitFor(() => expect(measure).toBeEnabled())
    await t.user.click(measure)
    await waitFor(() =>
      expect(within(block).getByText(/Setter reference measured: 8.000 mm below/)).toBeVisible(),
    )
    expect(t.callsOf('run.machine.probeSetter')).toEqual([{ step: 'measure', planId: t.plan().id }])
    // to the setter at the height it was at, then back to where the move started (RQ6)
    expect(t.callsOf('run.machine.jog')).toEqual([
      { to: [-700, -20, -1], feed: 2000 },
      { to: [-100, -100, -1], feed: 2000 },
    ])
  })

  // hardening DF172: the offset 3D probe hangs below most bits (run-tool-setter-outline.md#safety)
  it('a 3D probe on the carriage: Probe Z and the setter wait for "3D probe retracted or removed"', async () => {
    const t = await renderRun({ plate: '10', toolSetter: SPOT, carriage3d: true })
    await connectAndHome(t)
    scriptSetter(t, () => ({ ok: true, value: { contact: -58, height: -8 } }))
    touchProbe(t)
    // the navigator's Probe Z: the confirmation asks after the touch
    await t.user.click(within(t.dock()).getByRole('button', { name: 'Probe Z' }))
    const confirm = screen.getByRole('alertdialog', { name: 'Probe Z?' })
    const probe = within(confirm).getByRole('button', { name: 'Probe' })
    const retract = within(confirm).getByRole('checkbox', { name: '3D probe retracted or removed' })
    expect(retract).not.toBeChecked()
    touchProbe(t)
    expect(
      within(confirm).getByText(/The 3D probe on the Z carriage may hang below the bit/),
    ).toBeInTheDocument()
    expect(probe).toBeDisabled()
    await t.user.click(retract)
    expect(within(confirm).getByText('Touch seen: the probe works.')).toBeInTheDocument()
    expect(probe).toBeEnabled()
    await expectNoAxeViolations()
    await t.user.click(probe)
    expect(t.callsOf('run.machine.probeZ')).toEqual([{ plateThickness: 10 }])

    // the tool-change dialog: the setter block and the inline Probe Z share the tick
    t.machine.push({
      state: 'Idle',
      mpos: [-100, -100, -1],
      ...t.machine.job('toolChange', { toolChange: { n: 2, name: 'Drill 6' } }),
    })
    const dialog = await screen.findByRole('dialog', { name: 'Tool change 2' })
    const block = within(dialog).getByRole('region', { name: 'Tool setter' })
    const measure = within(block).getByRole('button', { name: 'Measure on the setter' })
    touchProbe(t)
    await waitFor(() =>
      expect(within(block).getByText(/may hang below the bit/)).toBeInTheDocument(),
    )
    expect(measure).toBeDisabled()
    expect(within(dialog).getByRole('button', { name: 'Probe Z' })).toBeDisabled()
    await t.user.click(
      within(block).getByRole('checkbox', { name: '3D probe retracted or removed' }),
    )
    await waitFor(() => expect(measure).toBeEnabled())
    expect(within(dialog).getByRole('button', { name: 'Probe Z' })).toBeEnabled()
    await t.user.click(measure)
    await waitFor(() => expect(t.callsOf('run.machine.probeSetter')).toHaveLength(1))
  })

  it('without a 3D probe on the carriage nothing more is asked', async () => {
    const t = await renderRun({ plate: '10' })
    await connectAndHome(t)
    touchProbe(t)
    await t.user.click(within(t.dock()).getByRole('button', { name: 'Probe Z' }))
    const confirm = screen.getByRole('alertdialog', { name: 'Probe Z?' })
    expect(within(confirm).queryByRole('checkbox')).toBeNull()
  })

  it('tool change with a reference: Check and Re-zero, the bound, the card; stale says why', async () => {
    const t = await renderRun({ plate: '10', toolSetter: SPOT })
    await connectAndHome(t)
    scriptSetter(t, () => ({
      ok: true,
      value: { contact: -61, height: -8, workZero: [-400, -300, -53] },
    }))
    const measuredAt = new Date(2026, 11, 5, 14, 2).getTime()
    t.machine.push({
      state: 'Idle',
      mpos: [-700, -20, -1],
      envelope: { travel: [800, 800, 100], homingMask: 0, pullOff: 1, softLimits: true },
      toolSetter: { height: -8, measuredAt, lowestContact: -58 },
      ...t.machine.job('toolChange', {
        toolChange: { n: 2, name: 'Drill 6', surface: 'Facing 1 floor, 0.50 below the stock top' },
      }),
    })
    const dialog = await screen.findByRole('dialog', { name: 'Tool change 2' })
    expect(within(dialog).getAllByRole('list', { name: 'Steps' }).at(-1)).toHaveTextContent(
      'Re-zero the new tool on the tool setter · Z for Facing 1 floor, 0.50 below the stock top',
    )
    expect(
      within(dialog)
        .getAllByRole('button', { name: /^About step \d$/ })
        .find((b) => /^\dRe-zero/.test(b.closest('li')?.textContent ?? ''))!,
    ).toHaveAccessibleDescription(/The plate must not have moved since 14:02\./)
    const block = within(dialog).getByRole('region', { name: 'Tool setter' })
    expect(within(block).getByText('Setter: 8.000 mm below the stock top · 14:02')).toBeVisible()
    expect(within(block).getByRole('button', { name: 'Check on the setter' })).toBeInTheDocument()
    const rezero = within(block).getByRole('button', { name: 'Re-zero on the setter' })
    // at the spot already: the probe only, 30 mm below the lowest contact
    expect(within(block).getByRole('list', { name: 'Steps' })).toHaveTextContent(
      '2 · Probe down at most to Z -88.000',
    )
    expect(
      within(block).getByText(
        'The bit moves down at most to machine Z -88.000, 30.000 mm below the lowest contact on the setter.',
      ),
    ).toBeVisible()
    touchProbe(t)
    await waitFor(() => expect(rezero).toBeEnabled())
    await expectNoAxeViolations()
    await t.user.click(rezero)
    await waitFor(() =>
      expect(within(block).getByText('Z set on the setter for Facing 1 floor.')).toBeVisible(),
    )
    expect(t.callsOf('run.machine.probeSetter')).toEqual([{ step: 'rezero', planId: t.plan().id }])
    // stale: G54 Z written otherwise; Measure again with the reason
    t.machine.push({ toolSetter: { height: -8, measuredAt, stale: 'zeroChanged' } })
    await waitFor(() => expect(within(block).getByText('Measure again')).toBeVisible())
    expect(dialog.querySelector('[data-setter-stale]')).toHaveTextContent(
      'Z zero changed after the setter reference was measured: measure the reference again.',
    )
    expect(within(block).queryByRole('button', { name: 'Re-zero on the setter' })).toBeNull()
    expect(within(block).getByRole('button', { name: 'Measure on the setter' })).toBeInTheDocument()
  })

  it('a missed probe says where the plate should be; nothing more moves', async () => {
    const t = await renderRun({ plate: '10', toolSetter: SPOT })
    await connectAndHome(t)
    scriptSetter(t, () => {
      t.machine.push({ state: 'Alarm', alarm: { code: 5, text: 'Probe fail.' } })
      const error: AppErrorData = { code: 'run.state', message: 'ALARM:5', issues: [], frames: [] }
      return { ok: false, error }
    })
    t.machine.push({
      state: 'Idle',
      mpos: [-700, -20, -1],
      ...t.machine.job('toolChange', { toolChange: { n: 2, name: 'Drill 6' } }),
    })
    const dialog = await screen.findByRole('dialog', { name: 'Tool change 2' })
    const block = within(dialog).getByRole('region', { name: 'Tool setter' })
    touchProbe(t)
    const measure = within(block).getByRole('button', { name: 'Measure on the setter' })
    await waitFor(() => expect(measure).toBeEnabled())
    await t.user.click(measure)
    expect(
      await within(block).findByText(
        'No contact on the tool setter (Alarm 5): is the plate at machine X -700.000 Y -20.000 and the clip on the bit? Unlock, then try again.',
      ),
    ).toBeVisible()
    expect(t.callsOf('run.machine.jog')).toEqual([])
  })

  it('the Probing tab: reference line, Measure with its confirmation, Clear', async () => {
    const t = await renderRun({ plate: '10', toolSetter: SPOT })
    await connectAndHome(t)
    scriptSetter(t, () => ({ ok: true, value: {} }))
    const probing = within(within(t.dock()).getByRole('tabpanel', { name: 'Probing' }))
    expect(probing.getByText('No setter reference')).toBeInTheDocument()
    // hardening DF244: Measure does not wait for the session probe check (its confirmation does)
    const measure = probing.getByRole('button', { name: 'Measure on the tool setter' })
    expect(measure).toBeEnabled()
    await t.user.click(measure)
    const confirm = await screen.findByRole('alertdialog', { name: 'Measure on the tool setter?' })
    expect(within(confirm).getByRole('list', { name: 'Steps' })).toHaveTextContent(
      'To the setter X -700.000 Y -20.000',
    )
    // DF168: Measure waits for a touch since the confirmation opened
    expect(within(confirm).getByRole('button', { name: 'Measure on the setter' })).toBeDisabled()
    await expectNoAxeViolations()
    await t.user.click(within(confirm).getByRole('button', { name: 'Cancel' }))
    t.machine.push({ toolSetter: { height: -8, measuredAt: Date.now() } })
    await t.user.click(await probing.findByRole('button', { name: 'Clear' }))
    await waitFor(() =>
      expect(t.callsOf('run.machine.probeSetter')).toEqual([
        { step: 'clear', planId: t.plan().id },
      ]),
    )
  })

  // Hardening DF172 TS3: docs/modes/run-tool-setter-outline.md#implementation-notes-ts3
  it('TS3: a kept reference is offered after a reconnect and at the resume’s tool wait; Use, then Re-zero', async () => {
    const t = await renderRun({ plate: '10', toolSetter: SPOT })
    await connectAndHome(t)
    scriptSetter(t, () => ({ ok: true, value: { height: -8 } }))
    const measuredAt = new Date(2026, 11, 5, 14, 2).getTime()
    const kept = { height: -8, measuredAt, lowestContact: -58, workZeroZ: -50 }
    // reconnected: the host has none, main offers the one it kept
    t.machine.push({ keptToolSetter: kept })
    const probing = within(within(t.dock()).getByRole('tabpanel', { name: 'Probing' }))
    expect(
      await probing.findByText('Setter: 8.000 mm below the stock top · 14:02'),
    ).toBeInTheDocument()
    expect(probing.getByText('Kept')).toBeInTheDocument()
    expect(probing.getByRole('button', { name: 'Use kept reference' })).toBeEnabled()
    await expectNoAxeViolations()

    // the resume's tool wait: the card leads to the re-zero, the block offers Use (no touch needed)
    t.machine.push({
      state: 'Idle',
      mpos: [-700, -20, -1],
      ...t.machine.job('toolChange', { toolChange: { n: 2, name: 'Drill 6' } }),
    })
    const dialog = await screen.findByRole('dialog', { name: 'Tool change 2' })
    expect(within(dialog).getAllByRole('list', { name: 'Steps' }).at(-1)).toHaveTextContent(
      'The plate must not have moved since 14:02.',
    )
    const block = within(dialog).getByRole('region', { name: 'Tool setter' })
    expect(block.querySelector('[data-setter-reference="kept"]')).toHaveTextContent(
      'Setter: 8.000 mm below the stock top · 14:02',
    )
    expect(block.querySelector('[data-setter-kept]')).toHaveTextContent(
      'Use the setter reference from 14:02? The plate must not have moved, and Z zero is unchanged since.',
    )
    // never used by itself: no Re-zero until Use
    expect(within(block).queryByRole('button', { name: 'Re-zero on the setter' })).toBeNull()
    await expectNoAxeViolations()
    await t.user.click(within(block).getByRole('button', { name: 'Use kept reference' }))
    await waitFor(() =>
      expect(t.callsOf('run.machine.probeSetter')).toEqual([
        { step: 'restore', planId: t.plan().id },
      ]),
    )
    // nothing moved; the host has it now: Check and Re-zero as with any reference
    expect(t.callsOf('run.machine.jog')).toEqual([])
    const { keptToolSetter: _used, ...rest } = t.machine.status
    t.machine.status = rest
    t.machine.push({ toolSetter: { height: -8, measuredAt, lowestContact: -58 } })
    await waitFor(() =>
      expect(within(block).queryByRole('button', { name: 'Use kept reference' })).toBeNull(),
    )
    expect(within(block).getByRole('button', { name: 'Re-zero on the setter' })).toBeInTheDocument()
  })

  it('TS3: a kept reference of another setup is not offered during its run', async () => {
    const t = await renderRun({ plate: '10', toolSetter: SPOT })
    await connectAndHome(t)
    t.machine.push({
      state: 'Idle',
      keptToolSetter: { height: -8, setupId: 'other-setup', measuredAt: 0, workZeroZ: -50 },
      ...t.machine.job('toolChange', {
        toolChange: { n: 2, name: 'Drill 6' },
        plan: {
          planId: t.plan().id,
          planName: t.plan().name,
          setupId: t.plan().setups[0]!.id,
          setupName: 'Setup 1',
          setup: 1,
          setups: t.plan().setups.length,
        },
      }),
    })
    const dialog = await screen.findByRole('dialog', { name: 'Tool change 2' })
    const block = within(dialog).getByRole('region', { name: 'Tool setter' })
    expect(within(block).getByText('No setter reference')).toBeInTheDocument()
    expect(within(block).queryByRole('button', { name: 'Use kept reference' })).toBeNull()
  })
})

// Hardening DF228 RL3: the Operations section first in the navigator (the plan and setup selects,
// the setup's operations from the plan before a run, the card and list of a run), nothing of it in
// the inspector's Run group (docs/modes/run-layout.md#1-operations-at-the-top-of-the-navigator)
describe('Run mode: operations at the top of the navigator (DF228 RL3)', () => {
  it('opens with Operations: the plan select, the setup’s operations from the plan, no card', async () => {
    const t = await renderRun()
    const nav = within(t.nav())
    // DF1674: after the Connection row
    expect(
      nav
        .getAllByRole('heading', { level: 3 })
        .slice(0, 2)
        .map((h) => h.textContent),
    ).toEqual(['Connection', 'Passes'])
    const section = nav.getByRole('region', { name: 'Passes' })
    // the setup hint behind the section's (i), the section's description
    expect(section).toHaveAccessibleDescription(/^One program per setup, run in this order;/)
    expect(within(section).getByTestId('section-info')).toBeInTheDocument()
    expect(within(section).getByRole('combobox', { name: 'Plan' })).toBeInTheDocument()
    // before a run: the plan's passes (PW7) in machining order, all pending, no card
    const list = within(section).getByRole('list', { name: 'Passes' })
    const expected = planResumePoints(t.plan(), undefined)
    const rows = within(list).getAllByRole('button')
    expect(rows).toHaveLength(expected.length)
    expect(rows.map((r) => r.getAttribute('data-status'))).toEqual(expected.map(() => 'pending'))
    // DF387: the shown text first ("Pocket 1 T1 Clearing 2 min"), then the status and the tool
    const name = rows[0]!.getAttribute('aria-label')!
    const opName = expected[0]!.label.split(' · ')[0]!
    expect(name.startsWith(`${opName} T${expected[0]!.tool}`), name).toBe(true)
    expect(
      name.endsWith(`, Pending, Tool ${expected[0]!.tool}: ${expected[0]!.toolName}`),
      name,
    ).toBe(true)
    expect(screen.queryByRole('region', { name: 'Current operation' })).toBeNull()
    // more than five: a viewport with Show all
    expect(list).toHaveAttribute('data-viewport')
    expect(
      within(section).getByRole('button', { name: `Show all ${expected.length}` }),
    ).toBeVisible()
    // a row shows its toolpath alone in the 3D view (no job yet); again: back to all
    await t.user.click(rows[1]!)
    expect(rows[1]).toHaveAttribute('aria-pressed', 'true')
    expect(runStoreOf(t.bridge).getState().focusedOperation).toEqual({
      jobId: '',
      index: -1,
      id: expected[1]!.planOperationId,
    })
    await t.user.click(rows[1]!)
    expect(runStoreOf(t.bridge).getState().focusedOperation).toBeUndefined()
    // the Run group in the inspector keeps Start run, not the operations
    await t.user.click(screen.getByRole('button', { name: 'Inspector' }))
    const inspector = screen.getByRole('complementary', { name: 'Inspector' })
    expect(within(inspector).queryByRole('list', { name: 'Operations' })).toBeNull()
    expect(within(inspector).getByRole('button', { name: 'Start run' })).toBeInTheDocument()
    await expectNoAxeViolations(t.nav())
  })

  it('DF1187: a pass row’s menu marks it as cut: it stays in the list as Cut, and is undone there', async () => {
    const t = await renderRun()
    const section = within(t.nav()).getByRole('region', { name: 'Passes' })
    const list = () => within(section).getByRole('list', { name: 'Passes' })
    const rows = () => within(list()).getAllByRole('button')
    const before = rows().length
    const first = planResumePoints(t.plan(), undefined)[0]!
    const own = planResumePoints(t.plan(), undefined).filter(
      (p) => p.planOperationId === first.planOperationId,
    )
    rows()[0]!.focus()
    await t.user.keyboard('{Shift>}{F10}{/Shift}')
    // passes that are one toolpath go together
    const names = own.length > 1 ? `${own.map((p) => p.pass).join(', ')} ` : ''
    await t.user.click(await screen.findByRole('menuitem', { name: `Mark ${names}as cut` }))
    await waitFor(() => expect(rows()[0]).toHaveAttribute('data-cut'))
    expect(rows()).toHaveLength(before)
    expect(rows()[0]).toHaveTextContent('Cut')
    expect(rows()[0]!.getAttribute('aria-label')).not.toContain('Pending')
    expect(planResumePoints(t.plan(), undefined)).toHaveLength(before - own.length)
    await expectNoAxeViolations(t.nav())
    rows()[0]!.focus()
    await t.user.keyboard('{Shift>}{F10}{/Shift}')
    await t.user.click(await screen.findByRole('menuitem', { name: `Mark ${names}as not cut` }))
    await waitFor(() => expect(rows()[0]).not.toHaveAttribute('data-cut'))
    expect(planResumePoints(t.plan(), undefined)).toHaveLength(before)
  })

  it('the setup select joins the plan select; no plan: the machine select and no list', async () => {
    const t = await renderRun({ bottom: true })
    const section = within(t.nav()).getByRole('region', { name: 'Passes' })
    expect(within(section).getByRole('combobox', { name: 'Setup' })).toHaveTextContent('1. Bottom')
    within(section).getByRole('combobox', { name: 'Plan' }).focus()
    await t.user.keyboard('{Enter}')
    await screen.findByRole('option', { name: 'No plan (manual control)' })
    await t.user.keyboard('{ArrowUp}{Enter}')
    expect(await within(section).findByRole('combobox', { name: 'Machine' })).toBeInTheDocument()
    expect(within(section).queryByRole('list', { name: 'Operations' })).toBeNull()
    expect(within(section).queryByRole('combobox', { name: 'Setup' })).toBeNull()
  })

  it('a run keeps the card’s box from its start; the list stays the plan’s until main times it', async () => {
    const t = await renderRun()
    await connectAndHome(t)
    const plan = t.plan()
    const setup = plan.setups[0]!
    t.machine.push({
      state: 'Run',
      ...t.machine.job('streaming', {
        plan: {
          planId: plan.id,
          planName: plan.name,
          setupId: setup.id,
          setupName: setup.name,
          setup: 1,
          setups: 1,
        },
      }),
    })
    const section = within(t.nav()).getByRole('region', { name: 'Passes' })
    // DF1674: the card is in the inspector's Run group
    await t.user.click(screen.getByRole('button', { name: 'Inspector' }))
    const card = await screen.findByRole('region', { name: 'Current operation' })
    expect(card).toHaveTextContent('Up next')
    expect(card).toHaveTextContent(planResumePoints(plan, undefined)[0]!.label)
    expect(within(section).getAllByRole('button', { name: /, Pending/ }).length).toBeGreaterThan(1)
    // DF247: once the executing line is known the card never says "Up next": it names the plan
    // operation at that line from the program's first lines
    const points = planResumePoints(plan, undefined)
    const second = points.find((p) => p.planOperationId !== points[0]!.planOperationId)!
    t.bridge.setRunProgram({
      jobId: 'run-1',
      lines: Array.from({ length: 40 }, () => 'G1 X1'),
      sections: [],
      operations: [
        { planOperationId: points[0]!.planOperationId, fromLine: 2 },
        { planOperationId: second.planOperationId, fromLine: 20 },
      ],
    })
    t.machine.push({
      state: 'Run',
      ...t.machine.job('streaming', {
        executing: 25,
        plan: {
          planId: plan.id,
          planName: plan.name,
          setupId: setup.id,
          setupName: setup.name,
          setup: 1,
          setups: 1,
        },
      }),
    })
    await waitFor(() => expect(card).toHaveTextContent('Running'))
    expect(card).not.toHaveTextContent('Up next')
    const name = second.pass === undefined ? second.label : second.label.split(' · ')[0]!
    expect(card).toHaveTextContent(name)
  })
})

// Hardening DF228 RL5: the first active (i) of Run (docs/conventions/info-tips.md#adoption):
// Homing, Go to work zero, Probe Z, the tool setter; each opens its views inline under its row,
// a `show` toggles the run scene's highlight through the run store.
describe('Run mode: active (i) (DF228 RL5)', () => {
  const ENVELOPE = { travel: [800, 800, 100], homingMask: 0, pullOff: 1, softLimits: true } as const

  it('Homing: the cycle inline; the corner in the 3D view from the views menu, remembered', async () => {
    const t = await renderRun({ plate: '10' })
    await connectAndHome(t)
    t.machine.push({ envelope: ENVELOPE })
    const section = within(t.nav()).getByRole('region', { name: 'Homing' })
    const info = within(section).getByRole('button', { name: 'About Homing' })
    expect(info).toHaveAttribute('data-info-id', 'run.homing')
    expect(info).toHaveAttribute('aria-haspopup', 'menu')
    await t.user.click(info)
    const view = within(section).getByRole('group', { name: 'Homing cycle' })
    expect(within(view).getAllByRole('img')[0]!.getAttribute('aria-label')).toMatch(/back right/i)
    await expectNoAxeViolations(t.nav())
    await t.user.keyboard('{Escape}')
    info.focus()
    await t.user.keyboard('{Shift>}{F10}{/Shift}')
    await t.user.click(await screen.findByRole('menuitemradio', { name: 'Homing corner' }))
    expect(runStoreOf(t.bridge).getState().infoShow).toBe('homing')
    expect(info).toHaveAttribute('aria-pressed', 'true')
    await waitFor(() =>
      expect(t.bridge.settingsPatches).toContainEqual({
        infoChoices: { 'run.homing': 'show' },
      }),
    )
    await t.user.click(info)
    expect(runStoreOf(t.bridge).getState().infoShow).toBeUndefined()
  })

  it('Go to work zero: an (i) that shows the path while the move can go', async () => {
    const t = await renderRun({ plate: '10' })
    const section = () => within(t.nav()).getByRole('region', { name: 'Homing' })
    expect(within(section()).queryByTestId('go-zero-info')).toBeNull()
    await connectAndHome(t)
    t.machine.push({ envelope: ENVELOPE, workZero: [-400, -300, -50], wpos: [399, 299, 49] })
    const info = await within(section()).findByTestId('go-zero-info')
    expect(info).toHaveAttribute('aria-pressed', 'false')
    await t.user.click(info)
    expect(runStoreOf(t.bridge).getState().infoShow).toBe('workZero')
    expect(info).toHaveAttribute('aria-pressed', 'true')
  })

  it('Probe Z and the tool setter: the plate sketch, the cycle and the setter height inline', async () => {
    const t = await renderRun({ plate: '10', toolSetter: { x: '-700', y: '-20' } })
    await connectAndHome(t)
    const probing = within(within(t.dock()).getByRole('tabpanel', { name: 'Probing' }))
    await t.user.click(probing.getByTestId('probe-z-info'))
    const plate = probing.getByRole('group', { name: 'Plate and Z0' })
    expect(within(plate).getByRole('img').getAttribute('aria-label')).toMatch(/10/)
    await expectNoAxeViolations()
    within(plate).getByRole('button', { name: 'Other views' }).focus()
    await t.user.keyboard('{Enter}')
    await t.user.click(await screen.findByRole('menuitemradio', { name: 'Probe cycle' }))
    expect(probing.getByRole('group', { name: 'Probe cycle' })).toBeInTheDocument()

    t.machine.push({ toolSetter: { height: -8, measuredAt: Date.now() } })
    const setter = probing.getByTestId('setter-info')
    await t.user.click(setter)
    const sketch = probing.getByRole('group', { name: 'Setter height' })
    expect(within(sketch).getByRole('img').getAttribute('aria-label')).toMatch(/8/)
    await expectNoAxeViolations()
    fireEvent.contextMenu(setter)
    await t.user.click(await screen.findByRole('menuitemradio', { name: 'Setter spot' }))
    expect(runStoreOf(t.bridge).getState().infoShow).toBe('setter')
  })
})

// DF229 HL4 (docs/plans/proposal-help-tips.md#4-slices): Run's control tooltips are the shared
// Tooltip with the control's name, its shortcut and one short line (HLQ3); every (i) is a compact
// help tip whose More › opens its article in the Help window.
describe('Run mode: help tips and control tooltips (DF229 HL4)', () => {
  /** The tooltip a control's hover opens; closed again after. */
  async function tooltipOf(t: Awaited<ReturnType<typeof renderRun>>, el: HTMLElement) {
    await t.user.hover(el)
    const tip = await screen.findByRole('tooltip')
    const text = tip.textContent ?? ''
    await t.user.unhover(el)
    await waitFor(() => expect(screen.queryByRole('tooltip')).toBeNull())
    return text
  }

  it('every (i) in the navigator, the dock and the inspector is a help tip with More ›', async () => {
    const t = await renderRun({ plate: '10' })
    await connectAndHome(t)
    await t.user.click(screen.getByRole('button', { name: 'Inspector' }))
    const inspector = screen.getByRole('complementary', { name: 'Inspector' })
    // a section's tip is its description, in standard terms with typical values
    expect(within(t.nav()).getByRole('region', { name: 'Homing' })).toHaveAccessibleDescription(
      /^Home \(\$H\) finds machine zero at each limit switch/,
    )
    expect(within(t.nav()).getByRole('region', { name: 'Jog' })).toHaveAccessibleDescription(
      /Click jogs one step.*Typical: Step 0\.1–1 mm/,
    )
    const infos = [t.nav(), t.dock(), inspector].flatMap((root) =>
      within(root)
        .queryAllByRole('button', { name: /^About / })
        .filter((b) => b.closest('[hidden]') === null),
    )
    expect(infos.length).toBeGreaterThanOrEqual(6)
    // each (i) names the article its More › (and F1 on it) opens
    const missing = infos
      .filter((i) => !i.hasAttribute('data-help-article'))
      .map((i) => i.getAttribute('aria-label'))
    expect(missing).toEqual([])
    // Homing's tip open: More › opens its article; axe with it open
    const homing = within(t.nav()).getByRole('button', { name: 'About Homing' })
    await t.user.hover(homing)
    const tip = await screen.findByRole('tooltip')
    await expectNoAxeViolations()
    await t.user.click(within(tip).getByRole('button', { name: /More/ }))
    expect(t.bridge.helpOpens.at(-1)).toBe('homing#in-run')
  })

  it('control tooltips: the name, the shortcut and one short line, never a sentence', async () => {
    const t = await renderRun({ plate: '10' })
    await connectAndHome(t)
    await t.user.click(screen.getByRole('button', { name: 'Inspector' }))
    const inspector = screen.getByRole('complementary', { name: 'Inspector' })
    const dro = within(inspector).getByRole('table', { name: 'Position' })
    const nav = within(t.nav())
    const reset = nav.getByRole('button', { name: 'Reset (immediate)' })
    const tips = {
      setZero: await tooltipOf(t, within(dro).getByRole('button', { name: 'Set X zero' })),
      goZero: await tooltipOf(t, within(dro).getByRole('button', { name: 'Go to work Z zero' })),
      jog: await tooltipOf(t, nav.getByRole('button', { name: 'Jog X+' })),
      goToWorkZero: await tooltipOf(t, nav.getByRole('button', { name: 'Go to work zero' })),
      reset: await tooltipOf(t, reset),
    }
    expect(tips.setZero).toBe('Set X zeroAlt+Shift+XWork X 0 here (G54) · nothing moves')
    expect(tips.goZero).toBe('Go to work Z zeroCtrl+Shift+ZMoves Z only')
    expect(tips.jog).toMatch(/^Jog X\+/)
    expect(tips.goToWorkZero).toMatch(/^Go to work zeroCtrl\+Shift\+0Safe height, then/)
    expect(tips.reset).toBe('Reset (immediate)Alarm 3 if moving · home again')
    for (const text of Object.values(tips)) expect(text).not.toMatch(/\.$/)
    // the explanation stays the control's description
    expect(reset).toHaveAccessibleDescription(/Resets the controller at once/)
  })
})

// Hardening DF968: docs/modes/run-layout.md#tools-of-the-setup-df972
describe('Run mode: a roughing pass with its own tool', () => {
  it('is listed with its tool before a run, and "Resume from…" starts at it', async () => {
    const t = await renderRun()
    const planId = t.plan().id
    const pocket = t
      .plan()
      .setups[0]!.operations.find((o) => o.designOperationIds[0]!.startsWith('pocket'))!
    const { id: tool } = (await t.s.run('library.tool.add', {
      values: libraryInput({ ...flat6(), name: 'Rougher' }),
    })) as { id: string }
    const pass = await addRoughPass(t.s, planId, [pocket.id])
    await act(() =>
      t.s.run('plan.operation.update', {
        planId,
        planOperationId: pocket.id,
        passes: [{ id: pass, tool }],
      }),
    )
    const point = planResumePoints(t.plan(), undefined).find((x) => x.toolName === 'Rougher')!
    const list = within(t.nav()).getByRole('list', { name: 'Passes' })
    expect(
      await within(list).findByRole('button', {
        name: new RegExp(`roughing.*, Pending, Tool ${point.tool}: Rougher$`),
      }),
    ).toBeInTheDocument()

    await connectAndHome(t)
    await t.user.click(screen.getByRole('button', { name: 'Inspector' }))
    t.machine.push({
      state: 'Idle',
      lastRun: {
        jobId: 'run-0',
        planId,
        setupId: t.plan().setups[0]!.id,
        outcome: 'stopped',
        planOperationId: `${pocket.id}_rough`,
      },
    })
    await t.user.click(await screen.findByRole('button', { name: 'Resume from…' }))
    const dialog = within(await screen.findByRole('dialog', { name: 'Resume run?' }))
    expect(dialog.getByRole('combobox', { name: 'Resume at' })).toHaveTextContent(
      new RegExp(`roughing · tool ${point.tool}: Rougher.*\\(stopped here\\)`),
    )
    expect(dialog.queryByText(/no longer in this setup/)).toBeNull()
    await t.user.click(dialog.getByRole('button', { name: 'Resume run' }))
    expect(t.callsOf('run.job.start').at(-1)).toMatchObject({ from: `${pocket.id}_rough` })
  })
})
