// @module-tag heavy
// Quick slots (hardening DF217) and their hover preview (DF218) in the app against the fake bridge:
// disabled with why until homed, an empty slot stores, a filled position slot goes there through
// the Go to dialog (DF242: X and Y only), a filled work zero slot sets G54 after a confirmation, the right-click menu
// sets and clears, saved per project in app settings; hovering a filled position slot or a "→0"
// publishes the target for the run scene.
// Spec: docs/modes/run-goto.md#quick-slots-df217, #hover-preview-df218
import { act, screen, waitFor, within } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { planSetup } from '../../../../core/plan/plan.fixture'
import { closedStatus, type RunStatus } from '../../../../core/run/service'
import type { CallReply } from '../../../../shared/preload-api'
import { App } from '../../App'
import { createShell, ShellProvider } from '../../shell/ShellContext'
import { createFakeBridge } from '../../test/bridge'
import { expectNoAxeViolations, renderUi } from '../../test/render'
import { runStoreOf } from './run-store'

const ok = (value: unknown = {}): CallReply => ({ ok: true, value, revision: 0 })
const envelope = { travel: [800, 600, 100] as const, homingMask: 0, pullOff: 1, softLimits: true }

async function renderRun() {
  const s = await planSetup()
  await s.create()
  const bridge = createFakeBridge()
  // a second copy of the project: the slots belong to the project id, not the copy
  bridge.bind(s.d, 'p1~2')
  let status: RunStatus = closedStatus()
  const push = (patch: Partial<RunStatus>) => {
    status = { ...status, ...patch }
    act(() => bridge.emitRunStatus(status))
  }
  bridge.handle('run.status.get', () => ok(status))
  bridge.handle('run.connection.open', () => {
    queueMicrotask(() =>
      push({ connection: { state: 'open', target: 'virtual', timeScale: 1 }, state: 'Alarm' }),
    )
    return ok({})
  })
  bridge.handle('run.machine.home', () => {
    queueMicrotask(() =>
      push({
        state: 'Idle',
        homed: true,
        envelope: { ...envelope, travel: [...envelope.travel] },
        mpos: [-300, -200, -82],
        wpos: [-50, -50, -2],
        workZero: [-250, -150, -80],
      }),
    )
    return ok({ jobId: 'home-1' })
  })
  bridge.handle('job.wait', () => ok({ state: 'finished', outcome: { ok: true, value: {} } }))
  bridge.handle('run.machine.jog', () => ok({}))
  bridge.handle('run.machine.jogCancel', () => ok({}))
  bridge.handle('run.workZero.set', () => ok({}))
  const shell = createShell(bridge)
  shell.ui.getState().setMode('run')
  const r = renderUi(
    <ShellProvider shell={shell}>
      <App />
    </ShellProvider>,
  )
  const nav = () => screen.getByRole('navigation', { name: 'Navigator' })
  await within(nav()).findByRole('button', { name: 'Connect' })
  await r.user.click(within(nav()).getByRole('radio', { name: 'Simulation' }))
  const callsOf = (name: string) => bridge.calls.filter((c) => c.name === name).map((c) => c.args)
  await r.user.click(screen.getByRole('button', { name: 'Inspector' }))
  const slots = () => screen.getByRole('group', { name: 'Quick slots' })
  const slot = (kind: 'Work zero' | 'Position', n: number) =>
    within(slots()).getByRole('button', { name: new RegExp(`^${kind} slot ${n}:`) })
  return { ...r, nav, push, callsOf, slot, bridge, run: () => runStoreOf(bridge) }
}

type T = Awaited<ReturnType<typeof renderRun>>

async function connectAndHome(t: T) {
  await t.user.click(within(t.nav()).getByRole('button', { name: 'Connect' }))
  await screen.findByRole('group', { name: 'Machine' })
  await t.user.click(within(t.nav()).getByRole('button', { name: 'Home' }))
  await within(screen.getByRole('group', { name: 'Machine' })).findByText('Idle')
}

const lastSlots = (t: T) =>
  (t.bridge.settingsPatches.at(-1) as { quickSlots: Record<string, unknown> }).quickSlots

