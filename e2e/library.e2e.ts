// The Library window in the built app (task L1, hidden like every window): the toolbar's
// "Library" opens one window (again: the same one), a new tool is drafted ("Unsaved") and saved,
// then edited and saved again, and the design tool field lists it. The context link "Edit in
// library" is not used here (plan mode); the leave prompt and conflicts are covered by component
// tests. The Workholding tab (WL3): duplicate the built-in toe clamp, change a size, make it the
// default. A tapered ball end mill (DF124 T3): typed in, read-outs (the groove width at 1 mm too) and
// hint, saved and listed, then picked in a Line's tool field and an engraved pattern's Cut, whose
// read-out shows its groove width (T3 follow-up). A tool's own holder (DF132 H6) on the chamfer mill.
// Help tips (DF229): HL2 a machine field's More › opens its article; HL3 a tool field's does too,
// and the machine's labels stay on one line at 1280 × 800 with their $N chip.
// Docs: docs/conventions/ui-library-window.md, docs/modes/workholding-library.md,
// docs/conventions/testing.md#end-to-end
import { resolve } from 'node:path'
import type { Locator, Page } from '@playwright/test'
import {
  closeApp,
  closeDialog,
  expect,
  openInspectorGroup,
  openInspectorTab,
  revealField,
  test,
} from './app.fixture'

const RENDERS = process.env['DFYOM_RENDERS'] === '1'
/** DF229 HL2: with DFYOM_HL2_SHOTS=<dir>, hl2-* captures at 1280 × 800 there (light and dark). */
const HL2_SHOTS = process.env['DFYOM_HL2_SHOTS']
/** DF229 HL3: with DFYOM_HL3_SHOTS=<dir>, hl3-* captures at 1280 × 800 there (light and dark). */
const HL3_SHOTS = process.env['DFYOM_HL3_SHOTS']

/** `win` in light and dark, the theme set through `main`'s bridge (a hover in `win` stays). */
async function shootHl2(main: Page, win: Page, name: string, dir = HL2_SHOTS): Promise<void> {
  if (dir === undefined) return
  for (const theme of ['light', 'dark'] as const) {
    await main.evaluate(
      (t) =>
        (
          globalThis as unknown as {
            dfyom: { settings: { update(p: { theme: string }): Promise<unknown> } }
          }
        ).dfyom.settings.update({ theme: t }),
      theme,
    )
    await expect(win.locator('html')).toHaveAttribute('data-theme', theme)
    await win.waitForTimeout(450)
    await win.screenshot({ path: `${dir}/${name}-${theme}.png` })
  }
}
// DFYOM_RENDERS_DIR: another folder for review renders that are not kept in the repo
const rendersDir =
  process.env['DFYOM_RENDERS_DIR'] ?? resolve(__dirname, '../design/features/renders')

/** With DFYOM_RENDERS=1: the Library window in light and dark (the theme is set in `main`). */
async function render(main: Page, lib: Page, name: string): Promise<void> {
  if (!RENDERS) return
  const settings = main.getByRole('dialog', { name: 'Settings' })
  for (const theme of ['light', 'dark'] as const) {
    await main.getByRole('button', { name: 'Settings' }).click()
    await settings.getByRole('radio', { name: theme === 'light' ? 'Light' : 'Dark' }).click()
    await settings.getByRole('button', { name: 'Done' }).click()
    await expect(lib.locator('html')).toHaveAttribute('data-theme', theme)
    await lib.waitForTimeout(400)
    await lib.screenshot({ path: `${rendersDir}/${name}-${theme}.png` })
  }
}

/** DF229 HL3: the labels of `scope`'s fields that wrap past one control row. */
async function wrappedLabels(scope: Locator): Promise<string[]> {
  // runs in the renderer; this tsconfig has no DOM lib, hence the structural types
  type Label = {
    offsetParent: unknown
    textContent: string | null
    style: { width: string }
    getBoundingClientRect(): { width: number; height: number }
  }
  return scope.evaluate((el) => {
    const view = globalThis as unknown as {
      getComputedStyle(l: Label): { minHeight: string }
    }
    const labels = (
      el as unknown as { querySelectorAll(s: string): Iterable<Label> }
    ).querySelectorAll('[data-help-article] > label')
    return [...labels]
      .filter((l) => l.offsetParent !== null)
      .filter(
        (l) =>
          l.getBoundingClientRect().height > parseFloat(view.getComputedStyle(l).minHeight) + 1,
      )
      .map((l) => {
        // the width it needs on one line, for the failure message
        l.style.width = 'max-content'
        const needed = Math.ceil(l.getBoundingClientRect().width)
        l.style.width = ''
        return `${l.textContent ?? ''} (${needed} px)`
      })
  })
}

