// Test-only: the app in Run with a laser machine, for the Laser tab, its session and the laser
// calibration (LaserPanel.test.tsx, LaserTestDialog.test.tsx). Not app code.
// Doc: docs/modes/run-laser.md#testing
import { act, screen, within } from '@testing-library/react'
import { libraryInput, machineValues } from '../../../../core/library/library.fixture'
import type { LaserDTO } from '../../../../core/library/laser.dto'
import { planSetup } from '../../../../core/plan/plan.fixture'
import { laserHead, laserPlan } from '../../../../core/plan/laser-marks.fixture'
import { closedStatus, type RunStatus } from '../../../../core/run/service'
import type { CallReply } from '../../../../shared/preload-api'
import { App } from '../../App'
import { createShell, ShellProvider } from '../../shell/ShellContext'
import { createFakeBridge } from '../../test/bridge'
import { renderUi } from '../../test/render'
import { selectTab } from './run-mode.fixture'

export const ok = (value: unknown = {}): CallReply => ({ ok: true, value, revision: 0 })
const FACTS = { name: 'IR 2 W', wavelength: 1064, air: false }
export const CHECK = {
  lines: 20,
  seconds: 0,
  laser: FACTS,
  problems: [],
  warnings: [],
  findings: [],
}

/**
 * The app in Run, the plan's machine with a laser (null: without one), connected and homed unless
 * `connected` is false, against the fake bridge; the library is the real dispatcher's.
 */
export async function renderLaserApp(
  laser: Partial<LaserDTO> | null = {},
  // `marks`: a plan whose setup has laser marks; its laser is the fixture's own
  { connected = true, marks = false }: { connected?: boolean; marks?: boolean } = {},
) {
  const made = marks ? await laserPlan() : undefined
  const s = made?.s ?? (await planSetup())
  if (made === undefined) {
    await s.run('library.machine.update', {
      id: s.machineId,
      revision: 1,
      values: {
        ...libraryInput({
          ...machineValues(),
          ...(laser === null ? {} : { laser: { ...laserHead(), ...laser } }),
        }),
      },
    })
    await s.create({ machineLibraryItemId: s.machineId })
  }
  const bridge = createFakeBridge()
  bridge.bind(s.d)
  let status: RunStatus = connected
    ? {
        ...closedStatus(),
        connection: { state: 'open', target: 'virtual', timeScale: 1 },
        state: 'Idle',
        homed: true,
        envelope: { travel: [800, 600, 100], homingMask: 0, pullOff: 1, softLimits: true },
        mpos: [-100, -100, -50],
        ...(laser === null
          ? {}
          : {
              laser: {
                name: 'IR 2 W',
                powerCheck: true,
                ...('offset' in laser && laser.offset === undefined
                  ? {}
                  : { offset: [-45, 2] as const }),
              },
            }),
      }
    : closedStatus()
  const push = (patch: Partial<RunStatus>) => {
    status = { ...status, ...patch }
    act(() => bridge.emitRunStatus(status))
  }
  bridge.handle('run.status.get', () => ok(status))
  let check: object = CHECK
  bridge.handle('run.laserTest.check', () => ok(check))
  bridge.handle('run.laserTest.start', () => ok({ jobId: 'lt-1' }))
  bridge.handle('run.job.laser', () => ok({}))
  bridge.handle('job.abort', () => ok({}))
  let outcome: object | undefined
  bridge.handle('job.get', () =>
    ok(outcome === undefined ? { state: 'running' } : { state: 'finished', outcome }),
  )
  const shell = createShell(bridge)
  shell.ui.getState().setMode('run')
  const r = renderUi(
    <ShellProvider shell={shell}>
      <App />
    </ShellProvider>,
  )
  const dock = await screen.findByRole('region', { name: 'Dock' })
  /** The dock's tab of that name, selected. */
  const tab = async (name: string) => {
    selectTab(await within(dock).findByRole('tab', { name }))
    return dock
  }
  const stage = (over: object = {}, patch: Partial<RunStatus> = {}) =>
    push({
      laserMode: true,
      ...patch,
      job: {
        jobId: 'lt-1',
        phase: 'headChange',
        line: 5,
        startedAt: '2026-12-14T10:00:00Z',
        elapsedSeconds: 1,
        headChange: {
          n: 1,
          to: 'laser',
          name: 'IR 2 W',
          line: 5,
          stage: 'laser',
          powerCheck: true,
          settings: [],
          steps: { frame: false, focus: false, testFire: true, test: 'offset', ...over },
        },
      },
    })
  /** A head change of the job waits (a session's `confirm` and `power` stages). */
  const headChange = (over: object, patch: Partial<RunStatus> = {}) => {
    stage({}, patch)
    push({ job: { ...status.job!, headChange: { ...status.job!.headChange!, ...over } } })
  }
  const end = (error?: object) => {
    outcome =
      error !== undefined
        ? { ok: false, error }
        : { ok: true, value: { lines: 20, toolChanges: 0 } }
    const { job: _job, laserMode: _mode, ...rest } = status
    status = rest
    push({})
  }
  const tick = async (d: HTMLElement) => {
    const list = await within(d).findByRole('group', { name: 'Laser safety' })
    for (const c of within(list).getAllByRole('checkbox')) await r.user.click(c)
  }
  const saved = () =>
    (s.query('library.machine.get', { id: s.machineId }) as { laser: LaserDTO }).laser
  return {
    ...r,
    s,
    made,
    bridge,
    dock,
    tab,
    stage,
    headChange,
    end,
    push,
    tick,
    saved,
    setCheck: (c: object) => (check = c),
    callsOf: (name: string) => bridge.calls.filter((c) => c.name === name).map((c) => c.args),
  }
}
export type LaserApp = Awaited<ReturnType<typeof renderLaserApp>>
