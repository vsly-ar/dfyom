// The v0.1 exit criteria's UI flow (task 3.11), through the UI only: create a project with a
// rectangular stock; add facing, pocket (inside corner radius, floor fillet), drilling and profile
// with tabs; plan one setup (the machine and the tools added through plan mode's "New machine…"
// and "New tool…" forms into the empty library of a fresh install, drill feeds entered by hand);
// generate the toolpaths and export GRBL gCode; run it on the virtual machine at max speed with
// progress shown, through every tool change and program pause; save, close the app, reopen it and
// open the project. The native file dialogs are stubbed in the main process. Selectors are roles
// and accessible names.
// Docs: docs/plans/v0.1.md#exit-criteria, docs/conventions/testing.md#end-to-end
import { existsSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import type { ElectronApplication, Locator, Page } from '@playwright/test'
import { expect, launchApp, openDockTab, revealField, test, zeroXyz } from './app.fixture'
import { chooseCut } from './run-start'

const RENDERS = process.env['DFYOM_RENDERS'] === '1'

/** With DFYOM_RENDERS=1: the review render `name`-light/-dark.png (DF46: the pre-flight). */
async function render(page: Page, name: string): Promise<void> {
  if (!RENDERS) return
  const dir = resolve(__dirname, '../design/features/renders')
  for (const theme of ['light', 'dark'] as const) {
    await page.evaluate((t) => {
      const root = (
        globalThis as unknown as {
          document: { documentElement: { dataset: Record<string, string | undefined> } }
        }
      ).document.documentElement
      root.dataset['theme'] = t
    }, theme)
    await page.waitForTimeout(400)
    await page.screenshot({ path: `${dir}/${name}-${theme}.png` })
  }
}

/** The OS dialogs answer `project` for the project file and `gcode` for the export. */
async function stubFileDialogs(
  app: ElectronApplication,
  files: { project: string; gcode: string },
): Promise<void> {
  await app.evaluate(({ dialog }, f) => {
    const pick = (args: unknown[]) => {
      const options = args.at(-1) as { title?: string } | undefined
      return options?.title === 'Export gCode' ? f.gcode : f.project
    }
    dialog.showSaveDialog = ((...args: unknown[]) =>
      Promise.resolve({ canceled: false, filePath: pick(args) })) as typeof dialog.showSaveDialog
    dialog.showOpenDialog = (() =>
      Promise.resolve({ canceled: false, filePaths: [f.project] })) as typeof dialog.showOpenDialog
  }, files)
}

/**
 * Types a value into a field and commits it with Enter (one command, then Apply: v0.2 field rule,
 * docs/architecture/apply.md#ui), then leaves the field.
 */
async function setField(scope: Locator, label: string, value: string): Promise<void> {
  // the input only: a group may share its label ("Depth")
  const field = scope.getByLabel(label, { exact: true }).and(scope.locator('input'))
  await field.fill(value)
  await field.press('Enter')
  // leave the field (the echo now holds until a click lands, ui.md#field; kept so the commit is settled)
  await field.blur()
}

/** Adds a tool through the inspector's "New tool…" form; it is assigned to the selected operation. */
async function newTool(
  page: Page,
  inspector: Locator,
  fields: { type?: string; values: readonly (readonly [string, string])[] },
): Promise<void> {
  await inspector.getByRole('button', { name: 'New tool…' }).click()
  const dialog = page.getByRole('dialog', { name: 'New tool' })
  if (fields.type !== undefined) {
    await dialog.getByRole('combobox', { name: 'Type' }).click()
    await page.getByRole('option', { name: fields.type }).click()
  }
  for (const [label, value] of fields.values) await setField(dialog, label, value)
  await dialog.getByRole('button', { name: 'Add tool' }).click()
  await expect(dialog).toBeHidden()
}

async function addFromMenu(page: Page, label: string): Promise<void> {
  const navigator = page.getByRole('navigation', { name: 'Navigator' })
  await navigator.getByRole('button', { name: 'Add', exact: true }).click()
  await page.getByRole('menuitem', { name: label }).click()
}

const designRows = (page: Page) =>
  page
    .getByRole('list', { name: 'Operations in design order' })
    .getByRole('button', { name: /^(Facing|Pocket|Drilling|Profile) \d/ })

const planRows = (page: Page) =>
  page
    .getByRole('list', { name: 'Plan operations in machining order' })
    .getByRole('button', { name: /^(Facing|Pocket|Drilling|Profile) \d/ })

test('exit criteria through the UI: design, plan, export, run, save, close and reopen @design @plan @run @library', async ({
  dfyom,
}) => {
  // design, plan, export, a simulated run with three tool changes, a relaunch: 2.9 min locally
  // on 94446c36 already (hidden, 2 workers), so 3 min was no margin; the golden paths' budget
  test.setTimeout(300_000)
  const files = {
    project: join(dfyom.dataDir, 'Bracket.dfyom'),
    gcode: join(dfyom.dataDir, 'Bracket.nc'),
  }
  const page = await dfyom.app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await stubFileDialogs(dfyom.app, files)
  const navigator = page.getByRole('navigation', { name: 'Navigator' })
  const inspector = page.getByRole('complementary', { name: 'Inspector' })
  const status = page.getByRole('contentinfo', { name: 'Status bar' })

  // ── Create a project with a rectangular stock ────────────────────────────────────────────
  await navigator.getByRole('button', { name: 'New project' }).click()
  const dialog = page.getByRole('dialog', { name: 'New project' })
  await dialog.getByRole('textbox', { name: 'Project name' }).fill('Bracket')
  await dialog.getByRole('button', { name: 'Create project' }).click()
  await expect(page).toHaveTitle('Bracket')
  const setup = page.getByRole('region', { name: 'Set up the part' })
  await setField(setup, 'Length (X)', '100')
  await setField(setup, 'Width (Y)', '60')
  await setField(setup, 'Thickness (Z)', '20')
  // the exit part is aluminium 6061 (the dialog's own default is birch plywood since DF358/DF366)
  await setup.getByRole('textbox', { name: 'Material name' }).fill('6061-T6')
  await setup.getByRole('combobox', { name: 'Material class' }).click()
  await page.getByRole('option', { name: 'Aluminium', exact: true }).click()
  await page
    .getByRole('dialog', { name: 'Stock' })
    .getByRole('button', { name: 'Create part' })
    .click()
  await expect(navigator.getByText(/^Stock: 100 × 60 × 20/)).toBeVisible()

  // ── Facing, pocket (corner radius, floor fillet), drilling, profile with tabs ────────────
  await navigator.getByRole('button', { name: 'Add facing' }).click()
  await expect(inspector.getByRole('heading', { name: 'Facing 1' })).toBeVisible()
  await setField(inspector, 'Depth', '0.5')

  await addFromMenu(page, 'Pocket')
  await expect(inspector.getByRole('heading', { name: 'Pocket 1' })).toBeVisible()
  await setField(inspector, 'Depth', '6')
  // the adjust panel (opened by focusing the field, DF9) commits each step live (one gesture);
  // Escape reverts the whole session, which needs the gesture id to reach the dispatcher through
  // preload and main (ui.md, D9)
  const depth = inspector.getByLabel('Depth', { exact: true }).and(inspector.locator('input'))
  await depth.click()
  const adjust = page.getByRole('dialog', { name: 'Adjust Depth' })
  // a depth steps by its preselected .1 mm (inspector-layout.md: step kinds, DF104)
  await expect(adjust.getByRole('radio', { name: '.1' })).toHaveAttribute('aria-checked', 'true')
  await adjust.getByRole('button', { name: 'Increase' }).click()
  await adjust.getByRole('button', { name: 'Increase' }).click()
  await expect(depth).toHaveValue('6.2')
  await page.keyboard.press('Escape')
  await expect(adjust).toBeHidden()
  await expect(depth).toHaveValue('6')
  await expect(inspector.getByText(/Escape could not revert it/)).toHaveCount(0)
  await setField(inspector, 'Corner radius', '4')
  // the library's bull nose has RE 2 (plan-v0.1.md: a floor fillet needs a matching bull nose)
  await revealField(inspector, 'Floor fillet radius')
  await setField(inspector, 'Floor fillet radius', '2')
  await expect(inspector.getByLabel('Floor fillet radius', { exact: true })).toHaveValue('2')

  await addFromMenu(page, 'Drilling')
  await expect(inspector.getByRole('heading', { name: 'Drilling 1' })).toBeVisible()
  await setField(inspector, 'Diameter', '6')

  await addFromMenu(page, 'Profile')
  await expect(inspector.getByRole('heading', { name: 'Profile 1' })).toBeVisible()
  await setField(inspector, 'Tab count', '4')
  // Tab commits only: the change waits for Apply in the toolbar (apply.md § Apply button)
  const thickness = inspector
    .getByLabel('Tab thickness', { exact: true })
    .and(inspector.locator('input'))
  await thickness.fill('3')
  await thickness.press('Tab')
  const apply = page.getByRole('button', { name: 'Apply 1 change', exact: true })
  await expect(apply).toBeVisible()
  await apply.click()
  await expect(page.getByRole('button', { name: /^Apply \d+ change/ })).toHaveCount(0)

  await expect(designRows(page)).toHaveCount(4)
  await expect(status.getByText('Part up to date')).toBeAttached({ timeout: 30_000 })
  await expect(page.getByRole('region', { name: '3D viewport' })).toHaveAccessibleDescription(
    /Part with 4 operations/,
  )

  // ── Plan one setup ───────────────────────────────────────────────────────────────────────
  await page.keyboard.press('ControlOrMeta+2')
  await expect(page.getByRole('radio', { name: 'Plan' })).toBeChecked()
  // no plan yet: "Plan the part" is a card over the view (DF29); a fresh install: the machine
  // library is empty, so the machine is added first
  const planStart = page.getByRole('dialog', { name: 'Plan the part' })
  await expect(planStart.getByText('No machines in the library')).toBeVisible()
  await planStart.getByRole('button', { name: 'New machine…' }).click()
  const newMachine = page.getByRole('dialog', { name: 'New machine' })
  await newMachine.getByRole('textbox', { name: 'Name' }).fill('Shapeoko')
  for (const [label, value] of [
    ['Travel X', '800'],
    ['Travel Y', '800'],
    ['Travel Z', '100'],
    ['Max rate X', '5000'],
    ['Max rate Y', '5000'],
    ['Max rate Z', '1000'],
    ['Max spindle speed', '30000'],
  ] as const)
    await setField(newMachine, label, value)
  await newMachine.getByRole('button', { name: 'Add machine' }).click()
  await expect(newMachine).toBeHidden()
  await planStart.getByRole('button', { name: 'Create plan' }).click()
  await expect(planRows(page)).toHaveCount(4)
  await expect(navigator.getByRole('combobox', { name: 'Machine' })).toHaveText('Shapeoko')

  // the tools: each added from its operation's "New tool…" (and assigned), the profile reuses Flat 6
  const lengths = [['Flute length', '25']] as const
  await planRows(page).nth(0).click()
  await expect(inspector.getByRole('heading', { name: 'Facing 1' })).toBeVisible()
  // set out 30 mm: the profile goes 20.5 mm down (20 mm stock + 0.5 mm breakthrough), so its
  // flute length (25 mm, the stickout default) would leave the collet nut within 5 mm of the stock
  // top (shortStickout, plan-v0.1.md#minimum-stickout-hardening-df130); the golden flow stays
  // warning-free, so Start run? (DF292) lists the tools alone
  await newTool(page, inspector, {
    values: [['Diameter', '6'], ...lengths, ['Max stickout', '30']],
  })
  await expect(planRows(page).nth(0)).toHaveText(/^Facing 1Flat 6/)
  await planRows(page).nth(2).click()
  await expect(inspector.getByRole('heading', { name: 'Pocket 1' })).toBeVisible()
  // the floor fillet needs a bull nose with a matching corner radius (plan-v0.1.md)
  await newTool(page, inspector, {
    type: 'Bull nose end mill',
    values: [['Diameter', '6'], ['Corner radius', '2'], ...lengths],
  })
  await expect(planRows(page).nth(2)).toHaveText(/^Pocket 1Bull 6/)
  await planRows(page).nth(3).click()
  await expect(inspector.getByRole('heading', { name: 'Profile 1' })).toBeVisible()
  await inspector.getByRole('combobox', { name: 'Tool' }).click()
  await page.getByRole('option', { name: /^Flat 6/ }).click()
  await expect(planRows(page).nth(3)).toHaveText(/^Profile 1Flat 6/)

  // the drilling: a new drill (the form suggests one), and its feeds by hand (no calculator data)
  await planRows(page).nth(1).click()
  await expect(inspector.getByRole('heading', { name: 'Drilling 1' })).toBeVisible()
  await newTool(page, inspector, {
    values: [
      ['Diameter', '6'],
      ['Flute length', '30'],
      ['Point angle', '118'],
    ],
  })
  await expect(planRows(page).nth(1)).toHaveText(/^Drilling 1Drill 6/)
  // v0.7 PW5: the feeds are in the Plan dock's Feeds tab
  const feeds = await openDockTab(page, 'Feeds')
  await setField(feeds, 'Spindle speed', '3000')
  await setField(feeds, 'Feed rate', '150')
  await setField(feeds, 'Plunge rate', '150')
  await expect(feeds.getByLabel('Plunge rate', { exact: true })).toHaveValue(/^150( mm\/min)?$/)

  // toolpaths (a job), then the export through the save dialog
  await navigator.getByRole('button', { name: 'Generate toolpaths' }).click()
  await expect(navigator.getByText('All toolpaths up to date')).toBeVisible({ timeout: 60_000 })
  await navigator.getByRole('button', { name: 'Export gCode…' }).click()
  const exported = page.getByRole('dialog', { name: 'gCode exported' })
  await expect(exported).toBeVisible({ timeout: 30_000 })
  await expect(exported.getByText('No machine warnings.')).toBeVisible()
  const gcode = readFileSync(files.gcode, 'utf8')
  const lineCount = gcode.trimEnd().split('\n').length
  await expect(exported.getByText(`${lineCount} lines`)).toBeVisible()
  expect(gcode).toMatch(/\(DFYOM TOOL CHANGE \d+: Drill 6, 6 mm drill, min stickout [\d.]+ mm\)/)
  await exported.getByRole('button', { name: 'Close' }).click()
  await expect(exported).toBeHidden()

  // ── Run it on the virtual machine with progress shown ────────────────────────────────────
  await page.keyboard.press('ControlOrMeta+3')
  await expect(page.getByRole('radio', { name: 'Run' })).toBeChecked()
  const machine = page.getByRole('group', { name: 'Machine' })
  // a serial port is the default connection (DF101): choose the virtual machine
  await navigator.getByRole('radio', { name: 'Simulation' }).click()
  await navigator.getByRole('combobox', { name: 'Time scale' }).click()
  await page.getByRole('option', { name: 'Max' }).click()
  await navigator.getByRole('button', { name: 'Connect', exact: true }).click()
  await expect(machine.getByText('Simulation · Max')).toBeVisible()
  await navigator.getByRole('button', { name: 'Home' }).click()
  await expect(machine.getByText('Idle')).toBeVisible()
  // jog to the middle of the table, then set the work zero there
  await navigator.getByRole('radio', { name: '100 mm' }).click()
  for (const name of ['Jog X−', 'Jog Y−'])
    for (let i = 0; i < 4; i++) {
      await navigator.getByRole('button', { name }).click()
      await expect(machine.getByText('Idle')).toBeVisible()
    }
  await navigator.getByRole('radio', { name: '10 mm' }).click()
  for (let i = 0; i < 5; i++) {
    await navigator.getByRole('button', { name: 'Jog Z−' }).click()
    await expect(machine.getByText('Idle')).toBeVisible()
  }
  await zeroXyz(page)
  const dro = inspector.getByRole('table', { name: 'Position' })
  await expect(dro.getByRole('cell', { name: 'Work position Z' })).toHaveText(/^0\.000/)

  await inspector.getByRole('button', { name: 'Start run' }).click()
  const preflight = page.getByRole('dialog', { name: 'Start run?' })
  await expect(preflight.getByText('Shapeoko')).toBeVisible()
  await expect(preflight.getByRole('listitem')).toHaveText([
    'Flat 6',
    'Drill 6',
    'Bull 6',
    'Flat 6',
  ])
  // DF46: the soft-limit result before the start
  await expect(preflight.getByText('Inside the travel at this work zero.')).toBeVisible({
    timeout: 30_000,
  })
  // the primary has the focus: for a plan never run, the air pass (run-air-pass.md, APQ7)
  await expect(preflight.getByRole('button', { name: 'Start air pass' })).toBeFocused()
  await chooseCut(page)
  await expect(preflight.getByText('Inside the travel at this work zero.')).toBeVisible({
    timeout: 30_000,
  })
  await render(page, 'df46-run-preflight')
  await preflight.getByRole('button', { name: 'Start simulation' }).click()

  // on screen, even when the first program pause's modal already hides it (and the inspector
  // around it) from the a11y tree
  await expect(
    page
      .getByRole('complementary', { name: 'Inspector', includeHidden: true })
      .getByRole('progressbar', { name: 'Run progress', includeHidden: true }),
  ).toBeVisible()
  const complete = inspector.getByText(/^Run complete: \d+ lines in/)
  const toolChanges: string[] = []
  for (;;) {
    const wait = page.getByRole('dialog', { name: /^(Tool change|Program pause) \d+$/ })
    await expect(wait.or(complete)).toBeVisible({ timeout: 60_000 })
    if (await complete.isVisible()) break
    const title = (await wait.getByRole('heading').first().textContent()) ?? ''
    if (title.startsWith('Tool change')) toolChanges.push(title)
    await wait.getByRole('button', { name: 'Continue' }).click()
    await expect(page.getByRole('dialog', { name: title })).toBeHidden()
  }
  expect(toolChanges).toHaveLength(3)
  const [, done, total] = /Line (\d+) \/ (\d+)/.exec((await inspector.textContent()) ?? '') ?? []
  expect(Number(done)).toBeGreaterThan(0)
  expect(done).toBe(total)
  expect(Number(total)).toBe(lineCount)
  await expect(machine.getByText('Idle')).toBeVisible()
  await navigator.getByRole('button', { name: 'Stop simulation' }).click()
  await expect(machine).toHaveCount(0)

  // ── Save, close and reopen ───────────────────────────────────────────────────────────────
  await page.keyboard.press('ControlOrMeta+s')
  await expect(status.getByText('Saved', { exact: true })).toBeVisible()
  expect(existsSync(files.project)).toBe(true)
  expect(dfyom.rendererErrors).toEqual([])

  await dfyom.app.close()
  const second = await launchApp(dfyom.dataDir)
  try {
    const page2 = await second.app.firstWindow()
    await stubFileDialogs(second.app, files)
    const nav2 = page2.getByRole('navigation', { name: 'Navigator' })
    const inspector2 = page2.getByRole('complementary', { name: 'Inspector' })
    await nav2.getByRole('button', { name: 'Open project' }).click()
    await expect(page2).toHaveTitle('Bracket')
    // DF362: the project opens where it was left (Run, after the simulation); the part is Design's
    await expect(page2.getByRole('radio', { name: 'Run' })).toBeChecked()
    await page2.keyboard.press('ControlOrMeta+1')
    await expect(page2.getByRole('radio', { name: 'Design' })).toBeChecked()
    await expect(designRows(page2)).toHaveText([
      /^Facing 1/,
      /^Pocket 1/,
      /^Drilling 1/,
      /^Profile 1/,
    ])
    await designRows(page2).nth(1).click()
    await expect(inspector2.getByLabel('Corner radius', { exact: true })).toHaveValue('4')
    await expect(
      page2.getByRole('contentinfo', { name: 'Status bar' }).getByText('Part up to date'),
    ).toBeAttached({ timeout: 30_000 })
    // the plan came back with its tools and the drill's feeds
    await page2.keyboard.press('ControlOrMeta+2')
    await expect(planRows(page2)).toHaveText([
      /^Facing 1Flat 6/,
      /^Drilling 1Drill 6/,
      /^Pocket 1Bull 6/,
      /^Profile 1Flat 6/,
    ])
    // DF362: the plan's selection came back too (the drilling, last selected for its feeds); a
    // click on it would deselect it
    await expect(planRows(page2).nth(1)).toHaveAttribute('aria-pressed', 'true')
    await expect(
      (await openDockTab(page2, 'Feeds')).getByLabel('Feed rate', { exact: true }),
    ).toHaveValue(/^150( mm\/min)?$/)
    expect(second.rendererErrors).toEqual([])
  } finally {
    await second.app.close()
  }
})
