// Manual machine control without a plan in the real app (hardening DF31–DF35): a project with no
// plan, Run mode's "No plan (manual control)" with a library machine homing top right (GRBL's
// default, $23=0) → home → jog +X step by step up to the travel's end (0) and the next step
// refused in words → zero → the position read-out; Stop disabled with its reason while idle. A
// second machine homing front left ($23=3) homes to the other corner. Windows stay hidden
// (fixture). Selectors are roles and accessible names. DF46: the toolbar keeps its height on
// connect, "Needs homing" and an unknown position before homing; with DFYOM_RENDERS=1 the review
// renders df46-run-disconnected and df46-run-needs-homing (light and dark). P7: connected and
// idle, the window draws no viewport frame and receives no status push.
// Docs: docs/modes/run.md#machine-frame-and-manual-control-hardening-df31df35,
// docs/modes/run.md#run-mode-presentation-df46,
// docs/conventions/testing.md#end-to-end
import { resolve } from 'node:path'
import type { Page } from '@playwright/test'
import type { CallReply, PreloadApi } from '../src/shared/preload-api'
import { expect, idleActivity, selectDockTab, test, zeroXyz } from './app.fixture'

async function bridgeCall<T>(page: Page, name: string, args: object = {}): Promise<T> {
  // Runs in the renderer; this tsconfig has no DOM lib, hence `globalThis`.
  const r = await page.evaluate(
    ([n, a]) => (globalThis as unknown as { dfyom: PreloadApi }).dfyom.call(n, a),
    [name, args] as const,
  )
  expect(r.ok, `${name}: ${JSON.stringify(r)}`).toBe(true)
  return (r as Extract<CallReply, { ok: true }>).value as T
}

const RENDERS = process.env['DFYOM_RENDERS'] === '1'
const rendersDir = resolve(__dirname, '../design/features/renders')

/** With DFYOM_RENDERS=1: `name`-light.png and -dark.png (the theme set as Settings does). */
async function render(page: Page, name: string): Promise<void> {
  if (!RENDERS) return
  for (const theme of ['light', 'dark'] as const) {
    await page.evaluate((t) => {
      ;(
        globalThis as unknown as {
          document: { documentElement: { dataset: Record<string, string> } }
        }
      ).document.documentElement.dataset['theme'] = t
    }, theme)
    await page.waitForTimeout(400)
    await page.screenshot({ path: `${rendersDir}/${name}-${theme}.png` })
  }
}

const SHOTS = process.env['DFYOM_CONSOLE_SHOTS']

/** With DFYOM_CONSOLE_SHOTS=<dir>: `name`-light.png and -dark.png there. */
async function consoleShot(page: Page, name: string): Promise<void> {
  if (SHOTS === undefined) return
  for (const theme of ['dark', 'light'] as const) {
    await page.evaluate((t) => {
      ;(
        globalThis as unknown as {
          document: { documentElement: { dataset: Record<string, string> } }
        }
      ).document.documentElement.dataset['theme'] = t
    }, theme)
    await page.waitForTimeout(300)
    await page.screenshot({ path: `${SHOTS}/${name}-${theme}.png` })
  }
}

const machineValues = (name: string, homingCorner: string) => ({
  name,
  controller: 'grbl',
  travel: { x: '800', y: '600', z: '100' },
  maxFeedRate: { x: '5000', y: '5000', z: '1000' },
  spindle: { control: 'manual', maxSpeed: '24000' },
  programUnits: 'mm',
  toolChanger: 'none',
  homingCorner,
  pullOff: '1',
  softLimits: true,
})

