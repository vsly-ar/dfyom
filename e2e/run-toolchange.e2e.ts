// Hardening DF169 in the built app: a plan with two tools (a pocket and its chamfer) on a machine
// whose tool-change Z is machine −5 mm, run on the virtual machine. At the tool change the spindle
// waits at machine Z −5 (the program's G53 lift, whatever the work zero) and the dialog says so;
// Machine settings › Tool change (DF228 RL8: a dock tab) shows the value; DF612: the jog keys jog in
// the tool-change dialog, never while typing in its fields. Hardening DF634 (UX audit 2026-12-12
// M8): at 1280 × 800 the jog step row (its Custom field) fits the dialog's jog column; DF673:
// Q and Space jog Z with the focus on the dialog; DF674: Enter does not continue while Z is
// not set for the new tool; DF972: the inspector's Tools group lists both tools; DF989: the
// dialog minimized to its panel and opened again; DF990: both moved by their title; DF1216: a Z
// zero too low for the chamfer turns Continue off until it fits; with
// DFYOM_SHOTS=<dir> both go to <dir>/{toolchange-dialog,run-tools-{closed,open,marked}}-{light,dark}.png.
// UXR4: no Continue while Z is the last tool's; "Z is already right" stands there.
// Windows stay hidden (fixture).
// Docs: docs/architecture/grbl.md#tool-change-position-hardening-df166
import { mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Locator, Page } from '@playwright/test'
import type { CallReply, PreloadApi } from '../src/shared/preload-api'
import { expect, jogToStart, launchApp, selectDockTab, test, zeroXyz } from './app.fixture'
import { chooseCut, shot as runShot } from './run-start'

async function bridgeCall<T>(page: Page, name: string, args: object = {}): Promise<T> {
  // Runs in the renderer; this tsconfig has no DOM lib, hence `globalThis`.
  const r = await page.evaluate(
    ([n, a]) => (globalThis as unknown as { dfyom: PreloadApi }).dfyom.call(n, a),
    [name, args] as const,
  )
  expect(r.ok, `${name}: ${JSON.stringify(r)}`).toBe(true)
  return (r as Extract<CallReply, { ok: true }>).value as T
}

const SHOTS = process.env['DFYOM_SHOTS']

/** With DFYOM_SHOTS=<dir>: the window in the light and the dark theme. */
async function shot(page: Page, name: string): Promise<void> {
  if (SHOTS === undefined) return
  for (const theme of ['light', 'dark'] as const) {
    await page.evaluate((t) => {
      const doc = (
        globalThis as unknown as {
          document: { documentElement: { setAttribute(n: string, v: string): void } }
        }
      ).document
      doc.documentElement.setAttribute('data-theme', t)
    }, theme)
    await page.waitForTimeout(400)
    await page.screenshot({ path: `${SHOTS}/${name}-${theme}.png` })
  }
  await page.evaluate(() => {
    const doc = (
      globalThis as unknown as {
        document: { documentElement: { setAttribute(n: string, v: string): void } }
      }
    ).document
    doc.documentElement.setAttribute('data-theme', 'light')
  })
}

const ALU = {
  name: 'Alu',
  materialClass: 'aluminum',
  spindleSpeed: '18000',
  feedRate: '900',
  plungeRate: '300',
  stepdown: '1',
  stepover: '2.4',
}

async function twoToolPlan(page: Page): Promise<void> {
  const call = <T>(name: string, args: object = {}) => bridgeCall<T>(page, name, args)
  const stock = await call<{ id: string }>('library.stock.add', {
    values: {
      name: 'Block',
      shape: 'block',
      length: '100',
      width: '60',
      thickness: '20',
      material: { name: '6061-T6', class: 'aluminum' },
    },
  })
  for (const tool of [
    { name: 'Flat 6', type: 'flatEndMill', fluteLength: '20' },
    { name: 'Chamfer 6', type: 'chamferMill', angle: '90', fluteLength: '8' },
  ])
    await call('library.tool.add', {
      values: {
        diameter: '6',
        overallLength: '50',
        fluteCount: '2',
        toolMaterial: 'carbide',
        presets: [ALU],
        ...tool,
      },
    })
  const machine = await call<{ id: string }>('library.machine.add', {
    values: {
      name: 'Shapeoko',
      controller: 'grbl',
      travel: { x: '800', y: '800', z: '100' },
      maxFeedRate: { x: '5000', y: '5000', z: '1000' },
      spindle: { control: 'gcode', maxSpeed: '24000' },
      programUnits: 'mm',
      toolChanger: 'none',
      toolChange: { z: '-5' },
    },
  })
  await call('project.create', { name: 'Tool change', unitSystem: 'mm' })
  const { partId } = await call<{ partId: string }>('design.part.add', {
    name: 'Lid',
    stockLibraryItemId: stock.id,
  })
  await call('design.pocket.add', {
    partId,
    shape: {
      kind: 'rectangle',
      center: ['50', '30'],
      length: '40',
      width: '24',
      cornerRadius: '4',
    },
    depth: '3',
  })
  await call('design.chamfer.add', { partId, edgeOf: 'pocket1', width: '1' })
  await call('project.apply', {})
  await call('plan.create', { partId, machineLibraryItemId: machine.id })
}

