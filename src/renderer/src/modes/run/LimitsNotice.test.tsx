// DF1680: soft and hard limits left off by a calibration, under the connection, with the way out.
// Doc: docs/modes/run.md#limits-left-off-df1680
import { screen, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { expectNoAxeViolations } from '../../test/render'
import { ALERT_CLICK_MS } from './alert-room'
import { libraryDiffOf } from './LibraryDiffers'
import { connectAndHome, ok, renderRun } from './run-mode.fixture'

afterEach(() => vi.restoreAllMocks())

it('says the limits are off, blocks the start, and writes or keeps them', async () => {
  const t = await renderRun()
  await connectAndHome(t)
  t.bridge.handle('run.workArea.restoreSettings', () => ok({ lines: [] }))
  t.machine.push({ state: 'Idle', workZero: [1, 1, 1] })
  await t.user.click(screen.getByRole('button', { name: 'Inspector' }))
  const inspector = screen.getByRole('complementary', { name: 'Inspector' })
  await t.user.click(within(inspector).getByRole('button', { name: 'Start run' }))
  const dialog = await screen.findByRole('dialog')
  t.machine.push({
    pendingRestore: {
      settings: { '20': 1, '21': 1 },
      lines: ['$20=1', '$21=1'],
      at: '2026-12-30T10:00:00Z',
    },
  })
  expect(dialog).toHaveTextContent('Soft and hard limits are off after a work area calibration')
  await t.user.keyboard('{Escape}')
  const alert = await within(t.nav()).findByRole('alert')
  expect(alert).toHaveTextContent('Limits still off')
  expect(alert).toHaveTextContent('$20=1 · $21=1')
  await t.user.click(within(alert).getByRole('button', { name: 'Restore' }))
  await t.user.click(within(alert).getByRole('button', { name: 'Keep off' }))
  expect(t.callsOf('run.workArea.restoreSettings')).toEqual([{ keep: false }, { keep: true }])
  await expectNoAxeViolations(t.container)
})

it('says which limits were on before, turns them on or keeps them off (DF1682)', async () => {
  const t = await renderRun()
  await connectAndHome(t)
  t.bridge.handle('run.workArea.restoreSettings', () => ok({ lines: [] }))
  t.bridge.handle('run.settings.write', () =>
    ok({
      results: [
        { n: 20, to: 1, status: 'error', error: { code: 10, text: 'needs homing' } },
        { n: 21, to: 1, status: 'written' },
      ],
      warnings: [],
    }),
  )
  t.machine.push({ state: 'Idle', limitsOff: { settings: { '20': 1, '21': 1 } } })
  const alert = (await within(t.nav()).findByText('Limits are off')).closest<HTMLElement>(
    '[role=alert]',
  )!
  expect(alert).toHaveTextContent('Soft limits ($20) · Hard limits ($21)')
  expect(t.callsOf('run.settings.write')).toEqual([])
  // the pointer is still at Home: a click in the first second is dropped (alert-room.ts)
  const now = performance.now()
  vi.spyOn(performance, 'now').mockReturnValue(now + ALERT_CLICK_MS + 1)
  await t.user.click(within(alert).getByRole('button', { name: 'Turn on' }))
  expect(t.callsOf('run.settings.write')).toEqual([
    {
      changes: [
        { n: 20, value: 1 },
        { n: 21, value: 1 },
      ],
    },
  ])
  expect(alert).toHaveTextContent('$20=1 was not written: needs homing')
  expect(alert).not.toHaveTextContent('$21=1 was not written')
  await t.user.click(within(alert).getByRole('button', { name: 'Keep off' }))
  expect(t.callsOf('run.workArea.restoreSettings')).toEqual([{ keep: true }])
  await expectNoAxeViolations(t.container)
})

it.each([null, 'on'])(
  'Update never stores soft limits as off without its line (from %s)',
  (from) => {
    const travel = { setting: '$130', field: 'travel.x', from: '300', to: '304' }
    const diff = libraryDiffOf(
      [travel, { setting: '$20', field: 'softLimits', from, to: 'off' }],
      '',
    )
    expect(diff?.accept).toEqual(['$130', '$20'])
    expect(diff?.lines[1]).toMatch(/^Soft limits \(\$20\): .*on.* → off$/)
    expect(libraryDiffOf([travel], '')?.accept).toEqual(['$130'])
  },
)
