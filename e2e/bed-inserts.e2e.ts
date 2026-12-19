// Flush inserts in the real app (hardening DF198 BH8): a 3020 (300 × 200 travel) with the
// bed-hole-pattern doc's worked example (BQ1 open: a fixture, not the user's bed). Run › Machine
// settings › Bed holes: the Flush inserts switch, off; on and Save writes `bed.inserts`. Plan: a
// 100 × 60 × 12 board placed at X 6.8, Y 20 (C3 under the circle's centre) with a through profile
// round a Ø 20 circle: generated, `plan.warning.list` and the profile's inspector name C3 (without
// inserts nothing: the core tests). Windows stay hidden (fixture).
// With DFYOM_BH8_SHOTS=<dir>: bh8-field and bh8-warning, light and dark, at 1280 wide.
// Doc: docs/modes/bed-hole-pattern.md#implementation-notes-bh8
import type { Locator, Page } from '@playwright/test'
import type { CallReply, PreloadApi } from '../src/shared/preload-api'
import { expect, test } from './app.fixture'

const SHOTS = process.env['DFYOM_BH8_SHOTS']

async function call<T>(page: Page, name: string, args: object = {}): Promise<T> {
  // Runs in the renderer; this tsconfig has no DOM lib, hence `globalThis`.
  const r = await page.evaluate(
    ([n, a]) => (globalThis as unknown as { dfyom: PreloadApi }).dfyom.call(n, a),
    [name, args] as const,
  )
  expect(r.ok, `${name}: ${JSON.stringify(r)}`).toBe(true)
  return (r as Extract<CallReply, { ok: true }>).value as T
}

/** With DFYOM_BH8_SHOTS: `name`-light.png and -dark.png (the theme set as Settings does). */
async function shots(page: Page, name: string): Promise<void> {
  if (SHOTS === undefined) return
  for (const theme of ['light', 'dark'] as const) {
    await page.evaluate((t) => {
      ;(
        globalThis as unknown as {
          document: { documentElement: { setAttribute(n: string, v: string): void } }
        }
      ).document.documentElement.setAttribute('data-theme', t)
    }, theme)
    await page.waitForTimeout(600)
    await page.screenshot({ path: `${SHOTS}/${name}-${theme}.png` })
  }
}

/** Scrolls the Machine settings tab so `selector` sits near its top (as bed-measure.e2e.ts). */
async function scrollTabTo(panel: Locator, selector: string): Promise<void> {
  await panel.locator('[data-run-tab]').evaluate((el, sel) => {
    type Box = {
      scrollTop: number
      parentElement: Box | null
      querySelector(s: string): Box | null
      getBoundingClientRect(): { top: number }
    }
    const tab = el as unknown as Box
    const target = tab.querySelector(sel)
    if (target !== null)
      tab.scrollTop += target.getBoundingClientRect().top - tab.getBoundingClientRect().top - 200
    for (let e = tab.parentElement; e !== null; e = e.parentElement) e.scrollTop = 0
  }, selector)
}

type Warning = { code: string; severity: string; params: Record<string, unknown> }

