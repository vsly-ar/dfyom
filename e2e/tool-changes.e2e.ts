// The setup inspector's "Tool changes" in the real app (hardening DF66, with DF65): a part with a
// bottom facing and two top pockets for two end mills is built and planned through the bridge;
// then, through plan mode's UI only: the top setup starts with the end mill the bottom ended with
// (DF65), its tool runs list in the inspector with their times once toolpaths exist, and a run
// moves as a block with Alt+↓ and back by its drag grip. With DFYOM_RENDERS=1 light and dark
// review renders of the list and of the held drag go to design/features/renders/df66-tool-changes{,-drag}-*.png.
// DF69: with a top facing the later run's "Z from" names the faced floor; its menu chooses the
// surface (renders df69-z-from{,-menu}-*.png); with the run's operation selected the operation
// inspector shows "Z from" and the spot, and the spot drags in the viewport (renders
// df69-z-inspector-*.png, df69-z-spot-*.png mid-drag). DF69 with M4: in Run, the tool change
// onto the faced floor names it and its spot, shows them in the viewport, moves back over the spot
// after a jog away, and Probe Z lays the virtual plate on the floor (G54 Z 0.5 mm lower).
// DF1199: Go to coordinates from that tool change, before Z is set; the run then goes on to its end.
// DF170: that Probe Z starts at the tool-change height (machine Z −1), far above the plate, and
// seeks down to it; the run then continues to the end.
// DF1133: Replace tool on a roughing's own run (screenshot with DFYOM_SHOTS=<dir>).
// DF945: each run shows its tool's stickout in the plan ("Stickout 21 mm"; renders df130-stickout-*.png).
// DF225 U2: each run's time and length by move class and the setup's Time in the Overview
// (render df225-u2-setup-time-*.png).
// DF132 H3: with an ER11 holder and a toe clamp, the run's stickout (i) names the clamp under the holder, before
// the toolpaths too (DF945). DF132 H5: the selected pocket's holder
// ghost and its chip, red at a holder collision (renders df132-holder-ghost{,-collision}-*.png).
// Windows stay hidden (fixture). Selectors are roles and accessible names.
// Docs: docs/conventions/ui.md#design-and-plan-controls-v02, docs/modes/plan-v0.4.md#tool-changes-per-setup-hardening-df66,
// docs/modes/z-reference.md#ui
import { resolve } from 'node:path'
import type { Page } from '@playwright/test'
import type { CallReply, PreloadApi } from '../src/shared/preload-api'
import { expect, GO_ON, openInspectorGroup, test } from './app.fixture'
import { chooseCut } from './run-start'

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
const rendersDir = resolve(__dirname, '../design/features/renders')

/** Light and dark renders without touching the page (a drag is held meanwhile). */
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

/** DF1132 screenshots, light and dark, into `DFYOM_UX_SHOTS` (dialogs stay open). */
async function flatShots(page: Page, name: string): Promise<void> {
  const dir = process.env['DFYOM_UX_SHOTS']
  if (dir === undefined) return
  for (const t of ['light', 'dark'] as const) {
    // runs in the renderer; this tsconfig has no DOM lib, hence `globalThis`
    await page.evaluate((v) => {
      const doc = (
        globalThis as unknown as {
          document: { documentElement: { setAttribute(n: string, v: string): void } }
        }
      ).document
      doc.documentElement.setAttribute('data-theme', v)
    }, t)
    await page.waitForTimeout(400)
    await page.screenshot({ path: `${dir}/df1132-${name}-${t}.png` })
  }
}

const endMill = (name: string, diameter: string, stepover: string) => ({
  values: {
    name,
    type: 'flatEndMill',
    diameter,
    fluteLength: '20',
    overallLength: '50',
    fluteCount: '2',
    toolMaterial: 'carbide',
    presets: [
      {
        name: 'Alu',
        materialClass: 'aluminum',
        spindleSpeed: '18000',
        feedRate: '600',
        plungeRate: '150',
        stepdown: '0.5',
        stepover,
      },
    ],
  },
})