const input = (scope: Locator, label: string) =>
  scope.getByLabel(label, { exact: true }).and(scope.locator('input'))

async function setField(scope: Locator, label: string, value: string): Promise<void> {
  const field = input(scope, label)
  await field.fill(value)
  await field.press('Enter')
  await field.blur()
}

test('library window: add and edit a tool, see it in the design tool field @library', async ({
  dfyom,
}) => {
  test.setTimeout(120_000)
  const page = await dfyom.app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  const navigator = page.getByRole('navigation', { name: 'Navigator' })
  const inspector = page.getByRole('complementary', { name: 'Inspector' })

  await navigator.getByRole('button', { name: 'New project' }).click()
  const dialog = page.getByRole('dialog', { name: 'New project' })
  await dialog.getByRole('textbox', { name: 'Project name' }).fill('Shop')
  await dialog.getByRole('button', { name: 'Create project' }).click()
  await page
    .getByRole('dialog', { name: 'Stock' })
    .getByRole('button', { name: 'Create part' })
    .click()
  await navigator.getByRole('button', { name: 'Add pocket' }).click()
  await expect(inspector.getByRole('heading', { name: 'Pocket 1' })).toBeVisible()
  await page.keyboard.press('ControlOrMeta+Enter')
  const tool = inspector.getByRole('region', { name: 'Tool' })
  const combo = tool.getByRole('combobox', { name: 'Tool' })
  await expect(combo).toHaveText('6 mm flat end mill')

  // the toolbar's Library button opens the one Library window
  const opened = dfyom.app.waitForEvent('window')
  await page.getByRole('button', { name: 'Library', exact: true }).click()
  const lib = await opened
  await lib.waitForLoadState('domcontentloaded')
  await expect(lib).toHaveTitle(/Library/)
  await expect(lib.getByRole('tab', { name: 'Tools' })).toHaveAttribute('aria-selected', 'true')
  await page.getByRole('button', { name: 'Library', exact: true }).click()
  await expect.poll(() => dfyom.app.windows().length).toBe(2)

  // a new tool: drafted ("Unsaved"), then saved
  await lib.getByRole('button', { name: 'New tool' }).click()
  const editor = lib.getByRole('region', { name: 'Item editor' })
  const grid = lib.getByRole('grid', { name: 'Tools' })
  await expect(grid.getByRole('row', { name: /Unsaved/ })).toBeVisible()
  await editor.getByRole('textbox', { name: 'Name' }).fill('Shop flat 6')
  await setField(editor, 'Flute length', '18')
  await editor.getByRole('button', { name: 'Save' }).click()
  const row = grid.getByRole('row', { name: /Shop flat 6/ })
  await expect(row).toHaveAttribute('aria-selected', 'true')
  await expect(grid.getByRole('row', { name: /Unsaved/ })).toHaveCount(0)

  // edit it: the focused dimension is highlighted in the drawing; Ctrl/Cmd+S saves
  const lcf = input(editor, 'Flute length')
  await lcf.focus()
  await expect(editor.getByRole('img', { name: 'Tool drawing: LCF highlighted' })).toBeVisible()
  await editor.getByRole('textbox', { name: 'Name' }).fill('Shop flat 6 long')
  await expect(row).toContainText('Unsaved')
  await lib.keyboard.press('ControlOrMeta+s')
  await expect(grid.getByRole('row', { name: /Shop flat 6 long/ })).not.toContainText('Unsaved')

  // DF229 HL3: a tool field's (i) shows its help tip; More › opens its article in the Help window
  await lib.setViewportSize({ width: 1280, height: 800 })
  const flute = editor.locator('[data-help-article="flute-length"]')
  await flute.getByTestId('field-info').hover()
  const tip = lib.getByRole('tooltip')
  await expect(tip).toContainText('Length of the cutting edges')
  await expect(tip).toContainText('Typical')
  await shootHl2(page, lib, 'hl3-lib-tool-tip', HL3_SHOTS)
  const helpOpened = dfyom.app.waitForEvent('window')
  await tip.getByRole('button', { name: 'More in Help' }).click()
  const help = await helpOpened
  await help.waitForLoadState('domcontentloaded')
  await expect(help.getByRole('heading', { level: 1 })).toHaveText('Flute length')
  if (HL3_SHOTS !== undefined) {
    // the stock form with its Thickness tip (captures only)
    await lib.mouse.move(0, 0)
    await lib.mouse.move(2, 400)
    await expect(tip).toHaveCount(0)
    await lib.getByRole('tab', { name: 'Stock' }).click()
    await lib.getByRole('button', { name: 'New stock' }).click()
    await editor
      .locator('[data-help-article="stock#thickness-and-tolerance"]')
      .getByTestId('field-info')
      .hover()
    await expect(tip).toContainText('Height along Z')
    await shootHl2(page, lib, 'hl3-lib-stock', HL3_SHOTS)
  }

  // the design tool field lists it (it fits the pocket's 3 mm corner)
  await combo.click()
  const listbox = page.getByRole('listbox')
  await expect(listbox.getByRole('option', { name: /^Shop flat 6 long · Ø 6 mm/ })).toBeVisible()
  await listbox.getByRole('option', { name: /^Shop flat 6 long/ }).click()
  await expect(combo).toHaveText(/Shop flat 6 long/)
  expect(dfyom.rendererErrors).toEqual([])
})

