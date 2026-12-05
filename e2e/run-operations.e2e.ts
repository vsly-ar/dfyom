// Hardening DF226 RO2 in the built app (the e2e's watch part): a plan with two tools (a pocket
// and its chamfer) runs on the virtual machine; the Run inspector's Run group shows the
// operations under the progress bar: the current-operation card (count, label, tool in bold,
// progress, time left) in machining order with the list's rows, the first one done once the run
// is in the second; a row's click opens the gCode panel at the operation's first line; after the
// run every row is done. With DFYOM_RENDERS=1 light and dark renders go to
// design/features/renders/df226-run-operations-*.png; with DFYOM_SHOTS=<dir> to
// <dir>/ro2-run-operations-{light,dark}.png. Windows stay hidden (fixture). Selectors are roles
// and accessible names. Doc: docs/modes/run-operations.md#implementation-ro2
import { resolve } from 'node:path'
import type { Page } from '@playwright/test'
import type { CallReply, PreloadApi } from '../src/shared/preload-api'
import { expect, test, zeroXyz } from './app.fixture'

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
const SHOTS = process.env['DFYOM_SHOTS']
const rendersDir = resolve(__dirname, '../design/features/renders')

async function capture(page: Page): Promise<void> {
  if (!RENDERS && SHOTS === undefined) return
  for (const theme of ['light', 'dark'] as const) {
    // runs in the renderer; this tsconfig has no DOM lib, hence `globalThis`
    await page.evaluate((t) => {
      const doc = (
        globalThis as unknown as {
          document: { documentElement: { setAttribute(n: string, v: string): void } }
        }
      ).document
      doc.documentElement.setAttribute('data-theme', t)
    }, theme)
    await page.waitForTimeout(300)
    if (RENDERS) await page.screenshot({ path: `${rendersDir}/df226-run-operations-${theme}.png` })
    if (SHOTS !== undefined)
      await page.screenshot({ path: `${SHOTS}/ro2-run-operations-${theme}.png` })
  }
}

const ALU = {
  name: 'Alu',
  materialClass: 'aluminum',
  spindleSpeed: '18000',
  feedRate: '600',
  plungeRate: '150',
  stepdown: '0.5',
  stepover: '2.4',
}

/** A pocket for a flat end mill and its chamfer for a chamfer mill, and the plan. */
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
    },
  })
  await call('project.create', { name: 'Operations', unitSystem: 'mm' })
  const { partId } = await call<{ partId: string }>('design.part.add', {
    name: 'Lid',
    stockLibraryItemId: stock.id,
  })
  await call('design.pocket.add', {
    partId,
    shape: {
      kind: 'rectangle',
      center: ['50', '30'],
      length: '50',
      width: '30',
      cornerRadius: '4',
    },
    depth: '3',
  })
  await call('design.chamfer.add', { partId, edgeOf: 'pocket1', width: '1' })
  await call('project.apply', {})
  await call('plan.create', { partId, machineLibraryItemId: machine.id })
}