test('flush inserts (DF198 BH8): the machine switch; a through profile over a hole warns @run @plan', async ({
  dfyom,
}) => {
  test.setTimeout(180_000)
  const page = await dfyom.app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await page.setViewportSize({ width: 1280, height: 860 })
  const stock = await call<{ id: string }>(page, 'library.stock.add', {
    values: {
      name: 'Board',
      shape: 'block',
      length: '100',
      width: '60',
      thickness: '12',
      material: { name: 'Birch ply', class: 'softwood' },
    },
  })
  await call(page, 'library.tool.add', {
    values: {
      name: 'Flat 6',
      type: 'flatEndMill',
      diameter: '6',
      fluteLength: '20',
      overallLength: '50',
      maxStickout: '30',
      fluteCount: '2',
      toolMaterial: 'carbide',
    },
  })
  const machine = await call<{ id: string }>(page, 'library.machine.add', {
    values: {
      name: '3020',
      controller: 'grbl',
      travel: { x: '300', y: '200', z: '80' },
      maxFeedRate: { x: '5000', y: '5000', z: '1000' },
      spindle: { control: 'manual', maxSpeed: '24000' },
      programUnits: 'mm',
      toolChanger: 'none',
      homingCorner: 'backRight',
      pullOff: '1',
      softLimits: true,
      bed: {
        grids: [{ at: ['16.8', '10'], pitch: ['20', '20'], count: [15, 10] }],
        holeDiameter: '6.5',
        thread: 'M6',
        bolt: { headDiameter: '10', headHeight: '8' },
      },
    },
  })

  // ── Run › Machine settings › Bed holes: the switch, off; on and Save ────────────────────
  const navigator = page.getByRole('navigation', { name: 'Navigator' })
  const dock = page.getByRole('region', { name: 'Dock' })
  await navigator.getByRole('button', { name: 'Go to Run' }).click()
  await navigator.getByRole('radio', { name: 'Simulation' }).click()
  await navigator.getByRole('button', { name: 'Connect', exact: true }).click()
  await expect(page.getByRole('group', { name: 'Machine' })).toBeVisible()
  await dock.getByRole('tab', { name: 'Machine settings' }).click()
  const panel = dock.getByRole('tabpanel', { name: 'Machine settings' })
  const bed = panel.getByRole('region', { name: 'Bed holes' })
  const inserts = bed.getByRole('switch', { name: 'Flush inserts' })
  await expect(inserts).toHaveAttribute('aria-checked', 'false')
  await inserts.click()
  await expect(inserts).toHaveAttribute('aria-checked', 'true')
  const maximise = dock.getByRole('button', { name: 'Maximise dock' })
  await maximise.click()
  await page.waitForTimeout(400)
  await scrollTabTo(panel, '[data-bed-group] [role="switch"]')
  await shots(page, 'bh8-field')
  await maximise.click()
  await panel.getByRole('button', { name: 'Save' }).click()
  await expect
    .poll(
      async () =>
        (
          await call<{ bed?: { inserts?: boolean } }>(page, 'library.machine.get', {
            id: machine.id,
          })
        ).bed?.inserts,
    )
    .toBe(true)

  // ── Plan: a through profile over C3 warns ──────────────────────────────────────────────
  await call(page, 'project.create', { name: 'Inserts', unitSystem: 'mm' })
  const { partId } = await call<{ partId: string }>(page, 'design.part.add', {
    name: 'Ring',
    stockLibraryItemId: stock.id,
  })
  await call(page, 'design.profile.add', {
    partId,
    shape: { kind: 'circle', center: ['50', '30'], diameter: '20' },
    side: 'inside',
    slotWidth: '6',
    tabs: { count: '0' },
  })
  await call(page, 'project.apply', {})
  const { planId } = await call<{ planId: string }>(page, 'plan.create', {
    partId,
    machineLibraryItemId: machine.id,
  })
  const setupId = (await call<{ plan: { setups: { id: string }[] } }>(page, 'plan.get', { planId }))
    .plan.setups[0]!.id
  await call(page, 'plan.setup.update', { planId, setupId, placement: { x: '6.8', y: '20' } })
  const { jobId } = await call<{ jobId: string }>(page, 'plan.toolpath.generate', { planId })
  const job = await call<{ state: string; outcome?: { ok: boolean } }>(page, 'job.wait', {
    jobId,
    timeoutSeconds: 60,
  })
  expect(job.outcome, JSON.stringify(job)).toMatchObject({ ok: true })
  const insertWarnings = async () =>
    (await call<{ warnings: Warning[] }>(page, 'plan.warning.list', { planId })).warnings.filter(
      (w) => w.code === 'plan.workholding.bedInsert',
    )
  expect((await insertWarnings()).map((w) => [w.severity, w.params['holes']])).toEqual([
    ['warning', 'C3'],
  ])

  await page.getByRole('radio', { name: 'Plan' }).click()
  const inspector = page.getByRole('complementary', { name: 'Inspector' })
  if (!(await inspector.isVisible())) await page.getByRole('button', { name: 'Inspector' }).click()
  await navigator
    .getByRole('button', { name: /^Profile 1/ })
    .first()
    .click()
  // DF228 RL10: the card's title; its sentence behind the (i) is the card's description
  const card = inspector
    .getByRole('region', { name: 'Checks' })
    .getByRole('listitem')
    .filter({ hasText: 'Breakthrough over C3' })
  await expect(card.getByText('Breakthrough over C3', { exact: true })).toBeVisible()
  await expect(card).toHaveAccessibleDescription(
    /^Profile 1 breaks through to Z -12\.\d+ mm over bed hole C3/,
  )
  await card.scrollIntoViewIfNeeded()
  // PW9: Plan opens on the Drawing; this check is in the 3D view
  await page
    .getByRole('radiogroup', { name: 'Canvas view' })
    .getByRole('radio', { name: '3D' })
    .click()
  await page.getByRole('button', { name: 'Fit' }).click()
  await shots(page, 'bh8-warning')

  expect(dfyom.rendererErrors).toEqual([])
})
