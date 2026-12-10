// Workholding in the real app (docs/modes/workholding.md): the user's case, a 250 × 100 × 40
// hardwood stock with a top facing, planned through the bridge; then through plan mode's UI: the
// setup inspector's "Workholding" adds a toe clamp from its Add menu, edits it to the left edge
// (28 wide, grip 10, reach 18, top 12), a second clamp on the right comes from the agent API; the
// clearance height follows them ("From Toe clamp 1 + 2 mm." in its (i)), the facing clears around them and
// the setup checks report the uncut area. With DFYOM_RENDERS=1 light and dark review renders go to
// design/features/renders/workholding-*.png.
// Windows stay hidden (fixture). Selectors are roles and accessible names.
// Docs: docs/conventions/ui.md#workholding, docs/modes/workholding.md#ui-summary
import { resolve } from 'node:path'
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

const RENDERS = process.env['DFYOM_RENDERS'] === '1'
const rendersDir =
  process.env['DFYOM_RENDERS_DIR'] ?? resolve(__dirname, '../design/features/renders')

async function render(page: Page, name: string): Promise<void> {
  if (!RENDERS) return
  for (const theme of ['light', 'dark'] as const) {
    // runs in the renderer; this tsconfig has no DOM lib, hence `globalThis`
    await page.evaluate((t) => {
      const doc = (
        globalThis as unknown as {
          document: { documentElement: { setAttribute(n: string, v: string): void } }
        }
      ).document
      doc.documentElement.setAttribute('data-theme', t)
    }, theme)
    await page.waitForTimeout(300)
    await page.screenshot({ path: `${rendersDir}/${name}-${theme}.png` })
  }
}

/** The user's stock with a top facing (a 6 mm flat) and `extra` design operations, planned. */
async function hardwoodPlan(
  page: Page,
  extra: (partId: string) => Promise<unknown> = async () => undefined,
  { facing = true }: { facing?: boolean } = {},
): Promise<{ planId: string }> {
  const call = <T>(name: string, args: object = {}) => bridgeCall<T>(page, name, args)
  const stock = await call<{ id: string }>('library.stock.add', {
    values: {
      name: 'Hardwood',
      shape: 'block',
      length: '250',
      width: '100',
      thickness: '40',
      material: { name: 'Oak', class: 'hardwood' },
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
      presets: [
        {
          name: 'Hardwood',
          materialClass: 'hardwood',
          spindleSpeed: '18000',
          feedRate: '1500',
          plungeRate: '300',
          stepdown: '2',
          stepover: '3',
        },
      ],
    },
  })
  const machine = await call<{ id: string }>('library.machine.add', {
    values: {
      name: 'Router',
      controller: 'grbl',
      travel: { x: '800', y: '800', z: '100' },
      maxFeedRate: { x: '5000', y: '5000', z: '1000' },
      spindle: { control: 'manual', maxSpeed: '30000' },
      programUnits: 'mm',
      toolChanger: 'none',
    },
  })
  await call('project.create', { name: 'Clamped', unitSystem: 'mm' })
  const { partId } = await call<{ partId: string }>('design.part.add', {
    name: 'Clamped',
    stockLibraryItemId: stock.id,
  })
  if (facing) await call('design.facing.add', { partId, depth: '0.5' })
  await extra(partId)
  await call('project.apply', {})
  return call<{ planId: string }>('plan.create', { partId, machineLibraryItemId: machine.id })
}

