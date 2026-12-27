// Help → About DFYOM (DF960): version and licence, the way to the Open-source licences; axe.
// Doc: docs/conventions/ui.md#about-dfyom-df960
import { act, screen, waitFor, within } from '@testing-library/react'
import type { ReactNode } from 'react'
import { expect, it, vi } from 'vitest'
import { license } from '../../../../package.json'
import { App } from '../App'
import { createFakeBridge } from '../test/bridge'
import { expectNoAxeViolations, renderUi } from '../test/render'
import { APP_NAME } from '../../../shared/identity'
import { createShell, ShellProvider } from './ShellContext'

vi.mock('@react-three/fiber', () => ({
  Canvas: ({ children: _c, ...rest }: { children: ReactNode; 'data-testid'?: string }) => (
    <div data-testid={rest['data-testid']} />
  ),
}))
vi.mock('../viewport/Scene', () => ({
  Scene: () => null,
  CameraControlsImpl: { ACTION: { NONE: 0, ROTATE: 1, TRUCK: 2, DOLLY: 16 } },
}))

it('About DFYOM shows the version and licence, opens the licences window and closes', async () => {
  const bridge = createFakeBridge()
  bridge.handle('project.recovery.list', () => ({
    ok: true,
    value: { projects: [] },
    revision: 0,
  }))
  const { user } = renderUi(
    <ShellProvider shell={createShell(bridge)}>
      <App />
    </ShellProvider>,
  )
  await screen.findByRole('heading', { name: 'No project open' })
  act(() => bridge.emitMenu('help.about'))
  const dialog = await screen.findByRole('dialog', { name: `About ${APP_NAME}` })
  expect(
    within(dialog)
      .getAllByRole('definition')
      .map((d) => d.textContent),
  ).toEqual(['1.2.3', license])
  // Enter right after opening presses nothing
  expect(dialog).toHaveFocus()
  await expectNoAxeViolations()

  await user.click(within(dialog).getByRole('button', { name: 'Open-source licences' }))
  expect(bridge.licencesOpens.count).toBe(1)
  expect(dialog).toBeInTheDocument()

  await user.click(within(dialog).getByRole('button', { name: 'Close' }))
  await waitFor(() =>
    expect(screen.queryByRole('dialog', { name: `About ${APP_NAME}` })).not.toBeInTheDocument(),
  )
})
