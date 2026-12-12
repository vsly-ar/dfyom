// QoL 2026-12-12 Q1 in the built app, hidden like every window (hardening DF653–DF655): a tool
// preset at 18 000 rpm on a 12 000 rpm spindle puts the same finding on every operation. An
// operation's Checks fix all of them at once ("All 3", one undo step) and lead to the preset
// ("Cap preset in library": the Library window with that preset's Speed focused); the export
// dialog and Run's Spindle tab show the limit as one card over the operations.
// With DFYOM_QOL_SHOTS=<dir> it writes captures at 1440 × 900.
// Docs: docs/conventions/ui.md#warnings-and-dfm, docs/modes/run.md#tool-panels-in-tabs-df215
import type { ElectronApplication, Page } from '@playwright/test'
import type { CallReply, PreloadApi } from '../src/shared/preload-api'
import { expect, test } from './app.fixture'

const SHOTS = process.env['DFYOM_QOL_SHOTS']

async function bridgeCall<T>(page: Page, name: string, args: object = {}): Promise<T> {
  // Runs in the renderer; this tsconfig has no DOM lib, hence `globalThis`.
  const r = await page.evaluate(
    ([n, a]) => (globalThis as unknown as { dfyom: PreloadApi }).dfyom.call(n, a),
    [name, args] as const,
  )
  expect(r.ok, `${name}: ${JSON.stringify(r)}`).toBe(true)
  return (r as Extract<CallReply, { ok: true }>).value as T
}

async function shoot(page: Page, name: string, keepPointer = false): Promise<void> {
  if (SHOTS === undefined) return
  if (!keepPointer) await page.mouse.move(1, 1)
  await page.waitForTimeout(300)
  await page.screenshot({ path: `${SHOTS}/${name}.png` })
}

/** The export dialog answers the suggested file name in `dir`. */
async function stubExportDialog(app: ElectronApplication, dir: string): Promise<void> {
  await app.evaluate(({ dialog }, folder) => {
    dialog.showSaveDialog = ((...args: unknown[]) => {
      const options = args.at(-1) as { defaultPath?: string }
      const name = (options.defaultPath ?? 'out.nc').split(/[\\/]/).at(-1)!
      return Promise.resolve({ canceled: false, filePath: `${folder}/${name}` })
    }) as typeof dialog.showSaveDialog
  }, dir)
}