test('library window: a new chamfer mill with its angle, tip and drawing (U4) @library', async ({
  dfyom,
}) => {
  test.setTimeout(120_000)
  const page = await dfyom.app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  const navigator = page.getByRole('navigation', { name: 'Navigator' })
  await navigator.getByRole('button', { name: 'New project' }).click()
  const dialog = page.getByRole('dialog', { name: 'New project' })
  await dialog.getByRole('textbox', { name: 'Project name' }).fill('Chamfer mills')
  await dialog.getByRole('button', { name: 'Create project' }).click()
  // no part (B1: the app used to be closed with a part only, see the last test)
  await closeDialog(page.getByRole('dialog', { name: 'Stock' }), 'Cancel')

  const opened = dfyom.app.waitForEvent('window')
  await page.getByRole('button', { name: 'Library', exact: true }).click()
  const lib = await opened
  await lib.waitForLoadState('domcontentloaded')
  if (RENDERS) await lib.setViewportSize({ width: 1100, height: 760 })
  await lib.getByRole('button', { name: 'New tool' }).click()
  const editor = lib.getByRole('region', { name: 'Item editor' })
  const grid = lib.getByRole('grid', { name: 'Tools' })

  // the type is offered for new tools, with "V-bit" in its hint
  await editor.getByRole('combobox', { name: 'Type' }).click()
  const option = lib.getByRole('option', { name: 'Chamfer mill' })
  await expect(option).toContainText('V-bit')
  await option.click()
  await expect(input(editor, 'Tip diameter')).toHaveAttribute('placeholder', '0: pointed')
  await setField(editor, 'Diameter', '12')
  await expect(editor.getByRole('heading', { name: 'Chamfer 90° Ø12' })).toBeVisible()
  // the drawing: the cone with its tip flat, the focused dimension highlighted
  await input(editor, 'Included angle').focus()
  await expect(
    editor.getByRole('img', { name: 'Tool drawing: included angle highlighted' }),
  ).toBeVisible()
  await render(page, lib, 'u4-chamfer-mill')
  // material, coating and notes wait in the collapsed Details group (DF1)
  const details = editor.getByRole('button', { name: /^Details/ })
  await expect(details).toHaveAttribute('aria-expanded', 'false')
  await expect(editor.getByRole('combobox', { name: 'Tool material' })).toHaveCount(0)
  await details.click()
  await expect(details).toHaveAttribute('aria-expanded', 'true')
  await editor.getByRole('textbox', { name: 'Notes' }).scrollIntoViewIfNeeded()
  await expect(editor.getByRole('combobox', { name: 'Tool material' })).toBeVisible()
  await render(page, lib, 'df1-tool-details')
  // DF132 H6: the tool's own holder (it replaces the machine's), a preset filling the sizes
  const holder = editor.getByRole('combobox', { name: 'Holder' })
  await expect(holder).toHaveText("Machine's holder")
  await holder.click()
  await lib.getByRole('option', { name: 'ER16 nut' }).click()
  await expect(input(editor, 'Nut diameter')).toHaveValue('32')
  await input(editor, 'Nut length').scrollIntoViewIfNeeded()
  await render(page, lib, 'df132-tool-holder')
  await editor.getByRole('button', { name: 'Save' }).click()
  // the saved row is listed a moment before the draft row goes: wait for the draft row to go
  await expect(grid.getByRole('row', { name: /Unsaved/ })).toHaveCount(0)
  const row = grid.getByRole('row', { name: /Chamfer 90° Ø12/ })
  await expect(row).toHaveAttribute('aria-selected', 'true')
  await expect(row).toContainText('90°')
  await expect(row).not.toContainText('Unsaved')
  // the saved tool keeps its holder
  await expect(holder).toHaveText('ER16 nut')
  await expect(input(editor, 'Body diameter')).toHaveValue('65')
  expect(dfyom.rendererErrors).toEqual([])
})

