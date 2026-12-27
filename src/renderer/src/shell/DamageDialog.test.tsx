import { act, screen, waitFor, within } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { createFakeBridge, type FakeBridge } from '../test/bridge'
import { App } from '../App'
import { expectNoAxeViolations, renderUi } from '../test/render'
import { createShell, ShellProvider } from './ShellContext'

function renderApp(bridge: FakeBridge) {
  const shell = createShell(bridge)
  return renderUi(
    <ShellProvider shell={shell}>
      <App />
    </ShellProvider>,
  )
}

describe('DamageDialog (EX5, EX12)', () => {
  it('names what was lost and where the file is kept, and closes in every window', async () => {
    const bridge = createFakeBridge()
    bridge.emitDamage([
      {
        kind: 'settings',
        file: '/data/settings.damaged-1a2b3c4d.json',
        dropped: [{ field: 'theme' }, { field: 'bedMaps', entries: 2 }],
      },
    ])
    const { user } = renderApp(bridge)
    const name = 'Some saved data could not be read'
    const dialog = await screen.findByRole('dialog', { name })
    expect(dialog).toHaveTextContent('Lost: theme, bed maps (2 entries). The rest is unchanged.')
    expect(dialog).toHaveTextContent('Kept as settings.damaged-1a2b3c4d.json')
    await expectNoAxeViolations()
    await user.click(within(dialog).getByRole('button', { name: 'OK' }))
    await waitFor(() => expect(screen.queryByRole('dialog', { name })).toBeNull())
    expect(await bridge.damage.list()).toEqual([])
  })

  it('opens when a record is found damaged later, and names the settings to check', async () => {
    const bridge = createFakeBridge()
    renderApp(bridge)
    await screen.findByRole('button', { name: 'New project' })
    act(() => bridge.emitDamage([{ kind: 'run' }, { kind: 'softLimits' }]))
    const dialog = await screen.findByRole('dialog', { name: 'Some saved data could not be read' })
    expect(dialog).toHaveTextContent('It cannot be continued from where it stopped.')
    expect(dialog).toHaveTextContent('Check them before you run.')
    expect(dialog).toHaveTextContent('A copy could not be kept')
    expect(within(dialog).queryByRole('button', { name: 'Show in folder' })).toBeNull()
    expect(dialog).not.toHaveTextContent('newer')
    act(() => bridge.emitDamage([{ kind: 'run', newer: true }]))
    await waitFor(() => expect(dialog).toHaveTextContent('Written by a newer DFYOM.'))
  })

  it('is not there without a notice', async () => {
    renderApp(createFakeBridge())
    await screen.findByRole('button', { name: 'New project' })
    expect(screen.queryByRole('dialog')).toBeNull()
  })
})