test('QoL Q1: one machine limit: All 3 as one undo step, Cap preset in library, one card in export and Run @plan', async ({
  dfyom,
}) => {
  test.setTimeout(150_000)
  const page = await dfyom.app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await page.setViewportSize({ width: 1440, height: 900 })
  await stubExportDialog(dfyom.app, dfyom.dataDir)
  const call = <T>(name: string, args: object = {}) => bridgeCall<T>(page, name, args)

  // ── a plywood lid with three pockets; Flat 6's preset at 18000 rpm, the 3020 tops at 12000 ──
  const stock = await call<{ id: string }>('library.stock.add', {
    values: {
      name: 'Birch ply 12',
      shape: 'block',
      length: '200',
      width: '150',
      thickness: '12',
      material: { name: 'Birch plywood', class: 'sheetGood' },
    },
  })
  await call('library.tool.add', {
    values: {
      name: 'Flat 6',
      type: 'flatEndMill',
      diameter: '6',
      fluteLength: '22',
      overallLength: '50',
      fluteCount: '2',
      toolMaterial: 'carbide',
      presets: [
        {
          name: 'Sheet',
          materialClass: 'sheetGood',
          spindleSpeed: '18000',
          feedRate: '1000',
          plungeRate: '300',
          stepdown: '2',
          stepover: '2.4',
        },
      ],
    },
  })
  const machine = await call<{ id: string }>('library.machine.add', {
    values: {
      name: '3020',
      controller: 'grbl',
      travel: { x: '300', y: '200', z: '60' },
      maxFeedRate: { x: '2000', y: '2000', z: '500' },
      spindle: { control: 'gcode', maxSpeed: '12000' },
      programUnits: 'mm',
      toolChanger: 'none',
    },
  })
  await call('project.create', { name: 'Lid', unitSystem: 'mm' })
  const { partId } = await call<{ partId: string }>('design.part.add', {
    name: 'Lid',
    stockLibraryItemId: stock.id,
  })
  for (const x of ['40', '100', '160'])
    await call('design.pocket.add', {
      partId,
      shape: { kind: 'rectangle', center: [x, '75'], length: '40', width: '60' },
      depth: '4',
    })
  const { planId } = await call<{ planId: string }>('plan.create', {
    partId,
    machineLibraryItemId: machine.id,
  })
  const spindleFindings = async () =>
    (
      await call<{ warnings: { rule?: string }[] }>('plan.warning.list', { planId })
    ).warnings.filter((w) => w.rule === 'spindleRange').length
  await expect.poll(spindleFindings).toBe(3)

  // ── DF653: an operation's Checks: its own fix, All 3, Cap preset in library ─────────────────
  await page.getByRole('radio', { name: 'Plan' }).click()
  const navigator = page.getByRole('navigation', { name: 'Navigator' })
  const inspector = page.getByRole('complementary', { name: 'Inspector' })
  const ops = navigator.getByRole('list', { name: /^Plan operations/ })
  await ops.getByRole('button', { name: /^Pocket 1/ }).click()
  await expect(inspector.getByRole('heading', { name: /^Pocket 1/ })).toBeVisible()
  const checks = inspector.getByRole('region', { name: 'Checks' })
  const card = checks.locator('li').filter({ hasText: 'Spindle speed out of range' })
  await expect(card.getByRole('button', { name: 'Use 12000 rpm' })).toBeVisible()
  const all = card.getByRole('button', { name: 'All 3' })
  await expect(all).toBeVisible()
  await expect(card.getByRole('button', { name: 'Cap preset in library' })).toBeVisible()
  await all.hover()
  await expect(page.getByRole('tooltip', { name: 'Use 12000 rpm on 3 operations' })).toBeVisible()
  await shoot(page, 'qol-a-1-plan-checks-all', true)
  await all.click()
  await expect.poll(spindleFindings).toBe(0)
  // one undo step brings all three back
  await page.keyboard.press('ControlOrMeta+z')
  await expect.poll(spindleFindings).toBe(3)

  // Cap preset in library: the Library window on Flat 6, the Sheet preset's speed focused
  const opened = dfyom.app.waitForEvent('window')
  await card.getByRole('button', { name: 'Cap preset in library' }).click()
  const lib = await opened
  await lib.waitForLoadState('domcontentloaded')
  await lib.setViewportSize({ width: 1440, height: 900 })
  const editor = lib.getByRole('region', { name: 'Item editor' })
  const speed = editor.getByLabel('Spindle speed of Sheet', { exact: true })
  // (a hidden second window never has the OS focus: its document's active element is the field)
  await expect
    .poll(() =>
      lib.evaluate(
        () =>
          (
            globalThis as unknown as {
              document: { activeElement: { getAttribute(n: string): string | null } | null }
            }
          ).document.activeElement?.getAttribute('aria-label') ?? null,
      ),
    )
    .toBe('Spindle speed of Sheet')
  await expect(speed).toHaveValue('18000')
  await shoot(lib, 'qol-a-2-library-preset-focused')

  // ── DF654: export: the three operations' limit is one card ────────────────────────────────
  await navigator.getByRole('button', { name: 'Generate toolpaths' }).click()
  await expect(navigator.getByText('All toolpaths up to date')).toBeVisible({ timeout: 90_000 })
  await navigator.getByRole('button', { name: /^Export .*gCode…$/ }).click()
  const done = page.getByRole('dialog', { name: 'gCode exported' })
  await expect(done).toBeVisible()
  const warnings = done.getByRole('list', { name: 'Export warnings' })
  const spindle = warnings.locator(':scope > li').filter({ hasText: 'Spindle speed out of range' })
  await expect(spindle).toHaveCount(1)
  await spindle.getByRole('button', { name: '3 operations' }).click()
  await expect(
    spindle
      .getByRole('list', { name: 'Operations with Spindle speed out of range' })
      .getByRole('listitem'),
  ).toHaveCount(3)
  await shoot(page, 'qol-a-3-export-grouped')
  await done.getByRole('button', { name: 'Close' }).click()

  // ── DF655: Run's Spindle tab: one card for the setup ──────────────────────────────────────
  await page.getByRole('radio', { name: 'Run' }).click()
  const dock = page.getByRole('region', { name: 'Dock' })
  await dock.getByRole('tab', { name: /^Spindle/ }).click()
  const spindleTab = dock.getByRole('tabpanel', { name: /^Spindle/ })
  const runChecks = spindleTab.getByRole('region', { name: 'Spindle checks of this setup' })
  await expect(
    runChecks.locator('li').filter({ hasText: 'Spindle speed out of range' }),
  ).toHaveCount(1)
  await expect(runChecks.getByRole('button', { name: '3 operations' })).toBeVisible()
  await dock.getByRole('button', { name: 'Maximise dock' }).click()
  await runChecks.scrollIntoViewIfNeeded()
  await shoot(page, 'qol-a-4-run-spindle')
})