test('library window: a new tapered ball end mill, 1/8″ shank, R0.25 at 3.6° per side (DF124 T3) @library', async ({
  dfyom,
}) => {
  test.setTimeout(120_000)
  const page = await dfyom.app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  const opened = dfyom.app.waitForEvent('window')
  await page.getByRole('button', { name: 'Library', exact: true }).click()
  const lib = await opened
  await lib.waitForLoadState('domcontentloaded')
  if (RENDERS) await lib.setViewportSize({ width: 1100, height: 760 })
  await lib.getByRole('button', { name: 'New tool' }).click()
  const editor = lib.getByRole('region', { name: 'Item editor' })
  const grid = lib.getByRole('grid', { name: 'Tools' })

  await editor.getByRole('combobox', { name: 'Type' }).click()
  await lib.getByRole('option', { name: 'Tapered ball end mill' }).click()
  // typed as the vendor lists it: tip, angle per side, shank; the large end follows the shank
  await setField(editor, 'Tip diameter (ball)', '0.5')
  await setField(editor, 'Taper angle (per side)', '1.8')
  await setField(editor, 'Shank diameter', '1/8 in')
  await expect(input(editor, 'Large end diameter')).toHaveValue('1/8 in')
  // Q153: 1.8° on 20 mm flutes is a cone of 42.8 mm: the hint asks about the angle
  await expect(editor.getByText(/is 1\.8° the angle per side\?/)).toBeVisible()
  await render(page, lib, 'df124-t3-tapered-hint')
  await setField(editor, 'Taper angle (per side)', '3.6')
  await expect(editor.getByText(/the angle per side\?/)).toHaveCount(0)
  await expect(editor.getByText('R 0.25 mm')).toBeVisible()
  await expect(editor.getByText('7.2° included', { exact: true })).toBeVisible()
  await expect(editor.getByText('Cone reaches Ø 3.175 mm at 21.5 mm')).toBeVisible()
  await expect(editor.getByText('Cuts a groove 0.6 mm wide at 1 mm deep')).toBeVisible()
  await input(editor, 'Taper angle (per side)').focus()
  await expect(
    editor.getByRole('img', { name: 'Tool drawing: taper angle highlighted' }),
  ).toBeVisible()
  await expect(editor.getByRole('heading', { name: 'Tapered ball R0.25 3.6°' })).toBeVisible()
  await render(page, lib, 'df124-t3-tapered-ball')
  await editor.getByRole('button', { name: 'Save' }).click()
  await expect(grid.getByRole('row', { name: /Unsaved/ })).toHaveCount(0)
  const row = grid.getByRole('row', { name: /Tapered ball R0.25 3.6°/ })
  await expect(row).toContainText('3.6°/side')
  await expect(row.locator('[data-type-icon="Tapered ball end mill"] svg')).toHaveCount(1)

  // stored: the values come back from the library after leaving the tab
  await lib.getByRole('tab', { name: 'Machines' }).click()
  await lib.getByRole('tab', { name: 'Tools' }).click()
  await grid.getByRole('row', { name: /Tapered ball R0.25 3.6°/ }).click()
  await expect(editor.getByRole('heading', { name: 'Tapered ball R0.25 3.6°' })).toBeVisible()
  await expect(input(editor, 'Tip diameter (ball)')).toHaveValue('0.5')
  await expect(input(editor, 'Taper angle (per side)')).toHaveValue('3.6')
  await expect(input(editor, 'Shank diameter')).toHaveValue('1/8 in')
  await expect(input(editor, 'Large end diameter')).toHaveValue('1/8 in')

  // T3 follow-up: picked in a Line's tool field in Design, and its groove width in the engraved
  // pattern's read-out (its Cut is the owned Line's tool field)
  const navigator = page.getByRole('navigation', { name: 'Navigator' })
  const inspector = page.getByRole('complementary', { name: 'Inspector' })
  await page.bringToFront()
  await navigator.getByRole('button', { name: 'New project' }).click()
  const dialog = page.getByRole('dialog', { name: 'New project' })
  await dialog.getByRole('textbox', { name: 'Project name' }).fill('Tapered')
  await dialog.getByRole('button', { name: 'Create project' }).click()
  await page
    .getByRole('dialog', { name: 'Stock' })
    .getByRole('button', { name: 'Create part' })
    .click()
  const add = async (group: string, item: string) => {
    await navigator.getByRole('button', { name: 'Add', exact: true }).click()
    await page
      .getByRole('menu')
      .getByRole('group', { name: group })
      .getByRole('menuitem', { name: item })
      .click()
  }
  const pickTapered = async () => {
    const combo = inspector.getByRole('combobox', { name: 'Tool' })
    await combo.click()
    await page
      .getByRole('listbox')
      .getByRole('option', { name: /^Tapered ball R0\.25 3\.6°/ })
      .click()
    await expect(combo).toHaveText(/Tapered ball R0\.25 3\.6°/)
  }
  await add('Operations', 'Line')
  await expect(inspector.getByRole('heading', { name: 'Line 1' })).toBeVisible()
  await pickTapered()
  await add('Features', 'Engraved pattern')
  await expect(inspector.getByRole('heading', { name: 'Engraved pattern 1' })).toBeVisible()
  await pickTapered()
  // the deepest groove (1 mm by default) of an R0.25 3.6° is 0.6 mm wide (the Library's read-out)
  await expect(inspector.locator('[data-engraving-readout]')).toContainText('grooves ≤ 0.6 mm wide')
  expect(dfyom.rendererErrors).toEqual([])
})

