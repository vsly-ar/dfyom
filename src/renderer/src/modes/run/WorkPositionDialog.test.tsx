// Set work position (DF1476). Doc: docs/modes/run-goto.md#set-the-work-position-df1476
import { act, screen, waitFor, within } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { expectNoAxeViolations } from '../../test/render'
import { connectAndHome, renderRun } from './run-mode.fixture'
import { runStoreOf } from './run-store'

const heading = () => screen.getByRole('button', { name: 'Set work position…' })

async function opened() {
  const t = await renderRun({ bottom: true })
  await connectAndHome(t)
  await t.user.click(screen.getByRole('button', { name: 'Inspector' }))
  act(() => t.machine.push({ mpos: [-100, -50, -20], wpos: [0, 0, 0], workZero: [-100, -50, -20] }))
  t.bridge.handle('run.workZero.set', (a) => {
    const { axes, values } = a as { axes: string[]; values: number[] }
    const { mpos, workZero } = t.machine.status
    const g54 = ['x', 'y', 'z'].map((k, i) =>
      axes.includes(k) ? mpos[i]! - values[i]! : workZero[i]!,
    ) as [number, number, number]
    t.machine.push({
      workZero: g54,
      wpos: [mpos[0] - g54[0], mpos[1] - g54[1], mpos[2] - g54[2]],
    })
    return { ok: true, value: { workZero: g54 }, revision: 0 }
  })
  await t.user.click(heading())
  const d = await screen.findByRole('dialog', { name: 'Set work position' })
  const field = (name: string) => within(d).getByRole('textbox', { name })
  const set = () => within(d).getByRole('button', { name: 'Set' })
  return { ...t, d, field, set, store: runStoreOf(t.bridge) }
}

describe('Set work position (DF1476)', () => {
  it('sets only the axes typed, shows the new zero, records whose it is and moves nothing', async () => {
    const t = await opened()
    expect(t.set()).toBeDisabled()
    expect(t.set()).toHaveAccessibleDescription(/an axis left empty keeps its zero/)
    await t.user.type(t.field('X'), '20 + 5')
    await t.user.type(t.field('Z'), 'abc')
    expect(t.set()).toBeDisabled()
    await t.user.clear(t.field('Z'))
    expect(within(t.d).getByRole('list', { name: 'Work zero (G54)' })).toHaveTextContent(
      'X-100.000 → -125.000 mm',
    )
    await expectNoAxeViolations()
    await t.user.click(t.set())
    await waitFor(() => expect(t.d).not.toBeInTheDocument())
    expect(t.callsOf('run.workZero.set')).toEqual([{ axes: ['x'], values: [25, 0, 0] }])
    expect(t.callsOf('run.machine.jog')).toHaveLength(0)
    expect(t.machine.status.workZero).toEqual([-125, -50, -20])
    // DF1484: the axis is this setup's
    expect(t.store.getState().zeroOwners[0]).toMatchObject({
      planId: t.plan().id,
      setupId: t.plan().setups[0]!.id,
      at: -125,
    })
    expect(heading()).toHaveFocus()
  })

  it('has the gate of "=0", and waits when the machine moved since it opened', async () => {
    const t = await opened()
    await t.user.type(t.field('X'), '25')
    expect(t.set()).toBeEnabled()
    act(() => t.machine.push({ state: 'Jog' }))
    expect(t.set()).toBeDisabled()
    act(() => t.machine.push({ state: 'Idle', mpos: [-90, -50, -20] }))
    expect(t.set()).toBeDisabled()
    expect(t.set()).toHaveAccessibleDescription(/The machine moved since this opened/)
    await t.user.type(t.field('X'), '{Enter}')
    expect(t.callsOf('run.workZero.set')).toHaveLength(0)
    await t.user.click(within(t.d).getByRole('button', { name: 'Cancel' }))
    act(() => t.machine.push({ state: 'Run' }))
    expect(heading()).toBeDisabled()
  })

  it('a refusal keeps the dialog and says why', async () => {
    const t = await opened()
    t.bridge.handle('run.workZero.set', () => ({
      ok: false,
      error: { code: 'run.state', message: 'cannot set it now', issues: [], frames: [] },
      retryable: false,
    }))
    await t.user.type(t.field('Y'), '3{Enter}')
    expect(await within(t.d).findByText('cannot set it now')).toBeVisible()
    expect(t.d).toBeVisible()
  })
})
