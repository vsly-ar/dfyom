// QoL DF366: the Stock dialog of a new part starts from the last stock created there (`lastStock`
// app setting: its library stock, else its size and material); Create part records it.
// Doc: docs/conventions/ui.md#stock-dialog-df11df13
import { screen, waitFor, within } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import type { Dispatcher } from '../../../../core/commands/dispatcher'
import { DEFAULT_SETTINGS, type AppSettings } from '../../../../shared/settings'
import { App } from '../../App'
import { libraryMessages } from '../../messages/library'
import { createShell, ShellProvider } from '../../shell/ShellContext'
import { createFakeBridge, designDispatcher } from '../../test/bridge'
import { expectNoAxeViolations, renderUi } from '../../test/render'

async function openStock(
  lastStock: (stockId: string) => AppSettings['lastStock'],
  material = { name: 'Birch plywood', class: 'sheetGood' as const },
) {
  const d: Dispatcher = await designDispatcher()
  const added = await d.dispatch(
    'library.stock.add',
    {
      values: {
        name: 'Birch ply 12',
        shape: 'block',
        length: '300',
        width: '200',
        thickness: '12',
        material,
      },
    },
    { kind: 'ui', id: 'test' },
  )
  const stockId = (added.unwrap().value as { id: string }).id
  const bridge = createFakeBridge({
    ...DEFAULT_SETTINGS,
    lastStock: lastStock(stockId),
  })
  bridge.bind(d, 'p1', { file: '/p/bracket.dfyom' })
  const r = renderUi(
    <ShellProvider shell={createShell(bridge)}>
      <App />
    </ShellProvider>,
  )
  const dialog = await screen.findByRole('dialog', { name: 'Stock' })
  return { ...r, d, bridge, dialog, stockId }
}

describe('Stock dialog memory (DF366)', () => {
  it('preselects the last library stock; Create part records it', async () => {
    const { user, dialog, bridge, stockId } = await openStock((id) => ({
      libraryItemId: id,
      units: 'mm',
      size: ['300', '200', '12'],
      material: { name: 'Birch plywood', class: 'sheetGood' },
    }))
    await waitFor(() =>
      expect(within(dialog).getByRole('combobox', { name: 'From library' })).toHaveTextContent(
        'Birch ply 12',
      ),
    )
    await user.click(within(dialog).getByRole('button', { name: 'Create part' }))
    await waitFor(() =>
      expect(bridge.settingsPatches).toContainEqual({
        lastStock: expect.objectContaining({ libraryItemId: stockId, size: ['300', '200', '12'] }),
      }),
    )
  })

  it('without the library stock, starts from the last size and material', async () => {
    const { dialog } = await openStock(() => ({
      units: 'mm',
      size: ['150', '90', '18'],
      material: { name: 'Walnut', class: 'hardwood' },
    }))
    expect(within(dialog).getByRole('combobox', { name: 'From library' })).toHaveTextContent(
      'Not selected',
    )
    expect(within(dialog).getByRole('combobox', { name: 'Length (X)' })).toHaveValue('150')
    expect(within(dialog).getByRole('combobox', { name: 'Thickness (Z)' })).toHaveValue('18')
    expect(within(dialog).getByRole('textbox', { name: 'Material name' })).toHaveValue('Walnut')
  })

  it('without a remembered stock, follows the library\u2019s most used material (DF358)', async () => {
    const { dialog } = await openStock(() => null, { name: 'MDF', class: 'sheetGood' as const })
    await waitFor(() =>
      expect(within(dialog).getByRole('textbox', { name: 'Material name' })).toHaveValue('MDF'),
    )
    expect(within(dialog).getByRole('combobox', { name: 'Length (X)' })).toHaveValue('100')
  })
})

// docs/architecture/library.md#flatness-df1132
describe('Stock dialog: Flatness (DF1132)', () => {
  const pick = async (
    user: Awaited<ReturnType<typeof openStock>>['user'],
    dialog: HTMLElement,
    option: string,
  ) => {
    await user.click(within(dialog).getByRole('combobox', { name: 'Flatness' }))
    await user.click(await screen.findByRole('option', { name: option }))
  }
  const calls = (bridge: Awaited<ReturnType<typeof openStock>>['bridge'], name: string) =>
    bridge.calls.filter((c) => c.name === name).map((c) => c.args)

  it('starts Not known and goes with a new part; a library stock keeps its name', async () => {
    const { user, dialog, bridge } = await openStock((id) => ({
      libraryItemId: id,
      units: 'mm',
      size: ['300', '200', '12'],
      material: { name: 'Birch plywood', class: 'sheetGood' },
    }))
    const flatness = within(dialog).getByRole('combobox', { name: 'Flatness' })
    expect(flatness).toHaveTextContent('Not known')
    await waitFor(() =>
      expect(within(dialog).getByRole('combobox', { name: 'From library' })).toHaveTextContent(
        'Birch ply 12',
      ),
    )
    await pick(user, dialog, 'Uneven, over 0.5 mm')
    await expectNoAxeViolations(dialog)
    await user.click(within(dialog).getByRole('button', { name: 'Create part' }))
    await waitFor(() => expect(calls(bridge, 'design.part.add')).toHaveLength(1))
    expect(calls(bridge, 'design.part.add')[0]).toMatchObject({
      stock: { name: 'Birch ply 12', flatness: 'uneven' },
    })
    // the next part's piece is another one: not remembered
    await waitFor(() => expect(bridge.settingsPatches.length).toBeGreaterThan(0))
    expect(JSON.stringify(bridge.settingsPatches)).not.toContain('flatness')

    // changed on the part: the flatness alone is sent, so the plate stays the same one
    const navigator = screen.getByRole('navigation', { name: 'Navigator' })
    await user.click(await within(navigator).findByRole('button', { name: /^Stock: 300/ }))
    const again = await screen.findByRole('dialog', { name: 'Stock' })
    expect(within(again).getByRole('combobox', { name: 'Flatness' })).toHaveTextContent(
      'Uneven, over 0.5 mm',
    )
    await pick(user, again, 'Not known')
    await user.click(within(again).getByRole('button', { name: 'Update stock' }))
    await waitFor(() => expect(calls(bridge, 'design.part.update')).toHaveLength(1))
    expect(calls(bridge, 'design.part.update')[0]).toMatchObject({
      stock: { flatness: 'unknown' },
    })
    expect(
      Object.keys((calls(bridge, 'design.part.update')[0] as { stock: object }).stock),
    ).toEqual(['flatness'])
  })

  it('reads in the project’s units', () => {
    const { flatnessOption } = libraryMessages.stock
    expect(
      (['0.05', '0.1', '0.2', '0.5', 'uneven'] as const).map((f) => flatnessOption(f, 'inch')),
    ).toEqual([
      'Within 0.002"',
      'Within 0.004"',
      'Within 0.008"',
      'Within 0.02"',
      'Uneven, over 0.02"',
    ])
    expect(flatnessOption('0.05', 'mm')).toBe('Within 0.05 mm')
  })
})