/** A bottom facing, a narrow top pocket (Flat 3) and a wide one (Flat 6), and the plan. */
async function twoToolPlan(
  page: Page,
  opts: { topFacing?: boolean; plate?: string; holder?: object; flatness?: string } = {},
): Promise<string> {
  const call = <T>(name: string, args: object = {}) => bridgeCall<T>(page, name, args)
  const stock = await call<{ id: string }>('library.stock.add', {
    values: {
      name: 'Block',
      shape: 'block',
      length: '100',
      width: '60',
      thickness: '20',
      material: { name: '6061-T6', class: 'aluminum' },
      ...(opts.flatness === undefined ? {} : { flatness: opts.flatness }),
    },
  })
  await call('library.tool.add', endMill('Flat 6', '6', '2.4'))
  await call('library.tool.add', endMill('Flat 3', '3', '1.2'))
  const machine = await call<{ id: string }>('library.machine.add', {
    values: {
      name: 'Shapeoko',
      controller: 'grbl',
      travel: { x: '800', y: '800', z: '100' },
      maxFeedRate: { x: '5000', y: '5000', z: '1000' },
      spindle: { control: 'manual', maxSpeed: '30000' },
      programUnits: 'mm',
      toolChanger: 'none',
      ...(opts.plate === undefined ? {} : { probePlateThickness: opts.plate }),
      ...(opts.holder === undefined ? {} : { holder: opts.holder }),
    },
  })
  await call('project.create', { name: 'Two tools', unitSystem: 'mm' })
  const { partId } = await call<{ partId: string }>('design.part.add', {
    name: 'Two tools',
    stockLibraryItemId: stock.id,
  })
  // the narrow pocket first: by design order alone the top would start with Flat 3
  await call('design.pocket.add', {
    partId,
    shape: { kind: 'rectangle', center: ['20', '30'], length: '12', width: '5', cornerRadius: '2' },
    depth: '1',
  })
  await call('design.pocket.add', {
    partId,
    shape: {
      kind: 'rectangle',
      center: ['65', '30'],
      length: '30',
      width: '20',
      cornerRadius: '4',
    },
    depth: '1',
  })
  await call('design.facing.add', { partId, on: 'stock.bottom', depth: '0.5' })
  if (opts.topFacing === true)
    await call('design.facing.add', { partId, on: 'stock.top', depth: '0.5' })
  await call('project.apply', {})
  const { planId } = await call<{ planId: string }>('plan.create', {
    partId,
    machineLibraryItemId: machine.id,
  })
  return planId
}

