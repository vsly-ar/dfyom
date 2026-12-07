// Hardening DF172 TS2 in the built app: a two-tool plan on a machine with a touch plate and a tool
// setter spot, run on the virtual machine. Z is zeroed on the stock, the reference is measured on
// the setter from the navigator's Probing tab, and at the tool change the new tool is re-zeroed on
// the setter (the move there, the probe, the move back); G54 Z lands where the stock-top zero was
// (the same bit), and the run finishes. Windows stay hidden (fixture). With DFYOM_RENDERS=1 light
// and dark renders of the tool-change dialog and Machine settings › Tool setter (DF228 RL8: a
// dock tab) go to
// design/features/renders/df172-setter-*.png.
// Doc: docs/modes/run-tool-setter-outline.md#implementation-notes-ts2
import { mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import type { Locator, Page } from '@playwright/test'
import type { CallReply, PreloadApi } from '../src/shared/preload-api'
import { expect, launchApp, test, zeroXyz } from './app.fixture'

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

async function render(page: Page, name: string, clip?: Locator): Promise<void> {
  if (!RENDERS) return
  for (const theme of ['light', 'dark'] as const) {
    await page.evaluate((t) => {
      const doc = (
        globalThis as unknown as {
          document: { documentElement: { setAttribute(n: string, v: string): void } }
        }
      ).document
      doc.documentElement.setAttribute('data-theme', t)
    }, theme)
    await page.waitForTimeout(300)
    const path = `${rendersDir}/${name}-${theme}.png`
    if (clip === undefined) await page.screenshot({ path })
    else await clip.screenshot({ path })
  }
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
      probePlateThickness: '10',
      probePlateSize: '30',
      toolSetter: { x: '-700', y: '-20' },
    },
  })
  await call('project.create', { name: 'Tool setter', unitSystem: 'mm' })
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

test('run: measure on the tool setter, re-zero the next tool on it (DF172 TS2)', async () => {
  test.setTimeout(300_000)
  const dataDir = await realpath(await mkdtemp(join(tmpdir(), 'dfyom-e2e-')))
  const { app, rendererErrors } = await launchApp(dataDir)
  try {
    const page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await twoToolPlan(page)
    const navigator = page.getByRole('navigation', { name: 'Navigator' })
    // DF228 RL2: the tool panels are tabs of the dock under the 3D view
    const dock = page.getByRole('region', { name: 'Dock' })
    await page.keyboard.press('ControlOrMeta+3')
    await expect(page.getByRole('radio', { name: 'Run' })).toBeChecked()
    const inspector = page.getByRole('complementary', { name: 'Inspector' })
    if (!(await inspector.isVisible()))
      await page.getByRole('button', { name: 'Inspector' }).click()
    const machine = page.getByRole('group', { name: 'Machine' })

    await navigator.getByRole('radio', { name: 'Simulation' }).click()
    await navigator.getByRole('combobox', { name: 'Time scale' }).click()
    await page.getByRole('option', { name: '10×' }).click()
    await navigator.getByRole('button', { name: 'Connect', exact: true }).click()
    // DF228 RL2: the first simulation with a stock selects the dock's Simulation tab
    await expect(dock.getByRole('tab', { name: 'Simulation' })).toHaveAttribute(
      'aria-selected',
      'true',
    )
    await dock.getByRole('tab', { name: 'Probing' }).click()
    await expect(machine.getByText('Simulation · 10×')).toBeVisible()
    await navigator.getByRole('button', { name: 'Home' }).click()
    await expect(machine.getByText('Idle')).toBeVisible()

    // Machine settings › Tool setter shows the spot (machine X/Y); DF228 RL8: a dock tab
    await dock.getByRole('tab', { name: 'Machine settings' }).click()
    const settings = dock.getByRole('tabpanel', { name: 'Machine settings' })
    const setterX = settings.getByRole('combobox', { name: 'Setter X (machine)' })
    await expect(setterX).toHaveValue('-700')
    await expect(settings.getByRole('button', { name: 'Use current position' })).toBeEnabled()
    await setterX.scrollIntoViewIfNeeded()
    await render(page, 'df172-setter-settings')
    await dock.getByRole('tab', { name: 'Probing' }).click()

    // over the stock, Z zeroed on its top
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
    const zeroed = await bridgeCall<{ workZero: number[] }>(page, 'run.status.get')

    // the reference: Probing › Measure on the tool setter (DF168 touch; DF244: no session check)
    const probing = dock.getByRole('tabpanel', { name: 'Probing' })
    await expect(probing.getByText('No setter reference')).toBeVisible()
    await expect(probing.getByRole('button', { name: 'Touch probe' })).toHaveCount(0)
    const measure = probing.getByRole('button', { name: 'Measure on the tool setter', exact: true })
    await expect(measure).toBeEnabled()
    await measure.click()
    const confirm = page.getByRole('alertdialog', { name: 'Measure on the tool setter?' })
    await expect(confirm.getByRole('list', { name: 'Steps' })).toContainText(
      'To the setter X -700.000 Y -20.000',
    )
    await confirm.getByRole('button', { name: 'Touch probe' }).click()
    await confirm.getByRole('button', { name: 'Measure on the setter' }).click()
    // DF228: the Probing tab says it with a chip; the sentence is its (i)
    await expect(probing.locator('[data-setter-outcome="done"]')).toHaveText(/^Measured/, {
      timeout: 60_000,
    })
    await expect(probing.getByText(/^Setter: 8\.000 mm below the stock top/)).toBeVisible()
    // back where the move started, G54 untouched
    const after = await bridgeCall<{ workZero: number[]; mpos: number[] }>(page, 'run.status.get')
    expect(after.workZero[2]).toBeCloseTo(zeroed.workZero[2]!, 3)

    await inspector.getByRole('button', { name: 'Start run' }).click()
    await page
      .getByRole('dialog', { name: 'Start run?' })
      .getByRole('button', { name: 'Start simulation' })
      .click()

    const change = page.getByRole('dialog', { name: /^Tool change \d+$/ })
    await expect(change).toBeVisible({ timeout: 120_000 })
    await expect(change.getByRole('list', { name: 'Steps' }).last()).toContainText(
      'Re-zero the new tool on the tool setter',
    )
    const block = change.getByRole('region', { name: 'Tool setter' })
    await block.getByRole('button', { name: 'Touch probe' }).click()
    const rezero = block.getByRole('button', { name: 'Re-zero on the setter' })
    await expect(rezero).toBeEnabled()
    await render(page, 'df172-setter-dialog')
    await rezero.click()
    await expect(block.getByText('Z set on the setter for the stock top.')).toBeVisible({
      timeout: 60_000,
    })
    // the same bit: Z 0 on the stock top again; back at the tool-change wait (machine Z −5)
    const rezeroed = await bridgeCall<{ workZero: number[]; mpos: number[] }>(
      page,
      'run.status.get',
    )
    expect(rezeroed.workZero[2]).toBeCloseTo(zeroed.workZero[2]!, 2)
    expect(rezeroed.mpos[2]).toBeCloseTo(-5, 3)
    await change.getByRole('button', { name: 'Continue' }).click()
    await expect(page.getByText(/^Run complete: \d+ lines in/)).toBeVisible({ timeout: 120_000 })
    await navigator.getByRole('button', { name: 'Stop simulation' }).click()
    expect(rendererErrors).toEqual([])
  } finally {
    await app.close()
    await rm(dataDir, { recursive: true, force: true })
  }
})