test('manual control without a plan: home top right, jog to the travel end, zero (DF31–DF35) @run', async ({
  dfyom,
}) => {
  test.setTimeout(90_000)
  const page = await dfyom.app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await bridgeCall(page, 'library.machine.add', { values: machineValues('Top right', 'backRight') })
  await bridgeCall(page, 'library.machine.add', {
    values: machineValues('Front left', 'frontLeft'),
  })
  const stock = await bridgeCall<{ id: string }>(page, 'library.stock.add', {
    values: {
      name: 'Block',
      shape: 'block',
      length: '100',
      width: '60',
      thickness: '20',
      material: { name: '6061-T6', class: 'aluminum' },
    },
  })
  // a part but no plan
  await bridgeCall(page, 'project.create', { name: 'No plan', unitSystem: 'mm' })
  await bridgeCall(page, 'design.part.add', { name: 'Part', stockLibraryItemId: stock.id })

  await expect(page.getByRole('dialog', { name: 'Stock' })).toBeHidden()
  if (RENDERS) await page.setViewportSize({ width: 1280, height: 800 })
  await page.getByRole('radio', { name: 'Run' }).click()
  await expect(page.getByRole('radio', { name: 'Run' })).toBeChecked()
  const navigator = page.getByRole('navigation', { name: 'Navigator' })
  const inspector = page.getByRole('complementary', { name: 'Inspector' })
  const machine = page.getByRole('group', { name: 'Machine' })
  const dro = inspector.getByRole('table', { name: 'Position' })
  const cell = (name: string) => dro.getByRole('cell', { name })

  // no plan in the project: manual control, with the library's machines to choose from
  await expect(navigator.getByRole('combobox', { name: 'Plan' })).toHaveText(
    'No plan (manual control)',
  )
  await navigator.getByRole('combobox', { name: 'Machine' }).click()
  await page.getByRole('option', { name: 'Top right' }).click()
  // a serial port is the default connection (DF101): choose the virtual machine
  await navigator.getByRole('radio', { name: 'Simulation' }).click()
  await navigator.getByRole('combobox', { name: 'Time scale' }).click()
  await page.getByRole('option', { name: 'Max' }).click()
  // DF46: one line (44 px); the toolbar keeps its height when the machine group appears
  const connect = navigator.getByRole('button', { name: 'Connect', exact: true })
  expect((await connect.boundingBox())?.height).toBeLessThanOrEqual(45)
  const banner = page.getByRole('banner')
  const toolbarHeight = (await banner.boundingBox())?.height
  await render(page, 'df46-run-disconnected')
  await connect.click()
  await expect(machine.getByText('Simulation · Max')).toBeVisible()
  expect((await banner.boundingBox())?.height).toBe(toolbarHeight)
  // DF46: GRBL's start-up lock reads "Needs homing"; DF173 G3: the numbers count from power-up
  await expect(machine.getByText('Needs homing')).toBeVisible()
  await expect(cell('Machine position X')).toHaveText(/\d/)
  // DF238: "Not homed" once, in the Homing header; the Position (i) holds the sentence
  await expect(navigator.getByText('Not homed', { exact: true })).toBeVisible()
  await expect(inspector.getByText('Not homed', { exact: true })).toHaveCount(0)
  await render(page, 'df46-run-needs-homing')

  // DF35: nothing moves yet, so Stop is disabled and says why
  const stop = machine.getByRole('button', { name: 'Stop' })
  await expect(stop).toHaveAttribute('aria-disabled', 'true')
  await expect(stop).toHaveAccessibleDescription('Nothing to stop: the machine is not moving.')

  // DF31/DF33: homing top right leaves the machine at −pull-off on X, Y and Z
  await navigator.getByRole('button', { name: 'Home' }).click()
  await expect(machine.getByText('Idle')).toBeVisible()
  for (const axis of ['X', 'Y', 'Z'])
    await expect(cell(`Machine position ${axis}`)).toHaveText('-1.000')
  await expect(inspector.getByText('Zero at home corner')).toBeVisible()

  // DF34: +X in 0.1 mm steps, queued; neither the moving state nor a message moves the jog pad.
  // P6: the refusal below overflows the panel; with always-visible scroll bars (macOS "Show scroll
  // bars: Always", or automatic with a mouse attached) the new scroll bar narrowed the panel,
  // Unlock wrapped under Home and the pad dropped a row (y 491.4 → 505.1), so the check flaked
  // with the machine's scroll-bar setting. Classic scroll bars are forced here (after the renders)
  // so it runs the same everywhere; the panel reserves the gutter (Run.module.css).
  await page.addStyleTag({ content: '::-webkit-scrollbar { width: 15px; height: 15px }' })
  await navigator.getByRole('radio', { name: '0.1 mm' }).click()
  const jogX = navigator.getByRole('button', { name: 'Jog X+' })
  // DF383: with the machine rows' 44 px hit areas the pad sits partly below the panel's fold in
  // this window, and the first click scrolled it into view (y 847 → 718): bring it in first, so
  // the box is where the pointer jogs from
  await jogX.scrollIntoViewIfNeeded()
  const box = await jogX.boundingBox()
  for (let i = 0; i < 10; i++) await jogX.click()
  await expect(cell('Machine position X')).toHaveText('0.000')
  await expect(machine.getByText('Idle')).toBeVisible()
  // DF33: one more step would leave the travel, said in words, after the controls
  await jogX.click()
  // DF228 RL10: the banner's title, the sentence behind its (i) and in the alert's text
  await expect(navigator.getByText('Past the travel', { exact: true })).toBeVisible()
  await expect(
    navigator.getByRole('button', { name: 'About Past the travel' }),
  ).toHaveAccessibleDescription(
    'X would leave the travel: max 0.000 mm, the jog would end at 0.100 mm.',
  )
  expect(await jogX.boundingBox()).toEqual(box)

  // into the travel, then zero all axes there
  await navigator.getByRole('radio', { name: '10 mm' }).click()
  for (const name of ['Jog X−', 'Jog Y−', 'Jog Z−']) {
    await navigator.getByRole('button', { name }).click()
    await expect(machine.getByText('Idle')).toBeVisible()
  }
  await expect(cell('Machine position X')).toHaveText('-10.000')
  await zeroXyz(page)
  for (const axis of ['X', 'Y', 'Z'])
    await expect(cell(`Work position ${axis}`)).toHaveText(/^0\.000/)
  await expect(cell('Machine position Y')).toHaveText('-11.000')

  // P7, idle cost: connected and idle, the window draws no frame and gets no status push (the
  // host polls at 5 Hz but posts changes only; the viewport renders on demand). P13: `zeroXyz`
  // returns once the window applied the zero commands' events (each re-renders the window and could
  // land well after the DRO showed 0 under load), not after a fixed pause.
  expect(await idleActivity(page)).toEqual({ frames: 0, statusPushes: 0 })

  // a front-left machine homes to the other corner: X and Y at −travel + pull-off
  await navigator.getByRole('button', { name: 'Stop simulation' }).click()
  await expect(navigator.getByRole('button', { name: 'Connect', exact: true })).toBeEnabled()
  await navigator.getByRole('combobox', { name: 'Machine' }).click()
  await page.getByRole('option', { name: 'Front left' }).click()
  await navigator.getByRole('button', { name: 'Connect', exact: true }).click()
  await navigator.getByRole('button', { name: 'Home' }).click()
  await expect(machine.getByText('Idle')).toBeVisible()
  await expect(cell('Machine position X')).toHaveText('-799.000')
  await expect(cell('Machine position Y')).toHaveText('-599.000')
  await expect(cell('Machine position Z')).toHaveText('-1.000')
  // the − end is the limit here
  await navigator.getByRole('radio', { name: '10 mm' }).click()
  await navigator.getByRole('button', { name: 'Jog X−' }).click()
  await expect(
    navigator.getByRole('button', { name: 'About Past the travel' }),
  ).toHaveAccessibleDescription(
    'X would leave the travel: min -800.000 mm, the jog would end at -809.000 mm.',
  )
  expect(dfyom.rendererErrors).toEqual([])
})

