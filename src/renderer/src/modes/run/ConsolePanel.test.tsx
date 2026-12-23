// DF1205: Run's Console tab: the log, the effects over the input and their second Enter, history,
// pasted lines, the app's own lines, and when the field is off. Doc: docs/modes/run-console.md#ui
import { act, screen, waitFor, within } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import type { AppErrorData } from '../../../../shared/errors/app-error'
import type { CallReply } from '../../../../shared/preload-api'
import { expectNoAxeViolations } from '../../test/render'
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

async function open() {
  const t = await renderRun()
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
})