describe('Quick slots (DF217)', () => {
  it('two rows of four, disabled with why until homed; nothing is stored unhomed', async () => {
    const t = await renderRun()
    expect(
      within(screen.getByRole('list', { name: 'Position slots' })).getAllByRole('button'),
    ).toHaveLength(4)
    expect(
      within(screen.getByRole('list', { name: 'Work zero slots' })).getAllByRole('button'),
    ).toHaveLength(4)
    const p1 = t.slot('Position', 1)
    expect(p1).toHaveAccessibleName('Position slot 1: empty; store the current position')
    expect(p1).toHaveAttribute('aria-disabled', 'true')
    expect(p1).toHaveAccessibleDescription('Connect to a machine first.')
    await t.user.click(within(t.nav()).getByRole('button', { name: 'Connect' }))
    await screen.findByRole('group', { name: 'Machine' })
    expect(t.slot('Position', 1)).toHaveAccessibleDescription(
      'Home the machine first: machine coordinates count from power-up.',
    )
    const before = t.bridge.settingsPatches.length
    await t.user.click(t.slot('Position', 1))
    expect(t.bridge.settingsPatches).toHaveLength(before)
    await expectNoAxeViolations()
  })

  it('an empty position slot stores the machine position; a filled one goes to its X Y (DF242)', async () => {
    const t = await renderRun()
    await connectAndHome(t)
    await t.user.click(t.slot('Position', 2))
    const saved = lastSlots(t)
    // per project id, without the copy's ~2
    expect(Object.keys(saved)).toEqual(['p1'])
    expect(saved['p1']).toMatchObject({
      zero: [null, null, null, null],
      position: [null, { at: [-300, -200, -82] }, null, null],
    })
    const p2 = t.slot('Position', 2)
    expect(p2).toHaveTextContent('−300 −200')
    expect(p2).toHaveAccessibleName(
      'Position slot 2: X −300.000 Y −200.000 Z −82.000 machine; go to X Y',
    )
    // move away (above the stock), then back in X and Y with one click
    t.push({ mpos: [-100, -100, -10], wpos: [150, 50, 70] })
    await t.user.click(t.slot('Position', 2))
    await waitFor(() => expect(t.callsOf('run.machine.jog').length).toBeGreaterThan(0))
    const jogs = t.callsOf('run.machine.jog') as { to: number[] }[]
    // DF242: X and Y of the slot, Z stays at the current Z (the stored −82 is not a target)
    expect(jogs.map((j) => j.to)).toEqual([[-300, -200, -10]])
    const dialog = screen.getByRole('dialog', { name: 'Go to' })
    const field = (a: string) =>
      (within(dialog).getByRole('textbox', { name: a }) as HTMLInputElement).value
    // work frame: X and Y from the slot, Z the current work Z
    expect([field('X'), field('Y'), field('Z')]).toEqual(['-50.000', '-50.000', '70.000'])
    await expectNoAxeViolations()
  })

  it('a filled work zero slot sets G54 to it after a confirmation naming the change', async () => {
    const t = await renderRun()
    await connectAndHome(t)
    await t.user.click(t.slot('Work zero', 1))
    expect(t.slot('Work zero', 1)).toHaveTextContent('−250 −150')
    // the work zero changes; the slot brings the stored one back
    t.push({ workZero: [-200, -100, -70], wpos: [-100, -100, -12] })
    await t.user.click(t.slot('Work zero', 1))
    const confirm = await screen.findByRole('alertdialog', {
      name: 'Set the work zero from slot 1?',
    })
    expect(confirm).toHaveTextContent(
      'G54 X −200.000 Y −100.000 Z −70.000 → X −250.000 Y −150.000 Z −80.000 mm (machine). Nothing moves',
    )
    await expectNoAxeViolations()
    await t.user.click(within(confirm).getByRole('button', { name: 'Set work zero' }))
    // G10 L20 at the position: values = MPos − G54
    await waitFor(() =>
      expect(t.callsOf('run.workZero.set')).toEqual([
        { axes: ['x', 'y', 'z'], values: [-50, -50, -2] },
      ]),
    )
    expect(t.callsOf('run.machine.jog')).toEqual([])
  })

  it('Machine | Work changes only what the position slots read; remembered (DF1676)', async () => {
    const t = await renderRun()
    const frame = (name: string) =>
      within(screen.getByRole('radiogroup', { name: 'Position slots in' })).getByRole('radio', {
        name,
      })
    expect(frame('Work')).toBeDisabled()
    expect(frame('Work')).toHaveAccessibleDescription('Connect to a machine first.')
    await connectAndHome(t)
    await t.user.click(t.slot('Position', 1))
    await t.user.click(t.slot('Work zero', 1))
    const stored = () => t.bridge.settingsPatches.filter((p) => 'quickSlots' in (p as object))
    const before = stored().length
    await t.user.click(frame('Work'))
    expect(t.bridge.settingsPatches.at(-1)).toEqual({ quickSlotFrame: 'work' })
    expect(t.slot('Position', 1)).toHaveTextContent('−50 −50')
    expect(t.slot('Position', 1)).toHaveAccessibleName(
      'Position slot 1: X −50.000 Y −50.000 Z −2.000 work; go to X Y',
    )
    // an offset is one in machine coordinates
    expect(t.slot('Work zero', 1)).toHaveTextContent('−250 −150')
    // the labels follow the work zero, the place stays
    t.push({ workZero: [-200, -100, -70], wpos: [-100, -100, -12] })
    expect(t.slot('Position', 1)).toHaveTextContent('−100 −100')
    await expectNoAxeViolations()
    t.push({ mpos: [-100, -100, -10], wpos: [100, 0, 60] })
    await t.user.click(t.slot('Position', 1))
    await waitFor(() => expect(t.callsOf('run.machine.jog').length).toBeGreaterThan(0))
    expect((t.callsOf('run.machine.jog') as { to: number[] }[])[0]!.to).toEqual([-300, -200, -10])
    // nothing was stored anew
    expect(stored()).toHaveLength(before)
  })

  it('without a work zero: machine coordinates, the choice kept (DF1676)', async () => {
    const t = await renderRun()
    await connectAndHome(t)
    await t.user.click(t.slot('Position', 1))
    await t.user.click(screen.getByRole('radio', { name: 'Work' }))
    t.push({ workZero: [0, 0, 0], wpos: [-300, -200, -82] })
    expect(screen.getByRole('radio', { name: 'Machine' })).toBeChecked()
    expect(screen.getByRole('radio', { name: 'Work' })).toHaveAccessibleDescription(
      'No work zero is set yet.',
    )
    expect(t.slot('Position', 1)).toHaveAccessibleName(/ machine; go to X Y$/)
    t.push({ workZero: [-250, -150, -80], wpos: [-50, -50, -2] })
    expect(screen.getByRole('radio', { name: 'Work' })).toBeChecked()
  })

  it('right-click and Shift+F10: Set stores, Clear empties', async () => {
    const t = await renderRun()
    await connectAndHome(t)
    await t.user.pointer({ keys: '[MouseRight]', target: t.slot('Position', 1) })
    let menu = await screen.findByRole('menu', { name: 'Position slot 1' })
    expect(within(menu).getByRole('menuitem', { name: /^Clear/ })).toHaveAttribute(
      'aria-disabled',
      'true',
    )
    await t.user.click(within(menu).getByRole('menuitem', { name: /^Set/ }))
    expect(t.slot('Position', 1)).toHaveTextContent('−300 −200')
    t.slot('Position', 1).focus()
    await t.user.keyboard('{Shift>}{F10}{/Shift}')
    menu = await screen.findByRole('menu', { name: 'Position slot 1' })
    await t.user.click(within(menu).getByRole('menuitem', { name: /^Clear/ }))
    expect(t.slot('Position', 1)).toHaveAccessibleName(
      'Position slot 1: empty; store the current position',
    )
    expect(lastSlots(t)['p1']).toMatchObject({ position: [null, null, null, null] })
  })
})

