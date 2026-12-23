// A stepdown entered by hand that makes its pass slow, in the real app
// (docs/modes/plan-v0.1.md#a-slow-stepdown-df1143, DF1143): the pocket's Checks carry the note with
// both times; Reset stepdown takes the entry off and the note goes. With DFYOM_SHOTS=<dir>:
// <dir>/slow-stepdown-{note,reset}-{light,dark}.png (DFYOM_SHOTS_ONLY=<name>-<theme> for one per
// run). Windows stay hidden (fixture).
// Doc: docs/conventions/testing.md#end-to-end
import type { Page } from '@playwright/test'
import type { CallReply, PreloadApi } from '../src/shared/preload-api'
import { expect, test } from './app.fixture'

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

/** Both themes of the page, the window kept hidden; `DFYOM_SHOTS_ONLY=<name>-<theme>`: one. */
async function shots(page: Page, name: string): Promise<void> {
  if (SHOTS === undefined) return
  const only = process.env['DFYOM_SHOTS_ONLY']
  for (const theme of ['dark', 'light'] as const) {
    if (only !== undefined && only !== `${name}-${theme}`) continue
    await page.mouse.move(1, 1)
    await page.evaluate((t) => {
      const doc = (
        globalThis as unknown as {
          document: { documentElement: { setAttribute(n: string, v: string): void } }
        }
      ).document
      doc.documentElement.setAttribute('data-theme', t)
    }, theme)
    await page.waitForTimeout(1000)
    await page.screenshot({
      path: `${SHOTS}/slow-stepdown-${name}-${theme}.png`,
      animations: 'disabled',
    })
  }
}

/** An aluminium block with one 40 × 30 × 6 mm pocket, the 3020 router and a Ø 6 end mill. */
async function block(page: Page): Promise<string> {
  const call = <T>(name: string, args: object = {}) => bridgeCall<T>(page, name, args)
  const stock = await call<{ id: string }>('library.stock.add', {
    values: {
      name: 'Aluminium',
      shape: 'block',
      length: '80',
      width: '50',
      thickness: '20',
      material: { name: '6061', class: 'aluminum' },
    },
  })
  await call('library.tool.add', {
    values: {
      name: 'Flat 6',
      type: 'flatEndMill',
      diameter: '6',
      fluteLength: '20',
      overallLength: '50',
      fluteCount: '2',
      toolMaterial: 'carbide',
      presets: [],
    },
  })
  const machine = await call<{ id: string }>('library.machine.add', {
    values: {
      name: 'Router 3020',
      controller: 'grbl',
      travel: { x: '300', y: '200', z: '80' },
      rigidity: 'extrusion',
      maxFeedRate: { x: '3000', y: '3000', z: '1000' },
      spindle: { control: 'manual', minSpeed: '6200', maxSpeed: '24000', power: '800' },
      programUnits: 'mm',
      toolChanger: 'none',
    },
  })
  await call('project.create', { name: 'Block', unitSystem: 'mm' })
  const { partId } = await call<{ partId: string }>('design.part.add', {
    name: 'Block',
    stockLibraryItemId: stock.id,
  })
  await call('design.pocket.add', {
    partId,
    on: 'stock.top',
    shape: {
      kind: 'rectangle',
      center: ['40', '25'],
      length: '40',
      width: '30',
      cornerRadius: '4',
    },
    depth: '6',
  })
  await call('project.apply')
  const { planId } = await call<{ planId: string }>('plan.create', {
    partId,
    machineLibraryItemId: machine.id,
  })
  return planId
}

test('slow stepdown: the note with both times resets the entry @plan', async ({ dfyom }) => {
  test.setTimeout(120_000)
  const page = await dfyom.app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await page.setViewportSize({ width: 1280, height: 800 })
  const planId = await block(page)
  type Got = {
    operations: { id: string; feeds: { stepdown: { value: number; source: string } } }[]
  }
  const pocket = async () =>
    (await bridgeCall<Got>(page, 'plan.operation.list', { planId })).operations[0]!
  const { id, feeds } = await pocket()
  await bridgeCall(page, 'plan.operation.update', {
    planId,
    planOperationId: id,
    passes: [
      {
        type: 'clear',
        feeds: { overrides: { stepdown: (feeds.stepdown.value / 4).toFixed(3) } },
      },
    ],
  })
  const navigator = page.getByRole('navigation', { name: 'Navigator' })
  const inspector = page.getByRole('complementary', { name: 'Inspector' })
  await page.keyboard.press('ControlOrMeta+2')
  if (!(await inspector.isVisible())) await page.getByRole('button', { name: 'Inspector' }).click()
  await navigator.getByRole('button', { name: 'Generate toolpaths' }).click()
  await expect(navigator.getByText('All toolpaths up to date')).toBeVisible({ timeout: 60_000 })
  await navigator
    .getByRole('button', { name: /^Pocket 1/ })
    .first()
    .click()

  const note = inspector.getByText(/^Slow stepdown: .+, automatic ≈ .+/).first()
  await expect(note).toBeVisible()
  const reset = inspector.getByRole('button', { name: 'Reset stepdown' })
  await expect(reset).toBeVisible()
  await note.scrollIntoViewIfNeeded()
  await shots(page, 'note')
  // after a capture a hidden window may not paint again: no wait for a stable box
  if (SHOTS === undefined) await reset.click()
  else await reset.dispatchEvent('click')
  await expect
    .poll(async () => (await pocket()).feeds.stepdown.value)
    .toBeCloseTo(feeds.stepdown.value, 6)
  await expect(note).toBeHidden()
  await shots(page, 'reset')
  expect(dfyom.rendererErrors).toEqual([])
})
