// Shape curves in the built app (DF456, DF458/DF479; windows hidden, app.fixture.ts): a closed
// path in the Shape Editor gets a Curve (Add segment ▾ Curve, its C1/C2 fields), its control
// handles show on the canvas with their tangent lines, the join after the first line is made
// smooth from the row menu, a fillet is smoothed in its popover; the outline resolves and a
// profile of the shape generates. With DFYOM_CURVE_SHOTS=<dir> the Shape Editor window is
// captured light and dark (`after-curve-*.png`, `after-smoothing-*.png`).
// Docs: docs/modes/shape-curves.md#shape-editor, docs/conventions/ui.md#shape-editor
import type { Locator, Page } from '@playwright/test'
import type { CallReply, PreloadApi } from '../src/shared/preload-api'
import { expect, openPartSetup, shapeEditorWindow, test } from './app.fixture'

const SHOTS = process.env['DFYOM_CURVE_SHOTS']

async function call<T>(page: Page, name: string, args: object = {}): Promise<T> {
  // runs in the renderer; this tsconfig has no DOM lib, hence `globalThis`
  const r = await page.evaluate(
    ([n, a]) => (globalThis as unknown as { dfyom: PreloadApi }).dfyom.call(n, a),
    [name, args] as const,
  )
  expect(r.ok, `${name}: ${JSON.stringify(r)}`).toBe(true)
  return (r as Extract<CallReply, { ok: true }>).value as T
}

/** With DFYOM_CURVE_SHOTS: the window in both themes, the theme put back after. */
async function shots(page: Page, name: string): Promise<void> {
  if (SHOTS === undefined) return
  for (const theme of ['light', 'dark'] as const) {
    await page.evaluate((v) => {
      ;(
        globalThis as unknown as {
          document: { documentElement: { setAttribute(n: string, v: string): void } }
        }
      ).document.documentElement.setAttribute('data-theme', v)
    }, theme)
    await page.waitForTimeout(400)
    await page.screenshot({ path: `${SHOTS}/${name}-${theme}.png` })
  }
}

const input = (scope: Locator, label: string) =>
  scope.getByLabel(label, { exact: true }).and(scope.locator('input'))

async function setField(scope: Locator, label: string, value: string): Promise<void> {
  const field = input(scope, label)
  await field.fill(value)
  await field.press('Enter')
  await field.blur()
}

type Q = { source: string }
type PathDTO = {
  kind: 'path'
  segments: { kind: string; c1?: Q[] }[]
  fillets?: { vertex: number; smooth?: Q }[]
}