test('setup inspector: toe clamps added and edited, the facing clears around them @plan', async ({
  dfyom,
}) => {
  test.setTimeout(90_000)
  const page = await dfyom.app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  if (RENDERS) await page.setViewportSize({ width: 1280, height: 800 })
  const { planId } = await hardwoodPlan(page)

  await page.getByRole('radio', { name: 'Plan' }).click()
  const navigator = page.getByRole('navigation', { name: 'Navigator' })
  const setups = navigator.getByRole('list', { name: 'Setups in machining order' })
  await setups.getByRole('button', { name: /^Top G54/ }).click({ position: { x: 24, y: 12 } })
  const inspector = page.getByRole('complementary', { name: 'Inspector' })
  if (!(await inspector.isVisible())) await page.getByRole('button', { name: 'Inspector' }).click()

  const section = inspector.getByRole('region', { name: /^Workholding/ })
  await expect(section).toContainText('Nothing holds the stock')
  await section.getByRole('button', { name: 'Add' }).click()
  await page.getByRole('menuitem', { name: /^Toe clamp/ }).click()
  const fields = section.getByRole('group', { name: 'Item Toe clamp 1' })
  await expect(fields).toBeVisible()

  // to the left edge, the user's clamp: 28 wide, grip 10, reach 18, top 12
  await fields.getByRole('combobox').click()
  await page.getByRole('option', { name: 'Left' }).click()
  await expect(section.getByRole('button', { name: /^Toe clamp 1/ })).toContainText('left Y50')
  const set = async (label: string, value: string) => {
    const input = fields.getByLabel(label, { exact: true })
    await input.fill(value)
    await input.press('Enter')
  }
  await set('Width', '28')
  await set('Grip on the stock', '10')
  await set('Reach past the edge', '18')
  await set('Top above Z0', '12')
  await expect(section.getByRole('button', { name: /^Toe clamp 1/ })).toContainText(
    'left Y50 grip 10 top Z12',
  )

  // the second clamp from the agent API: the whole list, the first kept by its id
  const setupId = (
    await bridgeCall<{ plan: { setups: { id: string }[] } }>(page, 'plan.get', { planId })
  ).plan.setups[0]!.id
  await bridgeCall(page, 'plan.workholding.set', {
    planId,
    setupId,
    items: [
      { id: 'wh1', kind: 'toeClamp' },
      { kind: 'toeClamp', edge: 'uMax', width: '28', grip: '10', reach: '18', top: '12' },
    ],
  })
  await expect(section).toContainText('2 items')

  const clearance = inspector.getByLabel('Clearance height', { exact: true })
  await expect(clearance).toHaveValue('14 mm')
  // the note is the field's (i) since the DF228 copy sweep: present, not on screen
  await expect(inspector.getByText('From Toe clamp 1 + 2 mm.')).toBeAttached()

  await navigator.getByRole('button', { name: 'Generate toolpaths' }).click()
  await expect(navigator.getByText('All toolpaths up to date')).toBeVisible({ timeout: 30_000 })
  // generating keeps the setup selected; select it again only if it is not
  if (!(await inspector.getByRole('heading', { name: 'Setup', exact: true }).isVisible()))
    await setups.getByRole('button', { name: /^Top G54/ }).click({ position: { x: 24, y: 12 } })
  const checks = inspector.getByRole('region', { name: 'Setup checks' })
  // design review R13: one grouped finding for the facing, naming both clamps
  await expect(checks).toContainText(/uncut under Toe clamp 1 \(.*\) and Toe clamp 2 \(/)
  // the item stays open (its keep-out halo in the viewport)
  await expect(fields).toBeVisible()
  await page.getByRole('button', { name: 'Fit' }).click()
  await render(page, 'workholding-inspector')
  expect(dfyom.rendererErrors).toEqual([])
})

test('held pieces (W5): an outline without tabs comes loose under clamps, tape holds it, a screw in the part warns @plan', async ({
  dfyom,
}) => {
  test.setTimeout(90_000)
  const page = await dfyom.app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  if (RENDERS) await page.setViewportSize({ width: 1280, height: 800 })
  const { planId } = await hardwoodPlan(page, (partId) =>
    bridgeCall(page, 'design.profile.add', {
      partId,
      shape: { kind: 'rectangle', center: ['125', '50'], length: '200', width: '70' },
      slotWidth: '6',
      tabs: { count: '0' },
    }),
  )
  const setupId = (
    await bridgeCall<{ plan: { setups: { id: string }[] } }>(page, 'plan.get', { planId })
  ).plan.setups[0]!.id
  await bridgeCall(page, 'plan.workholding.set', {
    planId,
    setupId,
    items: [{ kind: 'toeClamp', edge: 'vMin', grip: '5' }],
  })

  await page.getByRole('radio', { name: 'Plan' }).click()
  const navigator = page.getByRole('navigation', { name: 'Navigator' })
  const setups = navigator.getByRole('list', { name: 'Setups in machining order' })
  await setups.getByRole('button', { name: /^Top G54/ }).click({ position: { x: 24, y: 12 } })
  const inspector = page.getByRole('complementary', { name: 'Inspector' })
  if (!(await inspector.isVisible())) await page.getByRole('button', { name: 'Inspector' }).click()
  const section = inspector.getByRole('region', { name: /^Workholding/ })
  const checks = inspector.getByRole('region', { name: 'Setup checks' })
  await expect(checks).toContainText('cuts the part free in Top without tabs')

  // tape from the Add menu: the part stays held, the open item's Type says so in its (i) (R11)
  await section.getByRole('button', { name: 'Add' }).click()
  await page.getByRole('menuitem', { name: /^Tape/ }).click()
  const tape = section.getByRole('group', { name: 'Item Tape' })
  await expect(tape.getByRole('combobox', { name: 'Type' })).toHaveAccessibleDescription(
    /pieces cut free stay held/,
  )
  await expect(inspector.getByText('cuts the part free in Top without tabs')).toHaveCount(0)
  await render(page, 'w5-surface-hold')

  // a screw inside the part from the agent API: its warning under the open screw's centre
  await bridgeCall(page, 'plan.workholding.set', {
    planId,
    setupId,
    items: [
      { id: 'wh1', kind: 'toeClamp' },
      { id: 'wh2', kind: 'surface' },
      { kind: 'screw', center: ['60', '50'] },
    ],
  })
  await section.getByRole('button', { name: /^Screw 1/ }).click()
  const screw = section.getByRole('group', { name: 'Item Screw 1' })
  await expect(screw).toContainText('goes through the part')
  await expect(checks).toContainText('goes through the part')
  await page.getByRole('button', { name: 'Fit' }).click()
  await render(page, 'w5-held-pieces')
  expect(dfyom.rendererErrors).toEqual([])
})

test('arrange automatically (W6): four toe clamps in the waste, clear of the toolpaths @plan', async ({
  dfyom,
}) => {
  test.setTimeout(120_000)
  const page = await dfyom.app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  if (RENDERS) await page.setViewportSize({ width: 1280, height: 800 })
  // the user's case: a pocket and an outline 200 × 80 with tabs, a 6 mm flat long enough
  await hardwoodPlan(page, async (partId) => {
    await bridgeCall(page, 'library.tool.add', {
      values: {
        name: 'Long flat 6',
        type: 'flatEndMill',
        diameter: '6',
        fluteLength: '45',
        overallLength: '80',
        fluteCount: '2',
        toolMaterial: 'carbide',
        presets: [
          {
            name: 'Hardwood',
            materialClass: 'hardwood',
            spindleSpeed: '18000',
            feedRate: '1500',
            plungeRate: '300',
            stepdown: '2',
            stepover: '3',
          },
        ],
      },
    })
    await bridgeCall(page, 'design.pocket.add', {
      partId,
      on: 'facing1.floor',
      shape: { kind: 'rectangle', center: ['125', '50'], length: '150', width: '50' },
      depth: '10',
    })
    await bridgeCall(page, 'design.profile.add', {
      partId,
      shape: { kind: 'rectangle', center: ['125', '50'], length: '200', width: '80' },
      tabs: { count: '4', width: '8', thickness: '3' },
    })
  })

  await page.getByRole('radio', { name: 'Plan' }).click()
  const navigator = page.getByRole('navigation', { name: 'Navigator' })
  const setups = navigator.getByRole('list', { name: 'Setups in machining order' })
  const inspector = page.getByRole('complementary', { name: 'Inspector' })
  const selectTop = async () => {
    if (!(await inspector.getByRole('heading', { name: 'Setup', exact: true }).isVisible()))
      await setups.getByRole('button', { name: /^Top G54/ }).click({ position: { x: 24, y: 12 } })
  }
  await setups.getByRole('button', { name: /^Top G54/ }).click({ position: { x: 24, y: 12 } })
  if (!(await inspector.isVisible())) await page.getByRole('button', { name: 'Inspector' }).click()
  const section = inspector.getByRole('region', { name: /^Workholding/ })
  const arrange = section.getByRole('button', { name: 'Arrange automatically' })

  // without toolpaths the core says what to do first (RL10: a chip, the sentence in its (i))
  await arrange.click()
  await expect(section.getByRole('alert')).toContainText('Toolpaths needed')
  await expect(
    section.getByRole('button', { name: 'About arranging' }),
  ).toHaveAccessibleDescription(/^Generate the toolpaths of Top first/)
  await arrange.scrollIntoViewIfNeeded()
  await render(page, 'w6-arrange-refused')

  await navigator.getByRole('button', { name: 'Generate toolpaths' }).click()
  await expect(navigator.getByText('All toolpaths up to date')).toBeVisible({ timeout: 30_000 })
  await selectTop()
  await arrange.click()
  await expect(section).toContainText('4 items')
  await expect(section.getByRole('alert')).toHaveCount(0)
  // R4, R13 (Q131): a text-only button, and a line that says what it placed
  await expect(arrange.locator('svg')).toHaveCount(0)
  const result = section.locator('[data-arrange-result]')
  await expect(result).toContainText('4 toe clamps placed')
  const rows = [
    [1, 'left Y25 grip 10 top Z25'],
    [2, 'left Y75 grip 10 top Z25'],
    [3, 'right Y25 grip 10 top Z25'],
    [4, 'right Y75 grip 10 top Z25'],
  ] as const
  for (const [n, summary] of rows)
    await expect(
      section.getByRole('button', { name: new RegExp(`^Toe clamp ${n}`) }),
    ).toContainText(summary)
  await expect(inspector.getByLabel('Clearance height', { exact: true })).toHaveValue('27 mm')

  await navigator.getByRole('button', { name: 'Generate toolpaths' }).click()
  await expect(navigator.getByText('All toolpaths up to date')).toBeVisible({ timeout: 30_000 })
  await selectTop()
  const checks = inspector.getByRole('region', { name: 'Setup checks' })
  await expect(checks).not.toContainText('hits Toe clamp')
  // the facing goes round the clamps in the waste: the line says so (R13)
  await expect(result).toContainText('4 toe clamps placed')
  await expect(result).toContainText('Uncut under them')
  await expect(
    result.getByRole('button', { name: 'About Uncut under them' }),
  ).toHaveAccessibleDescription('Facing 1 leaves the area under the clamps uncut.')
  await page.getByRole('button', { name: 'Fit' }).click()
  await result.scrollIntoViewIfNeeded()
  await render(page, 'w6-arrange')

  // R2 (Q131): the Add menu's base and surface rows carry their kind marks
  await section.getByRole('button', { name: 'Add', exact: true }).click()
  await expect(
    page.getByRole('menuitem', { name: /^Fixture plate/ }).locator('svg'),
  ).toHaveAttribute('data-icon', 'fixture-plate')
  await render(page, 'q131-add-menu')
  await page.keyboard.press('Escape')

  // R12 (Q131): the open clamp's front view follows the focused size; the name is in the row
  await section.getByRole('button', { name: /^Toe clamp 1/ }).click()
  const item = section.getByRole('group', { name: 'Item Toe clamp 1' })
  const view = item.getByRole('img', { name: /^Front view of the toe clamp: grip 10 mm/ })
  await expect(view).toBeVisible()
  await item.getByLabel('Grip on the stock', { exact: true }).focus()
  await expect(view.locator('[data-part="grip"]')).toHaveAttribute('data-state', 'active')
  await expect(section.getByRole('textbox', { name: 'Name of Toe clamp 1' })).toHaveValue(
    'Toe clamp 1',
  )
  await section.getByRole('textbox', { name: 'Name of Toe clamp 1' }).scrollIntoViewIfNeeded()
  await render(page, 'q131-open-clamp')
  if (RENDERS) {
    // design review R8: an operation selected, the clamps faint behind its toolpath
    await navigator.getByRole('button', { name: /^Pocket 1/ }).click({ position: { x: 24, y: 12 } })
    await page.getByRole('button', { name: 'Fit' }).click()
    await render(page, 'r8-operation-selected')
  }
  expect(dfyom.rendererErrors).toEqual([])
})

// X2-6 (docs/modes/workholding.md#toe-clamp-drag-x2-6): a toe clamp dragged in the Plan viewport
// with the real mouse (the window is hidden; pointer events reach the canvas as for the tab
// markers in operation-shapes.e2e.ts) from the corner, clear of the outline, onto the profile's
// path: one `plan.workholding.set` on release, the collision found at once (a profile's cuts do
// not depend on the clamps, DF90), the clamp drawn red; one undo puts it back. With
// DFYOM_X26_SHOTS=<dir> a dark capture of the red clamp goes there.
test('toe clamp dragged in the viewport onto the profile: the collision in red, one undo (X2-6) @plan', async ({
  dfyom,
}) => {
  test.setTimeout(120_000)
  const page = await dfyom.app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  // an outline 150 × 70 in the middle (X 50–200) and no facing: every toolpath stays current
  const { planId } = await hardwoodPlan(
    page,
    async (partId) => {
      // a 6 mm flat long enough for the 40 mm stock (as W6's)
      await bridgeCall(page, 'library.tool.add', {
        values: {
          name: 'Long flat 6',
          type: 'flatEndMill',
          diameter: '6',
          fluteLength: '45',
          overallLength: '80',
          fluteCount: '2',
          toolMaterial: 'carbide',
          presets: [
            {
              name: 'Hardwood',
              materialClass: 'hardwood',
              spindleSpeed: '18000',
              feedRate: '1500',
              plungeRate: '300',
              stepdown: '2',
              stepover: '3',
            },
          ],
        },
      })
      await bridgeCall(page, 'design.profile.add', {
        partId,
        shape: { kind: 'rectangle', center: ['125', '50'], length: '150', width: '70' },
        tabs: { count: '4', width: '8', thickness: '3' },
      })
    },
    { facing: false },
  )
  const setupId = (
    await bridgeCall<{ plan: { setups: { id: string }[] } }>(page, 'plan.get', { planId })
  ).plan.setups[0]!.id
  // flush with the front left corner (X0–30): clear of the outline's path
  await bridgeCall(page, 'plan.workholding.set', {
    planId,
    setupId,
    items: [{ kind: 'toeClamp', edge: 'vMin', at: '15' }],
  })

  await page.getByRole('radio', { name: 'Plan' }).click()
  const navigator = page.getByRole('navigation', { name: 'Navigator' })
  const setups = navigator.getByRole('list', { name: 'Setups in machining order' })
  const inspector = page.getByRole('complementary', { name: 'Inspector' })
  const selectTop = async () => {
    if (!(await inspector.getByRole('heading', { name: 'Setup', exact: true }).isVisible()))
      await setups.getByRole('button', { name: /^Top G54/ }).click({ position: { x: 24, y: 12 } })
  }
  await navigator.getByRole('button', { name: 'Generate toolpaths' }).click()
  await expect(navigator.getByText('All toolpaths up to date')).toBeVisible({ timeout: 30_000 })
  if (!(await inspector.isVisible())) await page.getByRole('button', { name: 'Inspector' }).click()
  await selectTop()
  const section = inspector.getByRole('region', { name: /^Workholding/ })
  const row = section.getByRole('button', { name: /^Toe clamp 1/ })
  await expect(row).toContainText('front X15')
  const checks = inspector.getByRole('region', { name: 'Setup checks' })
  await expect(inspector).not.toContainText('hits Toe clamp 1')

  // seen from the top, the screen's right is +X; the clamp's anchor sits on its grip
  const viewport = page.getByRole('region', { name: '3D viewport' })
  await page.getByRole('button', { name: 'Views' }).click()
  await page.getByRole('menu', { name: 'Views' }).getByRole('menuitem', { name: /^Top/ }).click()
  await expect(viewport).toHaveAccessibleDescription(/View: Top\./)
  const anchor = viewport.locator('[data-workholding-clamp="wh1"]')
  await expect(anchor).toHaveAccessibleName(/^Toe clamp 1, front X15: drag along the edge/)
  await expect(anchor).not.toHaveAttribute('data-colliding')
  const box = (await anchor.boundingBox())!
  const x = box.x + box.width / 2
  const y = box.y + box.height / 2
  await page.mouse.move(x, y)
  await page.mouse.down()
  // the chip shows where it goes while held; move right until it is past the outline's start
  const chip = viewport.locator('[data-dragging]').filter({ hasText: 'Toe clamp 1' })
  let at = 15
  for (let i = 1; i <= 120 && at < 110; i++) {
    await page.mouse.move(x + i * 5, y)
    if (i === 1) await expect(chip).toBeVisible()
    at = Number(/front X(-?[\d.]+)/.exec((await chip.textContent()) ?? '')?.[1] ?? at)
  }
  expect(at).toBeGreaterThanOrEqual(110)
  await page.mouse.up()

  // one set: the clamp moved along its edge only, the collision found and drawn red
  await expect(row).toContainText(/front X\d+ grip 10 top Z25/)
  const moved = Number(/front X(\d+)/.exec((await row.textContent()) ?? '')![1])
  expect(moved).toBeGreaterThanOrEqual(110)
  await expect(checks).toContainText(/Profile 1: a cut at Z-?[\d.]+ hits Toe clamp 1/)
  await expect(anchor).toHaveAttribute('data-colliding', '')
  await expect(anchor).toHaveAccessibleName(new RegExp(`^Toe clamp 1, front X${moved}:`))
  const shots = process.env['DFYOM_X26_SHOTS']
  if (shots !== undefined) {
    await page.evaluate(() => {
      const doc = (
        globalThis as unknown as {
          document: { documentElement: { setAttribute(n: string, v: string): void } }
        }
      ).document
      doc.documentElement.setAttribute('data-theme', 'dark')
    })
    await page.getByRole('button', { name: 'Views' }).click()
    await page
      .getByRole('menu', { name: 'Views' })
      .getByRole('menuitem', { name: /^Isometric/ })
      .click()
    await page.getByRole('button', { name: 'Fit', exact: true }).click()
    await page.waitForTimeout(800)
    await page.screenshot({ path: `${shots}/x26-clamp-collision-dark.png` })
  }

  // one drag is one undo step: back to the corner, clear again
  await page.keyboard.press('ControlOrMeta+z')
  await expect(row).toContainText('front X15')
  await expect(inspector).not.toContainText('hits Toe clamp 1')
  await expect(anchor).not.toHaveAttribute('data-colliding')

  // design review R8 (D75): with an operation selected the clamps are faint ghosts that do not
  // take the pointer: no anchor, no grab cursor over the clamp, a press there does not open it
  const profileRow = navigator.getByRole('button', { name: /^Profile 1/ })
  await profileRow.click({ position: { x: 24, y: 12 } })
  await expect(profileRow).toHaveAttribute('aria-pressed', 'true')
  await expect(anchor).toHaveCount(0)
  const cursor = () =>
    viewport
      .locator('canvas')
      .first()
      .evaluate((c) => (c as unknown as { style: { cursor: string } }).style.cursor)
  await page.mouse.move(x - 2, y - 2)
  await page.mouse.move(x, y)
  expect(await cursor()).not.toBe('grab')
  await page.mouse.down()
  await page.mouse.up()
  await expect(section.getByRole('group', { name: 'Item Toe clamp 1' })).toHaveCount(0)
  // the setup selected again: the clamp is drawn and draggable as before
  await selectTop()
  await expect(anchor).toHaveCount(1)
  await expect(row).toContainText('front X15')
  expect(dfyom.rendererErrors).toEqual([])
})

test('workholding library in the setup inspector (WL4): the default clamp, detach and undo, update from library @plan @library', async ({
  dfyom,
}) => {
  test.setTimeout(90_000)
  const page = await dfyom.app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  if (RENDERS) await page.setViewportSize({ width: 1280, height: 800 })
  const { planId } = await hardwoodPlan(page)
  const strap = {
    type: 'toeClamp',
    name: 'Strap clamp M8',
    default: true,
    width: '30 mm',
    length: '60 mm',
    top: '20 mm',
    gripMin: '5 mm',
    gripMax: '15 mm',
    stud: 'M8',
  }
  const device = await bridgeCall<{ id: string; revision: number }>(
    page,
    'library.workholding.add',
    { values: strap },
  )

  await page.getByRole('radio', { name: 'Plan' }).click()
  const navigator = page.getByRole('navigation', { name: 'Navigator' })
  const setups = navigator.getByRole('list', { name: 'Setups in machining order' })
  await setups.getByRole('button', { name: /^Top G54/ }).click({ position: { x: 24, y: 12 } })
  const inspector = page.getByRole('complementary', { name: 'Inspector' })
  if (!(await inspector.isVisible())) await page.getByRole('button', { name: 'Inspector' }).click()
  const section = inspector.getByRole('region', { name: /^Workholding/ })

  // Add → Toe clamp ▸ the user's default first, the built-in, an own item
  await section.getByRole('button', { name: 'Add' }).click()
  await page.getByRole('menuitem', { name: 'Toe clamp' }).hover()
  const sub = page.getByRole('menu', { name: 'Toe clamp' })
  await expect(sub.getByRole('menuitem')).toHaveText([
    'Strap clamp M8 (default)',
    'Toe clamp (built-in)',
    /^Own item/,
  ])
  await render(page, 'wl-add-menu')
  await sub.getByRole('menuitem', { name: 'Strap clamp M8 (default)' }).click()
  const row = section.getByRole('button', { name: /^Toe clamp 1/ })
  await expect(row).toContainText('grip 10 top Z20 · Strap clamp M8')
  const fields = section.getByRole('group', { name: 'Item Toe clamp 1' })
  await expect(fields.getByText('Strap clamp M8 · from library')).toBeVisible()
  await expect(fields.getByRole('button', { name: 'Edit in library' })).toBeVisible()

  // a size edit makes it an own item, with the note; one undo follows the device again
  const width = fields.getByLabel('Width', { exact: true })
  await width.fill('40')
  await width.press('Enter')
  await expect(fields.getByText('Edited here', { exact: true })).toBeVisible()
  await expect(fields.getByText('Edited here: no longer follows Strap clamp M8.')).toBeAttached()
  await expect(fields.getByText('Strap clamp M8 · from library')).toBeHidden()
  await page.evaluate(() =>
    (
      globalThis as unknown as { document: { activeElement: { blur?(): void } | null } }
    ).document.activeElement?.blur?.(),
  )
  await page.keyboard.press('ControlOrMeta+z')
  await expect(fields.getByText('Strap clamp M8 · from library')).toBeVisible()
  await expect(fields.getByText(/no longer follows/)).toBeHidden()
  await expect(width).toHaveValue(/^30/)

  // the device changes in the library: the item says so, Update from library takes it
  await bridgeCall(page, 'library.workholding.update', {
    id: device.id,
    revision: device.revision,
    values: { ...strap, top: '22 mm' },
  })
  await expect(fields.getByText('Library changed')).toBeVisible()
  await page.getByRole('button', { name: 'Fit' }).click()
  await render(page, 'wl-inspector')
  await fields.getByRole('button', { name: 'Update from library' }).click()
  await expect(fields.getByText('Library changed')).toBeHidden()
  await expect(row).toContainText('top Z22')
  const plan = await bridgeCall<{ plan: { setups: { workholding?: { copyId?: string }[] }[] } }>(
    page,
    'plan.get',
    { planId },
  )
  expect(plan.plan.setups[0]!.workholding![0]!.copyId).toBeDefined()

  // "Edit in library" opens the Library window (hidden in tests)
  await fields.getByRole('button', { name: 'Edit in library' }).click()
  await expect.poll(() => dfyom.app.windows().length).toBe(2)
  expect(dfyom.rendererErrors).toEqual([])
})

test('measured from (DF125): a clamp entered from the work zero and the stock bottom, stored in the setup frame @plan', async ({
  dfyom,
}) => {
  test.setTimeout(90_000)
  const page = await dfyom.app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  if (RENDERS) await page.setViewportSize({ width: 1280, height: 800 })
  const { planId } = await hardwoodPlan(page)
  const setupId = (
    await bridgeCall<{ plan: { setups: { id: string }[] } }>(page, 'plan.get', { planId })
  ).plan.setups[0]!.id
  // the user set the zero first: 50, 20 from the stock corner
  await bridgeCall(page, 'plan.setup.update', { planId, setupId, zero: { at: ['50', '20'] } })
  await bridgeCall(page, 'plan.workholding.set', {
    planId,
    setupId,
    items: [{ kind: 'toeClamp', edge: 'vMin', at: '100', top: '12' }],
  })

  await page.getByRole('radio', { name: 'Plan' }).click()
  const navigator = page.getByRole('navigation', { name: 'Navigator' })
  const setups = navigator.getByRole('list', { name: 'Setups in machining order' })
  await setups.getByRole('button', { name: /^Top G54/ }).click({ position: { x: 24, y: 12 } })
  const inspector = page.getByRole('complementary', { name: 'Inspector' })
  if (!(await inspector.isVisible())) await page.getByRole('button', { name: 'Inspector' }).click()
  const section = inspector.getByRole('region', { name: /^Workholding/ })
  const row = section.getByRole('button', { name: /^Toe clamp 1/ })
  await row.click()
  const fields = section.getByRole('group', { name: 'Item Toe clamp 1' })
  await expect(row).toContainText('front X100 grip 10 top Z12')

  // X/Y from the work zero, heights from the stock bottom (40 mm thick)
  await fields.getByRole('radio', { name: 'Work zero' }).click()
  await fields.getByRole('radio', { name: 'Bottom' }).click()
  const at = fields.getByLabel('Position along the edge', { exact: true })
  const top = fields.getByLabel('Top above stock bottom', { exact: true })
  await expect(at).toHaveValue('50 mm')
  await expect(top).toHaveValue('52 mm')
  await expect(row).toContainText('front X50 grip 10 top 52 above bottom')
  // measured at the machine: 30 from the zero, the clamp's top 55 above the table
  await at.fill('30')
  await at.press('Enter')
  await expect(at).toHaveValue('30 mm')
  await top.fill('55')
  await top.press('Enter')
  await expect(row).toContainText('front X30 grip 10 top 55 above bottom')
  const plan = await bridgeCall<{
    plan: {
      setups: { workholding?: { at?: { source: string }; top?: { source: string } }[] }[]
    }
  }>(page, 'plan.get', { planId })
  const item = plan.plan.setups[0]!.workholding![0]!
  // stored in the setup frame: 30 + 50 along X, 55 − 40 above Z0
  expect(item.at?.source).toBe('80 mm')
  expect(item.top?.source).toBe('15 mm')
  await page.getByRole('button', { name: 'Fit' }).click()
  await render(page, 'df125-measured-from')
  expect(dfyom.rendererErrors).toEqual([])
})
