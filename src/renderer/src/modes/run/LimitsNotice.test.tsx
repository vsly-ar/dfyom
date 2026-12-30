// DF1680: soft and hard limits left off by a calibration, under the connection, with the way out.
// Doc: docs/modes/run.md#limits-left-off-df1680
import { screen, within } from '@testing-library/react'
import { expect, it } from 'vitest'
import { expectNoAxeViolations } from '../../test/render'
import { connectAndHome, ok, renderRun } from './run-mode.fixture'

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
