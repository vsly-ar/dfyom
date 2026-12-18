// @module-tag heavy
// DF234 LZ6: the laser's passes in Plan's workbench and the laser file in the export dialog,
// against the fake bridge bound to a real project (core laser fixture); axe on each state.
// Docs: docs/modes/laser-passes.md, docs/architecture/grbl.md#split-files
import { screen, waitFor, within } from '@testing-library/react'
import type { ReactNode } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { laserWorkPlan } from '../../../../../core/plan/laser-marks.fixture'
import type { CallReply } from '../../../../../shared/preload-api'
import { App } from '../../../App'
import { createShell, ShellProvider } from '../../../shell/ShellContext'
import { createFakeBridge } from '../../../test/bridge'
import { untipped } from '../../../test/help-coverage'
import { openDockTab, planDock, typeInDock } from '../../../test/inspector'
import { expectNoAxeViolations, renderUi } from '../../../test/render'

vi.mock('@react-three/fiber', () => ({
  Canvas: ({ children: _c, ...rest }: { children: ReactNode; 'data-testid'?: string }) => (
    <div data-testid={rest['data-testid']} />
  ),
}))
vi.mock('../../../viewport/Scene', () => ({
  Scene: () => null,
  CameraControlsImpl: { ACTION: { NONE: 0, ROTATE: 1, TRUCK: 2, DOLLY: 16 } },
}))

async function renderLaser(
  opts: Parameters<typeof laserWorkPlan>[0] = {},
  prepare?: (p: Awaited<ReturnType<typeof laserWorkPlan>>) => Promise<unknown>,
) {
  const p = await laserWorkPlan(opts)
  await prepare?.(p)
  const bridge = createFakeBridge()
  bridge.bind(p.s.d)
  const shell = createShell(bridge)
  shell.ui.getState().setMode('plan')
  const r = renderUi(
    <ShellProvider shell={shell}>
      <App />
    </ShellProvider>,
  )
  await r.user.click(screen.getByRole('button', { name: 'Inspector' }))
  const nav = () => screen.getByRole('navigation', { name: 'Navigator' })
  const select = async (name: string) => {
    const row = await waitFor(() => {
      const found = within(nav())
        .getAllByRole('button')
        .find((b) => (b.textContent ?? '').startsWith(name))
      expect(found).toBeDefined()
      return found!
    })
    await r.user.click(row)
    await screen.findByRole('heading', { name })
  }
  const types = (design: string) =>
    p
      .plan()
      .setups.flatMap((s) => s.passes)
      .filter((x) => x.targets.some((t) => t.op === p.op[design]))
      .map((x) => `${x.type}${x.enabled ? '' : ' off'}`)
  const add = async (name: string) => {
    screen.getByRole('button', { name: 'Add pass' }).focus()
    await r.user.keyboard('{Enter}')
    await r.user.click(await screen.findByRole('menuitem', { name: new RegExp(`^${name}`) }))
  }
  return { ...r, p, bridge, nav, select, types, add }
}

