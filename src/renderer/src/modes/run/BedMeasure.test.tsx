// @module-tag heavy
// Run's Machine settings › Bed holes › Measure (hardening DF198 BH7) through the app, against the
// fake bridge bound to a real project runtime: a 3020 (300 × 200, homing to the back right) with
// the bed-hole-pattern doc's worked example (BQ1 open: a fixture). Homed and Idle, the spindle over
// the real first hole fills Grid 1's first hole; over the far hole of the first row, Check names
// the hole, how far off it is, the pitch that fits (Use) and the skew chip; Save writes both. Over
// the first column: the Y pitch, square. Refused unhomed and while moving (a chip, its (i), the
// buttons' description). Axe on each.
// Doc: docs/modes/bed-hole-pattern.md#implementation-notes-bh7
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import type { ReactNode } from 'react'
import { describe, expect, it, vi } from 'vitest'
import {
  exampleBedValues,
  len,
  libraryInput,
  machineValues,
} from '../../../../core/library/library.fixture'
import { planSetup } from '../../../../core/plan/plan.fixture'
import { homingMaskOf } from '../../../../core/run/grbl/envelope'
import { closedStatus, type RunStatus } from '../../../../core/run/service'
import type { CallReply } from '../../../../shared/preload-api'
import { App } from '../../App'
import { createShell, ShellProvider } from '../../shell/ShellContext'
import { createFakeBridge } from '../../test/bridge'
import { expectNoAxeViolations, renderUi } from '../../test/render'

vi.mock('@react-three/fiber', () => ({
  Canvas: ({ children: _c, ...rest }: { children: ReactNode; 'data-testid'?: string }) => (
    <div data-testid={rest['data-testid']} />
  ),
}))
vi.mock('../../viewport/Scene', () => ({
  Scene: () => null,
  CameraControlsImpl: { ACTION: { NONE: 0, ROTATE: 1, TRUCK: 2, DOLLY: 16 } },
}))

const ok = (value: unknown = {}): CallReply => ({ ok: true, value, revision: 0 })
const OPEN = { connection: { state: 'open', target: 'virtual', timeScale: 1 } } as const
const ENVELOPE = {
  travel: [300, 200, 80] as [number, number, number],
  pullOff: 1,
  softLimits: true,
  homingMask: homingMaskOf('backRight'),
}
/** MPos of a point in the placement frame (the travel spans [−t, 0]). */
const over = (x: number, y: number): [number, number, number] => [x - 300, y - 200, -10]

async function measureTab() {
  const s = await planSetup()
  const { kind: _, ...m } = machineValues()
  const machineId = (
    (await s.run('library.machine.add', {
      values: libraryInput({
        ...m,
        name: '3020',
        travel: { x: len('300'), y: len('200'), z: len('80') },
        bed: exampleBedValues(),
      }),
    })) as { id: string }
  ).id
  await s.create({ machineLibraryItemId: machineId })
  const bridge = createFakeBridge()
  bridge.bind(s.d)
  let status = closedStatus()
  bridge.handle('run.status.get', () => ok(status))
  bridge.handle('run.settings.check', () => ok({}))
  const push = (patch: Partial<RunStatus>) => {
    status = { ...status, ...patch }
    act(() => bridge.emitRunStatus(status))
  }
  const shell = createShell(bridge)
  shell.ui.getState().setMode('run')
  const r = renderUi(
    <ShellProvider shell={shell}>
      <App />
    </ShellProvider>,
  )
  const dock = () => screen.getByRole('region', { name: 'Dock' })
  await waitFor(() =>
    expect(within(dock()).getByRole('tab', { name: 'Machine settings' })).toBeInTheDocument(),
  )
  // Radix selects a tab on mousedown (RunMode.test.tsx's selectTab)
  fireEvent.mouseDown(within(dock()).getByRole('tab', { name: 'Machine settings' }), { button: 0 })
  const tab = within(dock()).getByRole('tabpanel', { name: 'Machine settings' })
  const bed = await within(tab).findByRole('region', { name: 'Bed holes' })
  const callsOf = (name: string) => bridge.calls.filter((c) => c.name === name).map((c) => c.args)
  return { ...r, push, tab, bed: within(bed), callsOf }
}

const homed = { ...OPEN, state: 'Idle', homed: true, envelope: ENVELOPE } as const

