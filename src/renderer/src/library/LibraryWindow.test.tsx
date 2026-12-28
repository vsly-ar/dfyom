// @module-tag heavy
// The Library window against the fake bridge (window kind `library`) with the real app registry
// and an in-memory library: landmarks and tabs, the list (used chip, search, arrow keys), the item
// editor's draft (Unsaved, Save, Revert), the leave prompt, New / Duplicate / Remove…, a stale
// revision with Overwrite, the close request, the unit system (L5), and axe.
// Doc: docs/conventions/ui-library-window.md, docs/conventions/testing.md
import { act, screen, waitFor, within } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import type { Dispatcher } from '../../../core/commands/dispatcher'
import { Library } from '../../../core/library/library'
import type { LibraryItemDTO } from '../../../core/library/library-item'
import { createMemoryLibraryStorage } from '../../../core/library/memory-storage'
import { DEFAULT_SETTINGS } from '../../../shared/settings'
import type { CallReply, LibraryContext } from '../../../shared/preload-api'
import { App } from '../App'
import { createShell, ShellProvider } from '../shell/ShellContext'
import { createFakeBridge, designDispatcher } from '../test/bridge'
import { openInspectorGroup, openInspectorTab } from '../test/inspector'
import { expectNoAxeViolations, renderUi } from '../test/render'
import { expectTabReachesAll } from '../test/tab-order'
import { untipped } from '../test/help-coverage'

const UI = { kind: 'ui', id: 'test' } as const

const TOOL = {
  type: 'flatEndMill',
  fluteLength: '20',
  overallLength: '50',
  fluteCount: '2',
}

const ok = (value: unknown = {}): CallReply => ({ ok: true, value, revision: 0 })

async function renderLibrary(context: Partial<LibraryContext> = {}) {
  const library = (await Library.open(createMemoryLibraryStorage())).unwrap()
  const d: Dispatcher = await designDispatcher('Bracket', 'mm', { library })
  const add = async (kind: string, values: object, units = 'mm') =>
    (
      (await d.dispatch(`library.${kind}.add`, { values, units }, UI)).unwrap()
        .value as LibraryItemDTO
    ).id
  const flat6 = await add('tool', { ...TOOL, name: 'Flat 6', diameter: '6' })
  const drill = await add(
    'tool',
    {
      ...TOOL,
      name: 'Drill 1/4',
      type: 'drill',
      diameter: '1/4',
      pointAngle: '118',
      fluteLength: '1',
      overallLength: '2 1/2',
    },
    'inch',
  )
  const bridge = createFakeBridge(DEFAULT_SETTINGS, 'library')
  bridge.appScope(d, library)
  bridge.emitLibraryContext({ project: null, target: null, tab: 'tool', ...context })
  const shell = createShell(bridge)
  const r = renderUi(
    <ShellProvider shell={shell}>
      <App />
    </ShellProvider>,
  )
  const grid = () => screen.getByRole('grid', { name: 'Tools' })
  const row = (name: string | RegExp) => within(grid()).getByRole('row', { name })
  const editor = () => screen.getByRole('region', { name: 'Item editor' })
  const get = (kind: string, id: string) =>
    d.query(`library.${kind}.get`, { id }, UI).unwrap().value as LibraryItemDTO
  await within(await screen.findByRole('grid', { name: 'Tools' })).findByRole('row', {
    name: /Flat 6/,
  })
  return { ...r, d, bridge, library, flat6, drill, grid, row, editor, get, add }
}

