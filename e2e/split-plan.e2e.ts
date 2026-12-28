// The plans of a split part's pieces, in the real app (trial run of 2026-12-28). DF1640: a piece's
// tabs stand off its joint; a cut through a tab is said in Plan too. Windows stay hidden (fixture).
// DFYOM_SPLIT_SHOTS=<dir> writes the review captures.
// Doc: docs/modes/split-parts.md#tabs-off-the-joints-df1640, #plan-export-and-run-per-piece
import type { Page } from '@playwright/test'
import { PANEL_LINE, PANEL_STOCK, panelCommands } from '../src/core/design/split/split.fixture'
import type { CallReply, PreloadApi } from '../src/shared/preload-api'
import { expect, test } from './app.fixture'

const SHOTS = process.env['DFYOM_SPLIT_SHOTS']

async function shoot(page: Page, name: string): Promise<void> {
  if (SHOTS === undefined) return
  await page.waitForTimeout(700)
  await page.screenshot({ path: `${SHOTS}/${name}.png` })
}

async function bridgeCall<T>(page: Page, name: string, args: object = {}): Promise<T> {
  // Runs in the renderer; this tsconfig has no DOM lib, hence `globalThis`.
  const r = await page.evaluate(
    ([n, a]) => (globalThis as unknown as { dfyom: PreloadApi }).dfyom.call(n, a),
    [name, args] as const,
  )
  expect(r.ok, `${name}: ${JSON.stringify(r)}`).toBe(true)
  return (r as Extract<CallReply, { ok: true }>).value as T
}

/** A 600 × 400 shelf on a machine of 400 × 400 mm travel. */
async function shelf(page: Page) {
  await page.waitForLoadState('domcontentloaded')
  await page.setViewportSize({ width: 1440, height: 900 })
  const call = <T>(name: string, args: object = {}) => bridgeCall<T>(page, name, args)
  await call('library.tool.add', {
    values: {
      name: 'Flat 6',
      type: 'flatEndMill',
      diameter: '6',
      fluteLength: '25',
      overallLength: '60',
      fluteCount: '2',
      toolMaterial: 'carbide',
      presets: [],
    },
  })
  const { id: machine } = await call<{ id: string }>('library.machine.add', {
    values: {
      name: 'Router 400',
      controller: 'grbl',
      travel: { x: '400', y: '420', z: '80' },
      maxFeedRate: { x: '5000', y: '5000', z: '1000' },
      spindle: { control: 'manual', maxSpeed: '24000' },
      programUnits: 'mm',
      toolChanger: 'none',
    },
  })
  await call('project.create', { name: 'Shelf', unitSystem: 'mm' })
  const { partId } = await call<{ partId: string }>('design.part.add', {
    name: 'Shelf',
    stock: PANEL_STOCK,
  })
  for (const [name, args] of panelCommands(partId)) await call(name, args)
  return { call, partId, machine }
}

const split = (partId: string) => ({ partId, split: { lines: [PANEL_LINE], joint: 'puzzle' } })
const mode = (page: Page, name: string) => page.getByRole('radio', { name })

test('a piece’s tabs keep off the joint; a cut through a tab is said in Plan @design @plan', async ({
  dfyom,
}) => {
  test.setTimeout(120_000)
  const page = await dfyom.app.firstWindow()
  const { call, partId, machine } = await shelf(page)
  const { pieces } = await call<{ pieces: { partId: string }[] }>('design.split.set', split(partId))
  await call('plan.create', { partId: pieces[0]!.partId, machineLibraryItemId: machine })
  const inspector = page.getByRole('complementary', { name: 'Inspector' })
  await mode(page, 'Plan').click()
  await expect(inspector.getByText('Plan checks')).toBeVisible()
  await expect(inspector.getByText('Tabs cut away')).toHaveCount(0)
  await shoot(page, 'df1640-tabs')

  // the whole shelf, with a deep pocket over its front edge and the tab there
  await call('design.split.set', { partId, split: null, confirm: true })
  await call('design.pocket.add', {
    partId,
    shape: {
      kind: 'rectangle',
      center: ['305', '8'],
      length: '400',
      width: '24',
      cornerRadius: '4',
    },
    depth: '17',
  })
  await call('plan.create', { partId, machineLibraryItemId: machine })
  const cut = inspector.getByText('Tabs cut away')
  await expect(cut).toBeVisible()
  await inspector.getByRole('button', { name: 'About Tabs cut away' }).click()
  await expect(page.getByText(/Pocket 2 cuts into \d of 6 tabs/).last()).toBeVisible()
  await shoot(page, 'df1640-cut-away')
})