describe('Machine settings › Bed holes › Measure (DF198 BH7)', () => {
  it('jog to two holes: the first hole and the pitch filled within 0.01 mm, the skew warns', async () => {
    const t = await measureTab()
    // the real first hole 0.03 / 0.02 mm off the typed one
    t.push({ ...homed, mpos: over(16.83, 10.02) })
    const measure = within(t.bed.getByRole('group', { name: 'Measure' }))
    const use = measure.getByRole('button', { name: 'Use current position as the first hole' })
    await waitFor(() => expect(use).toBeEnabled())
    await t.user.click(use)
    const firstX = t.bed.getByRole('combobox', { name: 'First hole X' })
    await waitFor(() => expect(firstX).toHaveValue('16.83'))
    expect(t.bed.getByRole('combobox', { name: 'First hole Y' })).toHaveValue('10.02')

    // O1, the last hole of the first row: pitch 20.006, the row rising 0.25 mm
    t.push({ mpos: over(16.83 + 14 * 20.006, 10.27) })
    await t.user.click(measure.getByRole('button', { name: 'Check a far hole' }))
    const result = t.bed.getByText('Far hole').parentElement!.parentElement!
    expect(within(result).getByText('O1 · 14 pitches')).toBeInTheDocument()
    expect(within(result).getByText('X 0.084 · Y 0.25 mm')).toBeInTheDocument()
    expect(within(result).getByText('X 20.006 mm')).toBeInTheDocument()
    expect(within(result).getByText('Skewed 0.25 mm')).toBeInTheDocument()
    await expectNoAxeViolations()
    await t.user.click(within(result).getByRole('button', { name: 'Use pitch X 20.006 mm' }))
    expect(t.bed.getByRole('combobox', { name: 'Pitch X' })).toHaveValue('20.006')
    // the result follows the draft: the far hole now where the pitch puts it
    expect(within(result).getByText('X 0 · Y 0.25 mm')).toBeInTheDocument()
    expect(within(result).queryByRole('button', { name: /^Use pitch/ })).toBeNull()

    await t.user.click(within(t.tab).getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(t.callsOf('library.machine.update')).toHaveLength(1))
    const saved = t.callsOf('library.machine.update')[0] as {
      values: { bed: { grids: { at: string[]; pitch: string[] }[] } }
    }
    const g = saved.values.bed.grids[0]!
    expect(g.at.map(Number)).toEqual([16.83, 10.02])
    expect(Math.abs(Number(g.pitch[0]) - 20.006)).toBeLessThan(0.01)
    expect(Number(g.pitch[1])).toBe(20)
  })

  it('the first column: the Y pitch, square; the first hole and a hole off the lines say so', async () => {
    const t = await measureTab()
    t.push({ ...homed, mpos: over(16.8 + 0.05, 10 + 9 * 19.994) })
    const measure = within(t.bed.getByRole('group', { name: 'Measure' }))
    await waitFor(() =>
      expect(measure.getByRole('button', { name: 'Check a far hole' })).toBeEnabled(),
    )
    await t.user.click(measure.getByRole('button', { name: 'Check a far hole' }))
    expect(t.bed.getByText('A10 · 9 pitches')).toBeInTheDocument()
    expect(t.bed.getByText('Y 19.994 mm')).toBeInTheDocument()
    expect(t.bed.getByText('Square')).toBeInTheDocument()

    t.push({ mpos: over(17, 10.1) })
    await t.user.click(measure.getByRole('button', { name: 'Check a far hole' }))
    expect(t.bed.getByText('On the first hole')).toBeInTheDocument()
    t.push({ mpos: over(16.8 + 60, 10 + 40) })
    await t.user.click(measure.getByRole('button', { name: 'Check a far hole' }))
    expect(t.bed.getByText('Off the first row and column')).toBeInTheDocument()
    await expectNoAxeViolations()
  })

  it('refused unhomed and while moving: a chip, its (i), the buttons described', async () => {
    const t = await measureTab()
    t.push({ ...OPEN, state: 'Alarm', homed: false, envelope: ENVELOPE, mpos: over(20, 20) })
    const measure = within(t.bed.getByRole('group', { name: 'Measure' }))
    const use = measure.getByRole('button', { name: 'Use current position as the first hole' })
    await waitFor(() => expect(use).toBeDisabled())
    expect(measure.getByRole('button', { name: 'Check a far hole' })).toBeDisabled()
    // DF238: a neutral hint; "Not homed" is the Homing section's
    expect(measure.getByText('Home first')).toBeInTheDocument()
    expect(measure.queryByText('Not homed')).toBeNull()
    expect(use).toHaveAccessibleDescription(
      'Home the machine first: hole positions count from the homed travel.',
    )
    await expectNoAxeViolations()

    t.push({ state: 'Jog', homed: true })
    await waitFor(() => expect(measure.getByText('Moving')).toBeInTheDocument())
    expect(use).toBeDisabled()
    t.push({ state: 'Idle' })
    await waitFor(() => expect(use).toBeEnabled())
    expect(measure.queryByText('Moving')).toBeNull()
  })

  it('DF198 BH8: Flush inserts in the same group: the switch, its (i), saved with the tab', async () => {
    const t = await measureTab()
    const inserts = t.bed.getByRole('switch', { name: 'Flush inserts' })
    expect(inserts).not.toBeChecked()
    expect(inserts).toHaveAccessibleDescription(/flush with the spoilboard top/)
    await t.user.click(inserts)
    await expectNoAxeViolations()
    await t.user.click(within(t.tab).getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(t.callsOf('library.machine.update')).toHaveLength(1))
    const saved = t.callsOf('library.machine.update')[0] as {
      values: { bed: { inserts?: boolean } }
    }
    expect(saved.values.bed.inserts).toBe(true)
  })
})
