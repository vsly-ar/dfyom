// An adaptive roughing much slower than the plain passes, in the real app
// (docs/plans/proposal-adaptive-clearing.md#slower-than-the-plain-passes-df1279, DF1279): the
// profile's Checks carry the note with both times; Use offset clearing sets the pass back and the
// note goes. A slot too narrow for adaptive has its own note, with the same way back (DF1325). With DFYOM_SHOTS=<dir>: <dir>/slow-adaptive-{note,narrow}-{light,dark}.png. Windows stay hidden
// (fixture).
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

/** Both themes of the page, the window kept hidden. */
async function shots(page: Page, name: string): Promise<void> {
  if (SHOTS === undefined) return
  for (const theme of ['dark', 'light'] as const) {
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
      path: `${SHOTS}/slow-adaptive-${name}-${theme}.png`,
      animations: 'disabled',
    })
  }
}

/** An aluminium block with a 24 × 18 part cut out of it, the 3020 router and a Ø 6 end mill. */
async function block(page: Page, slotWidth = '7'): Promise<string> {
  const call = <T>(name: string, args: object = {}) => bridgeCall<T>(page, name, args)
  const stock = await call<{ id: string }>('library.stock.add', {
    values: {
      name: 'Aluminium',
      shape: 'block',
      length: '80',
      width: '50',
      thickness: '6',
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
  await call('design.profile.add', {
    partId,
    shape: {
      kind: 'rectangle',
      center: ['40', '25'],
      length: '24',
      width: '18',
      cornerRadius: '4',
    },
    side: 'outside',
    slotWidth,
  })
  await call('project.apply')
  const { planId } = await call<{ planId: string }>('plan.create', {
    partId,
    machineLibraryItemId: machine.id,
  })
  return planId
}

test('slow adaptive: the note with both times goes back to the offset passes @plan', async ({
  dfyom,
}) => {
  test.setTimeout(180_000)
  const page = await dfyom.app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await page.setViewportSize({ width: 1280, height: 800 })
  const planId = await block(page)
  const { operations } = await bridgeCall<{ operations: { id: string }[] }>(
    page,
    'plan.operation.list',
    { planId },
  )
  // the only end mill, named: Auto takes only a tool larger than the profile's own (UXP9)
  const tools = await bridgeCall<{ items: { id: string; name: string }[] }>(
    page,
    'library.tool.list',
  )
  const tool = tools.items.find((t) => t.name === 'Flat 6')!.id
  await bridgeCall(page, 'plan.operation.update', {
    planId,
    planOperationId: operations[0]!.id,
    passes: [{ type: 'rough', tool, params: { clearing: 'adaptive' } }],
  })
  const navigator = page.getByRole('navigation', { name: 'Navigator' })
  const inspector = page.getByRole('complementary', { name: 'Inspector' })
  await page.keyboard.press('ControlOrMeta+2')
  if (!(await inspector.isVisible())) await page.getByRole('button', { name: 'Inspector' }).click()
  await navigator.getByRole('button', { name: 'Generate toolpaths' }).click()
  await expect(navigator.getByText('All toolpaths up to date')).toBeVisible({ timeout: 90_000 })
  await navigator
    .getByRole('button', { name: /^Profile 1/ })
    .first()
    .click()

  const note = inspector.getByText(/^Adaptive: .+, offset .+/).first()
  await expect(note).toBeVisible()
  const plain = inspector.getByRole('button', { name: 'Use offset clearing' })
  await expect(plain).toBeVisible()
  await note.scrollIntoViewIfNeeded()
  await shots(page, 'note')
  // after a capture a hidden window may not paint again: no wait for a stable box
  if (SHOTS === undefined) await plain.click()
  else await plain.dispatchEvent('click')
  type Pass = { type: string; params: { clearing?: string } }
  await expect
    .poll(async () => {
      const { plan } = await bridgeCall<{ plan: { setups: { passes: Pass[] }[] } }>(
        page,
        'plan.get',
        { planId },
      )
      const rough = plan.setups.flatMap((s) => s.passes).find((p) => p.type === 'rough')
      return rough === undefined ? 'no roughing' : (rough.params.clearing ?? 'offset')
    })
    .toBe('offset')
  await expect(note).toBeHidden()
  expect(dfyom.rendererErrors).toEqual([])
})

test('narrow slot: the note says why adaptive is not used and goes back to offset @plan', async ({
  dfyom,
}) => {
  test.setTimeout(180_000)
  const page = await dfyom.app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await page.setViewportSize({ width: 1280, height: 800 })
  const planId = await block(page, '9')
  const { operations } = await bridgeCall<{ operations: { id: string }[] }>(
    page,
    'plan.operation.list',
    { planId },
  )
  await bridgeCall(page, 'plan.operation.update', {
    planId,
    planOperationId: operations[0]!.id,
    passes: [{ type: 'profile', params: { clearing: 'adaptive' } }],
  })
  const navigator = page.getByRole('navigation', { name: 'Navigator' })
  const inspector = page.getByRole('complementary', { name: 'Inspector' })
  await page.keyboard.press('ControlOrMeta+2')
  if (!(await inspector.isVisible())) await page.getByRole('button', { name: 'Inspector' }).click()
  await navigator.getByRole('button', { name: 'Generate toolpaths' }).click()
  await expect(navigator.getByText('All toolpaths up to date')).toBeVisible({ timeout: 90_000 })
  await navigator
    .getByRole('button', { name: /^Profile 1/ })
    .first()
    .click()

  const note = inspector.getByText('Too narrow for adaptive').first()
  await expect(note).toBeVisible()
  await expect(inspector.getByText(/^Adaptive: .+, offset .+/)).toHaveCount(0)
  const plain = inspector.getByRole('button', { name: 'Use offset clearing' })
  await expect(plain).toBeVisible()
  await note.scrollIntoViewIfNeeded()
  await shots(page, 'narrow')
  // after a capture a hidden window may not paint again: no wait for a stable box
  if (SHOTS === undefined) await plain.click()
  else await plain.dispatchEvent('click')
  await expect(note).toBeHidden()
  expect(dfyom.rendererErrors).toEqual([])
})