describe('Hover preview (DF218)', () => {
  it('a filled position slot and a "→0" publish their target while hovered', async () => {
    const t = await renderRun()
    await connectAndHome(t)
    // an empty slot previews nothing
    await t.user.hover(t.slot('Position', 1))
    expect(t.run().getState().hoverTarget).toBeUndefined()
    await t.user.click(t.slot('Position', 1))
    t.push({ mpos: [-100, -100, -10], wpos: [150, 50, 70] })
    await t.user.unhover(t.slot('Position', 1))
    await t.user.hover(t.slot('Position', 1))
    // DF242: the slot's X and Y at the Z the move ends at (the current Z, above the safe height)
    expect(t.run().getState().hoverTarget).toEqual([-300, -200, -10])
    await t.user.unhover(t.slot('Position', 1))
    expect(t.run().getState().hoverTarget).toBeUndefined()
    // inside the stock: up to the safe height, as "→0" X
    t.push({ mpos: [-100, -100, -82], wpos: [150, 50, -2] })
    const dro0 = screen.getByRole('table', { name: 'Position' })
    await t.user.hover(within(dro0).getByRole('button', { name: 'Go to work X zero' }))
    const safeZ = t.run().getState().hoverTarget![2]
    expect(safeZ).toBeGreaterThan(-82)
    await t.user.unhover(within(dro0).getByRole('button', { name: 'Go to work X zero' }))
    await t.user.hover(t.slot('Position', 1))
    expect(t.run().getState().hoverTarget).toEqual([-300, -200, safeZ])
    await t.user.unhover(t.slot('Position', 1))
    t.push({ mpos: [-100, -100, -10], wpos: [150, 50, 70] })
    // →0 Z: Z alone to work Z 0, X and Y where they are
    const dro = screen.getByRole('table', { name: 'Position' })
    await t.user.hover(within(dro).getByRole('button', { name: 'Go to work Z zero' }))
    expect(t.run().getState().hoverTarget).toEqual([-100, -100, -80])
    await t.user.unhover(within(dro).getByRole('button', { name: 'Go to work Z zero' }))
    expect(t.run().getState().hoverTarget).toBeUndefined()
  })
})
