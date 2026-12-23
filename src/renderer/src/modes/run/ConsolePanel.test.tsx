// DF1205: Run's Console tab: the log, the effects over the input and their second Enter, history,
// pasted lines, the app's own lines, and when the field is off. Doc: docs/modes/run-console.md#ui
import { act, screen, waitFor, within } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import type { AppErrorData } from '../../../../shared/errors/app-error'
import type { CallReply } from '../../../../shared/preload-api'
import { expectNoAxeViolations } from '../../test/render'
import { effectText } from './ConsolePanel'
import { connectAndHome, ok, renderRun, selectTab } from './run-mode.fixture'

const refuse = (rule: string, message: string, effects?: object[]): CallReply => ({
  ok: false,
  error: {
    code: 'run.state',
    message,
    issues: [{ path: ['line'], rule, message }],
    frames: [{ where: 'console', ...(effects === undefined ? {} : { data: { effects } }) }],
  } as AppErrorData,
  retryable: false,
})

async function open(opts: Parameters<typeof renderRun>[0] = {}) {
  const t = await renderRun(opts)
  await connectAndHome(t)
  selectTab(screen.getByRole('tab', { name: 'Console' }))
  const panel = screen.getByRole('tabpanel', { name: 'Console' })
  const input = within(panel).getByRole('textbox', { name: 'Line to send' })
  const log = within(panel).getByRole('log')
  const type = async (text: string) => {
    act(() => input.focus())
    await t.user.keyboard(text)
  }
  const sent = () => t.callsOf('run.console.send')
  return { ...t, panel, input, log, sent, type }
}

