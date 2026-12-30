// @module-tag heavy
// Confirm Z0 under the current tool (DF1675): offered only for the tool shown when it is the one
// recorded in the spindle, with the reason else; one button that confirms and takes back; another
// plan, setup, file or a setup change chosen here takes it back.
// Doc: docs/modes/run.md#z0-confirmed-df1675
import { act, within } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { loadPlanDTO } from '../../../../core/plan/plan'
import { setupTools } from '../../../../core/plan/program-tools'
import type { RunStatus } from '../../../../core/run/service'
import { spindleToolKey } from '../../../../core/run/spindle-tool'
import { expectNoAxeViolations } from '../../test/render'
import { connectAndHome, infoText, renderRun } from './run-mode.fixture'
import { NO_PLAN, runStoreOf } from './run-store'

const gone = (patch: object) => patch as Partial<RunStatus>

async function ready() {
  const t = await renderRun()
  const plan = t.plan()
  const setup = plan.setups[0]!
  const tools = setupTools(loadPlanDTO(plan, 'mm', 'test').unwrap(), setup)
  if (tools === 'leg') throw new Error('a milled setup')
  const keyOf = (i: number) =>
    spindleToolKey(
      plan.snapshots.find((s) => s.id === tools[i]!.toolId)!,
      [tools[i]!.stickout!],
    )
  const tool = { key: keyOf(0), name: tools[0]!.tool.name }
  t.bridge.handle('run.workZero.confirm', () => {
    t.machine.push({ zConfirmed: { tool, planId: plan.id, setupId: setup.id } })
    return { ok: true, value: {}, revision: 0 }
  })
  t.bridge.handle('run.workZero.unconfirm', () => {
    t.machine.push(gone({ zConfirmed: undefined }))
    return { ok: true, value: {}, revision: 0 }
  })
  await connectAndHome(t)
  t.machine.push({ mpos: [-50, -50, -10], wpos: [50, 50, 10], workZero: [-100, -100, -20] })
  const button = () => within(t.nav()).getByRole('button', { name: /^(Confirm Z0|Z0 confirmed)$/ })
  const asked = () => t.callsOf('run.workZero.confirm')
  const back = () => t.callsOf('run.workZero.unconfirm')
  return { ...t, planOf: plan, setup, tool, keyOf, button, asked, back }
}

describe('Confirm Z0 (DF1675)', () => {
  it('confirms the tool shown with the zero on the screen, then takes it back', async () => {
    const t = await ready()
    // the tool line names the program's first tool, but nobody said that it is in
    expect(t.button()).toHaveAttribute('aria-disabled', 'true')
    expect(t.button()).toHaveAccessibleDescription('This tool is not known to be in the spindle')
    await t.user.click(t.button())
    expect(t.asked()).toEqual([])

    t.machine.push({ toolInSpindle: { tool: t.tool } })
    expect(t.button()).not.toHaveAttribute('aria-disabled')
    await t.user.click(t.button())
    expect(t.asked()).toEqual([
      {
        planId: t.planOf.id,
        setupId: t.setup.id,
        tool: t.tool.key,
        workZero: [-100, -100, -20],
      },
    ])
    expect(t.button()).toHaveTextContent('Z0 confirmed')
    expect(t.button().querySelector('svg')).not.toBeNull()
    await expectNoAxeViolations()
    await t.user.click(t.button())
    expect(t.back()).toHaveLength(1)
    expect(t.button()).toHaveTextContent('Confirm Z0')
    expect(infoText(within(t.nav()).getByRole('button', { name: 'About Z0 confirmed' }))).toMatch(
      /slipped, broke or was swapped/,
    )
  })

  it('says what is missing', async () => {
    const t = await ready()
    const why = (patch: object) => {
      t.machine.push(gone({ toolInSpindle: { tool: t.tool }, ...patch }))
      return t.button()
    }
    expect(why({ state: 'Jog' })).toHaveAccessibleDescription('When idle or at a tool change')
    expect(why({ state: 'Idle', homed: false })).toHaveAccessibleDescription('Home first')
    expect(why({ homed: true, zeroLevelUnknown: true })).toHaveAccessibleDescription(
      'Set Z zero again: its surface is not known',
    )
    expect(why({ zeroLevelUnknown: undefined, wpos: [50, 50, 12] })).toHaveAccessibleDescription(
      'The controller counts from another zero',
    )
    expect(
      why({ wpos: [50, 50, 10], toolInSpindle: { tool: { ...t.tool, key: 'another@20' } } }),
    ).toHaveAccessibleDescription('This tool is not known to be in the spindle')
    expect(why({})).not.toHaveAttribute('aria-disabled')
  })

  it('a confirmation of another tool or setup is not shown as this one’s', async () => {
    const t = await ready()
    const at = { tool: t.tool, planId: t.planOf.id, setupId: t.setup.id }
    t.machine.push({ toolInSpindle: { tool: t.tool }, zConfirmed: at })
    expect(t.button()).toHaveTextContent('Z0 confirmed')
    t.machine.push({ zConfirmed: { ...at, setupId: 'another' } })
    expect(t.button()).toHaveTextContent('Confirm Z0')
    t.machine.push({ zConfirmed: { ...at, tool: { ...t.tool, key: 'another@20' } } })
    expect(t.button()).toHaveTextContent('Confirm Z0')
  })

  it('another plan, a program file or a setup change chosen here takes it back', async () => {
    const t = await ready()
    const store = runStoreOf(t.bridge)
    const confirmed = () =>
      t.machine.push({
        toolInSpindle: { tool: t.tool },
        zConfirmed: { tool: t.tool, planId: t.planOf.id, setupId: t.setup.id },
      })
    const { planId } = store.getState()
    confirmed()
    expect(t.back()).toHaveLength(0)
    act(() => store.setState({ planId: NO_PLAN }))
    expect(t.back()).toHaveLength(1)
    act(() => store.setState({ planId }))
    confirmed()
    act(() => store.setState({ setupId: 'another' }))
    expect(t.back()).toHaveLength(2)
    act(() => store.setState({ setupId: t.setup.id }))
    confirmed()
    act(() => store.getState().openSetupChange(t.planOf.id, t.setup.id))
    expect(t.back()).toHaveLength(3)
    // the tool line names the setup before's tool now
    expect(document.querySelector('nav')).not.toHaveTextContent('Confirm Z0')
    act(() => store.setState({ setupChange: undefined, setupChangeOpen: false }))
    confirmed()
    act(() => store.setState({ file: { state: 'loading', path: '/a.nc', name: 'a.nc' } }))
    expect(t.back()).toHaveLength(4)
  })
})