test('library window: a new machine in the tabs Machine / Motion / Spindle (DF110 S6) @library', async ({
  dfyom,
}) => {
  test.setTimeout(120_000)
  const page = await dfyom.app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  const opened = dfyom.app.waitForEvent('window')
  await page.getByRole('button', { name: 'Library', exact: true }).click()
  const lib = await opened
  await lib.waitForLoadState('domcontentloaded')
  await lib.getByRole('tab', { name: 'Machines' }).click()
  await lib.getByRole('button', { name: 'New machine' }).click()
  const editor = lib.getByRole('region', { name: 'Item editor' })
  const grid = lib.getByRole('grid', { name: 'Machines' })
  await editor.getByRole('textbox', { name: 'Name' }).fill('Shop router')
  // Machine (first): travel; the feeds are on Motion, the spindle on Spindle
  await expect(editor.getByRole('tab', { name: 'Machine', exact: true })).toHaveAttribute(
    'aria-selected',
    'true',
  )
  await setField(editor, 'Travel X', '750')
  await expect(input(editor, 'Max rate X')).toBeHidden()
  await openInspectorTab(editor, 'Motion')
  await setField(editor, 'Max rate X', '6000')
  await openInspectorTab(editor, 'Spindle')
  await setField(editor, 'Max spindle speed', '24000')
  // a field on another tab is revealed like a message's target (its tab selected)
  await revealField(editor, 'Junction deviation')
  await expect(editor.getByRole('tab', { name: 'Motion' })).toHaveAttribute('aria-selected', 'true')
  await setField(editor, 'Junction deviation', '0.01')
  // notes wait in the closed Notes accordion of the Machine tab
  await openInspectorTab(editor, 'Machine')
  const notes = await openInspectorGroup(editor, 'Notes')
  await notes.getByRole('textbox', { name: 'Notes' }).fill('By the window')
  await editor.getByRole('button', { name: 'Save' }).click()
  await expect(grid.getByRole('row', { name: /Unsaved/ })).toHaveCount(0)
  const row = grid.getByRole('row', { name: /Shop router/ })
  await expect(row).toHaveAttribute('aria-selected', 'true')
  await expect(row).toContainText('750')
  await expect(row).toContainText('24000')

  // DF229 HL2: a field's (i) shows its help tip with the $N; More › opens its article in the
  // one Help window
  await lib.setViewportSize({ width: 1280, height: 800 })
  const pullOff = editor.locator('[data-help-article="pull-off"]')
  await expect(pullOff.locator('[data-help-target="grbl-27"]')).toBeVisible()
  await pullOff.getByTestId('field-info').hover()
  const tip = lib.getByRole('tooltip')
  await expect(tip).toContainText('Homing backs off')
  await expect(tip).toContainText('$27')
  await shootHl2(page, lib, 'hl2-lib-machine-machine')
  const helpOpened = dfyom.app.waitForEvent('window')
  await tip.getByRole('button', { name: 'More in Help' }).click()
  const help = await helpOpened
  await help.waitForLoadState('domcontentloaded')
  await help.setViewportSize({ width: 1280, height: 800 })
  await expect(help.getByRole('heading', { level: 1 })).toHaveText('Pull-off')
  await shootHl2(page, help, 'hl2-help-pull-off')
  // DF229 HL3: with the $N chip and the (i), every label stays on one line at 1280 × 800
  await lib.mouse.move(0, 0)
  await lib.mouse.move(2, 400)
  await expect(tip).toHaveCount(0)
  const wrapped: string[] = []
  for (const tab of ['Machine', 'Motion', 'Spindle', 'Laser']) {
    await openInspectorTab(editor, tab)
    wrapped.push(...(await wrappedLabels(editor)).map((l) => `${tab}: ${l}`))
  }
  expect(wrapped).toEqual([])
  await openInspectorTab(editor, 'Motion')
  await shootHl2(page, lib, 'hl3-lib-machine-motion', HL3_SHOTS)
  await openInspectorTab(editor, 'Machine')
  // the other tabs' tips (captures only)
  if (HL2_SHOTS !== undefined)
    for (const [tab, field] of [
      ['Motion', 'max-rate'],
      ['Spindle', 'spindle-speed#max-spindle-speed'],
    ] as const) {
      // two moves: a hoverable tip closes once the pointer leaves its grace area
      await lib.mouse.move(0, 0)
      await lib.mouse.move(2, 400)
      await expect(tip).toHaveCount(0)
      await openInspectorTab(editor, tab)
      await editor
        .locator(`[data-help-article="${field}"]`)
        .first()
        .getByTestId('field-info')
        .hover()
      await expect(tip.last()).toBeVisible()
      await shootHl2(page, lib, `hl2-lib-machine-${tab.toLowerCase()}`)
    }
  expect(dfyom.rendererErrors).toEqual([])
})