describe('the Console tab (DF1205)', () => {
  it('sends a line, shows its answer and an error with its text under the (i)', async () => {
    const t = await open()
    t.bridge.handle('run.console.send', (a) =>
      (a as { line: string }).line === '$g'
        ? ok({ line: '$G', replies: ['[GC:G0 G54]', 'ok'] })
        : ok({ line: '$N', replies: ['error:3'], error: { code: 3, text: 'Unknown $ command' } }),
    )
    await t.type('$g{Enter}')
    await waitFor(() => expect(t.log).toHaveTextContent('[GC:G0 G54]'))
    expect(t.sent()).toEqual([{ line: '$g' }])
    expect(t.input).toHaveValue('')
    await t.type('$n{Enter}')
    await waitFor(() => expect(t.log).toHaveTextContent('error:3'))
    expect(within(t.log).getByRole('button', { name: 'About error 3' })).toBeVisible()
    // ↑ and ↓ through the lines typed
    await t.type('{ArrowUp}{ArrowUp}')
    expect(t.input).toHaveValue('$g')
    await t.type('{ArrowDown}{ArrowDown}')
    expect(t.input).toHaveValue('')
    await expectNoAxeViolations()
  })

  it('names what a line does; the second Enter confirms it, typing or Esc drops it', async () => {
    const t = await open()
    t.bridge.handle('run.console.send', (a) =>
      (a as { effects?: unknown }).effects === undefined
        ? refuse('consoleConfirm', 'confirm', [{ kind: 'home' }])
        : ok({ line: '$H', replies: ['ok'] }),
    )
    const row = () => t.panel.querySelector('[data-console-effects]')
    await t.type('$H')
    expect(row()).toHaveTextContent('Home all axes')
    expect(within(t.panel).queryByRole('button', { name: 'Send' })).toBeNull()
    await t.type('{Enter}')
    await within(t.panel).findByRole('button', { name: 'Send' })
    expect(t.log).toBeEmptyDOMElement()
    await t.type('{Escape}')
    expect(within(t.panel).queryByRole('button', { name: 'Send' })).toBeNull()
    await t.type('{Enter}')
    await within(t.panel).findByRole('button', { name: 'Send' })
    await t.type('{Enter}')
    await waitFor(() => expect(t.log).toHaveTextContent('$H'))
    expect(t.sent()).toEqual([
      { line: '$H' },
      { line: '$H' },
      { line: '$H', effects: [{ kind: 'home' }] },
    ])
    expect(row()).toBeNull()
  })

  it('a pasted program is refused and never sent', async () => {
    const t = await open()
    act(() => t.input.focus())
    await t.user.paste('G0 X1\nG0 X2')
    expect(t.log).toHaveTextContent('G0 X1')
    expect(t.log).toHaveTextContent('Not sent')
    expect(t.input).toHaveValue('')
    expect(t.sent()).toEqual([])
  })

  it("Show all adds the app's own lines", async () => {
    const t = await open()
    act(() => t.bridge.emitRunLine({ line: '$X', replies: ['ok'] }))
    expect(t.log).toBeEmptyDOMElement()
    await t.user.click(within(t.panel).getByRole('switch', { name: 'Show all' }))
    expect(t.log).toHaveTextContent('$X')
  })

  it('off during a run and after a hard limit', async () => {
    const t = await open()
    expect(t.input).toBeEnabled()
    t.machine.push({ ...t.machine.job('streaming') })
    expect(t.input).toBeDisabled()
    const { job: _job, ...rest } = t.machine.status
    t.machine.status = rest
    t.machine.push({ state: 'Alarm', alarm: { code: 1, text: 'Hard limit' } })
    expect(t.input).toBeDisabled()
  })

  it('shows what is left behind, with Restore', async () => {
    const t = await open()
    t.machine.push({ leftModes: ['G91', 'M8'], workOffset: { g92: [0, 0, -3.2] } })
    const left = await within(t.panel).findByRole('group', { name: 'Left behind' })
    expect(left).toHaveTextContent('G91')
    expect(left).toHaveTextContent('G92 Z −3.200')
    t.bridge.handle('run.workOffset.clear', () => ok({}))
    await t.user.click(within(left).getByRole('button', { name: 'Restore' }))
    expect(t.callsOf('run.workOffset.clear')).toHaveLength(1)
    await expectNoAxeViolations()
  })

  it('names zeros, the spindle and settings; an advanced user needs no Enter for spindle off', async () => {
    const mm = (e: Parameters<typeof effectText>[0]) => effectText(e, 'mm')
    expect(mm({ kind: 'zero', system: 'G54', from: [0, 0, -5], to: [1.5, 0, -5] })).toBe(
      'Work zero X 0.000 → 1.500',
    )
    expect(mm({ kind: 'zero', system: 'G55', from: [0, 0, 0], to: [0, 0, 0] })).toBe(
      'Work zero unchanged · G55',
    )
    expect(mm({ kind: 'offset', which: 'g92', from: [0, 0, 0], to: [0, 0, -2] })).toBe(
      'G92 Z 0.000 → −2.000',
    )
    expect(mm({ kind: 'spindle', turn: 'cw', rpm: 8000 })).toBe('Spindle on 8000 rpm · M3')
    expect(mm({ kind: 'setting', n: 110, from: 3000, to: 4000 })).toBe('$110 3000 → 4000')

    const t = await open({ settings: () => ({ advancedUser: true }) })
    const off = { kind: 'spindle', turn: 'off', rpm: 0 }
    t.bridge.handle('run.console.send', (a) =>
      (a as { effects?: unknown }).effects === undefined
        ? refuse('consoleConfirm', 'confirm', [off])
        : ok({ line: 'M5', replies: ['ok'] }),
    )
    await t.type('m5{Enter}')
    await waitFor(() => expect(t.log).toHaveTextContent('M5'))
    expect(t.sent().at(-1)).toEqual({ line: 'm5', effects: [off] })
  })

  it('a move: named with feed and code; Hold, Resume and Stop while it runs', async () => {
    const e = {
      kind: 'move' as const,
      code: 'G1' as const,
      from: [-110, 0, 0] as const,
      to: [-60, 0, 0] as const,
      offset: [-120, 0, 0] as const,
      feed: 600,
    }
    expect(effectText({ ...e, spindleOff: true }, 'mm')).toBe(
      'X 10.000 → 60.000 · G1 · F 600 · spindle off',
    )
    expect(effectText({ ...e, code: 'jog' }, 'mm')).toBe('X 10.000 → 60.000 · $J · F 600')
    const t = await open()
    t.bridge.handle('run.console.send', () => ok({ line: '!', replies: [] }))
    t.bridge.handle('run.machine.jogCancel', () => ok({}))
    t.machine.push({ state: 'Run', console: true })
    const at = within(t.panel).getByRole('group', { name: 'Waiting for the machine' })
    await t.user.click(within(at).getByRole('button', { name: 'Hold' }))
    expect(t.sent().at(-1)).toEqual({ line: '!' })
    t.machine.push({ state: 'Hold:0', console: true })
    await t.user.click(await within(at).findByRole('button', { name: 'Resume' }))
    expect(t.sent().at(-1)).toEqual({ line: '~' })
    await t.user.click(within(at).getByRole('button', { name: 'Stop' }))
    expect(t.callsOf('run.machine.jogCancel')).toHaveLength(1)
    await expectNoAxeViolations()
  })
})
