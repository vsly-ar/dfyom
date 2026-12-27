// DRO: the live inputs line (DF173 G5). Doc: docs/conventions/ui.md#run-mode-safety-ui
import { screen, within } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { closedStatus, type RunStatus } from '../../../../core/run/service'
import { createShell, ShellProvider } from '../../shell/ShellContext'
import { createFakeBridge } from '../../test/bridge'
import { expectNoAxeViolations, renderUi } from '../../test/render'
import { Dro } from './Dro'

const open = (patch: Partial<RunStatus> = {}): RunStatus => ({
  ...closedStatus(),
  connection: { state: 'open', target: 'virtual', timeScale: 10 },
  state: 'Idle',
  homed: true,
  ...patch,
})

const renderDro = (status: RunStatus) =>
  renderUi(
    <ShellProvider shell={createShell(createFakeBridge())}>
      <Dro status={status} units="mm" />
    </ShellProvider>,
  )

describe('Dro inputs line (DF173 G5)', () => {
  it('lists every input while connected and lights the active ones', async () => {
    renderDro(open({ pins: 'XP' }))
    const list = screen.getByRole('list', { name: 'Inputs' })
    const items = within(list).getAllByRole('listitem')
    expect(items.map((li) => li.textContent)).toEqual([
      'X X limit switch: active',
      'Y Y limit switch: off',
      'Z Z limit switch: off',
      'Probe Probe: active',
      'Door Safety door: off',
      'Hold Feed hold button: off',
      'Reset Reset / emergency stop: off',
      'Start Cycle start button: off',
    ])
    expect(items[0]).toHaveAttribute('data-on')
    expect(items[1]).not.toHaveAttribute('data-on')
    await expectNoAxeViolations()
  })

  it('is absent while disconnected', () => {
    renderDro(closedStatus())
    expect(screen.queryByRole('list', { name: 'Inputs' })).toBeNull()
  })
})