test('shape curves: a Curve with handles, a smooth join, a smoothed fillet; a profile generates @design @plan', async ({
  dfyom,
}) => {
  test.setTimeout(180_000)
  const page = await dfyom.app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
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
      name: 'Flat 3',
      type: 'flatEndMill',
      diameter: '3',
      fluteLength: '15',
      overallLength: '40',
      maxStickout: '25',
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
    },
  })
  await call(page, 'project.create', { name: 'Curves', unitSystem: 'mm' })
  const { partId } = await call<{ partId: string }>(page, 'design.part.add', {
    name: 'Lid',
    stockLibraryItemId: stock.id,
  })

  // ── a closed path of three lines (40 × 20 with its closing line) ──────────────────────────
  const shapes = await openPartSetup(page, 'Shapes')
  await shapes.getByRole('button', { name: 'Add shape' }).click()
  await page.getByRole('menuitem', { name: 'Path' }).click()
  const { page: win, inspector, editor } = await shapeEditorWindow(dfyom.app)
  await win.setViewportSize({ width: 1280, height: 800 })
  const rows = inspector.getByRole('list', { name: 'Segments of Path 1' }).getByRole('listitem')
  const add = async (kind: RegExp) => {
    await inspector.getByRole('button', { name: 'Add segment' }).click()
    await win.getByRole('menuitem', { name: kind }).click()
  }
  for (let k = 0; k < 3; k++) await add(/^Line/)
  await expect(rows).toHaveCount(3)
  await setField(inspector, 'Segment 1 End X', '40')
  await setField(inspector, 'Segment 2 End X', '40')
  await setField(inspector, 'Segment 2 End Y', '20')
  await setField(inspector, 'Segment 3 End Y', '20')
  await expect(inspector.getByText('8.00 cm²')).toBeVisible()

  // ── segment 2 becomes a Curve bulging right: its C1/C2, its handles and tangent lines ────
  await inspector.getByRole('combobox', { name: 'Segment 2 Type' }).click()
  await win.getByRole('option', { name: 'Curve', exact: true }).click()
  await expect(input(inspector, 'Segment 2 Control 1 X')).toBeVisible()
  await setField(inspector, 'Segment 2 Control 1 X', '48')
  await setField(inspector, 'Segment 2 Control 1 Y', '4')
  await setField(inspector, 'Segment 2 Control 2 X', '48')
  await setField(inspector, 'Segment 2 Control 2 Y', '20')
  await rows
    .nth(1)
    .getByRole('button', { name: /^Segment 2:/ })
    .click()
  await expect(editor.locator('[data-handle="seg.1.c1"]')).toBeVisible()
  await expect(editor.locator('[data-handle="seg.1.c2"]')).toBeVisible()
  await expect(editor.getByTestId('shape-tangents')).toBeAttached()
  await expect(inspector.getByText('Does not resolve', { exact: true })).toHaveCount(0)

  // ── Make smooth at the end of segment 1: C1 turns onto the line's direction ──────────────
  await rows.nth(0).click({ button: 'right' })
  await win.getByRole('menuitem', { name: 'Make smooth' }).click()
  await expect(input(inspector, 'Segment 2 Control 1 Y')).toHaveValue('0')
  const shapeOf = async () =>
    (
      await call<{ part: { shapes: { id: string; items: PathDTO[] }[] } }>(
        page,
        'design.part.get',
        { partId },
      )
    ).part.shapes[0]!
  await expect.poll(async () => (await shapeOf()).items[0]!.segments[1]!.c1![1]!.source).toBe('0')
  await rows
    .nth(1)
    .getByRole('button', { name: /^Segment 2:/ })
    .click()
  await shots(win, 'after-curve')

  // ── the corner at the end of segment 3 (into the closing line): a fillet, smoothed ──────
  await inspector.getByRole('button', { name: 'Fillet at the end of Segment 3' }).click()
  const pop = win.getByRole('dialog', { name: 'Fillet of Segment 3' })
  await pop.getByRole('switch', { name: 'Segment 3 Fillet' }).click()
  await setField(pop, 'Segment 3 Fillet', '4')
  await setField(pop, 'Segment 3 Fillet smoothing', '50')
  await expect
    .poll(async () => (await shapeOf()).items[0]!.fillets?.[0]?.smooth?.source)
    .toBe('50%')
  await expect(inspector.getByText('Does not resolve', { exact: true })).toHaveCount(0)
  await shots(win, 'after-smoothing')
  await win.keyboard.press('Escape')

  // ── the outline resolves; a profile of it generates ─────────────────────────────────────
  const shape = await shapeOf()
  const got = await call<{ resolved?: { area: number } }>(page, 'design.shape.get', {
    partId,
    shapeId: shape.id,
  })
  expect(got.resolved?.area).toBeGreaterThan(800)
  await call(page, 'design.profile.add', {
    partId,
    shape: { kind: 'named', shapeId: shape.id, center: ['40', '30'] },
    side: 'outside',
    slotWidth: '3',
    tabs: { count: '0' },
  })
  await call(page, 'project.apply', {})
  const { planId } = await call<{ planId: string }>(page, 'plan.create', {
    partId,
    machineLibraryItemId: machine.id,
  })
  const { jobId } = await call<{ jobId: string }>(page, 'plan.toolpath.generate', { planId })
  const job = await call<{ outcome?: { ok: boolean } }>(page, 'job.wait', {
    jobId,
    timeoutSeconds: 60,
  })
  expect(job.outcome, JSON.stringify(job)).toMatchObject({ ok: true })
})