test('setup inspector: tool changes listed, a run reordered as a block (DF66, DF65) @plan', async ({
  dfyom,
}) => {
  test.setTimeout(90_000)
  const page = await dfyom.app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  if (RENDERS) await page.setViewportSize({ width: 1280, height: 800 })
  await twoToolPlan(page)

  await page.getByRole('radio', { name: 'Plan' }).click()
  const navigator = page.getByRole('navigation', { name: 'Navigator' })
  const setups = navigator.getByRole('list', { name: 'Setups in machining order' })
  await navigator.getByRole('button', { name: 'Generate toolpaths' }).click()
  await expect(navigator.getByText('All toolpaths up to date')).toBeVisible({ timeout: 30_000 })
  await setups.getByRole('button', { name: /^2\. Top/ }).click({ position: { x: 64, y: 12 } })
  const inspector = page.getByRole('complementary', { name: 'Inspector' })
  if (!(await inspector.isVisible())) await page.getByRole('button', { name: 'Inspector' }).click()

  const list = inspector.getByRole('list', { name: 'Tool runs of Top in machining order' })
  const runs = list.locator(':scope > li')
  // the count is the group header's meta (S5), beside the heading
  const title = inspector.getByRole('region', { name: 'Tools', exact: true })
  // DF65: Flat 6 stays in the spindle from Bottom, so the top starts with it
  await expect(runs).toHaveCount(2)
  await expect(runs.nth(0)).toContainText('Flat 6')
  await expect(runs.nth(0)).toContainText('Stays in the spindle from Bottom')
  await expect(runs.nth(1)).toContainText('Flat 3')
  await expect(title).toContainText('1 change')
  await expect(runs.nth(0)).toContainText(/\d+ (min|s)/)
  // DF945: each tool's stickout in the plan: its 20 mm flutes + 1 mm, more than the 1 mm cuts need
  await expect(runs.nth(0)).toContainText('Stickout 21 mm')
  await expect(runs.nth(1)).toContainText('Stickout 21 mm')
  // the inspector is taller than the window since DF64/DF78: the section in view for the renders
  await list.scrollIntoViewIfNeeded()
  await render(page, 'df66-tool-changes')
  await render(page, 'df130-stickout')
  // DF225 U2: each run's time and length by move class, and the setup's in the Overview
  await expect(runs.nth(0)).toContainText(/Cutting.*Entry.*Non-cutting/)
  const overview = inspector.getByRole('region', { name: 'Overview' })
  await expect(overview).toContainText(/About \d+ (min|s).* without tool changes/)
  await expect(overview).toContainText(/Cutting.*Entry.*Non-cutting/)
  await overview.scrollIntoViewIfNeeded()
  await render(page, 'df225-u2-setup-time')
  await list.scrollIntoViewIfNeeded()

  // Alt+↓: the Flat 6 run after Flat 3; now both tools are changes
  await runs.nth(0).focus()
  await page.keyboard.press('Alt+ArrowDown')
  await expect(runs.nth(0)).toContainText('Flat 3')
  await expect(runs.nth(1)).toBeFocused()
  await expect(title).toContainText('2 changes')
  await expect(inspector.getByText('Moved Flat 6 to position 2 of 2.')).toBeAttached()

  // back by the grip (held for the renders)
  await runs.nth(1).hover()
  // DF726: measured while the rows still moved, the grip was the other row's (CI run 49216198737)
  const boxes = async () => ({
    grip: (await runs.nth(1).locator('[data-reorder-grip]').boundingBox())!,
    first: (await runs.nth(0).boundingBox())!,
  })
  await expect(async () => {
    const before = await boxes()
    await page.waitForTimeout(500)
    expect(await boxes()).toEqual(before)
  }).toPass({ timeout: 15_000 })
  const { grip, first } = await boxes()
  await page.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2)
  await page.mouse.down()
  await page.mouse.move(grip.x + grip.width / 2, first.y + 4, { steps: 8 })
  await expect(runs.nth(0)).toHaveAttribute('data-drop', 'before')
  await render(page, 'df66-tool-changes-drag')
  await page.mouse.up()
  await expect(runs.nth(0)).toContainText('Flat 6')
  await expect(title).toContainText('1 change')
  expect(dfyom.rendererErrors).toEqual([])
})