test('library window: an ER11 holder on a machine, edited, kept after reopening the window (DF132 H1) @library', async ({
  dfyom,
}) => {
  test.setTimeout(120_000)
  const page = await dfyom.app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  const open = async () => {
    const opened = dfyom.app.waitForEvent('window')
    await page.getByRole('button', { name: 'Library', exact: true }).click()
    const lib = await opened
    await lib.waitForLoadState('domcontentloaded')
    if (RENDERS) await lib.setViewportSize({ width: 1100, height: 900 })
    await lib.getByRole('tab', { name: 'Machines' }).click()
    return lib
  }
  let lib = await open()
  await lib.getByRole('button', { name: 'New machine' }).click()
  let editor = lib.getByRole('region', { name: 'Item editor' })
  await editor.getByRole('textbox', { name: 'Name' }).fill('ER11 router')
  await openInspectorTab(editor, 'Spindle')
  const nut = () => editor.getByRole('combobox', { name: 'Collet nut' })
  await expect(nut()).toHaveText('None (not checked)')
  await nut().click()
  await lib.getByRole('option', { name: 'ER11 nut (300–500 W spindle)' }).click()
  await expect(input(editor, 'Nut diameter')).toHaveValue('19')
  await expect(input(editor, 'Body diameter')).toHaveValue('52')
  await setField(editor, 'Nut length', '13')
  await expect(nut()).toHaveText('ER11 nut (300–500 W spindle), edited')
  await editor.getByRole('button', { name: 'Save' }).click()
  await expect(
    lib.getByRole('grid', { name: 'Machines' }).getByRole('row', { name: /Unsaved/ }),
  ).toHaveCount(0)
  await lib.close()

  // reopened: the machine keeps the preset and the edited size
  lib = await open()
  editor = lib.getByRole('region', { name: 'Item editor' })
  await lib
    .getByRole('grid', { name: 'Machines' })
    .getByRole('row', { name: /ER11 router/ })
    .click()
  await openInspectorTab(editor, 'Spindle')
  await expect(nut()).toHaveText('ER11 nut (300–500 W spindle), edited')
  await expect(input(editor, 'Nut diameter')).toHaveValue('19')
  await expect(input(editor, 'Nut length')).toHaveValue('13')
  await expect(input(editor, 'Max shank')).toHaveValue('7')
  await input(editor, 'Nut length').focus()
  await expect(
    editor.getByRole('img', { name: 'Holder drawing: Nut length highlighted' }),
  ).toBeVisible()
  // the render without the field's adjust popover and tip
  await editor.getByRole('heading', { name: 'ER11 router' }).click()
  await render(page, lib, 'df132-holder')
  expect(dfyom.rendererErrors).toEqual([])
})

