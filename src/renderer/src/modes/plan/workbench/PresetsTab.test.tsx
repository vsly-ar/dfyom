// @module-tag heavy
// The Presets tab (v0.7 PW12) against the fake bridge bound to a real project runtime: the shown
// pass's ranked presets (provenance and match chips), Apply sends the pass's `feeds.preset`, the
// applied row, Save as preset… adds a library item (Mine), editing it in the library shows Preset
// changed with Update, an unreadable library file is counted; tips on every control; axe.
// Doc: docs/plans/proposal-plan-workbench.md#implementation-pw12
import { screen, waitFor, within } from '@testing-library/react'
import type { ReactNode } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { opsOf, planSetup } from '../../../../../core/plan/plan.fixture'
import { operationPasses } from '../../../../../core/plan/passes/persisted'
import { App } from '../../../App'
import { createShell, ShellProvider } from '../../../shell/ShellContext'
import { createFakeBridge } from '../../../test/bridge'
import { untipped } from '../../../test/help-coverage'
import { openDockTab, typeInDock } from '../../../test/inspector'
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

async function renderPresets() {
  const s = await planSetup()
  const planId = await s.create({ machineLibraryItemId: s.machineId })
  const bridge = createFakeBridge()
  bridge.bind(s.d)
  // the library's writes pushed as library.onChanged (the Presets tab reads again)
  s.library.subscribe(bridge.emitLibraryChange)
  const shell = createShell(bridge)
  shell.ui.getState().setMode('plan')
  const r = renderUi(
    <ShellProvider shell={shell}>
      <App />
    </ShellProvider>,
  )
  const nav = () => screen.getByRole('navigation', { name: 'Navigator' })
  const rows = () =>
    within(nav())
      .getByRole('list', { name: 'Plan operations in machining order' })
      .querySelectorAll(':scope > li > button')
  await waitFor(() => expect(rows().length).toBeGreaterThan(0))
  await r.user.click([...rows()].find((b) => (b.textContent ?? '').startsWith('Pocket 1'))!)
  const tab = await openDockTab('Presets')
  const pocket = () => opsOf(s.plan(planId)).find((o) => o.designOperationIds[0] === 'pocket1')!
  const clear = () => operationPasses(s.plan(planId), pocket()).find((p) => p.type === 'clear')!
  return { ...r, s, planId, bridge, tab, pocket, clear }
}

describe('Presets tab in the Plan dock (PW12)', () => {
  it('ranks, applies, saves as preset, and shows Preset changed with Update', async () => {
    const t = await renderPresets()
    const list = await within(t.tab).findByRole('list', { name: 'Clearing presets' })
    expect(within(list).getAllByRole('listitem').length).toBeLessThanOrEqual(8)
    expect(within(list).getAllByText('Built-in').length).toBeGreaterThan(0)
    // DF307: the Tool preset select comes first, apart; the list holds pass presets of the
    // pass's own type (no tool rows, no Profile preset on a Clearing pass until More)
    const select = within(t.tab).getByRole('combobox', { name: 'Tool preset' })
    expect(select.compareDocumentPosition(list) & Node.DOCUMENT_POSITION_FOLLOWING).not.toBe(0)
    expect(within(list).queryByText('Tool')).toBeNull()
    expect(within(list).queryByText(/^Profile/)).toBeNull()
    await expectNoAxeViolations()
    expect(untipped(t.tab).missing).toEqual([])

    // Apply the first built-in: the pass's feeds.preset
    const first = within(list)
      .getAllByRole('listitem')
      .find((li) => within(li).queryByText('Built-in') !== null)!
    await t.user.click(within(first).getByRole('button', { name: /^Apply / }))
    await waitFor(() => expect(t.clear().feeds?.preset?.source).toBe('builtin'))
    const applied = await within(t.tab).findByRole('group', { name: /^Applied preset / })
    expect(within(applied).getByText('Built-in')).toBeInTheDocument()
    expect(within(t.tab).getByText('Applied')).toBeInTheDocument()

    // Save as preset…: a library item of this pass type, listed as Mine
    await t.user.click(within(t.tab).getByRole('button', { name: 'Save as preset…' }))
    const dialog = await screen.findByRole('dialog', { name: 'Save as preset' })
    expect(untipped(dialog).missing).toEqual([])
    // no sentence on screen: the description is for screen readers, the Name (i) explains it
    expect(dialog).toHaveAccessibleDescription(/ratios of the tool Ø/)
    // the Name field's (i), with More ›
    expect(
      within(dialog).getByRole('textbox', { name: 'Name' }).closest('[data-help-article]'),
    ).not.toBeNull()
    await expectNoAxeViolations()
    const name = within(dialog).getByRole('textbox', { name: 'Name' })
    await t.user.clear(name)
    await typeInDock(t.user, name, 'My clearing')
    await t.user.click(within(dialog).getByRole('button', { name: 'Save' }))
    await waitFor(() =>
      expect(t.bridge.calls.map((c) => c.name)).toContain('library.cuttingPreset.add'),
    )
    const mine = await within(t.tab).findByText('My clearing')
    const row = mine.closest('li')!
    expect(within(row).getByText('Mine')).toBeInTheDocument()

    // apply it, then save it again in the library: Preset changed, Update re-applies
    await t.user.click(within(row).getByRole('button', { name: 'Apply My clearing' }))
    await waitFor(() => expect(t.clear().feeds?.preset?.source).toBe('library'))
    const id = t.clear().feeds!.preset!.id
    const listed = (await t.s.query('library.cuttingPreset.list', {})) as {
      items: { id: string; revision: number; [k: string]: unknown }[]
    }
    const {
      id: _i,
      revision,
      updatedAt: _u,
      kind: _k,
      ...values
    } = listed.items.find((i) => i.id === id)!
    await t.s.run('library.cuttingPreset.update', {
      id,
      revision,
      values: { ...values, diameter: '6 mm', vc: (values['vc'] as number) * 0.9 },
    })
    await within(t.tab).findByText('Preset changed')
    await expectNoAxeViolations()
    await t.user.click(within(t.tab).getByRole('button', { name: 'Update' }))
    await waitFor(() => expect(t.clear().feeds?.preset?.revision).toBe(2))
    await waitFor(() => expect(within(t.tab).queryByText('Preset changed')).toBeNull())
  })

  it('counts library preset files that do not load (skipped, with its tip)', async () => {
    const t = await renderPresets()
    t.bridge.handle('library.cuttingPreset.list', () =>
      Promise.resolve({
        ok: true,
        revision: 0,
        value: {
          items: [{ id: 'preset-x', revision: 1, kind: 'cuttingPreset', name: 'Broken' }],
          errors: [{ id: 'preset-y', code: 'input.malformed', message: 'bad' }],
        },
      }),
    )
    t.bridge.emitLibraryChange({
      kind: 'cuttingPreset',
      id: 'preset-y',
      change: 'updated',
      revision: 2,
    } as never)
    await within(t.tab).findByText('2 unreadable')
    expect(within(t.tab).queryByText('Broken')).toBeNull()
    expect(within(t.tab).getByRole('button', { name: 'About 2 unreadable' })).toBeInTheDocument()
    await expectNoAxeViolations()
  })
})