test('the Console: a move is named, sent by a second Enter, stopped with its position; Restore (DF1205) @run', async ({
  dfyom,
}) => {
  test.setTimeout(90_000)
  const page = await dfyom.app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await bridgeCall(page, 'library.machine.add', { values: machineValues('Router', 'backRight') })
  await page.setViewportSize({ width: 1280, height: 800 })
  await page.getByRole('radio', { name: 'Run' }).click()
  const navigator = page.getByRole('navigation', { name: 'Navigator' })
  const machine = page.getByRole('group', { name: 'Machine' })
  const position = (axis: string) =>
    page
      .getByRole('complementary', { name: 'Inspector' })
      .getByRole('table', { name: 'Position' })
      .getByRole('cell', { name: `Machine position ${axis}` })
  await navigator.getByRole('radio', { name: 'Simulation' }).click()
  await navigator.getByRole('combobox', { name: 'Time scale' }).click()
  await page.getByRole('option', { name: '10×' }).click()
  await navigator.getByRole('button', { name: 'Connect', exact: true }).click()
  await navigator.getByRole('button', { name: 'Home' }).click()
  await expect(position('X')).toHaveText('-1.000', { timeout: 30_000 })
  await expect(machine.getByText('Idle')).toBeVisible()

  await selectDockTab(page, 'Console')
  const panel = page.getByRole('tabpanel', { name: 'Console' })
  const line = panel.getByRole('textbox', { name: 'Line to send' })
  const send = panel.getByRole('button', { name: 'Send', exact: true })
  await line.fill('$g')
  await line.press('Enter')
  await expect(panel.getByRole('log')).toContainText('[GC:')
  await consoleShot(page, 'console-answer')

  // the first Enter names the move, nothing moves; the second sends it
  await line.fill('g91 g0 x-20')
  await line.press('Enter')
  await expect(panel).toContainText('X −1.000 → −21.000 · G0')
  await expect(position('X')).toHaveText('-1.000')
  await consoleShot(page, 'console-move-named')
  await line.press('Enter')
  await expect(position('X')).toHaveText('-21.000')

  // G91 stays: a chip, and Restore puts it back
  const left = panel.getByRole('group', { name: 'Left behind' })
  await expect(left).toContainText('G91')
  await consoleShot(page, 'console-left-behind')
  await left.getByRole('button', { name: 'Restore', exact: true }).click()
  await expect(left).toBeHidden()

  // refused lines and past the travel: nothing moves
  await line.fill('G28')
  await line.press('Enter')
  await expect(panel.getByText('Not sent')).toBeVisible()
  await line.fill('G53 G0 X50')
  await line.press('Enter')
  await expect(panel.getByText('Not sent')).toHaveCount(2)
  await expect(send).toHaveCount(0)
  await consoleShot(page, 'console-refused')

  // a slow move: Hold, Resume, Stop; the position and the homing stay
  await line.fill('G53 G1 X-700 F1000')
  await line.press('Enter')
  await send.click()
  await panel.getByRole('button', { name: 'Hold', exact: true }).click()
  await expect(panel.getByRole('button', { name: 'Resume', exact: true })).toBeVisible()
  await consoleShot(page, 'console-hold')
  await panel.getByRole('button', { name: 'Resume', exact: true }).click()
  await panel.getByRole('button', { name: 'Stop', exact: true }).click()
  await expect(machine.getByText('Idle')).toBeVisible()
  await expect(panel.getByRole('button', { name: 'Stop', exact: true })).toHaveCount(0)
  await expect(position('X')).not.toHaveText('-700.000')
  await expect(line).toBeEnabled()
})
