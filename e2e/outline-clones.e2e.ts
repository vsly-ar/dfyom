// Outside profiles duplicated and cloned (FR5) in the real app: a 30 × 12 key tag's outline on a
// plywood sheet. Duplicate in its row menu puts the copy one slot width of stock beyond its slot
// (undone again); Make Clones ▸ Grid with 6 columns 42 apart and 7 rows 24 apart gives one
// Clones "×42"; Plan shows one row "Profile 1 × 42". A row 34 apart, shifted 6, cuts the
// neighbours' tabs off: Design names it (`dfm.slotCutsTabs`). With DFYOM_SHOTS=<dir>:
// <dir>/fr5-{duplicate,clones,plan,finding}-{light,dark}.png (DFYOM_SHOTS_ONLY=<name>-<theme> for
// one per run). Windows stay hidden (app.fixture.ts).
// Doc: docs/modes/features.md#outlines-side-by-side-fr5, docs/conventions/testing.md#end-to-end
import type { Locator, Page } from '@playwright/test'
import type { CallReply, PreloadApi } from '../src/shared/preload-api'
import { expect, makeClones, test } from './app.fixture'

async function bridgeCall<T>(page: Page, name: string, args: object = {}): Promise<T> {
  // Runs in the renderer; this tsconfig has no DOM lib, hence `globalThis`.
  const r = await page.evaluate(
    ([n, a]) => (globalThis as unknown as { dfyom: PreloadApi }).dfyom.call(n, a),
    [name, args] as const,
  )
  expect(r.ok, `${name}: ${JSON.stringify(r)}`).toBe(true)
  return (r as Extract<CallReply, { ok: true }>).value as T
}

async function setField(scope: Locator, label: string, value: string): Promise<void> {
  const field = scope.getByLabel(label, { exact: true }).and(scope.locator('input'))
  await field.fill(value)
  await field.press('Enter')
  await field.blur()
}

const SHOTS = process.env['DFYOM_SHOTS']

/** Both themes of the window, kept hidden; `DFYOM_SHOTS_ONLY=<name>-<theme>` takes that one. */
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
    await page.screenshot({ path: `${SHOTS}/fr5-${name}-${theme}.png`, animations: 'disabled' })
  }
}

interface Op {
  id: string
  name: string
  kind: string
  shape?: { center: { source: string }[] }
}

test('FR5: an outline duplicated, cloned to 42 tags and planned as one row × 42 @design @plan', async ({
  dfyom,
}) => {
  test.setTimeout(240_000)
  const page = await dfyom.app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await page.setViewportSize({ width: 1280, height: 800 })
  const call = <T>(name: string, args: object = {}) => bridgeCall<T>(page, name, args)
  const stock = await call<{ id: string }>('library.stock.add', {
    values: {
      name: 'Plywood sheet',
      shape: 'block',
      length: '280',
      width: '200',
      thickness: '6',
      material: { name: 'Birch plywood', class: 'softwood' },
    },
  })
  const tool = await call<{ id: string }>('library.tool.add', {
    values: {
      name: 'Flat 1/8',
      type: 'flatEndMill',
      diameter: '3.175',
      fluteLength: '12',
      overallLength: '38',
      fluteCount: '2',
      toolMaterial: 'carbide',
      presets: [],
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
  await call('project.create', { name: 'Key tags', unitSystem: 'mm' })
  const { partId } = await call<{ partId: string }>('design.part.add', {
    name: 'Tags',
    stockLibraryItemId: stock.id,
  })
  await call('design.profile.add', {
    partId,
    side: 'outside',
    shape: {
      kind: 'rectangle',
      center: ['25', '20'],
      length: '30',
      width: '12',
      cornerRadius: '3',
    },
    slotWidth: '4',
    tabs: { count: '4', width: '5', thickness: '1.5' },
  })
  await call('design.operation.tool.set', {
    partId,
    operationId: 'profile1',
    tool: { kind: 'specific', toolLibraryItemId: tool.id },
  })
  await call('project.apply')
  const ops = async () =>
    (await call<{ part: { operations: Op[] } }>('design.part.get', { partId })).part.operations

  const navigator = page.getByRole('navigation', { name: 'Navigator' })
  const inspector = page.getByRole('complementary', { name: 'Inspector' })
  await page.keyboard.press('ControlOrMeta+1')
  if (!(await inspector.isVisible())) await page.getByRole('button', { name: 'Inspector' }).click()

  // ── Duplicate: the copy one slot width of stock beyond the slot (30 + 2 × 4 + 4) ──────────
  const row = navigator.getByRole('button', { name: /^Profile 1/ }).first()
  await row.click({ button: 'right' })
  await page.getByRole('menuitem', { name: /^Duplicate/ }).click()
  await expect(inspector.getByRole('heading', { name: 'Profile 1 copy' })).toBeVisible()
  await expect
    .poll(async () => (await ops()).find((o) => o.id === 'profile2')?.shape?.center[0]?.source)
    .toBe('67')
  await shots(page, 'duplicate')
  await page.keyboard.press('ControlOrMeta+z')
  await expect.poll(async () => (await ops()).map((o) => o.id)).toEqual(['profile1'])

  // ── Make Clones ▸ Grid: 6 × 7 tags, one slot width of stock between slots ──────────────────
  await row.click({ button: 'right' })
  await makeClones(page, 'Grid')
  await expect(inspector.getByText('New Clones')).toBeVisible()
  await setField(inspector, 'Columns', '6')
  await setField(inspector, 'Rows', '7')
  await setField(inspector, 'Column spacing (X)', '42')
  await setField(inspector, 'Row spacing (Y)', '24')
  await expect(inspector.getByText(/instances? ·/).first()).toHaveText(
    '1 + 41 clones = 42 instances · 0 skipped',
  )
  await inspector.getByRole('button', { name: 'Make clones' }).click()
  const clones = navigator.getByRole('button', { name: /^Profile 1 clones, ×42/ })
  await expect(clones).toBeVisible()
  expect((await ops()).filter((o) => o.kind === 'profile')).toHaveLength(42)
  const slotFindings = async () =>
    (
      await call<{ warnings: { code: string }[] }>('design.warning.list', { partId })
    ).warnings.filter((w) => w.code.startsWith('dfm.slot'))
  expect(await slotFindings()).toEqual([])
  await shots(page, 'clones')

  // ── Plan: one row × 42 ───────────────────────────────────────────────────────────────────
  await call('project.apply')
  await call('plan.create', { partId, machineLibraryItemId: machine.id })
  await page.keyboard.press('ControlOrMeta+2')
  await expect(page.getByRole('radio', { name: 'Plan' })).toBeChecked()
  await expect(navigator.getByRole('button', { name: /^Profile 1 × 42/ })).toBeVisible()
  await shots(page, 'plan')

  // ── a row that cuts the neighbours' tabs off is a finding in Design ───────────────────────
  await page.keyboard.press('ControlOrMeta+1')
  // entered positions stay: counted tabs keep off the neighbour's slot by themselves (DF1285)
  await call('design.profile.update', {
    partId,
    operationId: 'profile1',
    tabs: { positions: ['12', '31.7', '51.4', '71.1'] },
  })
  await call('design.clones.update', {
    partId,
    featureId: 'clones1',
    rows: [{ kind: 'offset', count: 2, du: '34', dv: '6' }],
  })
  await expect
    .poll(async () => (await slotFindings()).map((w) => w.code))
    .toContain('dfm.slotCutsTabs')
  await shots(page, 'finding')
  expect(dfyom.rendererErrors).toEqual([])
})
