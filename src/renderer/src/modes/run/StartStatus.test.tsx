// DF1665: the status beside Start in the windows that start a run.
// Doc: docs/modes/run.md#the-status-beside-start-df1665
import { act, renderHook, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { expectNoAxeViolations } from '../../test/render'
import { connectAndHome, ok, renderRun } from './run-mode.fixture'
import { runStoreOf } from './run-store'
import type { StartStatus } from './start-status'
import { BUSY_AFTER_MS, BUSY_AT_LEAST_MS, useStartStatus } from './StartStatus'

const BUSY: StartStatus = { kind: 'busy', what: 'Program' }
const READY: StartStatus = { kind: 'ready' }
const REFUSED: StartStatus = { kind: 'refusal', refusal: { label: 'Alarm', tone: 'danger' } }

describe('the delays of the busy state', () => {
  afterEach(() => vi.useRealTimers())
  const hook = (first: StartStatus) => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
    const h = renderHook(({ s }) => useStartStatus(s, true), { initialProps: { s: first } })
    return {
      now: () => [h.result.current.status.kind, h.result.current.busyShown],
      to: (s: StartStatus) => h.rerender({ s }),
      pass: (ms: number) => act(() => void vi.advanceTimersByTime(ms)),
    }
  }

  it('a short check shows no spinner, and Ready comes at once', () => {
    const h = hook(BUSY)
    h.pass(BUSY_AFTER_MS - 1)
    expect(h.now()).toEqual(['busy', false])
    h.to(READY)
    expect(h.now()).toEqual(['ready', false])
    h.pass(1000)
    expect(h.now()).toEqual(['ready', false])
  })

  it('a longer one stays for a moment; a refusal does not wait for it', () => {
    const h = hook(BUSY)
    h.pass(BUSY_AFTER_MS)
    expect(h.now()).toEqual(['busy', true])
    h.to(READY)
    h.pass(BUSY_AT_LEAST_MS - 1)
    expect(h.now()).toEqual(['busy', true])
    h.pass(1)
    expect(h.now()).toEqual(['ready', false])
    h.to(BUSY)
    h.pass(BUSY_AFTER_MS)
    h.to(REFUSED)
    expect(h.now()).toEqual(['refusal', false])
  })
})

it('"Start run?" says that it checks while the check runs, then Ready', async () => {
  const t = await renderRun()
  await connectAndHome(t)
  t.machine.push({ state: 'Idle', workZero: [1, 1, 1] })
  let answer = (_: unknown): void => {}
  t.bridge.handle('run.job.check', () => new Promise((r) => (answer = r)) as never)
  await t.user.click(screen.getByRole('button', { name: 'Inspector' }))
  const inspector = screen.getByRole('complementary', { name: 'Inspector' })
  await t.user.click(within(inspector).getByRole('button', { name: 'Start run' }))
  const d = await screen.findByRole('dialog')
  const status = () => d.querySelector('[data-start-status]')!
  const start = within(d).getByRole('button', { name: 'Start simulation' })
  await waitFor(() => expect(start).toHaveTextContent('Checking…'))
  expect(start).toBeDisabled()
  expect(start).toHaveAccessibleDescription('Program and travel')
  expect(status()).toHaveAttribute('data-start-status', 'busy')
  await expectNoAxeViolations()
  act(() => answer(ok({ findings: [] })))
  await waitFor(() => expect(status()).toHaveAttribute('data-start-status', 'ready'))
  expect(start).toBeEnabled()
  expect(status()).toHaveTextContent('Ready')
})

describe('the setup change', () => {
  const setupChange = async () => {
    const t = await renderRun({ bottom: true })
    t.bridge.handle('plan.warning.list', () =>
      ok({ warnings: [], pendingApply: false, zRefs: [], links: [], alignment: [] }),
    )
    await connectAndHome(t)
    return t
  }
  const open = async (t: Awaited<ReturnType<typeof renderRun>>) => {
    act(() => runStoreOf(t.bridge).getState().openSetupChange(t.plan().id, t.plan().setups[1]!.id))
    return screen.findByRole('dialog', { name: 'Setup change: setup 2, Top' })
  }
  const status = (d: HTMLElement) => d.querySelector('[data-start-status]')!

  it('asks for the zero first, then refuses a program outside the travel', async () => {
    const t = await setupChange()
    t.machine.findings = [
      { rule: 'softLimit', params: { axis: 'x', value: -230, limit: -200, line: 12 } },
    ]
    const d = await open(t)
    const start = within(d).getByRole('button', { name: /^Start (cutting )?setup 2/ })
    await waitFor(() => expect(status(d)).toHaveAttribute('data-start-status', 'question'))
    await t.user.click(within(d).getByRole('button', { name: 'Work zero right?' }))
    expect(d.querySelector('[data-asked="zero"]')).toHaveFocus()
    expect(start).toBeDisabled()
    await t.user.click(within(d).getByRole('checkbox', { name: 'Already right for this setup' }))
    await waitFor(() => expect(status(d)).toHaveAttribute('data-start-status', 'refusal'))
    expect(start).toBeDisabled()
    // the click leads to the reason in the window
    await t.user.click(within(status(d) as HTMLElement).getByRole('button'))
    expect(document.activeElement).toHaveAttribute('id', start.getAttribute('aria-describedby'))
    await expectNoAxeViolations()
  })

  it('says Ready when all is well, and takes it back in an alarm', async () => {
    const t = await setupChange()
    const d = await open(t)
    await t.user.click(within(d).getByRole('checkbox', { name: 'Already right for this setup' }))
    await waitFor(() => expect(status(d)).toHaveTextContent('Ready'))
    expect(within(d).getByRole('button', { name: /^Start (cutting )?setup 2/ })).toBeEnabled()
    t.machine.push({ state: 'Alarm', homed: false })
    await waitFor(() => expect(status(d)).toHaveAttribute('data-start-status', 'refusal'))
  })
})

it('the tool change: the button is the answer to the open Z zero, so it stays on', async () => {
  const t = await renderRun()
  await connectAndHome(t)
  t.machine.push(
    t.machine.job('toolChange', { toolChange: { n: 2, name: 'Drill 6' }, zUnset: 'tool' }),
  )
  const d = await screen.findByRole('dialog', { name: 'Tool change 2' })
  const status = d.querySelector('[data-start-status]')!
  expect(status).toHaveAttribute('data-start-status', 'question')
  expect(status).toHaveTextContent('Set Z zero')
  expect(within(d).getByRole('button', { name: 'Z is already right' })).toBeEnabled()
})
