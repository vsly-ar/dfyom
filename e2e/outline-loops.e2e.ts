// Outside profiles of several outlines, and a blind profile on a floor (FR6), in the real app:
// three 30 × 12 key tags drawn as one shape are one outside profile, one Plan row, with its
// tabs per outline; a shape with a hole is refused with "cut the holes with an inside profile".
// A blind outline picked On "Pocket 1 floor" in the inspector starts there; widened past the
// pocket it is refused (`slotOffFloor`). With DFYOM_SHOTS=<dir>:
// <dir>/fr6-{outlines,plan,floor,off-floor}-{light,dark}.png (DFYOM_SHOTS_ONLY=<name>-<theme>
// for one per run). Windows stay hidden (app.fixture.ts).
// Doc: docs/modes/design-v0.3.md#outlines-and-floors-fr6, docs/conventions/testing.md#end-to-end
import type { Page } from '@playwright/test'
import type { CallReply, PreloadApi } from '../src/shared/preload-api'
import { expect, test } from './app.fixture'

async function bridge(page: Page, name: string, args: object = {}): Promise<CallReply> {
  // Runs in the renderer; this tsconfig has no DOM lib, hence `globalThis`.
  return page.evaluate(
    ([n, a]) => (globalThis as unknown as { dfyom: PreloadApi }).dfyom.call(n, a),
    [name, args] as const,
  )
}

async function bridgeCall<T>(page: Page, name: string, args: object = {}): Promise<T> {
  const r = await bridge(page, name, args)
  expect(r.ok, `${name}: ${JSON.stringify(r)}`).toBe(true)
  return (r as Extract<CallReply, { ok: true }>).value as T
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
    await page.screenshot({ path: `${SHOTS}/fr6-${name}-${theme}.png`, animations: 'disabled' })
  }
}

const tag = (u: number) => ({
  kind: 'rectangle',
  center: [String(u), '0'],
  length: '30',
  width: '12',
  cornerRadius: '3',
})

test('FR6: three outlines are one profile; a blind outline starts on a pocket floor @design @plan', async ({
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
      length: '160',
      width: '80',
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
  const toolOf = (operationId: string) =>
    call('design.operation.tool.set', {
      partId,
      operationId,
      tool: { kind: 'specific', toolLibraryItemId: tool.id },
    })

  // ── three outlines in one shape: one outside profile, four tabs on each ───────────────────
  await call('design.shape.add', { partId, items: [tag(-42), tag(0), tag(42)] })
  await call('design.profile.add', {
    partId,
    shape: { kind: 'named', shapeId: 'shape1', center: ['80', '40'] },
    side: 'outside',
    slotWidth: '4',
    tabs: { count: '4', width: '5', thickness: '1.5' },
  })
  await toolOf('profile1')
  await call('project.apply')
  const errors = async () =>
    (
      await call<{ warnings: { code: string; severity: string }[] }>('design.warning.list', {
        partId,
      })
    ).warnings.filter((w) => w.severity === 'error')
  expect(await errors()).toEqual([])

  const navigator = page.getByRole('navigation', { name: 'Navigator' })
  const inspector = page.getByRole('complementary', { name: 'Inspector' })
  await page.keyboard.press('ControlOrMeta+1')
  if (!(await inspector.isVisible())) await page.getByRole('button', { name: 'Inspector' }).click()
  await navigator
    .getByRole('button', { name: /^Profile 1/ })
    .first()
    .click()
  await expect(inspector.getByRole('heading', { name: 'Profile 1' })).toBeVisible()
  await shots(page, 'outlines')

  // a shape with a hole is refused, naming the inside profile
  await call('design.shape.add', {
    partId,
    items: [
      { kind: 'rectangle', center: ['0', '0'], length: '30', width: '30', cornerRadius: '0' },
      {
        kind: 'circle',
        center: ['0', '0'],
        diameter: '8',
        op: 'subtract',
      },
    ],
  })
  const holed = await bridge(page, 'design.profile.add', {
    partId,
    shape: { kind: 'named', shapeId: 'shape2', center: ['30', '20'] },
    side: 'outside',
    slotWidth: '4',
  })
  expect(JSON.stringify(holed)).toContain('cut the holes with an inside profile')

  // Plan: one row for the three parts
  await call('plan.create', { partId, machineLibraryItemId: machine.id })
  await page.keyboard.press('ControlOrMeta+2')
  await expect(page.getByRole('radio', { name: 'Plan' })).toBeChecked()
  await expect(navigator.getByRole('button', { name: /^Profile 1/ })).toHaveCount(1)
  await shots(page, 'plan')

  // ── a blind outline picked On the pocket's floor ──────────────────────────────────────────
  await page.keyboard.press('ControlOrMeta+1')
  await call('design.operation.remove', { partId, operationId: 'profile1' })
  await call('design.pocket.add', {
    partId,
    shape: {
      kind: 'rectangle',
      center: ['80', '40'],
      length: '80',
      width: '50',
      cornerRadius: '4',
    },
    depth: '3',
  })
  await call('design.profile.add', {
    partId,
    shape: {
      kind: 'rectangle',
      center: ['80', '40'],
      length: '40',
      width: '20',
      cornerRadius: '3',
    },
    side: 'outside',
    slotWidth: '6',
    depth: '0.8',
  })
  const ids = async () =>
    (
      await call<{
        part: { operations: { id: string; kind: string; name: string; on: string }[] }
      }>('design.part.get', {
        partId,
      })
    ).part.operations
  const { id: floored, name } = (await ids()).findLast((o) => o.kind === 'profile')!
  await toolOf('pocket1')
  await toolOf(floored)
  await call('project.apply')
  // the new profile may already be selected (it took the removed one's id): a click toggles
  const row = navigator.getByRole('button', { name: new RegExp(`^${name}`) }).first()
  if ((await row.getAttribute('aria-pressed')) !== 'true') await row.click()
  await expect(inspector.getByRole('heading', { name })).toBeVisible()
  const on = inspector.getByRole('combobox', { name: 'On', exact: true })
  await on.click()
  await page
    .getByRole('listbox')
    .getByRole('option', { name: /Pocket 1 floor/ })
    .click()
  await expect(on).toHaveText(/Pocket 1 floor/)
  await expect
    .poll(async () => (await ids()).find((o) => o.id === floored)?.on)
    .toBe('pocket1.floor')
  expect(await errors()).toEqual([])
  await shots(page, 'floor')

  // widened past the pocket, the slot leaves the floor: refused
  const wide = await bridge(page, 'design.profile.update', {
    partId,
    operationId: floored,
    slotWidth: '20',
  })
  expect(JSON.stringify(wide)).toContain('reaches past pocket1.floor')
  // the same in the inspector: the field keeps the refused value and names the floor
  const slotGroup = inspector.getByRole('region', { name: 'Slot' })
  await slotGroup.getByRole('button', { name: /^Slot/ }).click()
  const slot = slotGroup.getByRole('combobox').first()
  await slot.fill('20')
  await slot.press('Enter')
  await expect(inspector.getByText(/reaches past pocket1\.floor/)).toBeVisible()
  await shots(page, 'off-floor')
  expect(dfyom.rendererErrors).toEqual([])
})