test('library window: a laser head with a preset, kept after reopening the window, in inches too (DF234 LZ2) @library', async ({
  dfyom,
}) => {
  test.setTimeout(120_000)
  const page = await dfyom.app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  const open = async () => {
    const opened = dfyom.app.waitForEvent('window')
    await page.getByRole('button', { name: 'Library', exact: true }).click()
    const lib = await opened
    await lib.waitForLoadState('domcontentloaded')
    await lib.setViewportSize({ width: 1100, height: 900 })
    await lib.getByRole('tab', { name: 'Machines' }).click()
    return lib
  }
  let lib = await open()
  await lib.getByRole('button', { name: 'New machine' }).click()
  let editor = lib.getByRole('region', { name: 'Item editor' })
  await editor.getByRole('textbox', { name: 'Name' }).fill('Laser router')
  await openInspectorTab(editor, 'Laser')
  await expect(editor.getByText('No laser head')).toBeVisible()
  await render(page, lib, 'df234-laser-none')
  await editor.getByRole('button', { name: 'Add LASER TREE R2' }).click()
  await expect(input(editor, 'Wavelength (nm)')).toHaveValue('1064')
  await expect(input(editor, 'Offset X')).toHaveAttribute('placeholder', 'Not measured')
  await setField(editor, 'Offset X', '-42.5')
  await setField(editor, 'Offset Y', '0')
  const signal = () => editor.getByRole('combobox', { name: 'Laser signal' })
  await signal().click()
  await lib.getByRole('option', { name: 'Own signal' }).click()
  const measured = () => editor.getByRole('switch', { name: 'Own signal measured' })
  await expect(measured()).not.toBeChecked()
  await editor.getByRole('button', { name: 'Add preset' }).click()
  // the name is the cells' accessible name: it changes while typed
  await input(editor, 'Name of Preset 1').fill('Anodised')
  await setField(editor, 'Power of Anodised', '35')
  await setField(editor, 'Speed of Anodised', '1200')
  await setField(editor, 'Line interval of Anodised', '0.05')
  expect(
    await input(editor, 'Speed of Anodised').evaluate((el) => {
      const i = el as unknown as { scrollWidth: number; clientWidth: number }
      return i.scrollWidth - i.clientWidth
    }),
  ).toBeLessThanOrEqual(0)
  // every label on one line at this width, as on the other tabs
  expect(await wrappedLabels(editor)).toEqual([])
  await editor.getByRole('button', { name: 'Save' }).click()
  await expect(
    lib.getByRole('grid', { name: 'Machines' }).getByRole('row', { name: /Unsaved/ }),
  ).toHaveCount(0)
  await lib.close()

  // reopened: the module, the measured offset and the preset; what was not measured stays empty
  lib = await open()
  editor = lib.getByRole('region', { name: 'Item editor' })
  await lib
    .getByRole('grid', { name: 'Machines' })
    .getByRole('row', { name: /Laser router/ })
    .click()
  await openInspectorTab(editor, 'Laser')
  await expect(editor.getByRole('textbox', { name: 'Name', exact: true }).last()).toHaveValue(
    'LASER TREE R2',
  )
  await expect(input(editor, 'Offset X')).toHaveValue('-42.5')
  await expect(input(editor, 'Offset Y')).toHaveValue('0')
  await expect(input(editor, 'Focus below nose')).toHaveValue('')
  await expect(signal()).toHaveText('Own signal')
  await expect(measured()).not.toBeChecked()
  await expect(input(editor, 'Power of Anodised')).toHaveValue('35')
  await expect(input(editor, 'Speed of Anodised')).toHaveValue('1200')
  await render(page, lib, 'df234-laser-top')
  await input(editor, 'Speed of Anodised').scrollIntoViewIfNeeded()
  await render(page, lib, 'df234-laser-presets')

  // an inch window: what was entered in mm keeps its unit, the share stays in percent
  await lib
    .getByRole('radiogroup', { name: 'Units' })
    .getByRole('radio', { name: 'in', exact: true })
    .click()
  await expect(input(editor, 'Offset X')).toHaveValue('-42.5 mm')
  await expect(input(editor, 'Speed of Anodised')).toHaveValue('1200 mm/min')
  await expect(input(editor, 'Line interval of Anodised')).toHaveValue('0.05 mm')
  await expect(input(editor, 'Power of Anodised')).toHaveValue('35')
  // the speed is shown whole, never clipped to its first digits
  expect(
    await input(editor, 'Speed of Anodised').evaluate((el) => {
      const i = el as unknown as { scrollWidth: number; clientWidth: number }
      return i.scrollWidth - i.clientWidth
    }),
  ).toBeLessThanOrEqual(0)
  // typed in inches: stored and shown as such
  await setField(editor, 'Offset Y', '1/8')
  await editor.getByRole('button', { name: 'Save' }).click()
  await expect(editor.getByRole('button', { name: 'Save' })).toBeDisabled()
  await expect(input(editor, 'Offset Y')).toHaveValue(/^1\/8/)
  await render(page, lib, 'df234-laser-inch')
  expect(dfyom.rendererErrors).toEqual([])
})