describe('laser passes in the workbench (DF234 LZ6)', () => {
  it('a laser line: added, the cut off, its preset chosen; only the passes are left', async () => {
    const t = await renderLaser()
    await t.select('Line 1')
    await openDockTab('Passes')
    await t.add('Laser line')
    await waitFor(() => expect(t.types('line1')).toEqual(['engrave off', 'laserLine']))
    // DF893 PR8: the operation editor keeps the passes alone: no feeds, no presets (no tool)
    const dock = planDock()
    await waitFor(() =>
      expect(within(dock).queryByRole('region', { name: 'Feeds and speeds' })).toBeNull(),
    )
    expect(within(dock).queryByRole('region', { name: 'Presets' })).toBeNull()
    expect(within(dock).getByRole('region', { name: 'Passes' })).toBeInTheDocument()
    ;(await screen.findByRole('combobox', { name: 'Laser preset' })).focus()
    await t.user.keyboard('{Enter}')
    await t.user.click(await screen.findByRole('option', { name: 'Marks' }))
    await waitFor(() =>
      expect(
        t.p
          .plan()
          .setups.flatMap((s) => s.passes)
          .find((x) => x.type === 'laserLine')!.params,
      ).toMatchObject({ laserPreset: 'Marks' }),
    )
    expect(untipped(within(dock).getByRole('region', { name: 'Laser line' })).missing).toEqual([])
    await expectNoAxeViolations()
  })

  it('a laser fill: its hatch is entered; the pocket keeps its cut', async () => {
    const t = await renderLaser()
    await t.select('Pocket 1')
    await openDockTab('Passes')
    await t.add('Laser fill')
    await waitFor(() => expect(t.types('pocket1')).toContain('laserFill'))
    expect(t.types('pocket1')).toContain('clear')
    const dock = planDock()
    await t.user.click(
      await within(within(dock).getByRole('list', { name: 'Passes of the operation' })).findByRole(
        'button',
        { name: /^Laser fill/ },
      ),
    )
    const interval = await within(dock).findByLabelText('Line interval', { selector: 'input' })
    await typeInDock(t.user, interval, '{Control>}a{/Control}0.4{Enter}')
    await waitFor(() =>
      expect(
        t.p
          .plan()
          .setups.flatMap((s) => s.passes)
          .find((x) => x.type === 'laserFill')!.params,
      ).toMatchObject({ lineInterval: { source: '0.4' } }),
    )
    expect(untipped(within(dock).getByRole('region', { name: 'Laser fill' })).missing).toEqual([])
    await expectNoAxeViolations()
  })

  it('is not offered without a laser head', async () => {
    const t = await renderLaser({ laser: null })
    await t.select('Pocket 1')
    await openDockTab('Passes')
    screen.getByRole('button', { name: 'Add pass' }).focus()
    await t.user.keyboard('{Enter}')
    await screen.findByRole('menu', { name: 'Add pass' })
    expect(screen.queryByRole('menuitem', { name: /^Laser/ })).toBeNull()
  })
})

describe('export with laser work (DF792)', () => {
  it('asks before replacing a laser file, then shows both files and what to send', async () => {
    const t = await renderLaser({}, (p) =>
      p.passes('line1', { type: 'laserLine', params: { laserPreset: 'Marks' } }),
    )
    t.bridge.setFileChoice({ export: '/out/lid.nc', existing: ['/out/lid-laser.nc'] })
    t.bridge.handle('plan.export', (): CallReply => ({
      ok: true,
      revision: 0,
      value: {
        filePath: '/out/lid.nc',
        setupId: t.p.topId,
        lines: 120,
        stats: { estimatedSeconds: 60, toolChanges: 1 },
        warnings: [],
        softLimitChecked: false,
        regenerated: [],
        laserFile: {
          filePath: '/out/lid-laser.nc',
          lines: 30,
          stats: { estimatedSeconds: 45 },
          sendBefore: ['$32=1', '$30=1000', '$31=0'],
          sendAfter: ['$30=24000', '$31=0', '$32=0'],
        },
      },
    }))
    const exports = () => t.bridge.calls.filter((c) => c.name === 'plan.export')
    await t.select('Line 1')
    const button = () => screen.getAllByRole('button', { name: /^Export/ }).at(-1)!
    await t.user.click(button())
    const ask = await screen.findByRole('alertdialog', { name: 'Replace 1 file?' })
    expect(within(ask).getByRole('list', { name: 'Files to replace' })).toHaveTextContent(
      'lid-laser.nc',
    )
    expect(exports()).toHaveLength(0)
    await t.user.click(within(ask).getByRole('button', { name: 'Cancel' }))
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
    expect(exports()).toHaveLength(0)

    await t.user.click(button())
    await t.user.click(
      within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Replace' }),
    )
    const laser = await screen.findByRole('region', { name: 'Laser file' })
    expect(laser).toHaveTextContent('lid-laser.nc')
    expect(laser).toHaveTextContent('30 lines')
    expect(laser).toHaveTextContent('$32=1')
    expect(laser).toHaveTextContent('$32=0')
    expect(exports()).toHaveLength(1)
    expect(untipped(screen.getByRole('dialog')).missing).toEqual([])
    await expectNoAxeViolations()
  })
})