describe('Library window', () => {
  it('first run: the empty Tools list adds the starter tools; a new stock is not aluminium (DF358)', async () => {
    const library = (await Library.open(createMemoryLibraryStorage())).unwrap()
    const d: Dispatcher = await designDispatcher('Bracket', 'mm', { library })
    const bridge = createFakeBridge(DEFAULT_SETTINGS, 'library')
    bridge.appScope(d, library)
    bridge.emitLibraryContext({ project: null, target: null, tab: 'tool' })
    const shell = createShell(bridge)
    const { user } = renderUi(
      <ShellProvider shell={shell}>
        <App />
      </ShellProvider>,
    )
    const grid = await screen.findByRole('grid', { name: 'Tools' })
    expect(await screen.findByText('No tools yet')).toBeInTheDocument()
    const starter = await screen.findByRole('button', { name: 'Add starter tools' })
    await expectNoAxeViolations()
    await user.click(starter)
    await waitFor(() =>
      expect(within(grid).getAllByRole('row', { name: /Flat|Drill|V-bit|Chamfer/ })).toHaveLength(
        4,
      ),
    )
    expect(screen.queryByRole('button', { name: 'Add starter tools' })).toBeNull()
    expect(within(grid).getByRole('row', { name: /Flat 6/ })).toBeInTheDocument()
    // no stock yet: a new one is birch plywood, not 6061
    await user.click(screen.getByRole('tab', { name: 'Stock' }))
    await user.click(await screen.findByRole('button', { name: 'New stock' }))
    const editor = screen.getByRole('region', { name: 'Item editor' })
    await waitFor(() =>
      expect(within(editor).getByRole('textbox', { name: 'Material name' })).toHaveValue(
        'Birch plywood',
      ),
    )
  })

  it('a new stock follows the library’s most used material (DF358)', async () => {
    const library = (await Library.open(createMemoryLibraryStorage())).unwrap()
    const d: Dispatcher = await designDispatcher('Bracket', 'mm', { library })
    for (const name of ['Walnut A', 'Walnut B'])
      (
        await d.dispatch(
          'library.stock.add',
          {
            values: {
              name,
              shape: 'block',
              length: '100',
              width: '60',
              thickness: '20',
              material: { name: 'Walnut', class: 'hardwood' },
            },
            units: 'mm',
          },
          UI,
        )
      ).unwrap()
    const bridge = createFakeBridge(DEFAULT_SETTINGS, 'library')
    bridge.appScope(d, library)
    bridge.emitLibraryContext({ project: null, target: null, tab: 'stock' })
    const shell = createShell(bridge)
    const { user } = renderUi(
      <ShellProvider shell={shell}>
        <App />
      </ShellProvider>,
    )
    await within(await screen.findByRole('grid', { name: 'Stock' })).findByRole('row', {
      name: /Walnut A/,
    })
    await user.click(screen.getByRole('button', { name: 'New stock' }))
    const editor = screen.getByRole('region', { name: 'Item editor' })
    await waitFor(() =>
      expect(within(editor).getByRole('textbox', { name: 'Material name' })).toHaveValue('Walnut'),
    )
  })

  it('has the landmarks, the tabs and a list of the tab’s items', async () => {
    const { user, row, editor } = await renderLibrary()
    expect(screen.getByRole('banner')).toBeInTheDocument()
    expect(screen.getByRole('navigation', { name: 'Library items' })).toBeInTheDocument()
    expect(screen.getByRole('main')).toBeInTheDocument()
    expect(document.title).toBe('Library')
    const tabs = screen.getAllByRole('tab').map((t) => t.textContent)
    expect(tabs).toEqual(['Machines', 'Tools', 'Stock', 'Workholding'])
    expect(screen.getByRole('tab', { name: 'Tools' })).toHaveAttribute('aria-selected', 'true')
    // the first item is selected; its stored source keeps its unit system (L5)
    await waitFor(() => expect(row(/Drill 1\/4/)).toHaveAttribute('aria-selected', 'true'))
    expect(row(/Drill 1\/4/)).toHaveTextContent('1/4"')
    expect(row(/Flat 6/)).toHaveTextContent('6 mm')
    expect(within(editor()).getByRole('heading', { name: 'Drill 1/4' })).toBeInTheDocument()
    expect(within(editor()).getByLabelText('Diameter', { selector: 'input' })).toHaveValue('1/4 in')
    await user.click(screen.getByRole('tab', { name: 'Machines' }))
    expect(await screen.findByRole('grid', { name: 'Machines' })).toBeInTheDocument()
    expect(screen.getByText('No machines yet')).toBeInTheDocument()
    // RL10: how to start is the label's (i)
    expect(
      screen.getByRole('button', { name: 'About No machines yet' }),
    ).toHaveAccessibleDescription('Create one with “New machine”.')
    // the editor does not ask to select an item
    expect(editor().textContent).toBe('')
    await expectNoAxeViolations()
  })

  it('searches, selects with the arrow keys and moves into the editor with Enter', async () => {
    const { user, row, grid, editor } = await renderLibrary()
    await user.type(screen.getByRole('searchbox', { name: 'Search' }), 'flat')
    expect(within(grid()).queryByRole('row', { name: /Drill/ })).toBeNull()
    await user.clear(screen.getByRole('searchbox', { name: 'Search' }))
    await waitFor(() => expect(row(/Drill 1\/4/)).toHaveAttribute('aria-selected', 'true'))
    row(/Drill 1\/4/).focus()
    await user.keyboard('{ArrowDown}')
    await waitFor(() => expect(row(/Flat 6/)).toHaveAttribute('aria-selected', 'true'))
    expect(within(editor()).getByRole('heading', { name: 'Flat 6' })).toBeInTheDocument()
    await user.keyboard('{Enter}')
    expect(editor()).toContainElement(document.activeElement as HTMLElement)
  })

  it('holds a draft: Unsaved, Save sends one update, Revert drops it', async () => {
    const { user, row, editor, get, flat6, bridge } = await renderLibrary()
    await user.click(row(/Flat 6/))
    const fl = within(editor()).getByLabelText('Flute length', { selector: 'input' })
    await user.clear(fl)
    await user.type(fl, '22{Enter}')
    await waitFor(() => expect(row(/Flat 6/)).toHaveTextContent('Unsaved'))
    expect(bridge.libraryReports.at(-1)).toEqual({ draft: 'Flat 6', tab: 'tool' })
    // Revert
    await user.click(within(editor()).getByRole('button', { name: 'Revert' }))
    await waitFor(() => expect(row(/Flat 6/)).not.toHaveTextContent('Unsaved'))
    expect(within(editor()).getByLabelText('Flute length', { selector: 'input' })).toHaveValue('20')
    // edit again and save with Ctrl/Cmd+S
    const fl2 = within(editor()).getByLabelText('Flute length', { selector: 'input' })
    await user.clear(fl2)
    await user.type(fl2, '22{Enter}')
    await user.keyboard('{Control>}s{/Control}{Meta>}s{/Meta}')
    await waitFor(() => expect(get('tool', flat6)).toMatchObject({ fluteLength: { source: '22' } }))
    expect(get('tool', flat6).revision).toBe(2)
    await waitFor(() => expect(row(/Flat 6/)).not.toHaveTextContent('Unsaved'))
    expect(bridge.libraryReports.at(-1)).toEqual({ draft: null, tab: 'tool' })
  })

  it('DF860: Max feed and Max plunge under the presets, empty = no cap, saved as typed', async () => {
    const { user, row, editor, get, flat6 } = await renderLibrary()
    await user.click(row(/Flat 6/))
    const max = within(editor()).getByLabelText('Max feed', { selector: 'input' })
    const plunge = within(editor()).getByLabelText('Max plunge', { selector: 'input' })
    expect(max).toHaveValue('')
    expect(max).toHaveAttribute('placeholder', 'No cap')
    expect(plunge).toHaveAttribute('placeholder', 'No cap')
    await user.type(max, '500{Enter}')
    await user.type(plunge, '150{Enter}')
    await user.click(within(editor()).getByRole('button', { name: 'Save' }))
    await waitFor(() =>
      expect(get('tool', flat6)).toMatchObject({
        maxFeedRate: { source: '500' },
        maxPlungeRate: { source: '150' },
      }),
    )
    // cleared: no cap again
    const max2 = within(editor()).getByLabelText('Max feed', { selector: 'input' })
    await user.clear(max2)
    await user.tab()
    await user.click(within(editor()).getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(get('tool', flat6)).not.toHaveProperty('maxFeedRate'))
    expect(get('tool', flat6)).toMatchObject({ maxPlungeRate: { source: '150' } })
  })

  it("a tool without a material is saved again and again: the reply's warnings are no value (DF1563)", async () => {
    const { user, row, editor, get, flat6 } = await renderLibrary()
    expect(get('tool', flat6)).not.toHaveProperty('toolMaterial')
    await user.click(row(/Flat 6/))
    for (const [i, feed] of ['500', '400', '300'].entries()) {
      const max = within(editor()).getByLabelText('Max feed', { selector: 'input' })
      await user.clear(max)
      await user.type(max, `${feed}{Enter}`)
      await user.click(within(editor()).getByRole('button', { name: 'Save' }))
      await waitFor(() =>
        expect(get('tool', flat6)).toMatchObject({
          revision: i + 2,
          maxFeedRate: { source: feed },
        }),
      )
    }
  })

  it('an invalid typed value is unsaved: Revert enabled, Save refused, Revert restores (DF354)', async () => {
    const { user, row, editor, get, flat6 } = await renderLibrary()
    await user.click(row(/Flat 6/))
    const dc = within(editor()).getByLabelText('Diameter', { selector: 'input' })
    await user.clear(dc)
    await user.tab()
    await waitFor(() => expect(row(/Flat 6/)).toHaveTextContent('Unsaved'))
    expect(within(editor()).getByRole('button', { name: 'Revert' })).toBeEnabled()
    expect(dc).toHaveAttribute('aria-invalid', 'true')
    // Save refuses: the stored item is untouched
    await user.click(within(editor()).getByRole('button', { name: 'Save' }))
    expect(get('tool', flat6).revision).toBe(1)
    await user.click(within(editor()).getByRole('button', { name: 'Revert' }))
    await waitFor(() => expect(row(/Flat 6/)).not.toHaveTextContent('Unsaved'))
    expect(within(editor()).getByLabelText('Diameter', { selector: 'input' })).toHaveValue('6')
    expect(within(editor()).getByRole('button', { name: 'Revert' })).toBeDisabled()
  })

  it('keeps material, coating and notes in a collapsed Details group, open across items and tabs (DF1)', async () => {
    const { user, row, editor, add } = await renderLibrary()
    await add('tool', {
      ...TOOL,
      name: 'Flat 8',
      diameter: '8',
      toolMaterial: 'carbide',
      coating: 'TiAlN',
      notes: 'From the red box',
    })
    await user.click(await waitFor(() => row(/Flat 8/)))
    const details = () => within(editor()).getByRole('button', { name: /^Details/ })
    // closed: the cutting geometry and presets show, the secondary fields do not; the heading
    // names what it holds
    expect(details()).toHaveAttribute('aria-expanded', 'false')
    expect(details()).toHaveTextContent('Details· Carbide · TiAlN')
    expect(within(editor()).getByLabelText('Diameter', { selector: 'input' })).toBeInTheDocument()
    expect(within(editor()).getByRole('heading', { name: 'Presets' })).toBeInTheDocument()
    // closed content stays mounted but hidden (DF110, inspector-layout.md#s2-implementation-notes)
    expect(within(editor()).queryByRole('combobox', { name: 'Tool material' })).toBeNull()
    expect(within(editor()).getByLabelText('Coating')).not.toBeVisible()
    expect(within(editor()).getByLabelText('Notes')).not.toBeVisible()
    await user.click(details())
    expect(details()).toHaveAttribute('aria-expanded', 'true')
    expect(details()).toHaveTextContent(/^Details$/)
    expect(within(editor()).getByRole('combobox', { name: 'Tool material' })).toHaveTextContent(
      'Carbide',
    )
    expect(within(editor()).getByLabelText('Coating')).toHaveValue('TiAlN')
    expect(within(editor()).getByLabelText('Notes')).toHaveValue('From the red box')
    await expectNoAxeViolations()
    // remembered in this window: another item, another tab and back
    await user.click(row(/Flat 6/))
    await waitFor(() =>
      expect(within(editor()).getByRole('heading', { name: 'Flat 6' })).toBeInTheDocument(),
    )
    expect(details()).toHaveAttribute('aria-expanded', 'true')
    await user.click(screen.getByRole('tab', { name: 'Stock' }))
    await user.click(screen.getByRole('tab', { name: 'Tools' }))
    await waitFor(() => expect(details()).toHaveAttribute('aria-expanded', 'true'))
    await user.click(details())
    expect(within(editor()).queryByRole('combobox', { name: 'Tool material' })).toBeNull()
  })

  it('a Recommended preset follows the calculator until a value is typed (library.md#recommended-presets)', async () => {
    const { user, row, editor, get, add } = await renderLibrary()
    const id = await add('tool', {
      ...TOOL,
      name: 'Flat 8',
      diameter: '8',
      toolMaterial: 'carbide',
      presets: [
        {
          name: 'Alu',
          materialClass: 'aluminum',
          spindleSpeed: '1000',
          feedRate: '100',
          plungeRate: '50',
        },
        { name: 'Any', spindleSpeed: '1000', feedRate: '100', plungeRate: '50' },
      ],
    })
    await user.click(await waitFor(() => row(/Flat 8/)))
    const preset = (name: string) => within(editor()).getByRole('listitem', { name })
    const speed = () =>
      within(preset('Alu')).getByLabelText('Spindle speed of Alu', { selector: 'input' })
    const box = (name: string) =>
      within(preset(name)).getByRole('checkbox', { name: 'Recommended' })
    // a preset for any material cannot follow: a reason chip; the sentence is its (i) and the
    // checkbox's description (RL10)
    expect(box('Any')).toBeDisabled()
    expect(box('Any')).toHaveAccessibleDescription('Choose a material to follow the calculator.')
    expect(within(preset('Any')).getByText('No material')).toBeVisible()
    expect(
      within(preset('Any')).getByRole('button', { name: 'About No material' }),
    ).toBeInTheDocument()
    expect(
      within(preset('Alu')).getByRole('button', { name: 'About recommended presets' }),
    ).toHaveAccessibleDescription(/Follows the feeds calculator for this tool and material/)
    expect(
      within(editor()).queryByText(/Follows the feeds calculator for this tool/),
    ).not.toBeVisible()
    expect(box('Alu')).toBeEnabled()
    await user.click(box('Alu'))
    expect(box('Alu')).toBeChecked()
    await waitFor(() => expect(speed()).not.toHaveValue('1000'))
    const followed = (speed() as HTMLInputElement).value
    // a tool change: the preset follows
    const dc = within(editor()).getByLabelText('Diameter', { selector: 'input' })
    await user.clear(dc)
    await user.type(dc, '4{Enter}')
    await waitFor(() => expect(speed()).not.toHaveValue(followed))
    await user.keyboard('{Control>}s{/Control}{Meta>}s{/Meta}')
    await waitFor(() => expect(get('tool', id).revision).toBe(2))
    expect(get('tool', id)).toMatchObject({
      presets: [{ name: 'Alu', recommended: true }, { name: 'Any' }],
    })
    // typing a value ends the following; the values stay
    await user.clear(speed())
    await user.type(speed(), '12000{Enter}')
    expect(box('Alu')).not.toBeChecked()
    expect(speed()).toHaveValue('12000')
  })

  it('asks before leaving a draft: Save / Discard / Cancel', async () => {
    const { user, row, editor, get, flat6 } = await renderLibrary()
    await user.click(row(/Flat 6/))
    const name = within(editor()).getByRole('textbox', { name: 'Name' })
    await user.clear(name)
    await user.type(name, 'Flat 6 long')
    await user.click(row(/Drill/))
    let prompt = await screen.findByRole('dialog', { name: 'Save changes to Flat 6 long?' })
    await user.click(within(prompt).getByRole('button', { name: 'Cancel' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(row(/Flat 6/)).toHaveAttribute('aria-selected', 'true')
    await user.click(row(/Drill/))
    prompt = await screen.findByRole('dialog', { name: 'Save changes to Flat 6 long?' })
    await user.click(within(prompt).getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(row(/Drill/)).toHaveAttribute('aria-selected', 'true'))
    expect(get('tool', flat6).name).toBe('Flat 6 long')
    // Discard
    const n2 = within(editor()).getByRole('textbox', { name: 'Name' })
    await user.type(n2, ' x')
    await user.click(row(/Flat 6 long/))
    prompt = await screen.findByRole('dialog', { name: 'Save changes to Drill 1/4 x?' })
    await user.click(within(prompt).getByRole('button', { name: 'Discard' }))
    await waitFor(() => expect(row(/Flat 6 long/)).toHaveAttribute('aria-selected', 'true'))
    expect(screen.queryByText('Drill 1/4 x')).toBeNull()
  })

  it('adds a new tool, duplicates it and removes the copy after confirming', async () => {
    const { user, row, editor, library } = await renderLibrary()
    await user.click(screen.getByRole('button', { name: 'New tool' }))
    // the library has a Flat 6: the default name never repeats it (DF47)
    await waitFor(() =>
      expect(within(editor()).getByRole('heading', { name: 'Flat 6 (2)' })).toBeInTheDocument(),
    )
    const d = within(editor()).getByLabelText('Diameter', { selector: 'input' })
    await user.clear(d)
    await user.type(d, '8{Enter}')
    await user.click(within(editor()).getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(row(/Flat 8/)).toHaveAttribute('aria-selected', 'true'))
    expect(library.list('tool').items.map((i) => i.toDTO().name)).toContain('Flat 8')
    await user.click(within(editor()).getByRole('button', { name: 'Duplicate' }))
    await waitFor(() =>
      expect(within(editor()).getByRole('heading', { name: 'Flat 8 copy' })).toBeInTheDocument(),
    )
    await user.click(within(editor()).getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(row(/Flat 8 copy/)).toHaveAttribute('aria-selected', 'true'))
    await user.click(within(editor()).getByRole('button', { name: 'Remove…' }))
    const confirm = await screen.findByRole('alertdialog', {
      name: 'Remove Flat 8 copy from the library?',
    })
    expect(confirm).toHaveTextContent('Projects keep their copies.')
    await user.click(within(confirm).getByRole('button', { name: 'Remove tool' }))
    await waitFor(() =>
      expect(library.list('tool').items.map((i) => i.toDTO().name)).not.toContain('Flat 8 copy'),
    )
    await expectNoAxeViolations()
  })

  it('DF254: a saved new tool replaces its Unsaved row at once, even while a list is slow', async () => {
    const { user, row, grid, editor, d, bridge } = await renderLibrary()
    // after Save, the first list (main's change push) answers, the later ones (Save's own) wait
    let lists = 0
    let release = () => {}
    const held = new Promise<void>((r) => (release = r))
    let holding = false
    bridge.handle('library.tool.list', async (args) => {
      if (holding && lists++ > 0) await held
      const r = (await d.queryAsync('library.tool.list', args ?? {}, UI)).unwrap()
      return { ok: true, ...r }
    })
    await user.click(screen.getByRole('button', { name: 'New tool' }))
    const dia = within(editor()).getByLabelText('Diameter', { selector: 'input' })
    await user.clear(dia)
    await user.type(dia, '8{Enter}')
    holding = true
    await user.click(within(editor()).getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(row(/Flat 8/)).toHaveAttribute('aria-selected', 'true'))
    // never both the draft row and the saved row: the selection moved to the saved id
    expect(within(grid()).queryByRole('row', { name: /Unsaved/ })).toBeNull()
    expect(within(grid()).getAllByRole('row', { name: /Flat 8/ })).toHaveLength(1)
    release()
    await waitFor(() => expect(lists).toBeGreaterThan(1))
    expect(within(grid()).getAllByRole('row', { name: /Flat 8/ })).toHaveLength(1)
    expect(row(/Flat 8/)).toHaveAttribute('aria-selected', 'true')
  })

  it('alpha A1: an item of a newer version is listed as such, apart from one that does not load', async () => {
    const { user, grid, d, bridge } = await renderLibrary()
    bridge.handle('library.tool.list', async (args) => {
      const r = (await d.queryAsync('library.tool.list', args ?? {}, UI)).unwrap()
      const errors = [
        { id: 'tool-new', name: 'Flat 8', code: 'persist.newer', message: 'finish: unknown' },
        { id: 'tool-bad', code: 'input.malformed', message: 'no name' },
      ]
      return { ok: true, ...r, value: { ...(r.value as object), errors } }
    })
    await user.click(screen.getByRole('tab', { name: 'Stock' }))
    await user.click(screen.getByRole('tab', { name: 'Tools' }))
    act(() =>
      bridge.emitLibraryChange({ kind: 'tool', id: 'tool-new', change: 'updated', revision: 2 }),
    )
    const row = await within(grid()).findByRole('row', { name: /^Flat 8/ })
    expect(row).toHaveTextContent('Newer DFYOM')
    expect(within(grid()).getByRole('row', { name: /tool-bad/ })).toHaveTextContent('Does not load')
    expect(within(row).getByRole('button', { name: 'About Flat 8' })).toHaveAccessibleDescription(
      /made by a newer version of DFYOM/,
    )
    await expectNoAxeViolations()
  })

  it('DF47: a typed name that repeats another item’s saves, with a soft warning at Name', async () => {
    const { user, row, editor, library } = await renderLibrary()
    await user.click(screen.getByRole('button', { name: 'New tool' }))
    const name = await within(editor()).findByRole('textbox', { name: 'Name' })
    expect(name).toHaveValue('Flat 6 (2)')
    expect(within(editor()).queryByText(/already named/)).toBeNull()
    await user.clear(name)
    await user.type(name, 'flat 6 ')
    expect(
      within(editor()).getByText(
        'Another tool is already named flat 6: a different name tells them apart in lists.',
      ),
    ).toBeInTheDocument()
    await expectNoAxeViolations()
    await user.click(within(editor()).getByRole('button', { name: 'Save' }))
    await waitFor(() =>
      expect(library.list('tool').items.map((i) => i.toDTO().name)).toEqual(
        expect.arrayContaining(['Flat 6', 'flat 6']),
      ),
    )
    expect(row(/^flat 6/)).toHaveAttribute('aria-selected', 'true')
  })

  it('groups the tools by type or shank diameter, and keeps the choice (DF1529)', async () => {
    const { user, grid, add, bridge } = await renderLibrary()
    await add('tool', { ...TOOL, name: 'Flat 3', diameter: '3', shankDiameter: '6.35' })
    await add('tool', { ...TOOL, name: 'Ball 6', type: 'ballEndMill', diameter: '6' })
    const quarter = { ...TOOL, name: 'Flat 1/8', diameter: '1/8', shankDiameter: '1/4' }
    await add('tool', { ...quarter, fluteLength: '1/2', overallLength: '2' }, 'inch')
    await add('tool', { ...TOOL, name: 'Flat 4', diameter: '4', shankDiameter: '4' })
    await within(grid()).findByRole('row', { name: /Flat 4/ })
    // the names, a heading row as [heading]
    const rows = () =>
      within(grid())
        .getAllByRole('row')
        .slice(1)
        .map((r) => {
          const first = within(r).getAllByRole('gridcell')[0]!.textContent
          return r.hasAttribute('data-row') ? first : `[${first}]`
        })
    expect(rows()).toEqual(['Ball 6', 'Drill 1/4', 'Flat 1/8', 'Flat 3', 'Flat 4', 'Flat 6'])
    const headers = within(grid())
      .getAllByRole('columnheader')
      .map((h) => h.textContent)
    expect(headers).toEqual(['Name', 'Ø', 'Shank Ø', 'Flutes', 'Flute length', 'Presets'])
    const choose = async (name: string) => {
      await user.click(screen.getByRole('combobox', { name: 'Group by' }))
      await user.click(await screen.findByRole('option', { name }))
    }
    await choose('Type')
    expect(rows()).toEqual([
      '[Flat end mill]',
      ...['Flat 1/8', 'Flat 3', 'Flat 4', 'Flat 6'],
      ...['[Ball end mill]', 'Ball 6', '[Drill]', 'Drill 1/4'],
    ])
    await expectNoAxeViolations()
    // one group for 1/4" and 6.35 mm; what has no shank diameter comes last
    await choose('Shank diameter')
    expect(rows()).toEqual([
      ...['[Shank 4 mm]', 'Flat 4', '[Shank 1/4" · 6.35 mm]', 'Flat 1/8', 'Flat 3'],
      ...['[Shank not entered]', 'Ball 6', 'Drill 1/4', 'Flat 6'],
    ])
    expect(bridge.settingsPatches.at(-1)).toEqual({ libraryGroups: { tool: 'shankDiameter' } })
    // the sort holds inside the groups, by the shank column too
    await choose('None')
    await user.click(within(grid()).getByRole('button', { name: /^Shank Ø/ }))
    expect(rows().slice(-3)).toEqual(['Flat 4', 'Flat 1/8', 'Flat 3'])
  })

  it('groups the stock by material class; its name follows sizes and material or is picked (DF1530)', async () => {
    const { user, editor, add, library } = await renderLibrary({ tab: 'stock' })
    const block = { shape: 'block', length: '300', width: '200', thickness: '10' }
    const oak = { name: 'Oak', class: 'hardwood' }
    await add('stock', { ...block, name: 'Tray', material: oak })
    const plate = { ...block, name: 'Plate', material: { name: '5083', class: 'aluminum' } }
    await add('stock', plate)
    await user.click(screen.getByRole('tab', { name: 'Stock' }))
    const grid = await screen.findByRole('grid', { name: 'Stock' })
    await within(grid).findByRole('row', { name: /^Plate/ })
    await user.click(screen.getByRole('combobox', { name: 'Group by' }))
    await user.click(await screen.findByRole('option', { name: 'Material class' }))
    const rows = () =>
      within(grid)
        .getAllByRole('row')
        .slice(1)
        .map((r) => within(r).getAllByRole('gridcell')[0]!.textContent)
    expect(rows()).toEqual(['Hardwood', 'Tray', 'Aluminium', 'Plate'])
    // a new one: the name follows the thickness, a picked name stays
    await user.click(screen.getByRole('button', { name: 'New stock' }))
    const name = () => within(editor()).getByRole('textbox', { name: 'Name' })
    await waitFor(() => expect(name()).toHaveValue('Aluminium 5083 100 × 60 × 20'))
    const thickness = within(editor()).getByLabelText('Thickness (Z)', { selector: 'input' })
    await user.clear(thickness)
    await user.type(thickness, '12{Enter}')
    expect(name()).toHaveValue('Aluminium 5083 100 × 60 × 12')
    await user.click(within(editor()).getByRole('button', { name: 'Suggested names' }))
    await expectNoAxeViolations()
    await user.click(await screen.findByRole('menuitem', { name: '5083 12 mm' }))
    expect(name()).toHaveValue('5083 12 mm')
    await user.click(within(editor()).getByRole('button', { name: 'Save' }))
    await waitFor(() =>
      expect(library.list('stock').items.map((i) => i.toDTO().name)).toContain('5083 12 mm'),
    )
  })

  it('Form: suggested from the sizes, picked by hand, grouped, found and in a name (DF1531)', async () => {
    const { user, editor, add, library } = await renderLibrary({ tab: 'stock' })
    const block = { shape: 'block', length: '300', width: '200', thickness: '10' }
    const alu = { name: '5083', class: 'aluminum' }
    await add('stock', { ...block, name: 'A', material: alu })
    await add('stock', { ...block, name: 'B', material: alu, width: '40' })
    await add('stock', { ...block, name: 'C', material: alu, form: 'offcut' })
    await user.click(screen.getByRole('tab', { name: 'Stock' }))
    const grid = await screen.findByRole('grid', { name: 'Stock' })
    await within(grid).findByRole('row', { name: /^A/ })
    await user.click(screen.getByRole('combobox', { name: 'Group by' }))
    await user.click(await screen.findByRole('option', { name: 'Form' }))
    const rows = () =>
      within(grid)
        .getAllByRole('row')
        .slice(1)
        .map((r) => within(r).getAllByRole('gridcell')[0]!.textContent)
    expect(rows()).toEqual(['Plate', 'A', 'Flat bar', 'B', 'Offcut', 'C'])
    await user.click(within(grid).getByRole('row', { name: /^A/ }))
    const form = () => within(editor()).getByRole('combobox', { name: 'Form' })
    expect(form()).toHaveTextContent('Suggested: Plate')
    await user.click(form())
    await expectNoAxeViolations()
    await user.click(await screen.findByRole('option', { name: 'Block' }))
    await user.click(within(editor()).getByRole('button', { name: 'Suggested names' }))
    await user.click(await screen.findByRole('menuitem', { name: '5083 block 300 × 200 × 10' }))
    await user.click(within(editor()).getByRole('button', { name: 'Save' }))
    const stored = () => library.list('stock').items.map((i) => i.toDTO())
    await waitFor(() => expect(stored()).toContainEqual(expect.objectContaining({ form: 'block' })))
    // back to the suggested one: nothing is stored
    await user.click(form())
    await user.click(await screen.findByRole('option', { name: 'Suggested: Plate' }))
    await user.click(within(editor()).getByRole('button', { name: 'Save' }))
    await waitFor(() =>
      expect(
        stored()
          .filter((i) => 'form' in i)
          .map((i) => i.name),
      ).toEqual(['C']),
    )
    await user.type(screen.getByRole('searchbox'), 'flat bar')
    await waitFor(() => expect(rows()).toEqual(['Flat bar', 'B']))
  })

  it('lists stock variants under their parent; New variant; a parent with variants is kept (DF13)', async () => {
    const { user, editor, add, library } = await renderLibrary()
    const block = {
      shape: 'block',
      length: '300',
      width: '200',
      thickness: '10',
      material: { name: '5083', class: 'aluminum' },
    }
    await add('stock', { ...block, name: 'Zinc plate' })
    const plate = await add('stock', { ...block, name: 'Aluminium plate 10' })
    await user.click(screen.getByRole('tab', { name: 'Stock' }))
    const grid = () => screen.getByRole('grid', { name: 'Stock' })
    const rows = () =>
      within(grid())
        .getAllByRole('row')
        .slice(1)
        .map((r) => r.getAttribute('aria-label') ?? r.textContent)
    await user.click(await within(grid()).findByRole('row', { name: /^Aluminium plate 10/ }))
    await user.click(within(editor()).getByRole('button', { name: 'New variant' }))
    await waitFor(() =>
      expect(
        within(editor()).getByRole('heading', { name: 'Aluminium plate 10 variant' }),
      ).toBeInTheDocument(),
    )
    const length = within(editor()).getByLabelText('Length (X)', { selector: 'input' })
    await user.clear(length)
    await user.type(length, '150{Enter}')
    await user.click(within(editor()).getByRole('button', { name: 'Save' }))
    await waitFor(() =>
      expect(
        library
          .list('stock')
          .items.find((i) => i.parentId.isSome())
          ?.parentId.unwrap(),
      ).toBe(plate),
    )
    // the variant follows its parent (before Zinc plate), named as a variant of it
    await waitFor(() =>
      expect(rows()).toEqual([
        expect.stringMatching(/^Aluminium plate 10/),
        'Aluminium plate 10 variant, variant of Aluminium plate 10',
        expect.stringMatching(/^Zinc plate/),
      ]),
    )
    expect(
      within(editor()).getByRole('button', { name: 'Variant of Aluminium plate 10' }),
    ).toBeInTheDocument()
    await expectNoAxeViolations()
    // the parent link selects the parent; with a variant it cannot be removed
    await user.click(
      within(editor()).getByRole('button', { name: 'Variant of Aluminium plate 10' }),
    )
    await waitFor(() =>
      expect(
        within(editor()).getByRole('heading', { name: 'Aluminium plate 10' }),
      ).toBeInTheDocument(),
    )
    // disabled with its reason in the tooltip's line (HL7): aria-disabled keeps the hover
    const remove = within(editor()).getByRole('button', { name: 'Remove…' })
    expect(remove).toHaveAttribute('aria-disabled', 'true')
    expect(remove).not.toHaveAttribute('title')
    await user.hover(remove)
    expect(await screen.findByRole('tooltip')).toHaveTextContent('Remove its variants first')
    await user.unhover(remove)
    await user.click(remove)
    expect(screen.queryByRole('alertdialog')).toBeNull()
  })

  it('a new chamfer mill (U4): offered type with its V-bit hint, angle and tip fields, drawing, V-bit search', async () => {
    const { user, row, grid, editor, library } = await renderLibrary()
    await user.click(screen.getByRole('button', { name: 'New tool' }))
    // the library has a Flat 6: the default name never repeats it (DF47)
    await waitFor(() =>
      expect(within(editor()).getByRole('heading', { name: 'Flat 6 (2)' })).toBeInTheDocument(),
    )
    within(editor()).getByRole('combobox', { name: 'Type' }).focus()
    await user.keyboard('{Enter}')
    const list = await screen.findByRole('listbox')
    const option = within(list).getByRole('option', { name: 'Chamfer mill' })
    expect(option).toHaveAccessibleDescription(/V-bit/)
    await user.click(option)
    // angle and tip right after the diameter; the name follows "Chamfer 90° Ø6"
    // value fields are comboboxes (their adjust panel), text fields textboxes: every text input
    const labels = [...editor().querySelectorAll<HTMLInputElement>('input[type="text"]')].map(
      (i) => i.getAttribute('aria-label') ?? (i as HTMLInputElement).labels?.[0]?.textContent,
    )
    expect(labels.indexOf('Included angle')).toBe(labels.indexOf('Diameter') + 1)
    expect(labels.indexOf('Tip diameter')).toBe(labels.indexOf('Diameter') + 2)
    const tip = within(editor()).getByLabelText('Tip diameter', { selector: 'input' })
    expect(tip).toHaveAttribute('placeholder', '0: pointed')
    // an empty max stickout shows its computed value, marked as the default (DF48, DF945)
    expect(within(editor()).getByLabelText('Max stickout', { selector: 'input' })).toHaveAttribute(
      'placeholder',
      expect.stringMatching(/^Default: [\d.]+ mm$/),
    )
    await waitFor(() =>
      expect(within(editor()).getByRole('heading', { name: 'Chamfer 90° Ø6' })).toBeInTheDocument(),
    )
    await user.click(within(editor()).getByLabelText('Included angle', { selector: 'input' }))
    expect(
      await within(editor()).findByRole('img', {
        name: 'Tool drawing: included angle highlighted',
      }),
    ).toBeInTheDocument()
    // the legend names the drawing's ISO symbols (DF48)
    const legend = editor().querySelector<HTMLElement>(
      'dl[aria-label="Dimensions in the drawing"]',
    )!
    expect(legend).toHaveTextContent('DCDiameter')
    expect(legend).toHaveTextContent('LCFFlute length')
    // the draft row shows its type icon like a saved one (DF48)
    expect(
      row(/Chamfer 90° Ø6/).querySelector('[data-type-icon="Chamfer mill"] svg'),
    ).not.toBeNull()
    // short headers explain themselves in the shared tooltip (DF48, HL7)
    const sortShank = within(grid()).getByRole('button', {
      name: 'Shank Ø, sort by Shank diameter (DMM)',
    })
    expect(sortShank).not.toHaveAttribute('title')
    await user.hover(sortShank)
    expect(await screen.findByRole('tooltip')).toHaveTextContent('Shank diameter (DMM)')
    await user.unhover(sortShank)
    await expectNoAxeViolations()
    await user.click(within(editor()).getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(row(/Chamfer 90° Ø6/)).toHaveAttribute('aria-selected', 'true'))
    await waitFor(() => expect(row(/Chamfer 90° Ø6/)).not.toHaveTextContent('Unsaved'))
    const saved = library.list('tool').items.map((i) => i.toDTO())
    expect(saved.find((t) => t.name === 'Chamfer 90° Ø6')).toMatchObject({
      type: 'chamferMill',
      angle: { source: '90' },
    })
    // "V-bit" finds chamfer mills
    await user.type(screen.getByRole('searchbox', { name: 'Search' }), 'v-bit')
    expect(row(/Chamfer 90° Ø6/)).toBeInTheDocument()
    expect(within(grid()).queryByRole('row', { name: /Flat 6/ })).toBeNull()
  })

  it('EB7: a new corner rounding end mill: Radius and Pilot diameter fields, the round drawn and named', async () => {
    const { user, editor } = await renderLibrary()
    await user.click(screen.getByRole('button', { name: 'New tool' }))
    await waitFor(() =>
      expect(within(editor()).getByRole('combobox', { name: 'Type' })).toBeVisible(),
    )
    within(editor()).getByRole('combobox', { name: 'Type' }).focus()
    await user.keyboard('{Enter}')
    const list = await screen.findByRole('listbox')
    await user.click(within(list).getByRole('option', { name: 'Corner rounding end mill' }))
    const radius = await within(editor()).findByLabelText('Radius', { selector: 'input' })
    const pilot = within(editor()).getByLabelText('Pilot diameter', { selector: 'input' })
    expect(pilot).toHaveAttribute('placeholder', '0: none')
    expect(within(editor()).queryByLabelText('Included angle', { selector: 'input' })).toBeNull()
    await user.click(radius)
    expect(
      await within(editor()).findByRole('img', { name: 'Tool drawing: RE highlighted' }),
    ).toBeInTheDocument()
    const legend = editor().querySelector<HTMLElement>(
      'dl[aria-label="Dimensions in the drawing"]',
    )!
    expect(legend).toHaveTextContent('RERadius')
    expect(legend).toHaveTextContent('DCNPilot diameter')
    await expectNoAxeViolations()
  })

  it('DF123 (TG #407): a 15° engraving V-bit saves; under 10° the angle is refused', async () => {
    const { user, row, editor, library } = await renderLibrary()
    await user.click(screen.getByRole('button', { name: 'New tool' }))
    within(editor()).getByRole('combobox', { name: 'Type' }).focus()
    await user.keyboard('{Enter}')
    await user.click(
      within(await screen.findByRole('listbox')).getByRole('option', { name: 'Chamfer mill' }),
    )
    const angle = within(editor()).getByLabelText('Included angle', { selector: 'input' })
    await user.clear(angle)
    await user.type(angle, '9{Enter}')
    await user.click(within(editor()).getByRole('button', { name: 'Save' }))
    expect(await within(editor()).findByText(/10°/)).toBeInTheDocument()
    expect(library.list('tool').items.some((i) => i.toDTO().name.startsWith('Chamfer'))).toBe(false)
    await user.clear(angle)
    await user.type(angle, '15{Enter}')
    await waitFor(() =>
      expect(within(editor()).getByRole('heading', { name: 'Chamfer 15° Ø6' })).toBeInTheDocument(),
    )
    await user.click(within(editor()).getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(row(/Chamfer 15° Ø6/)).not.toHaveTextContent('Unsaved'))
    expect(
      library
        .list('tool')
        .items.map((i) => i.toDTO())
        .find((t) => t.name === 'Chamfer 15° Ø6'),
    ).toMatchObject({ type: 'chamferMill', angle: { source: '15' } })
    expect(row(/Chamfer 15° Ø6/)).toHaveTextContent('15°')
  })

  it('DF124 T3: a new tapered ball end mill: fields in vendor order, read-outs, the Q153 hint, drawing', async () => {
    const { user, row, editor, library } = await renderLibrary()
    await user.click(screen.getByRole('button', { name: 'New tool' }))
    within(editor()).getByRole('combobox', { name: 'Type' }).focus()
    await user.keyboard('{Enter}')
    await user.click(
      within(await screen.findByRole('listbox')).getByRole('option', {
        name: 'Tapered ball end mill',
      }),
    )
    // vendor order: tip, taper angle, shank, large end, then the flutes
    const labels = [...editor().querySelectorAll<HTMLInputElement>('input[type="text"]')].map(
      (i) => i.getAttribute('aria-label') ?? i.labels?.[0]?.textContent,
    )
    const at = (l: string) => labels.indexOf(l)
    expect(at('Tip diameter (ball)')).toBeGreaterThan(-1)
    expect(at('Taper angle (per side)')).toBe(at('Tip diameter (ball)') + 1)
    expect(at('Shank diameter')).toBe(at('Tip diameter (ball)') + 2)
    expect(at('Large end diameter')).toBe(at('Tip diameter (ball)') + 3)
    expect(at('Flute length')).toBe(at('Tip diameter (ball)') + 4)
    expect(at('Diameter')).toBe(-1)
    // typical 1/8″ bit: R0.25 at 3.6° per side on its shank, the cone fits the 20 mm flutes
    const field = (label: string) => within(editor()).getByLabelText(label, { selector: 'input' })
    const tip = field('Tip diameter (ball)')
    const angle = field('Taper angle (per side)')
    await user.clear(tip)
    await user.type(tip, '0.5{Enter}')
    await user.clear(angle)
    await user.type(angle, '3.6{Enter}')
    expect(await within(editor()).findByText('R 0.25 mm')).toBeInTheDocument()
    expect(within(editor()).getByText('7.2° included')).toBeInTheDocument()
    expect(within(editor()).getByText('Cone reaches Ø 3.175 mm at 21.5 mm')).toBeInTheDocument()
    // T3 follow-up: the groove width at 1 mm (the core's `taperedGrooveWidth`)
    expect(within(editor()).getByText('Cuts a groove 0.6 mm wide at 1 mm deep')).toBeInTheDocument()
    expect(within(editor()).queryByText(/the angle per side\?/)).toBeNull()
    // Q153: 3.6° included typed as 1.8° per side: the cone runs past the flutes, a hint only
    await user.clear(angle)
    await user.type(angle, '1.8{Enter}')
    expect(
      await within(editor()).findByText(
        'The cone reaches the large end at 42.8 mm, the flutes end at 20 mm: is 1.8° the angle per side?',
      ),
    ).toBeInTheDocument()
    expect(within(editor()).getByText('3.6° included')).toBeInTheDocument()
    await user.clear(angle)
    await user.type(angle, '3.6{Enter}')
    await waitFor(() => expect(within(editor()).queryByText(/the angle per side\?/)).toBeNull())
    // the drawing names the taper angle when its field is focused; the legend its own names
    await user.click(angle)
    expect(
      await within(editor()).findByRole('img', { name: 'Tool drawing: taper angle highlighted' }),
    ).toBeInTheDocument()
    const legend = editor().querySelector<HTMLElement>(
      'dl[aria-label="Dimensions in the drawing"]',
    )!
    expect(legend).toHaveTextContent('TATaper angle (per side)')
    expect(legend).toHaveTextContent('DCLarge end diameter')
    expect(legend).toHaveTextContent('DCNTip diameter (ball)')
    await waitFor(() =>
      expect(
        within(editor()).getByRole('heading', { name: 'Tapered ball R0.25 3.6°' }),
      ).toBeInTheDocument(),
    )
    expect(
      row(/Tapered ball R0.25/).querySelector('[data-type-icon="Tapered ball end mill"] svg'),
    ).not.toBeNull()
    await expectNoAxeViolations()
    await user.click(within(editor()).getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(row(/Tapered ball R0.25 3.6°/)).not.toHaveTextContent('Unsaved'))
    expect(
      library
        .list('tool')
        .items.map((i) => i.toDTO())
        .find((t) => t.name === 'Tapered ball R0.25 3.6°'),
    ).toMatchObject({
      type: 'taperedBallEndMill',
      diameter: { source: '3.175' },
      shankDiameter: { source: '3.175' },
      tipDiameter: { source: '0.5' },
      taperAngle: { source: '3.6' },
    })
    // the large end follows the shank until one is typed
    const shank = field('Shank diameter')
    await user.clear(shank)
    await user.type(shank, '4{Enter}')
    await waitFor(() => expect(field('Large end diameter')).toHaveValue('4'))
    const large = field('Large end diameter')
    await user.clear(large)
    await user.type(large, '3.5{Enter}')
    await user.clear(shank)
    await user.type(shank, '6{Enter}')
    await waitFor(() => expect(field('Shank diameter')).toHaveValue('6'))
    expect(field('Large end diameter')).toHaveValue('3.5')
  })

  it('offers Reload or Overwrite when the item changed elsewhere', async () => {
    const { user, row, editor, d, get, flat6 } = await renderLibrary()
    await user.click(row(/Flat 6/))
    const fl = within(editor()).getByLabelText('Flute length', { selector: 'input' })
    await user.clear(fl)
    await user.type(fl, '24{Enter}')
    // an agent edits the same item
    await d.dispatch(
      'library.tool.update',
      {
        id: flat6,
        revision: 1,
        values: { ...TOOL, name: 'Flat 6', diameter: '6', notes: 'agent' },
      },
      { kind: 'agent', id: 'a1' },
    )
    const alert = await within(editor()).findByRole('alert')
    // RL10: a short title; the sentence is its (i) and the alert's visually hidden text
    expect(within(alert).getByText('Changed elsewhere')).toBeVisible()
    expect(alert).toHaveTextContent('changed elsewhere since you opened it')
    expect(
      within(alert).getByRole('button', { name: 'About Changed elsewhere' }),
    ).toBeInTheDocument()
    await user.click(within(alert).getByRole('button', { name: 'Overwrite' }))
    await waitFor(() => expect(get('tool', flat6).revision).toBe(3))
    expect(get('tool', flat6)).toMatchObject({ fluteLength: { source: '24' } })
  })

  it('answers a close request: Save then close (and quit)', async () => {
    const { user, row, editor, bridge, get, flat6 } = await renderLibrary()
    await user.click(row(/Flat 6/))
    const fl = within(editor()).getByLabelText('Flute length', { selector: 'input' })
    await user.clear(fl)
    await user.type(fl, '21{Enter}')
    bridge.emitLibraryCloseRequest({ name: 'Flat 6', quit: true })
    const prompt = await screen.findByRole('dialog', { name: 'Save changes to Flat 6?' })
    await user.click(within(prompt).getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(bridge.libraryCloses).toEqual([true]))
    expect(get('tool', flat6)).toMatchObject({ fluteLength: { source: '21' } })
  })

  it('shows the project’s used items and follows its unit system, switchable (L5)', async () => {
    const { user, row, editor, flat6, bridge } = await renderLibrary({
      project: { key: 'p1', name: 'Bracket', unitSystem: 'inch', used: [] },
    })
    bridge.emitLibraryContext({
      project: { key: 'p1', name: 'Bracket', unitSystem: 'inch', used: [flat6] },
      target: { kind: 'tool', itemId: flat6, seq: 1 },
      tab: 'tool',
    })
    await waitFor(() => expect(row(/Flat 6/)).toHaveAttribute('aria-selected', 'true'))
    expect(row(/Flat 6/)).toHaveTextContent('Used')
    // the library is app-wide: the window never shows the opener's project name (D45)
    expect(screen.queryByText(/Bracket/)).not.toBeInTheDocument()
    const units = screen.getByRole('radiogroup', { name: 'Units' })
    expect(within(units).getByRole('radio', { name: 'in' })).toHaveAttribute('aria-checked', 'true')
    // a source entered in mm reads with its unit in the inch window
    expect(within(editor()).getByLabelText('Diameter', { selector: 'input' })).toHaveValue('6 mm')
    await user.click(within(units).getByRole('radio', { name: 'mm' }))
    await waitFor(() =>
      expect(within(editor()).getByLabelText('Diameter', { selector: 'input' })).toHaveValue('6'),
    )
    expect(bridge.settingsPatches).toContainEqual({ libraryUnits: 'mm' })
  })

  it('DF653: "Cap preset in library" opens the tool with that preset’s speed focused', async () => {
    const { editor, add, bridge } = await renderLibrary()
    const id = await add('tool', {
      ...TOOL,
      name: 'Flat 3',
      diameter: '3',
      presets: [
        { name: 'Alu', spindleSpeed: '18000', feedRate: '100', plungeRate: '50' },
        { name: 'Sheet', spindleSpeed: '18000', feedRate: '1000', plungeRate: '300' },
      ],
    })
    bridge.emitLibraryContext({
      project: null,
      target: {
        kind: 'tool',
        itemId: id,
        preset: { name: 'Sheet', field: 'spindleSpeed' },
        seq: 1,
      },
      tab: 'tool',
    })
    const speed = await waitFor(() =>
      within(editor()).getByLabelText('Spindle speed of Sheet', { selector: 'input' }),
    )
    await waitFor(() => expect(speed).toHaveFocus())
    expect((speed as HTMLInputElement).selectionEnd).toBe('18000'.length)
  })

  it('imports GRBL $$ settings into a saved machine: compare, untick, apply only the ticked', async () => {
    const { user, editor, get, add } = await renderLibrary()
    const id = await add('machine', {
      name: 'Router',
      controller: 'grbl',
      travel: { x: '800', y: '800', z: '100' },
      maxFeedRate: { x: '5000', y: '5000', z: '1000' },
      spindle: { control: 'manual', maxSpeed: '30000' },
      programUnits: 'mm',
      toolChanger: 'none',
    })
    await user.click(screen.getByRole('tab', { name: 'Machines' }))
    const grid = await screen.findByRole('grid', { name: 'Machines' })
    await user.click(await within(grid).findByRole('row', { name: /Router/ }))
    // the full form has the new fields, on its Motion tab (DF110)
    await openInspectorTab(user, editor(), 'Motion')
    expect(
      within(editor()).getByLabelText('Junction deviation', { selector: 'input' }),
    ).toHaveValue('')
    expect(
      within(editor()).getByLabelText('Steps per mm X', { selector: 'input' }),
    ).toBeInTheDocument()
    await user.click(within(editor()).getByRole('button', { name: 'Import $$…' }))
    const dialog = await screen.findByRole('dialog', { name: 'Import GRBL settings' })
    const text = within(dialog).getByLabelText('GRBL $$ output')
    // nothing found: a message, still on the paste step
    await user.type(text, 'hello')
    await user.click(within(dialog).getByRole('button', { name: 'Compare' }))
    expect(await within(dialog).findByText(/No GRBL settings found/)).toBeInTheDocument()
    await user.clear(text)
    await user.click(text)
    await user.paste('ok\n$11=0.020\n$110=6000.000 (x max rate)\n$130=700\n$30=24000\n$0=10')
    await user.click(within(dialog).getByRole('button', { name: 'Compare' }))
    const jd = await within(dialog).findByRole('checkbox', {
      name: 'Junction deviation ($11): not set → 0.02 mm',
    })
    const rate = within(dialog).getByRole('checkbox', {
      name: 'Max rate X ($110): 5000 mm/min → 6000 mm/min',
    })
    expect(jd).toBeChecked()
    // DF263: travel is imported without soft limits too
    expect(
      within(dialog).getByRole('checkbox', { name: 'Travel X ($130): 800 mm → 700 mm' }),
    ).toBeChecked()
    expect(within(dialog).getByText(/a dial router ignores/)).toBeInTheDocument()
    expect(within(dialog).getByText('Not used by DFYOM: $0.')).toBeInTheDocument()
    await expectNoAxeViolations()
    await user.click(rate)
    expect(rate).not.toBeChecked()
    await user.click(
      within(dialog).getByRole('checkbox', { name: 'Travel X ($130): 800 mm → 700 mm' }),
    )
    await user.click(within(dialog).getByRole('button', { name: 'Apply 1 change' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    const stored = get('machine', id) as unknown as {
      revision: number
      junctionDeviation?: { source: string }
      maxFeedRate: { x: { source: string } }
    }
    expect(stored.revision).toBe(2)
    expect(stored.junctionDeviation?.source).toBe('0.02')
    expect(stored.maxFeedRate.x.source).toBe('5000')
    await waitFor(() =>
      expect(
        within(editor()).getByLabelText('Junction deviation', { selector: 'input' }),
      ).toHaveValue('0.02'),
    )
  })

  it('imports $20 and $23 as soft limits and the homing corner; skips Z homing down', async () => {
    const { user, editor, get, add } = await renderLibrary()
    const id = await add('machine', {
      name: 'Router',
      controller: 'grbl',
      travel: { x: '800', y: '800', z: '100' },
      maxFeedRate: { x: '5000', y: '5000', z: '1000' },
      spindle: { control: 'manual', maxSpeed: '30000' },
      programUnits: 'mm',
      toolChanger: 'none',
    })
    await user.click(screen.getByRole('tab', { name: 'Machines' }))
    const grid = await screen.findByRole('grid', { name: 'Machines' })
    await user.click(await within(grid).findByRole('row', { name: /Router/ }))
    const compare = async (dump: string) => {
      await user.click(within(editor()).getByRole('button', { name: 'Import $$…' }))
      const dialog = await screen.findByRole('dialog', { name: 'Import GRBL settings' })
      await user.click(within(dialog).getByLabelText('GRBL $$ output'))
      await user.paste(dump)
      await user.click(within(dialog).getByRole('button', { name: 'Compare' }))
      return dialog
    }
    // Z homing down: the whole $23 is skipped, with the rule in words
    let dialog = await compare('$20=1\n$23=5')
    expect(await within(dialog).findByText(/Z homes down on this controller/)).toBeInTheDocument()
    expect(within(dialog).getByText('Homing corner ($23)')).toBeInTheDocument()
    expect(within(dialog).queryByRole('checkbox')).toBeNull()
    await user.click(within(dialog).getByRole('button', { name: 'Back' }))
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    dialog = await compare('$20=0\n$23=3')
    const soft = await within(dialog).findByRole('checkbox', {
      // DF263: an unset flag names the default DFYOM applies
      name: 'Soft limits ($20): not set (on) → off',
    })
    const corner = within(dialog).getByRole('checkbox', {
      name: 'Homing corner ($23): not set (Back right) → Front left',
    })
    expect(soft).toBeChecked()
    expect(corner).toBeChecked()
    await expectNoAxeViolations()
    await user.click(within(dialog).getByRole('button', { name: 'Apply 2 changes' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    const stored = get('machine', id) as unknown as { softLimits?: boolean; homingCorner?: string }
    expect([stored.softLimits, stored.homingCorner]).toEqual([false, 'frontLeft'])
  })

  it('DF265: reads $$ from the connected machine instead of a paste', async () => {
    const { user, editor, bridge, add, get } = await renderLibrary()
    const id = await add('machine', {
      name: 'Router',
      controller: 'grbl',
      travel: { x: '300', y: '200', z: '80' },
      maxFeedRate: { x: '3000', y: '3000', z: '1000' },
      spindle: { control: 'manual', maxSpeed: '30000' },
      programUnits: 'mm',
      toolChanger: 'none',
    })
    await user.click(screen.getByRole('tab', { name: 'Machines' }))
    const grid = await screen.findByRole('grid', { name: 'Machines' })
    await user.click(await within(grid).findByRole('row', { name: /Router/ }))
    // no machine connected: no Read button
    await user.click(within(editor()).getByRole('button', { name: 'Import $$…' }))
    let dialog = await screen.findByRole('dialog', { name: 'Import GRBL settings' })
    expect(within(dialog).queryByRole('button', { name: 'Read from machine' })).toBeNull()
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    // a real machine on a serial port: its $$ is read and compared at once
    bridge.handle('run.status.get', () =>
      ok({
        connection: {
          state: 'open',
          target: 'serial',
          timeScale: 1,
          port: { path: '/dev/cu.usbmodem1101', baud: 115200 },
        },
      }),
    )
    bridge.handle('run.settings.check', () =>
      ok({ settings: { '20': 0, '21': 0, '22': 1, '130': 304.3, '131': 201.741, '132': 80 } }),
    )
    await user.click(within(editor()).getByRole('button', { name: 'Import $$…' }))
    dialog = await screen.findByRole('dialog', { name: 'Import GRBL settings' })
    await user.click(await within(dialog).findByRole('button', { name: 'Read from machine' }))
    expect(
      await within(dialog).findByRole('checkbox', { name: 'Travel X ($130): 300 mm → 304.3 mm' }),
    ).toBeChecked()
    expect(
      within(dialog).getByRole('checkbox', { name: 'Travel Y ($131): 200 mm → 201.741 mm' }),
    ).toBeChecked()
    await expectNoAxeViolations()
    await user.click(within(dialog).getByRole('button', { name: 'Apply 3 changes' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    const stored = get('machine', id) as unknown as { travel: { x: { source: string } } }
    expect(stored.travel.x.source).toBe('304.3')
  })

  it('shows the controller PWM range ($31 / $30) for a gCode spindle only', async () => {
    const { user, editor, add } = await renderLibrary()
    const machine = (name: string, spindle: object) =>
      add('machine', {
        name,
        controller: 'grbl',
        travel: { x: '800', y: '800', z: '100' },
        maxFeedRate: { x: '5000', y: '5000', z: '1000' },
        spindle,
        programUnits: 'mm',
        toolChanger: 'none',
      })
    await machine('Trim router', {
      control: 'gcode',
      maxSpeed: '30000',
      minSpeed: '6200',
      controllerMinSpeed: '2930',
    })
    await machine('Dial router', { control: 'manual', maxSpeed: '30000' })
    await user.click(screen.getByRole('tab', { name: 'Machines' }))
    const grid = await screen.findByRole('grid', { name: 'Machines' })
    await user.click(await within(grid).findByRole('row', { name: /Trim router/ }))
    await openInspectorTab(user, editor(), 'Spindle')
    await waitFor(() =>
      expect(within(editor()).getByLabelText('PWM min', { selector: 'input' })).toHaveValue('2930'),
    )
    expect(within(editor()).getByLabelText('PWM max', { selector: 'input' })).toHaveValue('')
    expect(
      within(editor()).getByLabelText('PWM min', { selector: 'input' }),
    ).toHaveAccessibleDescription(/only when your speed controller uses another range/)
    // DF1596: each setting stands at one field: $31 at the entered PWM min, $30 at the max speed
    const codes = [...editor().querySelectorAll('code[data-text]')]
      .map((c) => [
        c.closest('label')?.querySelector('[data-label-text]')?.textContent,
        c.getAttribute('data-text'),
      ])
      .filter(([, code]) => code === '$30' || code === '$31')
    expect(codes).toEqual([
      ['Max spindle speed', '$30'],
      ['PWM min', '$31'],
    ])
    await expectNoAxeViolations()
    await user.click(within(grid).getByRole('row', { name: /Dial router/ }))
    await waitFor(() =>
      expect(within(editor()).getByRole('heading', { name: 'Dial router' })).toBeInTheDocument(),
    )
    expect(within(editor()).queryByLabelText('PWM min')).toBeNull()
  })

  it('S6: the machine form in tabs Machine / Motion / Spindle; a problem marks and reveals its tab; Notes closed', async () => {
    const { user, editor, add } = await renderLibrary()
    await add('machine', {
      name: 'Router',
      controller: 'grbl',
      travel: { x: '800', y: '800', z: '100' },
      maxFeedRate: { x: '5000', y: '5000', z: '1000' },
      spindle: { control: 'manual', maxSpeed: '30000' },
      programUnits: 'mm',
      toolChanger: 'none',
      notes: 'Garage router\nBought 2024',
    })
    await user.click(screen.getByRole('tab', { name: 'Machines' }))
    const grid = await screen.findByRole('grid', { name: 'Machines' })
    await user.click(await within(grid).findByRole('row', { name: /Router/ }))
    const tabs = within(editor()).getByRole('tablist', { name: 'Machine sections' })
    expect(
      within(tabs)
        .getAllByRole('tab')
        .map((t) => t.textContent),
    ).toEqual(['Machine', 'Motion', 'Spindle', 'Laser', 'Controller'])
    expect(within(tabs).getByRole('tab', { name: 'Machine' })).toHaveAttribute(
      'aria-selected',
      'true',
    )
    // Machine: travel, Z height, homing, controller; Notes a closed accordion with its first line
    const ed = editor()
    expect(within(ed).getByRole('region', { name: 'Travel' })).toBeVisible()
    expect(within(ed).getByRole('region', { name: 'Controller' })).toBeVisible()
    expect(within(ed).queryByRole('region', { name: 'Max rate' })).toBeNull()
    const notes = within(ed).getByRole('region', { name: 'Notes' })
    expect(within(notes).getByRole('button', { name: /Notes/ })).toHaveAttribute(
      'aria-expanded',
      'false',
    )
    const header = notes.querySelector('h3')
    expect(header).toHaveTextContent('Garage router')
    expect(header).not.toHaveTextContent('Bought 2024')
    await openInspectorGroup(user, ed, 'Notes')
    expect(within(ed).getByRole('textbox', { name: 'Notes' })).toBeVisible()
    await expectNoAxeViolations()

    // an invalid max feed rate on Motion: the tab carries a dot while another tab is shown, and
    // Save shows the field (selects its tab) and focuses it
    await openInspectorTab(user, ed, 'Motion')
    const feedX = within(ed).getByLabelText('Max rate X', { selector: 'input' })
    await user.clear(feedX)
    await user.type(feedX, '-5{Enter}')
    await openInspectorTab(user, ed, 'Spindle')
    expect(within(tabs).getByRole('tab', { name: 'Motion, has errors' })).toBeInTheDocument()
    expect(feedX).not.toBeVisible()
    await user.click(within(ed).getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(feedX).toHaveFocus())
    expect(within(tabs).getByRole('tab', { name: /^Motion/ })).toHaveAttribute(
      'aria-selected',
      'true',
    )
  })

  describe('the Laser tab (DF234 LZ2)', () => {
    const ROUTER = {
      name: 'Router',
      controller: 'grbl',
      travel: { x: '300', y: '200', z: '60' },
      maxFeedRate: { x: '2000', y: '2000', z: '800' },
      spindle: { control: 'gcode', maxSpeed: '24000' },
      programUnits: 'mm',
      toolChanger: 'none',
    }
    async function openLaser(values: object = ROUTER) {
      const r = await renderLibrary()
      const id = await r.add('machine', values)
      await r.user.click(screen.getByRole('tab', { name: 'Machines' }))
      const grid = await screen.findByRole('grid', { name: 'Machines' })
      await r.user.click(await within(grid).findByRole('row', { name: /Router/ }))
      const ed = r.editor()
      await openInspectorTab(r.user, ed, 'Laser')
      const input = (label: string) => within(ed).getByLabelText(label, { selector: 'input' })
      const type = async (label: string, text: string) => {
        await r.user.clear(input(label))
        await r.user.type(input(label), `${text}{Enter}`)
      }
      const save = async () => {
        await r.user.click(within(ed).getByRole('button', { name: 'Save' }))
        await waitFor(() => expect(within(ed).getByRole('button', { name: 'Save' })).toBeDisabled())
      }
      const stored = () => r.get('machine', id) as unknown as { laser?: Record<string, unknown> }
      return { ...r, id, ed, input, type, save, stored }
    }

    it('adds the LASER TREE R2 with its confirmed values only; offset, focus and signal stay unset', async () => {
      const t = await openLaser()
      expect(within(t.ed).getByText('No laser head')).toBeVisible()
      await expectNoAxeViolations()
      await t.user.click(within(t.ed).getByRole('button', { name: 'Add LASER TREE R2' }))
      expect(t.input('Optical power')).toHaveValue('2')
      expect(t.input('Wavelength (nm)')).toHaveValue('1064')
      expect(t.input('Spot size')).toHaveValue('0.03')
      for (const f of ['Offset X', 'Offset Y', 'Focus below nose', 'Focus distance']) {
        expect(t.input(f)).toHaveValue('')
        expect(t.input(f)).toHaveAttribute('placeholder', 'Not measured')
      }
      await t.save()
      expect(t.stored().laser).toMatchObject({
        name: 'LASER TREE R2',
        wiring: 'sharedPwm',
        pointer: true,
        presets: [],
      })
      for (const f of ['offset', 'focusBelowNose', 'focusDistance', 'separateSignalConfirmed'])
        expect(t.stored().laser, f).not.toHaveProperty(f)
      await expectNoAxeViolations()
      // removed: stored as a machine without one
      await t.user.click(within(t.ed).getByRole('button', { name: 'Remove laser' }))
      await t.save()
      expect(t.stored()).not.toHaveProperty('laser')
    })

    it('a measured 0 is stored; one axis of the offset is an issue that marks the tab', async () => {
      const t = await openLaser()
      await t.user.click(within(t.ed).getByRole('button', { name: 'Add LASER TREE R2' }))
      await t.type('Offset X', '-42.5')
      expect(
        await within(t.ed).findByText('Set both X and Y of the offset, or neither.'),
      ).toBeVisible()
      expect(within(t.ed).getByRole('tab', { name: 'Laser, has errors' })).toBeInTheDocument()
      await t.type('Offset Y', '0')
      await t.type('Focus below nose', '0')
      await waitFor(() =>
        expect(within(t.ed).queryByText('Set both X and Y of the offset, or neither.')).toBeNull(),
      )
      await t.save()
      expect(t.stored().laser).toMatchObject({
        offset: { x: { source: '-42.5' }, y: { source: '0' } },
        focusBelowNose: { source: '0' },
      })
    })

    it('another laser starts without guessed values: power and wavelength are asked for', async () => {
      const t = await openLaser()
      await t.user.click(within(t.ed).getByRole('button', { name: 'Add another laser' }))
      expect(t.input('Optical power')).toHaveValue('')
      expect(await within(t.ed).findByText('Enter the wavelength.')).toBeVisible()
      await t.type('Optical power', '5')
      await t.type('Wavelength (nm)', '455')
      await t.save()
      expect(t.stored().laser).toMatchObject({ name: 'Laser', wavelength: { source: '455' } })
    })

    it('an own signal counts as measured only when ticked, and changing the wiring clears it', async () => {
      const t = await openLaser()
      await t.user.click(within(t.ed).getByRole('button', { name: 'Add LASER TREE R2' }))
      const measured = () => within(t.ed).queryByRole('switch', { name: 'Own signal measured' })
      const wiring = async (name: string) => {
        within(t.ed).getByRole('combobox', { name: 'Laser signal' }).focus()
        await t.user.keyboard('{Enter}')
        await t.user.click(await screen.findByRole('option', { name }))
      }
      expect(measured()).toBeNull()
      await wiring('Own signal')
      expect(measured()).not.toBeChecked()
      expect(measured()).toHaveAccessibleDescription(/Laser unplugged, spindle running.*0 V/)
      await t.save()
      expect(t.stored().laser).toMatchObject({ wiring: 'ownOutput' })
      expect(t.stored().laser).not.toHaveProperty('separateSignalConfirmed')
      await t.user.click(measured()!)
      await t.save()
      expect(t.stored().laser).toMatchObject({ separateSignalConfirmed: true })
      await wiring('Shared with spindle')
      await wiring('Own signal')
      expect(measured()).not.toBeChecked()
    })

    it('presets: power in percent, whole passes, air assist only with an output', async () => {
      const t = await openLaser()
      await t.user.click(within(t.ed).getByRole('button', { name: 'Add LASER TREE R2' }))
      await t.user.click(within(t.ed).getByRole('button', { name: 'Add preset' }))
      expect(t.input('Power of Preset 1')).toHaveValue('20')
      expect(within(t.ed).queryByRole('checkbox', { name: 'Air assist' })).toBeNull()
      await t.type('Power of Preset 1', '130')
      expect(await within(t.ed).findByText(/at most 100%/)).toBeVisible()
      await t.type('Power of Preset 1', '35')
      await t.type('Passes of Preset 1', '2')
      await t.type('Finish of Preset 1', 'anodised')
      await t.save()
      const presets = () => t.stored().laser?.['presets'] as Record<string, unknown>[]
      expect(presets()).toMatchObject([
        { name: 'Preset 1', passes: 2, finish: 'anodised', speed: { source: '1000' } },
      ])
      // 35 % is 0.35 exactly, also after the command's round trip
      expect(presets()[0]?.['power']).toMatchObject({ exact: { num: '7', den: '20' } })
      expect(t.input('Power of Preset 1')).toHaveValue('35')
      await expectNoAxeViolations()
    })

    it('shows lengths and speeds in inches in an inch window, as stored in mm', async () => {
      const t = await openLaser({
        ...ROUTER,
        laser: {
          name: 'IR',
          power: '2',
          wavelength: '1064',
          spotSize: '0.03',
          presets: [{ name: 'Mark', power: '0.3', speed: '1000', passes: 1 }],
        },
      })
      // an agent's 0.3 is 30 %
      expect(t.input('Power of Mark')).toHaveValue('30')
      await t.user.click(
        within(screen.getByRole('radiogroup', { name: 'Units' })).getByRole('radio', {
          name: 'in',
        }),
      )
      await waitFor(() => expect(t.input('Spot size')).toHaveValue('0.03 mm'))
      expect(t.input('Speed of Mark')).toHaveValue('1000 mm/min')
      // no "in/min" suffix beside a value that names its own unit
      expect(
        within(within(t.ed).getByRole('tabpanel', { name: 'Laser' })).queryByText('in/min'),
      ).toBeNull()
      expect(t.input('Power of Mark')).toHaveValue('30')
      expect(t.input('Wavelength (nm)')).toHaveValue('1064')
    })

    it('every control has its help tip', async () => {
      const t = await openLaser({
        ...ROUTER,
        laser: {
          name: 'IR',
          power: '2',
          wavelength: '1064',
          wiring: 'ownOutput',
          airAssist: 'M8',
          presets: [{ name: 'Mark', power: '30%', speed: '1000', passes: 1 }],
        },
      })
      const r = untipped(within(t.ed).getByRole('tabpanel', { name: 'Laser' }))
      expect(r.missing).toEqual([])
      expect(r.checked).toBeGreaterThanOrEqual(21)
    })
  })

  it('HL2: every machine control has its help tip; a tip shows Typical, its $N and More ›', async () => {
    const { user, editor, add } = await renderLibrary()
    await add('machine', {
      name: 'Router',
      controller: 'grbl',
      travel: { x: '300', y: '200', z: '60' },
      maxFeedRate: { x: '2000', y: '2000', z: '800' },
      spindle: { control: 'gcode', maxSpeed: '24000' },
      probe: { kind: 'xyzPlate' },
      programUnits: 'mm',
      toolChanger: 'none',
      // HL3: the Bed holes and Holder groups are covered too
      bed: {
        grids: [{ at: ['16.8', '10'], pitch: ['20', '20'], count: [15, 10] }],
        holeDiameter: '6.5',
        thread: 'M6',
        inserts: true,
        bolt: { headDiameter: '10', headHeight: '8' },
      },
      holder: { preset: 'er11' },
    })
    await user.click(screen.getByRole('tab', { name: 'Machines' }))
    const grid = await screen.findByRole('grid', { name: 'Machines' })
    await user.click(await within(grid).findByRole('row', { name: /Router/ }))
    const ed = editor()
    const missing: string[] = []
    let checked = 0
    for (const tab of ['Machine', 'Motion', 'Spindle']) {
      await openInspectorTab(user, ed, tab)
      const r = untipped(within(ed).getByRole('tabpanel', { name: tab }))
      missing.push(...r.missing.map((x) => `${tab}: ${x}`))
      checked += r.checked
    }
    expect(missing).toEqual([])
    // HL3: the bed's 14 fields and the holder's 6 on top of HL2's
    expect(checked).toBeGreaterThanOrEqual(50)
    await openInspectorTab(user, ed, 'Machine')
    const bed = within(ed).getByRole('region', { name: /^Bed holes/ })
    expect(within(bed).getByRole('button', { name: 'Paste…' })).toHaveAccessibleDescription(
      /Holes outside any grid/,
    )
    // a mirrored field: the $N chip after its label (not part of its name), the tip names it too
    await openInspectorTab(user, ed, 'Machine')
    const pullOff = within(ed).getByRole('combobox', { name: 'Pull-off' })
    expect(pullOff).toHaveAccessibleDescription(/Homing backs off .*GRBL setting 27\./)
    const field = pullOff.closest<HTMLElement>('[data-help-article]')!
    expect(field).toHaveAttribute('data-help-article', 'pull-off')
    expect(field.querySelector('[data-help-target="grbl-27"] code')).toHaveAttribute(
      'data-text',
      '$27',
    )
    // the tip open: Typical, GRBL $27 and More ›; axe with it open
    await user.hover(within(field).getByTestId('field-info'))
    const tip = await screen.findByRole('tooltip')
    expect(tip).toHaveTextContent('Typical1–3 mm')
    expect(tip).toHaveTextContent('GRBL$27')
    expect(within(tip).getByRole('button', { name: /More/ })).toBeInTheDocument()
    await expectNoAxeViolations()
  })

  it('HL3: every tool control has its help tip; More › opens its article', async () => {
    const { user, editor, add, row, bridge } = await renderLibrary()
    await add('tool', {
      ...TOOL,
      name: 'Flat 8',
      diameter: '8',
      presets: [
        {
          name: 'Ply',
          materialClass: 'sheetGood',
          spindleSpeed: '18000',
          feedRate: '1500',
          plungeRate: '500',
          stepdown: '2',
          stepover: '3',
        },
      ],
    })
    await add('tool', {
      ...TOOL,
      name: 'Bull 6',
      type: 'bullNoseEndMill',
      diameter: '6',
      cornerRadius: '1',
    })
    await add('tool', {
      ...TOOL,
      name: 'V 90',
      type: 'chamferMill',
      diameter: '12',
      angle: '90',
      fluteLength: '6',
    })
    await add('tool', {
      ...TOOL,
      name: 'Taper',
      type: 'taperedBallEndMill',
      diameter: '3.175',
      shankDiameter: '3.175',
      tipDiameter: '0.5',
      taperAngle: '3.6',
      fluteLength: '20',
      overallLength: '38',
    })
    await add('tool', {
      ...TOOL,
      name: 'Round-over R2',
      type: 'cornerRoundingMill',
      diameter: '12',
      cornerRadius: '2',
      tipDiameter: '6',
    })
    const missing: string[] = []
    let checked = 0
    for (const name of [/Flat 8/, /Bull 6/, /V 90/, /Taper/, /Round-over R2/, /Drill 1\/4/]) {
      await user.click(await waitFor(() => row(name)))
      const ed = editor()
      await openInspectorGroup(user, ed, 'Details')
      const r = untipped(ed)
      missing.push(...r.missing.map((x) => `${String(name)}: ${x}`))
      checked += r.checked
    }
    expect(missing).toEqual([])
    expect(checked).toBeGreaterThanOrEqual(60)
    // a preset cell: its label's (i) is the cell's description
    await user.click(row(/Flat 8/))
    const ed = editor()
    expect(
      within(ed).getByRole('status', { name: 'Chip load of Ply' }),
    ).toHaveAccessibleDescription(/Feed per tooth/)
    // Flute length's tip: Typical and More ›, which opens its article; axe with it open
    const field = within(ed)
      .getByLabelText('Flute length', { selector: 'input' })
      .closest<HTMLElement>('[data-help-article]')!
    expect(field).toHaveAttribute('data-help-article', 'flute-length')
    await user.hover(within(field).getByTestId('field-info'))
    const tip = await screen.findByRole('tooltip')
    expect(tip).toHaveTextContent('Typical2–4 × the diameter')
    await expectNoAxeViolations()
    await user.click(within(tip).getByRole('button', { name: /More/ }))
    expect(bridge.helpOpens.at(-1)).toBe('flute-length')
  })

  it('HL3: every stock and workholding control has its help tip', async () => {
    const { user, editor, add } = await renderLibrary()
    await add('stock', {
      name: 'Birch ply',
      shape: 'block',
      length: '600',
      width: '400',
      thickness: '18 ±0.3',
      material: { name: 'Birch plywood', class: 'sheetGood' },
    })
    await add('workholding', {
      type: 'block',
      name: 'Stop',
      length: '50',
      width: '20',
      height: '20',
    })
    await user.click(screen.getByRole('tab', { name: 'Stock' }))
    const stockGrid = await screen.findByRole('grid', { name: 'Stock' })
    await user.click(await within(stockGrid).findByRole('row', { name: /Birch ply/ }))
    const stock = untipped(editor())
    expect(stock.missing).toEqual([])
    expect(stock.checked).toBeGreaterThanOrEqual(5)
    await expectNoAxeViolations()
    // every workholding device: the user's block and each built-in (read-only, still explained)
    await user.click(screen.getByRole('tab', { name: 'Workholding' }))
    const grid = await screen.findByRole('grid', { name: 'Workholding' })
    await within(grid).findByRole('row', { name: /Stop/ })
    const items = within(grid)
      .getAllByRole('row')
      .filter((r) => r.hasAttribute('aria-selected'))
    expect(items.length).toBeGreaterThanOrEqual(6)
    const missing: string[] = []
    for (const item of items) {
      await user.click(item)
      const ed = editor()
      const details = within(ed).queryByRole('button', { name: /^Details/ })
      if (details?.getAttribute('aria-expanded') === 'false') await user.click(details)
      const range = within(ed).queryByRole('button', { name: /^Range/ })
      if (range?.getAttribute('aria-expanded') === 'false') await user.click(range)
      missing.push(...untipped(ed).missing.map((x) => `${item.textContent}: ${x}`))
    }
    expect(missing).toEqual([])
  })

  it('S6: the stock form: Size, Material, Notes closed with its first line', async () => {
    const { user, editor, add } = await renderLibrary()
    await add('stock', {
      name: 'Birch ply',
      shape: 'block',
      length: '600',
      width: '400',
      thickness: '10.1',
      material: { name: 'Birch plywood', class: 'sheetGood' },
      notes: 'Rack 2',
    })
    await user.click(screen.getByRole('tab', { name: 'Stock' }))
    const grid = await screen.findByRole('grid', { name: 'Stock' })
    await user.click(await within(grid).findByRole('row', { name: /Birch ply/ }))
    const ed = editor()
    expect(within(ed).getByRole('region', { name: 'Size' })).toBeVisible()
    expect(within(ed).getByRole('region', { name: 'Material' })).toBeVisible()
    const notes = within(ed).getByRole('region', { name: 'Notes' })
    expect(within(notes).getByRole('button', { name: /Notes/ })).toHaveAttribute(
      'aria-expanded',
      'false',
    )
    expect(notes.querySelector('h3')).toHaveTextContent('Rack 2')
    // the notes hint is the field's (i) tip, in its description
    await openInspectorGroup(user, ed, 'Notes')
    expect(within(ed).getByRole('textbox', { name: 'Notes' })).toHaveAccessibleDescription(
      /Vendor, product number/,
    )
    await expectNoAxeViolations()
  })

  it('DF235: Tab reaches every field of the stock, tool and machine editors in order', async () => {
    const { user, editor, add, row } = await renderLibrary()
    const field = (label: string) => within(editor()).getByLabelText(label, { selector: 'input' })
    // a tool: every field in order, Diameter among them
    await user.click(row(/Flat 6/))
    expect(await expectTabReachesAll(editor())).toContain(field('Diameter'))
    // the stock form: Length, then Width, then Thickness (the user's report)
    await add('stock', {
      name: 'Birch ply',
      shape: 'block',
      length: '600',
      width: '400',
      thickness: '18',
      material: { name: 'Birch plywood', class: 'sheetGood' },
    })
    await user.click(screen.getByRole('tab', { name: 'Stock' }))
    const stockGrid = await screen.findByRole('grid', { name: 'Stock' })
    await user.click(await within(stockGrid).findByRole('row', { name: /Birch ply/ }))
    const stock = await expectTabReachesAll(editor())
    const sizes = ['Length (X)', 'Width (Y)', 'Thickness (Z)'].map((l) => stock.indexOf(field(l)))
    expect(sizes[0]).toBeGreaterThan(-1)
    expect(sizes).toEqual([sizes[0], sizes[0]! + 1, sizes[0]! + 2])
    // a machine: the Machine tab's fields
    await add('machine', {
      name: 'Router',
      controller: 'grbl',
      travel: { x: '800', y: '800', z: '100' },
      maxFeedRate: { x: '5000', y: '5000', z: '1000' },
      spindle: { control: 'manual', maxSpeed: '30000' },
      programUnits: 'mm',
      toolChanger: 'none',
    })
    await user.click(screen.getByRole('tab', { name: 'Machines' }))
    const machines = await screen.findByRole('grid', { name: 'Machines' })
    await user.click(await within(machines).findByRole('row', { name: /Router/ }))
    expect(await expectTabReachesAll(editor())).toContain(field('Travel Y'))
  })

  it('DF132 H1: the Spindle tab’s Holder: a preset fills the sizes, an edit says so, saved; None removes it', async () => {
    const { user, editor, add, get } = await renderLibrary()
    const id = await add('machine', {
      name: 'Router',
      controller: 'grbl',
      travel: { x: '800', y: '800', z: '100' },
      maxFeedRate: { x: '5000', y: '5000', z: '1000' },
      spindle: { control: 'gcode', maxSpeed: '24000' },
      programUnits: 'mm',
      toolChanger: 'none',
    })
    await user.click(screen.getByRole('tab', { name: 'Machines' }))
    const grid = await screen.findByRole('grid', { name: 'Machines' })
    await user.click(await within(grid).findByRole('row', { name: /Router/ }))
    const ed = editor()
    await openInspectorTab(user, ed, 'Spindle')
    const choice = within(ed).getByRole('combobox', { name: 'Collet nut' })
    expect(choice).toHaveTextContent('None (not checked)')
    expect(within(ed).queryByLabelText('Nut diameter', { selector: 'input' })).toBeNull()
    await user.click(choice)
    const er11 = await screen.findByRole('option', { name: 'ER11 nut (300–500 W spindle)' })
    expect(er11).toHaveAccessibleDescription('Nut Ø19 × 12 · body Ø52 mm · shank ≤ 7 mm')
    await user.click(er11)
    const field = (name: string) => within(ed).getByLabelText(name, { selector: 'input' })
    await waitFor(() => expect(field('Nut diameter')).toHaveValue('19'))
    expect(field('Nut length')).toHaveValue('12')
    expect(field('Body diameter')).toHaveValue('52')
    expect(field('Max shank')).toHaveValue('7')
    await user.click(field('Nut length'))
    expect(
      within(ed).getByRole('img', { name: 'Holder drawing: Nut length highlighted' }),
    ).toBeInTheDocument()
    await expectNoAxeViolations()

    // an edited size keeps the preset; a body narrower than the nut is the core's issue
    await user.clear(field('Nut diameter'))
    await user.type(field('Nut diameter'), '20{Enter}')
    expect(choice).toHaveTextContent('ER11 nut (300–500 W spindle), edited')
    await user.clear(field('Body diameter'))
    await user.type(field('Body diameter'), '18{Enter}')
    expect(field('Body diameter')).toHaveAccessibleDescription(/at least the nut diameter/i)
    await user.clear(field('Body diameter'))
    await user.type(field('Body diameter'), '52{Enter}')
    await user.click(within(ed).getByRole('button', { name: 'Save' }))
    await waitFor(() =>
      expect(
        (get('machine', id) as unknown as { holder?: { preset: string; nutDiameter: object } })
          .holder,
      ).toMatchObject({ preset: 'er11', nutDiameter: { exact: { num: '20', den: '1' } } }),
    )

    // the collet depth is the spindle's, not the nut's: another preset keeps it (DF945)
    await user.type(field('Collet depth'), '25{Enter}')
    await user.click(choice)
    await user.click(await screen.findByRole('option', { name: /^ER16 nut/ }))
    expect(field('Nut diameter')).toHaveValue('32')
    expect(field('Collet depth')).toHaveValue('25')
    await user.click(within(ed).getByRole('button', { name: 'Save' }))
    await waitFor(() =>
      expect(get('machine', id)).toMatchObject({
        holder: { preset: 'er16', colletDepth: { source: '25' } },
      }),
    )

    // None removes the holder
    await user.click(choice)
    await user.click(await screen.findByRole('option', { name: 'None (not checked)' }))
    expect(within(ed).queryByLabelText('Nut diameter', { selector: 'input' })).toBeNull()
    await user.click(within(ed).getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(get('machine', id)).not.toHaveProperty('holder'))
  })

  it('DF945: the empty max and min stickout show computed values; the min follows the machines’ collet depths', async () => {
    const { user, row, editor, add } = await renderLibrary()
    const machine = (name: string, colletDepth: string) =>
      add('machine', {
        name,
        controller: 'grbl',
        travel: { x: '800', y: '800', z: '100' },
        maxFeedRate: { x: '5000', y: '5000', z: '1000' },
        spindle: { control: 'gcode', maxSpeed: '24000' },
        programUnits: 'mm',
        toolChanger: 'none',
        holder: { preset: 'er11', colletDepth },
      })
    await add('tool', {
      name: 'Quarter',
      type: 'flatEndMill',
      diameter: '6.35',
      shankDiameter: '6.35',
      fluteLength: '25.4',
      overallLength: '63.5',
      fluteCount: '2',
    })
    await user.click(await waitFor(() => row(/Quarter/)))
    const field = (name: string) => within(editor()).getByLabelText(name, { selector: 'input' })
    expect(field('Max stickout')).toHaveAttribute('placeholder', 'Default: 44.4 mm')
    expect(field('Min stickout')).toHaveAttribute('placeholder', 'No collet depth')
    await machine('Small', '25')
    await waitFor(() =>
      expect(field('Min stickout')).toHaveAttribute('placeholder', 'Default: 38.5 mm'),
    )
    await machine('Large', '40')
    await waitFor(() => expect(field('Min stickout')).toHaveAttribute('placeholder', 'Per machine'))
    // min ≤ max is checked as typed
    await user.type(field('Max stickout'), '30{Enter}')
    await user.type(field('Min stickout'), '31{Enter}')
    expect(field('Min stickout')).toHaveAccessibleDescription(/max stickout/i)
  })

  it('DF198 BH1: Bed holes: a new pattern sized to the travel, preview, left out by click and label, Paste, saved with the labelled holes; removed', async () => {
    const { user, editor, add, get, d } = await renderLibrary()
    const id = await add('machine', {
      name: '3020',
      controller: 'grbl',
      travel: { x: '300', y: '200', z: '50' },
      maxFeedRate: { x: '1000', y: '1000', z: '500' },
      spindle: { control: 'manual', maxSpeed: '10000' },
      programUnits: 'mm',
      toolChanger: 'none',
    })
    await user.click(screen.getByRole('tab', { name: 'Machines' }))
    const grid = await screen.findByRole('grid', { name: 'Machines' })
    await user.click(await within(grid).findByRole('row', { name: /3020/ }))
    const ed = editor()
    // closed while there is no pattern, "None" in its header
    const group = within(ed).getByRole('region', { name: 'Bed holes' })
    expect(within(group).getByRole('button', { name: /Bed holes/ })).toHaveAttribute(
      'aria-expanded',
      'false',
    )
    expect(group.querySelector('h3')).toHaveTextContent('None')
    await openInspectorGroup(user, ed, 'Bed holes')
    await user.click(within(group).getByRole('button', { name: 'Add a hole pattern' }))
    const grid1 = within(group).getByRole('group', { name: 'Grid 1' })
    const field = (scope: HTMLElement, name: string) =>
      within(scope).getByLabelText(name, { selector: 'input' })
    expect(field(grid1, 'First hole X')).toHaveValue('10')
    expect(field(grid1, 'Pitch Y')).toHaveValue('20')
    expect(field(grid1, 'Columns')).toHaveValue('15')
    expect(field(grid1, 'Rows')).toHaveValue('10')
    expect(
      within(group).getByRole('img', {
        name: 'Bed preview: 150 holes on the 300 mm × 200 mm travel',
      }),
    ).toBeInTheDocument()
    // RL10: the caption at rest is a label; the sentence is its (i)
    expect(within(group).getByText('Point for labels · click to leave out')).toBeVisible()
    expect(
      within(group).getByRole('button', { name: 'About the bed preview' }),
    ).toHaveAccessibleDescription(/click a grid hole to leave it out/)
    await expectNoAxeViolations()

    // the doc's example grid: first hole at X 16.8; B2 left out by a click, C3 by its label
    await user.clear(field(grid1, 'First hole X'))
    await user.type(field(grid1, 'First hole X'), '16.8{Enter}')
    const hole = (label: string) => group.querySelector<SVGCircleElement>(`[data-hole="${label}"]`)!
    await user.hover(hole('B2'))
    expect(within(group).getByText('B2 · X 36.8 mm · Y 30 mm')).toBeInTheDocument()
    await user.click(hole('B2'))
    const omit = field(group, 'Left out')
    expect(omit).toHaveValue('B2')
    expect(hole('B2')).toHaveAttribute('data-omitted', 'true')
    await user.type(omit, ', c3{Enter}')
    expect(omit).toHaveValue('B2, C3')
    expect(within(group).getByRole('img', { name: /148 holes/ })).toBeInTheDocument()

    // Paste…: a bad line is named and blocks; two good lines replace the extra holes
    await user.click(within(group).getByRole('button', { name: 'Paste…' }))
    const dialog = await screen.findByRole('dialog', { name: 'Extra holes' })
    const text = within(dialog).getByRole('textbox', { name: 'Hole centres' })
    await user.type(text, 'x;y{Enter}5; 5{Enter}oops{Enter}')
    expect(within(dialog).getByRole('alert')).toHaveTextContent('Line 3: not two lengths')
    expect(within(dialog).getByRole('button', { name: 'Use 1 hole' })).toBeDisabled()
    await user.clear(text)
    await user.type(text, '5, 5{Enter}310, 5')
    await expectNoAxeViolations()
    await user.click(within(dialog).getByRole('button', { name: 'Use 2 holes' }))
    expect(within(group).getByText('2 holes')).toBeInTheDocument()
    // the extra hole at (5, 5) adds a column and a row: the left-out holes keep their place
    expect(omit).toHaveValue('C3, D4')
    await user.click(within(ed).getByRole('button', { name: 'Save' }))
    await waitFor(() =>
      expect(
        (get('machine', id) as unknown as { bed?: { omit: string[]; extra: unknown[] } }).bed,
      ).toMatchObject({
        omit: ['C3', 'D4'],
        extra: [[{ source: '5' }, { source: '5' }], expect.anything()],
      }),
    )
    const holes = (
      get('machine', id) as unknown as { holes: { label: string; x: number; y: number }[] }
    ).holes
    expect(holes[0]).toEqual({ label: 'A1', x: 5, y: 5 })
    expect(holes).toHaveLength(150)

    // a count over the limit is refused at the field; too many holes in all is the group's
    await user.clear(field(grid1, 'Columns'))
    await user.type(field(grid1, 'Columns'), '0{Enter}')
    expect(field(grid1, 'Columns')).toHaveAccessibleDescription(/whole number from 1 to 100/)
    await user.clear(field(grid1, 'Columns'))
    await user.type(field(grid1, 'Columns'), '100{Enter}')
    await user.clear(field(grid1, 'Rows'))
    await user.type(field(grid1, 'Rows'), '30{Enter}')
    expect(within(group).getByRole('alert')).toHaveTextContent(/2000 holes in all/)
    expect(d).toBeDefined()

    // removing the pattern: saved without a bed
    await user.click(within(group).getByRole('button', { name: 'Remove the hole pattern' }))
    expect(within(group).getByRole('button', { name: 'Add a hole pattern' })).toBeInTheDocument()
    await user.click(within(ed).getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(get('machine', id)).not.toHaveProperty('bed'))
  })

  it('DF198 BH8: Flush inserts: a switch with its (i), off by default, saved as inserts: true and removed when off', async () => {
    const { user, editor, add, get } = await renderLibrary()
    const id = await add('machine', {
      name: '3020',
      controller: 'grbl',
      travel: { x: '300', y: '200', z: '50' },
      maxFeedRate: { x: '1000', y: '1000', z: '500' },
      spindle: { control: 'manual', maxSpeed: '10000' },
      programUnits: 'mm',
      toolChanger: 'none',
    })
    await user.click(screen.getByRole('tab', { name: 'Machines' }))
    const grid = await screen.findByRole('grid', { name: 'Machines' })
    await user.click(await within(grid).findByRole('row', { name: /3020/ }))
    const ed = editor()
    const group = within(ed).getByRole('region', { name: 'Bed holes' })
    await openInspectorGroup(user, ed, 'Bed holes')
    // no switch without a pattern
    expect(within(group).queryByRole('switch', { name: 'Flush inserts' })).toBeNull()
    await user.click(within(group).getByRole('button', { name: 'Add a hole pattern' }))
    const inserts = within(group).getByRole('switch', { name: 'Flush inserts' })
    expect(inserts).not.toBeChecked()
    // a label and a switch; the sentence is its (i), the switch's description
    expect(inserts).toHaveAccessibleDescription(/flush with the spoilboard top/)
    await expectNoAxeViolations()
    await user.click(inserts)
    expect(inserts).toBeChecked()
    await user.click(within(ed).getByRole('button', { name: 'Save' }))
    await waitFor(() =>
      expect((get('machine', id) as unknown as { bed?: { inserts?: boolean } }).bed).toMatchObject({
        inserts: true,
      }),
    )
    await user.click(inserts)
    await user.click(within(ed).getByRole('button', { name: 'Save' }))
    await waitFor(() =>
      expect((get('machine', id) as unknown as { bed?: object }).bed).not.toHaveProperty('inserts'),
    )
  })

  it("DF132 H6: a tool's own holder in Details: a preset fills the sizes, saved, named in the summary; Machine's holder removes it", async () => {
    const { user, row, editor, get, flat6 } = await renderLibrary()
    await user.click(row(/Flat 6/))
    const ed = editor()
    const details = () => within(ed).getByRole('button', { name: /^Details/ })
    await user.click(details())
    const choice = within(ed).getByRole('combobox', { name: 'Holder' })
    expect(choice).toHaveTextContent("Machine's holder")
    expect(within(ed).queryByLabelText('Nut diameter', { selector: 'input' })).toBeNull()
    await user.click(choice)
    await user.click(await screen.findByRole('option', { name: 'ER16 nut' }))
    const field = (name: string) => within(ed).getByLabelText(name, { selector: 'input' })
    await waitFor(() => expect(field('Nut diameter')).toHaveValue('32'))
    expect(field('Nut length')).toHaveValue('18')
    expect(field('Body diameter')).toHaveValue('65')
    await user.click(field('Body diameter'))
    expect(
      within(ed).getByRole('img', { name: 'Holder drawing: Body diameter highlighted' }),
    ).toBeInTheDocument()
    await expectNoAxeViolations()
    await user.click(within(ed).getByRole('button', { name: 'Save' }))
    await waitFor(() =>
      expect((get('tool', flat6) as unknown as { holder?: { preset: string } }).holder).toEqual(
        expect.objectContaining({ preset: 'er16' }),
      ),
    )
    // closed, the Details heading names the holder
    await user.click(details())
    expect(details()).toHaveTextContent('ER16 nut holder')
    await user.click(details())
    await user.click(choice)
    await user.click(await screen.findByRole('option', { name: "Machine's holder" }))
    expect(within(ed).queryByLabelText('Nut diameter', { selector: 'input' })).toBeNull()
    await user.click(within(ed).getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(get('tool', flat6)).not.toHaveProperty('holder'))
  })

  it('offers Import $$… only for a saved machine without unsaved changes', async () => {
    const { user, editor } = await renderLibrary()
    await user.click(screen.getByRole('tab', { name: 'Machines' }))
    await screen.findByRole('grid', { name: 'Machines' })
    await user.click(screen.getByRole('button', { name: /New machine/ }))
    // disabled with its reason in the tooltip's line (HL7): aria-disabled, a click opens nothing
    const importButton = within(editor()).getByRole('button', { name: 'Import $$…' })
    expect(importButton).toHaveAttribute('aria-disabled', 'true')
    await user.hover(importButton)
    expect(await screen.findByRole('tooltip')).toHaveTextContent('Save the machine first')
    await user.click(importButton)
    expect(screen.queryByRole('dialog', { name: /Import/ })).toBeNull()
    // DF231: a machine not yet saved has no Controller tab
    expect(within(editor()).queryByRole('tab', { name: 'Controller' })).toBeNull()
  })

  it('DF231: the Controller tab: Not captured, then the kept $$ from Import $$… (nothing ticked) and from a connect, offline', async () => {
    const { user, editor, get, add, library } = await renderLibrary()
    const id = await add('machine', {
      name: 'Router',
      controller: 'grbl',
      travel: { x: '800', y: '800', z: '100' },
      maxFeedRate: { x: '5000', y: '5000', z: '1000' },
      spindle: { control: 'manual', maxSpeed: '30000' },
      programUnits: 'mm',
      toolChanger: 'none',
      softLimits: true,
    })
    await user.click(screen.getByRole('tab', { name: 'Machines' }))
    const grid = await screen.findByRole('grid', { name: 'Machines' })
    await user.click(await within(grid).findByRole('row', { name: /Router/ }))
    await openInspectorTab(user, editor(), 'Controller')
    // empty state: a label with its (i)
    expect(within(editor()).getByText('Not captured')).toBeInTheDocument()
    expect(
      within(editor()).getByRole('button', { name: 'About Not captured' }),
    ).toHaveAccessibleDescription(/Saved when DFYOM connects to this machine over a serial port/)
    await expectNoAxeViolations()

    // Import $$… with nothing ticked keeps the $$ only
    await user.click(within(editor()).getByRole('button', { name: 'Import $$…' }))
    const dialog = await screen.findByRole('dialog', { name: 'Import GRBL settings' })
    await user.click(within(dialog).getByLabelText('GRBL $$ output'))
    await user.paste('$20=1\n$110=6000.000\n$111=5000\n$0=10')
    await user.click(within(dialog).getByRole('button', { name: 'Compare' }))
    await user.click(await within(dialog).findByRole('checkbox', { name: /Max rate X \(\$110\)/ }))
    await user.click(within(dialog).getByRole('button', { name: 'Save $$ only' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    const stored = get('machine', id) as unknown as {
      revision: number
      maxFeedRate: { x: { source: string } }
      controllerSettings?: { source: string; settings: Record<string, number> }
    }
    expect(stored.revision).toBe(2)
    expect(stored.maxFeedRate.x.source).toBe('5000')
    expect(stored.controllerSettings).toMatchObject({
      source: 'import',
      settings: { '0': 10, '20': 1, '110': 6000, '111': 5000 },
    })
    const table = await within(editor()).findByRole('table', { name: 'Controller settings' })
    expect(within(editor()).getByText(/^Imported /)).toBeInTheDocument()
    // the row that differs from the machine's saved values is marked, with its copy line
    const differs = within(table).getByRole('row', { name: /\$110/ })
    expect(differs).toHaveAttribute('data-differs')
    expect(differs).toHaveTextContent('Differs from the machine')
    expect(within(differs).getByRole('button', { name: 'Copy $110=5000' })).toBeInTheDocument()
    expect(within(table).getByRole('row', { name: /\$111/ })).not.toHaveAttribute('data-differs')
    await expectNoAxeViolations()

    // a serial connect's capture (port and $I) shows once the library says it changed
    expect(
      (
        await library.captureControllerSettings(id, {
          settings: { '110': 5000, '130': 800 },
          version: '1.1h.20190830',
          build: { letters: 'VZ', blocks: 15, rx: 128 },
          capturedAt: '2026-12-06T09:30:00.000Z',
          source: 'connect',
          port: '/dev/cu.usbmodem1101',
        })
      ).unwrap().written,
    ).toBe(true)
    expect(
      await within(editor()).findByText(/^Read .* · \/dev\/cu\.usbmodem1101$/),
    ).toBeInTheDocument()
    expect(within(editor()).getByText('Grbl 1.1h.20190830')).toBeInTheDocument()
    const rows = within(within(editor()).getByRole('table', { name: 'Controller settings' }))
    expect(rows.getByRole('row', { name: /\$110/ })).not.toHaveAttribute('data-differs')
    await expectNoAxeViolations()
  })
})