test('library window: duplicate the built-in toe clamp, change a size, make it the default (WL3) @library', async ({
  dfyom,
}) => {
  test.setTimeout(120_000)
  const page = await dfyom.app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  const opened = dfyom.app.waitForEvent('window')
  await page.getByRole('button', { name: 'Library', exact: true }).click()
  const lib = await opened
  await lib.waitForLoadState('domcontentloaded')
  if (RENDERS) await lib.setViewportSize({ width: 1100, height: 760 })
  await lib.getByRole('tab', { name: 'Workholding' }).click()
  const grid = lib.getByRole('grid', { name: 'Workholding' })
  const editor = lib.getByRole('region', { name: 'Item editor' })
  // an empty library lists the built-ins, grouped by device type; the toe clamp is the default
  const builtin = grid.getByRole('row', { name: /^Toe clamp(?!s| copy)/ })
  await expect(builtin).toContainText('Built-in')
  await expect(builtin).toContainText('Default')
  await builtin.click()
  // RL10: the sentence is the Built-in chip's (i)
  await expect(editor.getByRole('button', { name: 'About Built-in' })).toHaveAccessibleDescription(
    'A built-in device: duplicate it to change the sizes.',
  )
  await expect(input(editor, 'Strap length')).toHaveAttribute('readonly', '')

  await editor.getByRole('button', { name: 'Duplicate' }).click()
  await expect(editor.getByRole('heading', { name: 'Toe clamp copy' })).toBeVisible()
  await editor.getByRole('textbox', { name: 'Name' }).fill('Strap clamp M8')
  await setField(editor, 'Strap length', '80')
  await input(editor, 'Top above the stock').focus()
  await expect(
    editor.getByRole('img', { name: 'Device drawing: Top above the stock highlighted' }),
  ).toBeVisible()
  await setField(editor, 'Top above the stock', '30')
  await editor.getByRole('switch', { name: 'Default for toe clamps' }).click()
  await editor.getByRole('button', { name: 'Save' }).click()
  const row = grid.getByRole('row', { name: /Strap clamp M8/ })
  await expect(row).toHaveAttribute('aria-selected', 'true')
  await expect(row).not.toContainText('Unsaved')
  await expect(row).toContainText('30 × 80, top 30 mm')
  await expect(row).toContainText('Default')
  await expect(builtin).not.toContainText('Default')
  await render(page, lib, 'wl-library')
  expect(dfyom.rendererErrors).toEqual([])
})

test('quitting with no part and an unsaved draft asks in the Library window, then quits (B1) @library', async ({
  dfyom,
}) => {
  const page = await dfyom.app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await page
    .getByRole('navigation', { name: 'Navigator' })
    .getByRole('button', { name: 'New project' })
    .click()
  const dialog = page.getByRole('dialog', { name: 'New project' })
  await dialog.getByRole('textbox', { name: 'Project name' }).fill('No part')
  await dialog.getByRole('button', { name: 'Create project' }).click()
  await closeDialog(page.getByRole('dialog', { name: 'Stock' }), 'Cancel')
  const opened = dfyom.app.waitForEvent('window')
  await page.getByRole('button', { name: 'Library', exact: true }).click()
  const lib = await opened
  await lib.waitForLoadState('domcontentloaded')
  await lib.getByRole('button', { name: 'New tool' }).click()
  await expect(
    lib.getByRole('grid', { name: 'Tools' }).getByRole('row', { name: /Unsaved/ }),
  ).toBeVisible()
  // the quit waits for the draft's Save / Discard / Cancel; Discard lets it finish
  expect(await closeApp(dfyom.app)).toBe(1)
  expect(dfyom.app.windows()).toHaveLength(0)
  expect(dfyom.rendererErrors).toEqual([])
})
