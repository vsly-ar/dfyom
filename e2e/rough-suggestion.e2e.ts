// A roughing pass suggested by time in the real app (docs/modes/rough-suggestion.md#ui, FR3): the
// 92 × 62 × 21 mm ABS cavity with R 2 corners is cut by the Flat 1/8 long alone; after the
// toolpaths are generated the pocket's Checks carry the note "Rough first: saves 43 min …" with the
// generated times and Add roughing; one click adds the rough pass with the Flat 1/4. With
// DFYOM_SHOTS=<dir>: <dir>/rough-suggestion-{note,added}-{light,dark}.png
// (DFYOM_SHOTS_ONLY=<name>-<theme> for one per run). Windows stay hidden (fixture).
// Doc: docs/modes/rough-suggestion.md, docs/conventions/testing.md#end-to-end
import type { Page } from '@playwright/test'
import type { CallReply, PreloadApi } from '../src/shared/preload-api'
import { expect, openDockTab, test } from './app.fixture'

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
      path: `${SHOTS}/rough-suggestion-${name}-${theme}.png`,
      animations: 'disabled',
    })
  }
}

const flat = (name: string, d: string, flute: string, oal: string) => ({
  name,
  type: 'flatEndMill',
  diameter: d,
  fluteLength: flute,
  overallLength: oal,
  fluteCount: '2',
  toolMaterial: 'carbide',
  presets: [],
})

/** The research's cavity: ABS 124 × 70 × 25, the 3020 router, the 1/4" and 1/8" flat end mills. */
async function cavity(page: Page): Promise<{ partId: string; machineId: string }> {
  const call = <T>(name: string, args: object = {}) => bridgeCall<T>(page, name, args)
  const stock = await call<{ id: string }>('library.stock.add', {
    values: {
      name: 'ABS',
      shape: 'block',
      length: '124',
      width: '70',
      thickness: '25',
      material: { name: 'ABS', class: 'plastic' },
    },
  })
  for (const t of [
    flat('Flat 1/4', '6.35', '25', '60'),
    flat('Flat 1/8', '3.175', '12', '38'),
    flat('Flat 1/8 long', '3.175', '22', '50'),
  ])
    await call('library.tool.add', { values: t })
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
  await call('project.create', { name: 'Cavity', unitSystem: 'mm' })
  const { partId } = await call<{ partId: string }>('design.part.add', {
    name: 'Enclosure',
    stockLibraryItemId: stock.id,
  })
  await call('design.pocket.add', {
    partId,
    on: 'stock.top',
    shape: {
      kind: 'rectangle',
      center: ['62', '35'],
      length: '92',
      width: '62',
      cornerRadius: '2',
    },
    depth: '21',
  })
  await call('project.apply')
  return { partId, machineId: machine.id }
}

test('rough suggestion: the note with the generated time adds the roughing pass @plan', async ({
  dfyom,
}) => {
  test.setTimeout(240_000)
  const page = await dfyom.app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await page.setViewportSize({ width: 1280, height: 800 })
  const { partId, machineId } = await cavity(page)
  const { planId } = await bridgeCall<{ planId: string }>(page, 'plan.create', {
    partId,
    machineLibraryItemId: machineId,
  })
  const navigator = page.getByRole('navigation', { name: 'Navigator' })
  const inspector = page.getByRole('complementary', { name: 'Inspector' })
  await page.keyboard.press('ControlOrMeta+2')
  if (!(await inspector.isVisible())) await page.getByRole('button', { name: 'Inspector' }).click()
  await navigator.getByRole('button', { name: 'Generate toolpaths' }).click()
  await expect(navigator.getByText('All toolpaths up to date')).toBeVisible({ timeout: 120_000 })
  await navigator
    .getByRole('button', { name: /^Pocket 1/ })
    .first()
    .click()
  await expect(inspector.getByRole('heading', { name: 'Pocket 1' })).toBeVisible()

  // ── the note: after the job's tail generated the trial ─────────────────────────────────────
  const note = inspector.getByText(/^Rough first: saves \d+ min/)
  await expect(note).toBeVisible({ timeout: 120_000 })
  const add = inspector.getByRole('button', { name: 'Add roughing' })
  await expect(add).toBeVisible()
  await note.scrollIntoViewIfNeeded()
  await shots(page, 'note')

  // ── one click: the rough pass with the Flat 1/4 ────────────────────────────────────────────
  // after a capture a hidden window may not paint again, so the click skips the wait for a
  // stable box (the button is visible, checked above)
  if (SHOTS === undefined) await add.click()
  else await add.dispatchEvent('click')
  type Got = {
    plan: {
      snapshots: { id: string; values: { name?: string } }[]
      setups: { passes: { type: string; tool?: string }[] }[]
    }
  }
  await expect
    .poll(async () => {
      const { plan } = await bridgeCall<Got>(page, 'plan.get', { planId })
      const rough = plan.setups.flatMap((s) => s.passes).find((p) => p.type === 'rough')
      return plan.snapshots.find((s) => s.id === rough?.tool)?.values.name
    })
    .toBe('Flat 1/4')
  await expect(note).toBeHidden()
  const dock = await openDockTab(page, 'Passes')
  const passes = dock.getByRole('list', { name: 'Passes of the operation' })
  await expect(passes.getByRole('button', { name: /^Roughing/ })).toBeVisible()
  await shots(page, 'added')
  expect(dfyom.rendererErrors).toEqual([])
})