test('run: the Run group shows the operations, the current one as a card (DF226 RO2)', async ({
  dfyom,
}) => {
  test.setTimeout(300_000)
  const page = await dfyom.app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await page.setViewportSize({ width: 1280, height: 800 })
  await twoToolPlan(page)
  await page.keyboard.press('ControlOrMeta+3')
  await expect(page.getByRole('radio', { name: 'Run' })).toBeChecked()
  const navigator = page.getByRole('navigation', { name: 'Navigator' })
  const inspector = page.getByRole('complementary', { name: 'Inspector' })
  if (!(await inspector.isVisible())) await page.getByRole('button', { name: 'Inspector' }).click()
  const machine = page.getByRole('group', { name: 'Machine' })

  await navigator.getByRole('radio', { name: 'Simulation' }).click()
  await navigator.getByRole('combobox', { name: 'Time scale' }).click()
  await page.getByRole('option', { name: '10×' }).click()
  await navigator.getByRole('button', { name: 'Connect', exact: true }).click()
  await expect(machine.getByText('Simulation · 10×')).toBeVisible()
  await navigator.getByRole('button', { name: 'Home' }).click()
  await expect(machine.getByText('Idle')).toBeVisible()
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
  await inspector.getByRole('button', { name: 'Start run' }).click()
  await page
    .getByRole('dialog', { name: 'Start run?' })
    .getByRole('button', { name: 'Start simulation' })
    .click()

  const waits = () => page.getByRole('dialog', { name: /^(Tool change|Program pause) \d+$/ })
  const continueWait = async (): Promise<void> => {
    if (!(await waits().isVisible())) return
    const title = (await waits().getByRole('heading').first().textContent()) ?? ''
    await waits().getByRole('button', { name: 'Continue' }).click()
    await expect(page.getByRole('dialog', { name: title })).toBeHidden()
  }
  const list = inspector.getByRole('list', { name: 'Operations' })
  const card = list.getByRole('region', { name: 'Current operation' })

  // past the start's waits: the first operation cuts, the card in its place, the next pending
  await expect
    .poll(
      async () => {
        await continueWait()
        return (await card.isVisible()) && (await card.getAttribute('data-cutting')) !== null
      },
      { timeout: 120_000 },
    )
    .toBe(true)
  await expect(card).toContainText('Operation 1 of 2')
  await expect(card.locator('strong[data-tool-name]')).toHaveText(/^Flat 6/)
  await expect(card.getByRole('progressbar', { name: 'Operation progress' })).toBeVisible()
  await expect(card).toContainText(/(About \d+ min|Under a minute) left/)
  const next = list.getByRole('button', { name: /, Pending, / })
  await expect(next).toHaveCount(1)
  await expect(next).toHaveAttribute('aria-label', /Tool 2: Chamfer 6/)
  // the program's time left beside the elapsed time
  await expect(inspector.getByText(/ · (About \d+ min|Under a minute) left$/)).toBeVisible()
  // progress by estimated time moves on
  const percent = async () =>
    Number(
      (
        (await card
          .getByText(/^\d+ %$/)
          .first()
          .textContent()) ?? '0'
      ).split(' ')[0],
    )
  const p0 = await percent()
  await expect.poll(percent, { timeout: 60_000 }).toBeGreaterThan(p0)
  await page.mouse.move(0, 0)
  // the Run group in view (runs in the renderer; no DOM lib here, hence the cast)
  await list.evaluate((e) =>
    (e as unknown as { scrollIntoView(o: object): void }).scrollIntoView({ block: 'center' }),
  )
  await capture(page)

  // a row's click opens the gCode panel at the operation's first line
  await next.click()
  await expect(next).toHaveAttribute('aria-pressed', 'true')
  const panel = page.getByRole('region', { name: 'gCode' })
  await expect(panel.getByRole('button', { name: 'gCode' })).toHaveAttribute(
    'aria-expanded',
    'true',
  )
  await expect(panel.getByRole('button', { name: 'Follow' })).toHaveAttribute(
    'aria-pressed',
    'false',
  )
  await expect(panel.locator('[data-revealed]')).toBeInViewport()
  await next.click()
  await expect(next).toHaveAttribute('aria-pressed', 'false')

  // in the second operation (after its tool change) the first one is done
  await expect
    .poll(
      async () => {
        await continueWait()
        return card.textContent().catch(() => '')
      },
      { timeout: 180_000 },
    )
    .toContain('Operation 2 of 2')
  await expect(list.getByRole('button', { name: /, Done/ })).toHaveCount(1)
  await expect(card.locator('strong[data-tool-name]')).toHaveText(/^Chamfer 6/)

  const complete = page.getByText(/^Run complete: \d+ lines in/)
  for (;;) {
    await expect(waits().or(complete)).toBeVisible({ timeout: 180_000 })
    if (await complete.isVisible()) break
    await continueWait()
  }
  // after the run: every operation done, no card
  await expect(list.getByRole('button', { name: /, Done/ })).toHaveCount(2)
  await expect(card).toHaveCount(0)
  await navigator.getByRole('button', { name: 'Stop simulation' }).click()
  expect(dfyom.rendererErrors).toEqual([])
})