// DF1133: docs/modes/plan-v0.4.md#replace-tool-in-a-run
test('setup inspector: Replace tool on the run of a roughing’s own tool (DF1133) @plan', async ({
  dfyom,
}) => {
  test.setTimeout(90_000)
  const page = await dfyom.app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await page.setViewportSize({ width: 1280, height: 800 })
  const planId = await twoToolPlan(page)
  const call = <T>(name: string, args: object = {}) => bridgeCall<T>(page, name, args)
  const flat8 = await call<{ id: string }>('library.tool.add', endMill('Flat 8', '8', '3.2'))
  await call('library.tool.add', endMill('Flat 10', '10', '4'))
  type Got = {
    plan: {
      snapshots: { id: string; values: { name?: string } }[]
      setups: {
        operations: { id: string; designOperationIds: string[]; tool: string }[]
        passes: { type: string; tool?: string }[]
      }[]
    }
  }
  const plan = async () => (await call<Got>('plan.get', { planId })).plan
  const wide = (p: Got['plan']) =>
    p.setups[1]!.operations.find((o) => o.designOperationIds[0] === 'pocket2')!
  await call('plan.operation.update', {
    planId,
    planOperationId: wide(await plan()).id,
    passes: [{ type: 'rough', tool: flat8.id }],
  })

  await page.getByRole('radio', { name: 'Plan' }).click()
  const navigator = page.getByRole('navigation', { name: 'Navigator' })
  const setups = navigator.getByRole('list', { name: 'Setups in machining order' })
  await setups.getByRole('button', { name: /^2\. Top/ }).click({ position: { x: 64, y: 12 } })
  const inspector = page.getByRole('complementary', { name: 'Inspector' })
  if (!(await inspector.isVisible())) await page.getByRole('button', { name: 'Inspector' }).click()
  const list = inspector.getByRole('list', { name: 'Tool runs of Top in machining order' })
  const replace = list.getByRole('button', { name: 'Replace Flat 8 in 1 operation' })
  await expect(replace).toBeVisible()
  await list.scrollIntoViewIfNeeded()
  await replace.click()
  const item = page.getByRole('menuitem', { name: /^Flat 10/ })
  await expect(item).toBeVisible()
  const shots = process.env['DFYOM_SHOTS']
  if (shots !== undefined) {
    await page.waitForTimeout(400)
    await page.screenshot({ path: `${shots}/replace-pass-tool-menu.png` })
  }
  await item.click()
  await expect(list.getByRole('button', { name: 'Replace Flat 10 in 1 operation' })).toBeVisible()
  const after = await plan()
  const nameOf = (id: string | undefined) => after.snapshots.find((c) => c.id === id)?.values.name
  expect(nameOf(after.setups[1]!.passes.find((p) => p.type === 'rough')?.tool)).toBe('Flat 10')
  expect(nameOf(wide(after).tool)).toBe('Flat 6')
  expect(dfyom.rendererErrors).toEqual([])
})

// DF132 H3: docs/modes/tool-holder.md#minimum-stickout-gains-the-clamp-term
test('setup inspector: a clamp under the holder decides a run’s stickout; the holder ghost (DF132 H3, H5) @plan', async ({
  dfyom,
}) => {
  test.setTimeout(90_000)
  const page = await dfyom.app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  if (RENDERS) await page.setViewportSize({ width: 1280, height: 800 })
  await twoToolPlan(page, { holder: { preset: 'er11' } })
  const call = <T>(name: string, args: object = {}) => bridgeCall<T>(page, name, args)
  const { plans } = await call<{ plans: { id: string }[] }>('plan.list')
  const planId = plans[0]!.id
  const { plan } = await call<{ plan: { setups: { id: string; name: string }[] } }>('plan.get', {
    planId,
  })
  const top = plan.setups.find((s) => s.name === 'Top')!
  // a toe clamp at the front, 13 mm from the wide pocket’s wall pass, tall enough (32 mm) to need
  // more than the 21 mm the tool goes out at least, and less than its max of 32 mm
  await call('plan.workholding.set', {
    planId,
    setupId: top.id,
    items: [
      { kind: 'toeClamp', edge: 'vMin', at: '65', width: '28', grip: '10', reach: '18', top: '32' },
    ],
  })

  await page.getByRole('radio', { name: 'Plan' }).click()
  const navigator = page.getByRole('navigation', { name: 'Navigator' })
  const setups = navigator.getByRole('list', { name: 'Setups in machining order' })
  await setups.getByRole('button', { name: /^2\. Top/ }).click({ position: { x: 64, y: 12 } })
  const inspector = page.getByRole('complementary', { name: 'Inspector' })
  if (!(await inspector.isVisible())) await page.getByRole('button', { name: 'Inspector' }).click()
  const runs = inspector
    .getByRole('list', { name: 'Tool runs of Top in machining order' })
    .locator(':scope > li')
  // the Flat 6 run: the clamp under the holder; the Flat 3 run: its pocket is out of reach
  const about = (i: number) => runs.nth(i).getByRole('button', { name: 'About Stickout' })
  await expect(runs.nth(0)).toContainText(/Stickout (2[2-9]|3\d) mm/)
  await expect(about(0)).toHaveAccessibleDescription(
    /The (collet nut|spindle body) must clear Toe clamp 1\./,
  )
  await expect(runs.nth(1)).toContainText('Stickout 21 mm')
  await expect(about(1)).not.toHaveAccessibleDescription(/clamp/)
  await navigator.getByRole('button', { name: 'Generate toolpaths' }).click()
  await expect(navigator.getByText('All toolpaths up to date')).toBeVisible({ timeout: 30_000 })

  // DF132 H5: the wide pocket selected, its holder ghost stands at the deciding move, neutral
  const ops = navigator.getByRole('list', { name: 'Plan operations of Top in machining order' })
  await ops.getByRole('button', { name: /^Pocket 2/ }).click()
  // (in the 3D view: the Drawing covers it and draws no ghost, U9)
  await page
    .getByRole('radiogroup', { name: 'Canvas view' })
    .getByRole('radio', { name: '3D' })
    .click()
  const chip = page.locator('[data-holder-ghost]')
  await expect(chip).toHaveText(/^Stickout [\d.]+ mm$/)
  await expect(chip).not.toHaveAttribute('data-colliding')
  await render(page, 'df132-holder-ghost')
  // a short stickout: the spindle body hits the clamp, the ghost turns red at the first hit
  const { operations } = await call<{ operations: { id: string; designOperationIds: string[] }[] }>(
    'plan.operation.list',
    { planId },
  )
  const wide = operations.find((o) => o.designOperationIds.includes('pocket2'))!
  await call('plan.operation.update', { planId, planOperationId: wide.id, stickout: '8' })
  const generate = navigator.getByRole('button', { name: 'Generate toolpaths' })
  // waited for: right after the switch to Plan it may not be drawn yet
  await expect(generate).toBeVisible()
  await generate.click()
  await expect(chip).toHaveAttribute('data-colliding', '', { timeout: 30_000 })
  await expect(chip).toHaveText('Stickout 8 mm')
  await render(page, 'df132-holder-ghost-collision')
  expect(dfyom.rendererErrors).toEqual([])
})

