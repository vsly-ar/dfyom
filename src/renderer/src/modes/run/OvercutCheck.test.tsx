// @module-tag heavy
// Start run? of a program that cuts into the part: the overcut with its place, and Continue anyway
// for one start (run-mode.fixture.tsx). Doc: docs/architecture/stock-model.md#continue-anyway
import { screen, waitFor, within } from '@testing-library/react'
import { expect, it } from 'vitest'
import { expectNoAxeViolations } from '../../test/render'
import { connectAndHome, ok, renderRun } from './run-mode.fixture'

const overcut = (x: number) => ({
  code: 'plan.overcut',
  severity: 'error',
  message: 'cuts into the part',
  rule: 'part',
  params: {
    setupId: 's',
    into: 2,
    depth: 2,
    width: 6,
    area: 40,
    x,
    y: 8,
    z: -5,
    count: 1,
    wall: 0,
  },
})

it('Start waits for Continue anyway, asked at every opening and for other overcuts', async () => {
  const t = await renderRun()
  await connectAndHome(t)
  let x = 12
  t.bridge.handle('run.job.check', () => ok({ findings: [], warnings: [overcut(x)] }))
  t.machine.push({ state: 'Idle', workZero: [1, 1, 1] })
  await t.user.click(screen.getByRole('button', { name: 'Inspector' }))
  const inspector = screen.getByRole('complementary', { name: 'Inspector' })
  const open = async () => {
    await t.user.click(within(inspector).getByRole('button', { name: 'Start run' }))
    const dialog = await screen.findByRole('dialog')
    const group = await within(dialog).findByRole('region', { name: 'Cuts into the part' })
    return {
      dialog,
      group,
      tick: within(group).getByRole('checkbox', { name: 'Continue anyway' }),
      start: within(dialog).getByRole('button', { name: 'Start simulation' }),
    }
  }
  const first = await open()
  expect(first.group).toHaveTextContent('2.00 mm too deep into the part at X 12.00 mm')
  expect(first.start).toBeDisabled()
  expect(first.dialog).toHaveTextContent('Fix the overcut or tick Continue anyway')
  await t.user.click(first.tick)
  await waitFor(() => expect(first.start).toBeEnabled())
  await expectNoAxeViolations(first.dialog)
  // another overcut is another question
  x = 30
  t.machine.push({ workZero: [2, 1, 1] })
  await waitFor(() => expect(first.dialog).toHaveTextContent('at X 30.00 mm'))
  expect(first.start).toBeDisabled()
  await t.user.keyboard('{Escape}')
  const again = await open()
  expect(again.tick).not.toBeChecked()
  await t.user.click(again.tick)
  await waitFor(() => expect(again.start).toBeEnabled())
  await t.user.click(again.start)
  await waitFor(() => expect(t.callsOf('run.job.start')).toMatchObject([{ acceptOvercut: true }]))
})
