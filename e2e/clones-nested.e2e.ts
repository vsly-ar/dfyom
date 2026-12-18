// Clones in Clones (hardening DF686) in the built app, hidden like every window: Pocket 1 cloned
// with an offset and a mirror row (Pocket 1 clones), that Clones cloned again (Pocket 1 clones 2).
// Pocket 1, two levels down, has no Make Clones in its row menu (the core refuses it); the inner
// Clones' mirror row offers its own source and Pocket 2 as the reference, never the outer Clones.
// With DFYOM_DF686_SHOTS=<dir> it writes one capture of the reference list (1280 × 800).
// Doc: docs/modes/features.md#clones-v2-groups-df40
import type { Page } from '@playwright/test'
import type { CallReply, PreloadApi } from '../src/shared/preload-api'
import { expect, test } from './app.fixture'

const SHOTS = process.env['DFYOM_DF686_SHOTS']

async function bridgeCall<T>(page: Page, name: string, args: object = {}): Promise<T> {
  // runs in the renderer; this tsconfig has no DOM lib, hence `globalThis`
  const r = await page.evaluate(
    ([n, a]) => (globalThis as unknown as { dfyom: PreloadApi }).dfyom.call(n, a),
    [name, args] as const,
  )
  expect(r.ok, `${name}: ${JSON.stringify(r)}`).toBe(true)
  return (r as Extract<CallReply, { ok: true }>).value as T
}

test('DF686: Clones in Clones offer neither Make Clones two levels down nor the outer Clones as a mirror reference @design', async ({
  dfyom,
}) => {
  test.setTimeout(120_000)
  const page = await dfyom.app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await page.setViewportSize({ width: 1280, height: 800 })
  const call = <T>(name: string, args: object = {}) => bridgeCall<T>(page, name, args)
  const stock = await call<{ id: string }>('library.stock.add', {
    values: {
      name: 'Board',
      shape: 'block',
      length: '100',
      width: '60',
      thickness: '12',
      material: { name: 'Pine', class: 'softwood' },
    },
  })
  await call('project.create', { name: 'Nested clones', unitSystem: 'mm' })
  const { partId } = await call<{ partId: string }>('design.part.add', {
    name: 'Lid',
    stockLibraryItemId: stock.id,
  })
  for (const center of [
    ['20', '20'],
    ['50', '50'],
  ])
    await call('design.pocket.add', {
      partId,
      shape: { kind: 'circle', center, diameter: '10' },
      depth: '3',
    })
  await call('design.clones.add', {
    partId,
    source: { operationIds: ['pocket1'] },
    rows: [
      { kind: 'offset', count: 1, du: '20', dv: '0' },
      { kind: 'mirror', flip: 'v' },
    ],
  })
  await call('design.clones.add', {
    partId,
    source: { featureIds: ['clones1'] },
    rows: [{ kind: 'offset', count: 1, du: '40', dv: '0' }],
  })

  const navigator = page.getByRole('navigation', { name: 'Navigator' })
  const inspector = page.getByRole('complementary', { name: 'Inspector' })
  const outer = navigator.getByRole('button', { name: /^Pocket 1 clones 2, ×2/ })
  await outer.click()
  await outer.press('ArrowRight')
  const inner = navigator.getByRole('button', { name: /^Pocket 1 clones, ×4/ })
  await inner.click()
  await inner.press('ArrowRight')

  // Pocket 1, two levels down: no Make Clones (it is already cloned by the inner Clones)
  const pocket = navigator.getByRole('button', { name: 'Pocket 1', exact: true })
  await pocket.click({ button: 'right' })
  const menu = page.getByRole('menu', { name: 'Actions for Pocket 1' })
  await expect(menu).toBeVisible()
  await expect(menu.getByRole('menuitem', { name: 'Make Clones', exact: true })).toHaveCount(0)
  await page.keyboard.press('Escape')
  await expect(menu).toBeHidden()

  // the inner Clones' mirror row: Feature centre offers its source and Pocket 2, not the outer
  // a click on a selected row clears the selection: select the inner Clones once
  if ((await inner.getAttribute('aria-pressed')) !== 'true') await inner.click()
  await expect(inner).toHaveAttribute('aria-pressed', 'true')
  await inspector.getByRole('button', { name: /^Row 2: Mirror/ }).click()
  await inspector.getByRole('combobox', { name: 'About' }).click()
  await page.getByRole('option', { name: 'Feature centre' }).click()
  await inspector.getByRole('combobox', { name: 'Mirror about' }).click()
  await expect(page.getByRole('option')).toHaveText(['Pocket 1', 'Pocket 2'])
  if (SHOTS !== undefined) {
    await expect(page.getByRole('listbox')).toBeVisible()
    await page.screenshot({ path: `${SHOTS}/df686-mirror-reference-light.png` })
  }
  await page.keyboard.press('Escape')
  expect(dfyom.rendererErrors).toEqual([])
})