test('setup inspector: a later run touches off on the faced floor, chosen in its menu (DF69) @plan', async ({
  dfyom,
}) => {
  test.setTimeout(90_000)
  const page = await dfyom.app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  if (RENDERS) await page.setViewportSize({ width: 1280, height: 800 })
  await twoToolPlan(page, { topFacing: true })

  await page.getByRole('radio', { name: 'Plan' }).click()
  const navigator = page.getByRole('navigation', { name: 'Navigator' })
  const setups = navigator.getByRole('list', { name: 'Setups in machining order' })
  await setups.getByRole('button', { name: /^2\. Top/ }).click({ position: { x: 64, y: 12 } })
  const inspector = page.getByRole('complementary', { name: 'Inspector' })
  if (!(await inspector.isVisible())) await page.getByRole('button', { name: 'Inspector' }).click()

  const list = inspector.getByRole('list', { name: 'Tool runs of Top in machining order' })
  const runs = list.locator(':scope > li')
  await expect(runs).toHaveCount(2)
  // the facing (Flat 6) touches off on the top face, Flat 3 on the faced floor by default
  await expect(runs.nth(0)).toContainText('Z fromTop face · 0 mm')
  const zFrom = runs.nth(1).getByRole('button', { name: /^Z from for Flat 3: Facing 2 floor/ })
  await expect(zFrom).toHaveAccessibleName(/\(default\)/)
  await list.scrollIntoViewIfNeeded()
  await render(page, 'df69-z-from')

  await zFrom.click()
  const menu = page.getByRole('menu')
  await expect(menu.getByRole('menuitem', { name: /^Default/ })).toBeVisible()
  await render(page, 'df69-z-from-menu')
  await menu.getByRole('menuitem', { name: /^Facing 2 floor/ }).click()
  await expect(
    runs.nth(1).getByRole('button', { name: /^Z from for Flat 3: Facing 2 floor/ }),
  ).not.toHaveAccessibleName(/\(default\)/)
  expect(dfyom.rendererErrors).toEqual([])
})