test('run: a tool change waits at the machine tool-change Z and says so (DF169) @run', async () => {
  test.setTimeout(240_000)
  const dataDir = await realpath(await mkdtemp(join(tmpdir(), 'dfyom-e2e-')))
  const { app, rendererErrors } = await launchApp(dataDir)
  try {
    const page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await page.setViewportSize({ width: 1280, height: 800 })
    await twoToolPlan(page)
    const navigator = page.getByRole('navigation', { name: 'Navigator' })
    await page.keyboard.press('ControlOrMeta+3')
    await expect(page.getByRole('radio', { name: 'Run' })).toBeChecked()
    const inspector = page.getByRole('complementary', { name: 'Inspector' })
    if (!(await inspector.isVisible()))
      await page.getByRole('button', { name: 'Inspector' }).click()
    const machine = page.getByRole('group', { name: 'Machine' })

    // Machine settings › Tool change shows the machine's value (DF228 RL8: the dock's tab)
    const dock = page.getByRole('region', { name: 'Dock' })
    await selectDockTab(page, 'Machine settings')
    await expect(
      dock
        .getByRole('tabpanel', { name: 'Machine settings' })
        .getByRole('combobox', { name: 'Tool-change Z (machine)' }),
    ).toHaveValue('-5')

    await navigator.getByRole('radio', { name: 'Simulation' }).click()
    await navigator.getByRole('combobox', { name: 'Time scale' }).click()
    await page.getByRole('option', { name: '10×' }).click()
    await navigator.getByRole('button', { name: 'Connect', exact: true }).click()
    await expect(machine.getByText('Simulation · 10×')).toBeVisible()
    await navigator.getByRole('button', { name: 'Home' }).click()
    await expect(machine.getByText('Idle')).toBeVisible()
    await jogToStart(page)
    await zeroXyz(page)
    // DF972: the setup's tools, closed with their number, then each with the program's stickout
    const tools = inspector.getByRole('region', { name: 'Tools' })
    const toggle = tools.getByRole('button', { name: /^Tools/ })
    await expect(toggle).toHaveText(/^Tools\s*· 2$/)
    await expect(tools.getByRole('listitem')).toHaveCount(0)
    await tools.scrollIntoViewIfNeeded()
    await shot(page, 'run-tools-closed')
    await toggle.click()
    await expect(tools.getByRole('listitem')).toHaveText([
      /^T1\s*Flat 6\s*Ø6 mm · stickout 21 mm$/,
      /^T2\s*Chamfer 6\s*Ø6 mm · stickout 9 mm$/,
    ])
    await tools.scrollIntoViewIfNeeded()
    await shot(page, 'run-tools-open')
    await inspector.getByRole('button', { name: 'Start run' }).click()
    await chooseCut(page)
    const preflight = page.getByRole('dialog', { name: 'Start run?' })
    // DF945: how far to set the first tool out: the flutes' 20 mm + 1
    await expect(preflight.locator('[data-first-stickout]')).toHaveText(/stickout 21 mm$/)
    await preflight.getByRole('button', { name: 'Start simulation' }).click()
    // DF972: the tool in the spindle is marked while it cuts
    const marked = page.locator('[data-run-tools] li[aria-current]')
    await expect(marked).toHaveText(/^T1\s*Flat 6\s*In spindle/, { timeout: 30_000 })
    await marked.scrollIntoViewIfNeeded()
    await shot(page, 'run-tools-marked')

    const change = page.getByRole('dialog', { name: /^Tool change \d+$/ })
    await expect(change).toBeVisible({ timeout: 120_000 })
    // DF945: the new tool's stickout on its card: the flutes' 8 mm + 1; the same in the Position panel
    // DF1204: with its diameter, from the plan
    await expect(change.locator('[data-tool-stickout]')).toContainText('Ø6 mm · Stickout 9 mm')
    await expect(page.locator('[data-current-tool]')).toContainText(
      'Chamfer 6 (T2) · stickout 9 mm',
    )
    // DF972: while the change waits no listed tool is marked as in the spindle
    await expect(page.locator('[data-run-tools] li')).toHaveCount(2)
    await expect(marked).toHaveCount(0)
    // DF206: the last card says where it waits and that Continue goes back down (DF635: as facts)
    await expect(change.getByRole('list', { name: 'Steps' })).toContainText(
      'Continue · spindle on, down from machine Z −5.000 mm',
    )
    // the machine waits there (machine Z), not at the clearance height above the work zero
    const status = await bridgeCall<{ mpos: number[]; workZero: number[] }>(page, 'run.status.get')
    expect(status.mpos[2]).toBeCloseTo(-5, 3)
    expect(status.workZero[2]).toBeLessThan(-40)
    // DF634: the Custom step field is whole inside its row (not scrolled out behind the fade) and
    // inside the dialog's jog column
    // DF1203: the steps of its diameter
    await expect(change.getByRole('radio', { name: '1/2 D, 3 mm' })).toBeEnabled()
    const customField = change.getByRole('textbox', { name: 'Custom jog step (mm)' })
    const inRow = await customField.evaluate((el) => {
      const r = el.getBoundingClientRect()
      const row = el.parentElement!.getBoundingClientRect()
      return r.left >= row.left - 0.5 && r.right <= row.right + 0.5
    })
    expect(inRow).toBe(true)
    const field = (await customField.boundingBox())!
    const column = (await change.getByRole('region', { name: 'Jog and Z zero' }).boundingBox())!
    expect(field.x + field.width).toBeLessThanOrEqual(column.x + column.width + 0.5)
    await shot(page, 'toolchange-dialog')
    // DF612: the jog keys jog in the dialog (videogame style, the default: D = X+ one step) …
    const mposOf = async () =>
      (await bridgeCall<{ mpos: [number, number, number] }>(page, 'run.status.get')).mpos
    const before = await mposOf()
    await page.keyboard.press('d')
    await expect
      .poll(async () => (await mposOf())[0] - before[0], { timeout: 30_000 })
      .toBeGreaterThan(0.5)
    // (the badge reads "Tool change" while it waits: the controller's state)
    await expect
      .poll(async () => (await bridgeCall<{ state: string }>(page, 'run.status.get')).state)
      .toBe('Idle')
    // … but never while typing in one of its fields
    const jogged = await mposOf()
    const custom = change.getByRole('textbox', { name: 'Custom jog step (mm)' })
    await custom.focus()
    await page.keyboard.press('w')
    await expect(custom).toHaveValue('w')
    await page.waitForTimeout(500)
    expect((await mposOf())[1]).toBeCloseTo(jogged[1], 3)
    await custom.fill('')
    // DF673: with the focus on the dialog itself (as it opens), Q jogs Z− and Space Z+, one
    // step each, never a press of the jog step
    await change.focus()
    const zBefore = (await mposOf())[2]
    await page.keyboard.press('q')
    await expect
      .poll(async () => (await mposOf())[2] - zBefore, { timeout: 30_000 })
      .toBeLessThan(-0.5)
    await expect
      .poll(async () => (await bridgeCall<{ state: string }>(page, 'run.status.get')).state)
      .toBe('Idle')
    await page.keyboard.press('Space')
    await expect
      .poll(async () => (await mposOf())[2] - zBefore, { timeout: 30_000 })
      .toBeCloseTo(0, 2)
    await expect(change.getByRole('radio', { name: '10 mm' })).toBeChecked()
    // UXR4: Z is not set for the new tool: no Continue, and (DF674) Enter does not go on
    await expect(change.getByRole('button', { name: 'Continue' })).toHaveCount(0)
    await expect(change.getByRole('button', { name: 'Z is already right' })).toBeEnabled()
    await runShot(page, 'toolchange-z-unset')
    await page.keyboard.press('Enter')
    await page.waitForTimeout(300)
    await expect(change).toBeVisible()
    // DF989: minimized, a small panel names the wait in every mode; the run stays paused
    await change.getByRole('button', { name: 'Minimize' }).click()
    await expect(change).toHaveCount(0)
    const small = page.getByRole('group', { name: /^Tool change \d+$/ })
    await expect(small).toContainText('Chamfer 6')
    await expect(small.getByRole('button', { name: 'Show instructions' })).toBeFocused()
    await shot(page, 'minimized-run')
    // DF990: the panel moves by its title, and stays under the toolbar (Stop) and in the window
    const boxOf = async (l: Locator) => (await l.boundingBox())!
    const dragTitle = async (title: Locator, dx: number, dy: number) => {
      const b = await boxOf(title)
      await page.mouse.move(b.x + 10, b.y + b.height / 2)
      await page.mouse.down()
      await page.mouse.move(b.x + 10 + dx, b.y + b.height / 2 + dy, { steps: 5 })
      await page.mouse.up()
    }
    const size = await page.evaluate(() => {
      const w = globalThis as unknown as { innerWidth: number; innerHeight: number }
      return { width: w.innerWidth, height: w.innerHeight }
    })
    // its entrance slides 6 px down (MinimizedPanel.module.css): a box read before its end is off
    await small.evaluate((el) =>
      Promise.all(
        (el as unknown as { getAnimations(): { finished: Promise<unknown> }[] })
          .getAnimations()
          .map((a) => a.finished),
      ),
    )
    const smallAt = await boxOf(small)
    await dragTitle(small.getByText(/^Tool change/), -80, 200)
    const smallMoved = await boxOf(small)
    expect(smallMoved.x - smallAt.x).toBeCloseTo(-80, 0)
    expect(smallMoved.y - smallAt.y).toBeCloseTo(200, 0)
    await shot(page, 'minimized-moved')
    await dragTitle(small.getByText(/^Tool change/), 0, -700)
    const stop = machine.getByRole('button', { name: /^Stop/ })
    const stopBox = await boxOf(stop)
    expect((await boxOf(small)).y).toBeGreaterThanOrEqual(stopBox.y + stopBox.height)
    await page.getByRole('radio', { name: 'Design' }).click()
    await expect(small).toBeVisible()
    await page.keyboard.press('Control+Enter')
    await page.waitForTimeout(300)
    expect((await bridgeCall<{ job?: { phase: string } }>(page, 'run.status.get')).job?.phase).toBe(
      'toolChange',
    )
    await shot(page, 'minimized-design')
    await small.getByRole('button', { name: 'Show instructions' }).click()
    await expect(small).toHaveCount(0)
    // DF990: the dialog moves by its title and by Alt + arrows, and stays in the window
    const title = change.getByRole('heading', { name: /^Tool change/ })
    // (after its opening animation)
    await page.waitForTimeout(400)
    const at = await boxOf(change)
    await dragTitle(title, 120, 60)
    expect((await boxOf(change)).x - at.x).toBeCloseTo(120, 0)
    expect((await boxOf(change)).y - at.y).toBeCloseTo(60, 0)
    await shot(page, 'dialog-moved')
    await page.keyboard.press('Alt+ArrowLeft')
    expect((await boxOf(change)).x - at.x).toBeCloseTo(96, 0)
    await dragTitle(title, 900, 500)
    const edge = await boxOf(change)
    expect(edge.x + edge.width).toBeCloseTo(size.width - 8, 0)
    expect(edge.y + edge.height).toBeCloseTo(size.height - 8, 0)
    // a smaller window takes it along
    await page.setViewportSize({ width: size.width - 150, height: size.height - 60 })
    await expect
      .poll(async () => {
        const b = await boxOf(change)
        return [b.x + b.width <= size.width - 150, b.y + b.height <= size.height - 60]
      })
      .toEqual([true, true])
    await page.setViewportSize(size)
    // DF1216: Z zero 0.5 mm above the end of the travel: the chamfer does not fit, Continue is off and
    // the host refuses it too; with the zero back where it was the run goes on
    const zeroAt = async (z: number) => {
      const values = [0, 0, (await mposOf())[2] - z]
      await bridgeCall(page, 'run.workZero.set', { axes: ['z'], values })
    }
    await zeroAt(-99.5)
    await expect(change.getByRole('alert')).toContainText('Program outside the travel')
    await expect(change.getByRole('alert')).toContainText(/too deep · pull the tool out at least/)
    await expect(change.getByRole('button', { name: 'Continue' })).toBeDisabled()
    await shot(page, 'toolchange-travel')
    await zeroAt(status.workZero[2]!)
    await expect(change.getByRole('alert')).toHaveCount(0)
    await runShot(page, 'toolchange-z-set')
    await change.getByRole('button', { name: 'Continue' }).click()
    await expect(page.getByText(/^Run complete: \d+ lines in/)).toBeVisible({ timeout: 120_000 })
    await navigator.getByRole('button', { name: 'Stop simulation' }).click()
    expect(rendererErrors).toEqual([])
  } finally {
    await app.close()
    await rm(dataDir, { recursive: true, force: true })
  }
})