test('plan viewport: the run touches off on the faced floor; its spot drags, the inspector follows (DF69) @plan', async ({
  dfyom,
}) => {
  test.setTimeout(90_000)
  const page = await dfyom.app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  if (RENDERS) await page.setViewportSize({ width: 1280, height: 800 })
  await twoToolPlan(page, { topFacing: true })

  await page.getByRole('radio', { name: 'Plan' }).click()
  const navigator = page.getByRole('navigation', { name: 'Navigator' })
  // Pocket 1 is the Flat 3 run's first operation
  await navigator
    .getByRole('list', { name: 'Plan operations of Top in machining order' })
    .getByRole('button', { name: /^Pocket 1/ })
    .click()
  const inspector = page.getByRole('complementary', { name: 'Inspector' })
  if (!(await inspector.isVisible())) await page.getByRole('button', { name: 'Inspector' }).click()
  // S5: Z from and the touch-off spot are in the operation's closed "Tool setup" accordion
  await openInspectorGroup(inspector, 'Tool setup')
  await expect(
    inspector.getByRole('button', { name: /^Z from for Flat 3: Facing 2 floor .*\(default\)/ }),
  ).toBeVisible()
  const x = inspector.getByLabel('Touch-off X', { exact: true })
  const y = inspector.getByLabel('Touch-off Y', { exact: true })
  await expect(x).toHaveValue(/ mm$/)
  const before = [await x.inputValue(), await y.inputValue()]
  await render(page, 'df69-z-inspector')

  // PW9: Plan opens on the Drawing; this check is in the 3D view
  await page
    .getByRole('radiogroup', { name: 'Canvas view' })
    .getByRole('radio', { name: '3D' })
    .click()
  // the spot in the viewport: hover shows its coordinates, a drag moves it on the faced floor
  const spot = page.locator('[data-zref-spot]')
  await expect(spot).toBeAttached()
  // (DF560: the view may still be framing after the switch to 3D; DF688: two reads between two
  // frames of a loaded machine are the same too, the press then missed the spot, which had moved on
  // with the view: hold the pointer on it until it is still there frames later, its chip shown)
  let at = { x: 0, y: 0 }
  await expect
    .poll(async () => {
      at = (await spot.boundingBox())!
      await page.mouse.move(at.x, at.y)
      await page.evaluate(async () => {
        // runs in the renderer; this tsconfig has no DOM lib, hence `globalThis`
        const g = globalThis as unknown as { requestAnimationFrame(f: () => void): number }
        for (let n = 0; n < 4; n++)
          await new Promise<void>((r) => g.requestAnimationFrame(() => r()))
      })
      const now = (await spot.boundingBox())!
      const still = Math.abs(now.x - at.x) < 0.1 && Math.abs(now.y - at.y) < 0.1
      return still ? await spot.textContent() : 'moving'
    })
    .toContain(`X ${before[0]}`)
  await page.mouse.down()
  await page.mouse.move(at.x + 30, at.y + 12, { steps: 8 })
  // held, not only its chip gone: that is also what a missed press looks like (DF688)
  await expect(spot.locator('[data-dragging]')).toBeVisible()
  await expect(spot).not.toContainText(`X ${before[0]}  Y ${before[1]}`)
  await render(page, 'df69-z-spot')
  await page.mouse.up()
  await expect(inspector.getByText('Moved by you', { exact: true })).toBeVisible()
  await expect.poll(async () => [await x.inputValue(), await y.inputValue()]).not.toEqual(before)
  // the default spot back, from the inspector
  await inspector.getByRole('button', { name: 'Use default spot' }).click()
  await expect.poll(async () => [await x.inputValue(), await y.inputValue()]).toEqual(before)
  expect(dfyom.rendererErrors).toEqual([])
})

test('run: the later tool touches off on the faced floor, moves to its spot and probes there (DF69, M4) @run @plan', async ({
  dfyom,
}) => {
  test.setTimeout(180_000)
  const page = await dfyom.app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  const planId = await twoToolPlan(page, { topFacing: true, plate: '5', flatness: '0.5' })
  // DF227 SM5/SM6: in a simulation the pre-flight lays the stock for the run's setup (2. Top) and
  // Probe Z lays the plate on it (or on the bed beside it): that setup's 40 mm clearance height
  // puts its top at Z −45, well below the tool-change height; the work zero goes on its corner
  // (docs/modes/run-simulation.md#implementation-sm5, #implementation-sm6)
  const setupId = (
    await bridgeCall<{ plan: { setups: { id: string }[] } }>(page, 'plan.get', { planId })
  ).plan.setups[1]!.id
  await bridgeCall(page, 'plan.setup.update', { planId, setupId, clearanceHeight: '40' })

  await page.keyboard.press('ControlOrMeta+3')
  await expect(page.getByRole('radio', { name: 'Run' })).toBeChecked()
  const navigator = page.getByRole('navigation', { name: 'Navigator' })
  const inspector = page.getByRole('complementary', { name: 'Inspector' })
  if (!(await inspector.isVisible())) await page.getByRole('button', { name: 'Inspector' }).click()
  const machine = page.getByRole('group', { name: 'Machine' })
  await navigator.getByRole('combobox', { name: 'Setup' }).click()
  await page.getByRole('option', { name: '2. Top' }).click()
  // a serial port is the default connection (DF101): choose the virtual machine
  await navigator.getByRole('radio', { name: 'Simulation' }).click()
  await navigator.getByRole('combobox', { name: 'Time scale' }).click()
  await page.getByRole('option', { name: 'Max' }).click()
  await navigator.getByRole('button', { name: 'Connect', exact: true }).click()
  await expect(machine.getByText('Simulation · Max')).toBeVisible()
  await navigator.getByRole('button', { name: 'Home' }).click()
  await expect(machine.getByText('Idle')).toBeVisible()
  // the work zero on the laid stock's corner: the pre-flight's Zero at stock corner (DF227 SM4b)
  await inspector.getByRole('button', { name: 'Start run' }).click()
  await chooseCut(page)
  const preflight = page.getByRole('dialog', { name: 'Start run?' })
  const start = preflight.getByRole('button', { name: 'Start simulation' })
  await preflight
    .getByRole('group', { name: 'Zero at stock corner' })
    .getByRole('button', { name: 'Zero at stock corner' })
    .click({ timeout: 30_000 })
  await expect(start).toBeEnabled({ timeout: 30_000 })
  // DF1132: the first tool's zero is on the raw top of an uneven stock
  await expect(preflight.locator('[data-touch-off]')).toContainText('uneven up to 0.5 mm')
  await flatShots(page, 'preflight')
  const zeroZ = async () =>
    (await bridgeCall<{ workZero: number[] }>(page, 'run.status.get')).workZero[2]!
  await expect.poll(zeroZ).toBeLessThan(-40)
  const top = await zeroZ()
  await start.click()
  // through the facing's waits (manual spindle) to the Flat 3 tool change
  const change = page.getByRole('dialog', { name: 'Tool change 2' })
  const waits = () => page.getByRole('dialog', { name: /^(Tool change|Program pause) \d+$/ })
  for (;;) {
    await expect(waits()).toBeVisible({ timeout: 90_000 })
    if (await change.isVisible()) break
    const title = (await waits().getByRole('heading').first().textContent()) ?? ''
    await waits().getByRole('button', { name: GO_ON }).click()
    await expect(page.getByRole('dialog', { name: title })).toBeHidden()
  }
  // DF206: the steps as cards, the important part bold; DF635: labels, not sentences
  await expect(change.getByRole('list', { name: 'Steps' })).toContainText(
    /Touch off the new tool · on Facing 2 floor, 0\.50 below the stock top at X\S+ Y\S+ · set Z zero/,
  )
  // the run scene shows the surface's spot; the program's rapid already put the tool over it
  await expect(page.locator('[data-zref-spot]')).toBeAttached()
  const moveTo = change.getByRole('button', { name: 'Move to touch-off spot' })
  await expect(moveTo).toHaveCount(0)
  // DF1199: gone away to coordinates (to change the tool): Go to takes the dialog's place, the
  // last tool's work Z is not offered as a way down, and the dialog comes back on arrival
  await change.getByRole('button', { name: 'Go to…' }).click()
  const goTo = page.getByRole('dialog', { name: 'Go to' })
  await expect(goTo).toBeVisible()
  await expect(change).toBeHidden()
  await goTo.getByRole('textbox', { name: 'Z' }).fill('5')
  await expect(goTo.getByText(/^Z is not set for this tool yet/)).toBeVisible()
  await expect(goTo.getByRole('button', { name: 'Go', exact: true })).toBeDisabled()
  if (process.env['DFYOM_UX_SHOTS'] !== undefined)
    await page.screenshot({ path: `${process.env['DFYOM_UX_SHOTS']}/df1199-go-to.png` })
  await goTo.getByRole('radio', { name: 'Relative' }).click()
  await goTo.getByRole('textbox', { name: 'X' }).fill('20')
  await goTo.getByRole('textbox', { name: 'Z' }).fill('-10')
  await goTo.getByRole('button', { name: 'Go', exact: true }).click()
  await expect(goTo).toBeHidden()
  await expect(change).toBeVisible()
  if (process.env['DFYOM_UX_SHOTS'] !== undefined) {
    await page.waitForTimeout(400)
    await page.screenshot({ path: `${process.env['DFYOM_UX_SHOTS']}/df1199-tool-change.png` })
  }
  const low = await bridgeCall<{ mpos: number[] }>(page, 'run.status.get')
  expect(low.mpos[2]).toBeCloseTo(-11, 3)
  // jogged up again, then back over the spot, confirmed
  await change.getByRole('button', { name: 'Go to…' }).click()
  await goTo.getByRole('button', { name: 'Machine top Z' }).click()
  await goTo.getByRole('button', { name: 'Go', exact: true }).click()
  await expect(goTo).toBeHidden()
  await expect(moveTo).toBeVisible()
  await moveTo.click()
  const move = page.getByRole('alertdialog', { name: 'Move to the touch-off spot?' })
  await expect(move.getByText(/over Facing 2 floor\./)).toBeVisible()
  await move.getByRole('button', { name: 'Move' }).click()
  await expect(moveTo).toHaveCount(0)
  // the touch plate on the faced floor: Z0 there, 0.5 mm below the stock top
  // DF169: the tool change waits at the machine's tool-change height (machine Z −1 here), far
  // more than 25 mm above the plate; DF170: Probe Z from right there seeks down to the plate
  const st = await bridgeCall<{ mpos: number[] }>(page, 'run.status.get')
  expect(st.mpos[2]).toBeCloseTo(-1, 3)
  expect(st.mpos[2]! - top).toBeGreaterThan(25)
  // DF204: the touch and the plate text inline in the dialog, no "Probe Z?" on top of it
  const touch = change.getByRole('group', { name: 'Probe touch' })
  await expect(
    touch.getByText(/^Put the touch plate on Facing 2 floor under the bit/),
  ).toBeVisible()
  const probeZ = change.getByRole('button', { name: 'Probe Z' })
  await expect(probeZ).toBeDisabled()
  await touch.getByRole('button', { name: 'Touch probe' }).click()
  await expect(touch.getByText('Touch seen: the probe works.')).toBeVisible()
  await probeZ.click()
  await expect(page.getByRole('alertdialog', { name: 'Probe Z?' })).toHaveCount(0)
  // DF1692: at the spot, but the piece is not a new one: it asks what is there
  const asks = page.getByRole('alertdialog', { name: 'Is the tool over Facing 2 floor?' })
  await expect(asks).toContainText('Earlier cuts may be there.')
  await asks.getByRole('button', { name: 'It is over it: probe' }).click()
  await expect.poll(zeroZ).toBeCloseTo(top - 0.5, 3)

  const complete = page.getByText(/^Run complete: \d+ lines in/)
  for (;;) {
    await expect(waits().or(complete)).toBeVisible({ timeout: 90_000 })
    if (await complete.isVisible()) break
    const title = (await waits().getByRole('heading').first().textContent()) ?? ''
    await waits().getByRole('button', { name: GO_ON }).click()
    await expect(page.getByRole('dialog', { name: title })).toBeHidden()
  }
  await navigator.getByRole('button', { name: 'Stop simulation' }).click()
  expect(dfyom.rendererErrors).toEqual([])
})
