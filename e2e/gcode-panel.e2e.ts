// Run mode's gCode panel in the real app (hardening DF84): a one-tool pocket planned through the
// bridge runs on the virtual machine; the panel shows the streamed program, highlights the
// executing line as it advances and scrolls to follow it; the user's wheel turns Follow off, the
// Follow button brings it back. Hardening DF228 RL1: the panel is the gCode tab of the dock under
// the 3D view, expanded in a new window; Ctrl/Cmd+Shift+J (DF677) collapses it to its strip, whose
// summary follows the run while the tab is hidden, and expands it again; its button maximises it;
// the 3D view ends above it. With DFYOM_SHOTS the RL1 captures (1280 × 800 and 1920 × 1080, light
// and dark, collapsed, expanded and maximised during the run) go to <dir>/rl1-*.png.
// Hardening DF225 U1: Plan draws the toolpath in four role groups with a legend that hides one;
// the panel marks each line's role and its header names the executing line's.
// With DFYOM_RENDERS=1 light and dark renders go to design/features/renders/df84-gcode-panel-*.png;
// with DFYOM_SHOTS=<dir> the U1 captures go to <dir>/u1-plan-legend.png and u1-gcode-panel.png.
// Windows stay hidden (fixture). Selectors are roles and accessible names.
// Docs: docs/modes/run.md#gcode-panel-df84, docs/modes/run-layout.md#3-the-dock-under-the-3d-view,
// docs/conventions/ui.md#run-mode-safety-ui,
// docs/conventions/ui.md#toolpath-roles-df225-u1
import { resolve } from 'node:path'
import type { Locator, Page } from '@playwright/test'
import type { CallReply, PreloadApi } from '../src/shared/preload-api'
import { expect, GO_ON, test, zeroXyz } from './app.fixture'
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
const SHOTS = process.env['DFYOM_SHOTS']
const rendersDir = resolve(__dirname, '../design/features/renders')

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

/** A block with one pocket for one end mill, on a machine with a gCode spindle, and the plan. */
async function pocketPlan(page: Page): Promise<void> {
  const call = <T>(name: string, args: object = {}) => bridgeCall<T>(page, name, args)
  const stock = await call<{ id: string }>('library.stock.add', {
    values: {
      name: 'Block',
      shape: 'block',
      length: '100',
      width: '60',
      thickness: '20',
      material: { name: '6061-T6', class: 'aluminum' },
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
          name: 'Alu',
          materialClass: 'aluminum',
          spindleSpeed: '18000',
          feedRate: '600',
          plungeRate: '150',
          stepdown: '0.5',
          stepover: '2.4',
        },
      ],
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
  await call('project.create', { name: 'gCode panel', unitSystem: 'mm' })
  const { partId } = await call<{ partId: string }>('design.part.add', {
    name: 'Pocket',
    stockLibraryItemId: stock.id,
  })
  await call('design.pocket.add', {
    partId,
    shape: {
      kind: 'rectangle',
      center: ['50', '30'],
      length: '60',
      width: '36',
      cornerRadius: '5',
    },
    depth: '2',
  })
  await call('project.apply', {})
  await call('plan.create', { partId, machineLibraryItemId: machine.id })
}

/** The theme on the document root (runs in the renderer; no DOM lib here, hence `globalThis`). */
async function setTheme(page: Page, theme: 'light' | 'dark'): Promise<void> {
  await page.evaluate((t) => {
    const doc = (
      globalThis as unknown as {
        document: { documentElement: { setAttribute(n: string, v: string): void } }
      }
    ).document
    doc.documentElement.setAttribute('data-theme', t)
  }, theme)
}

/**
 * DF228 RL1 captures while the run streams: each size, theme and dock state; the dock ends
 * expanded and the window at 1280 × 800 again.
 */
async function dockShots(page: Page, dock: Locator, dir: string): Promise<void> {
  const toggle = dock.getByRole('button', { name: 'Dock', exact: true })
  const maximise = dock.getByRole('button', { name: 'Maximise dock' })
  for (const [width, height] of [
    [1280, 800],
    [1920, 1080],
  ] as const) {
    await page.setViewportSize({ width, height })
    for (const theme of ['light', 'dark'] as const) {
      await setTheme(page, theme)
      await page.mouse.move(0, 0)
      await page.waitForTimeout(400)
      await page.screenshot({ path: `${dir}/rl1-${width}-${theme}-expanded.png` })
      await toggle.click()
      await expect(toggle).toHaveAttribute('aria-expanded', 'false')
      await page.mouse.move(0, 0)
      await page.waitForTimeout(400)
      await page.screenshot({ path: `${dir}/rl1-${width}-${theme}-collapsed.png` })
      await toggle.click()
      await maximise.click()
      await expect(maximise).toHaveAttribute('aria-pressed', 'true')
      await page.mouse.move(0, 0)
      await page.waitForTimeout(500)
      await page.screenshot({ path: `${dir}/rl1-${width}-${theme}-maximised.png` })
      await maximise.click()
      await expect(maximise).toHaveAttribute('aria-pressed', 'false')
    }
  }
  await setTheme(page, 'light')
  await page.setViewportSize({ width: 1280, height: 800 })
}

/** The line number of the list's executing row. */
async function executingLine(list: Locator): Promise<number> {
  const row = list.locator('[aria-current="step"]')
  if ((await row.count()) === 0) return 0
  return Number(await row.locator('span').first().textContent())
}

/** The executing line as the panel's header counts it ("Line 1,234 / 5,678"; 0 without one). */
async function headerLine(panel: Locator): Promise<number> {
  const count = panel.getByText(/^Line [\d,]+ \/ [\d,]+$/)
  if ((await count.count()) === 0) return 0
  return Number(((await count.textContent()) ?? '').split(' ')[1]!.replace(/,/g, ''))
}

interface StripBox {
  readonly left: number
  readonly right: number
}

/**
 * DF717: the dock's collapsed strip as laid out (px): the tabs shown, "More tabs", the gCode line
 * with its count ("Line 115 / 399"; undefined when it is left out) and the button after it.
 */
function stripBoxes(dock: Locator): Promise<{
  readonly tabs: readonly StripBox[]
  readonly more: StripBox | undefined
  readonly line: StripBox
  readonly count: StripBox | undefined
  readonly end: StripBox
}> {
  return dock.evaluate((el) => {
    // runs in the renderer; this tsconfig has no DOM lib
    interface El {
      getBoundingClientRect(): StripBox
      querySelector(s: string): El | null
      querySelectorAll(s: string): Iterable<El>
      checkVisibility(o: { visibilityProperty: boolean }): boolean
    }
    const root = el as unknown as El
    const box = (e: El) => {
      const { left, right } = e.getBoundingClientRect()
      return { left, right }
    }
    const more = [...root.querySelectorAll('button[aria-label="More tabs"]')].at(-1)
    const count = root.querySelector('[data-strip-keep]')
    const shown = count?.checkVisibility({ visibilityProperty: true }) === true
    return {
      tabs: [...root.querySelectorAll('[role="tab"]:not([data-overflow])')].map(box),
      more: more === undefined ? undefined : box(more),
      line: box(root.querySelector('[role="status"][aria-label="gCode place"] button')!),
      count: count !== null && shown ? box(count) : undefined,
      end: box(root.querySelector('button[aria-label="Maximise dock"]')!),
    }
  })
}

/**
 * The page at a new width, its dock the one of that size class: `setViewportSize` answers before
 * the page has the size, and until then the dock still shows the class before. The class is a media
 * query's, rendered at once in the frame that has the width; the next frame shows it.
 */
async function resizeTo(page: Page, width: number): Promise<void> {
  await page.setViewportSize({ width, height: 800 })
  await page.evaluate(async (w) => {
    const g = globalThis as unknown as {
      innerWidth: number
      requestAnimationFrame(f: () => void): number
    }
    const frame = () => new Promise<void>((r) => g.requestAnimationFrame(() => r()))
    while (g.innerWidth !== w) await frame()
    await frame()
    await frame()
  }, width)
}

/** The first width of each window size class in the walk below (extra wide, wide, narrow). */
const SIZE_CLASS_STARTS = [1920, 1600, 1240]

test('run: the gCode panel follows the executing line and stops following on a scroll (DF84) @run', async ({
  dfyom,
}) => {
  test.setTimeout(240_000)
  const page = await dfyom.app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  if (RENDERS || SHOTS !== undefined) await page.setViewportSize({ width: 1280, height: 800 })
  await pocketPlan(page)

  // DF225 U1: Plan draws the toolpath with the role legend; a group switches off and on
  await page.getByRole('radio', { name: 'Plan' }).click()
  const planNavigator = page.getByRole('navigation', { name: 'Navigator' })
  await planNavigator.getByRole('button', { name: 'Generate toolpaths' }).click()
  await expect(planNavigator.getByText('All toolpaths up to date')).toBeVisible({
    timeout: 30_000,
  })
  const legend = page.getByRole('group', { name: 'Toolpath moves' })
  await expect(legend).toBeVisible()
  const nonCutting = legend.getByRole('button', { name: 'Non-cutting' })
  await expect(nonCutting).toHaveAttribute('aria-pressed', 'true')
  await nonCutting.click()
  await expect(nonCutting).toHaveAttribute('aria-pressed', 'false')
  await nonCutting.click()
  await expect(nonCutting).toHaveAttribute('aria-pressed', 'true')
  if (SHOTS !== undefined) {
    await page.mouse.move(0, 0)
    await page.waitForTimeout(400)
    await page.screenshot({ path: `${SHOTS}/u1-plan-legend.png` })
  }

  await page.keyboard.press('ControlOrMeta+3')
  await expect(page.getByRole('radio', { name: 'Run' })).toBeChecked()
  const navigator = page.getByRole('navigation', { name: 'Navigator' })
  const inspector = page.getByRole('complementary', { name: 'Inspector' })
  if (!(await inspector.isVisible())) await page.getByRole('button', { name: 'Inspector' }).click()
  const machine = page.getByRole('group', { name: 'Machine' })

  // DF228 RL1: the dock under the 3D view, expanded in a new window; RL2: on Probing, never on
  // gCode, whose tab says there is no program yet
  const dock = page.getByRole('region', { name: 'Dock' })
  const panel = dock.getByRole('tabpanel', { name: 'gCode' })
  const gcodeTab = dock.getByRole('tab', { name: 'gCode' })
  const disclosure = dock.getByRole('button', { name: 'Dock', exact: true })
  await expect(disclosure).toHaveAttribute('aria-expanded', 'true')
  await expect(dock.getByRole('tab', { name: 'Probing' })).toHaveAttribute('aria-selected', 'true')
  await gcodeTab.click()
  await expect(gcodeTab).toHaveAttribute('aria-selected', 'true')
  await expect(panel.getByText('No program')).toBeVisible()
  // the 3D view ends above the dock
  const view = await page.getByRole('region', { name: '3D viewport' }).boundingBox()
  const box = await dock.boundingBox()
  expect(view!.y + view!.height).toBeLessThanOrEqual(box!.y + 1)
  // collapsed by key to its strip: the 3D view grows down to it; expanded again
  await page.keyboard.press('ControlOrMeta+Shift+J')
  await expect(disclosure).toHaveAttribute('aria-expanded', 'false')
  await expect(panel).toBeHidden()
  await expect
    .poll(
      async () => (await page.getByRole('region', { name: '3D viewport' }).boundingBox())!.height,
    )
    .toBeGreaterThan(view!.height + 100)
  await page.keyboard.press('ControlOrMeta+Shift+J')
  await expect(panel).toBeVisible()

  // a serial port is the default connection (DF101): choose the virtual machine
  await navigator.getByRole('radio', { name: 'Simulation' }).click()
  await navigator.getByRole('combobox', { name: 'Time scale' }).click()
  await page.getByRole('option', { name: '10×' }).click()
  await navigator.getByRole('button', { name: 'Connect', exact: true }).click()
  await expect(machine.getByText('Simulation · 10×')).toBeVisible()
  // RL2: the first simulation with a stock shows its tab; back to gCode
  await expect(dock.getByRole('tab', { name: 'Simulation' })).toHaveAttribute(
    'aria-selected',
    'true',
  )
  await gcodeTab.click()
  await navigator.getByRole('button', { name: 'Home' }).click()
  await expect(machine.getByText('Idle')).toBeVisible()
  await navigator.getByRole('radio', { name: '100 mm' }).click()
  for (const name of ['Jog X−', 'Jog Y−'])
    for (let i = 0; i < 4; i++) {
      await navigator.getByRole('button', { name }).click()
      await expect(machine.getByText('Idle')).toBeVisible()
    }
  await navigator.getByRole('radio', { name: '10 mm' }).click()
  for (let i = 0; i < 5; i++) {
    await navigator.getByRole('button', { name: 'Jog Z−' }).click()
    await expect(machine.getByText('Idle')).toBeVisible()
  }
  await zeroXyz(page)

  await inspector.getByRole('button', { name: 'Start run' }).click()
  await chooseCut(page)
  await page
    .getByRole('dialog', { name: 'Start run?' })
    .getByRole('button', { name: 'Start simulation' })
    .click()
  const waits = () => page.getByRole('dialog', { name: /^(Tool change|Program pause) \d+$/ })
  const list = panel.getByRole('list', { name: 'Program lines' })
  const follow = panel.getByRole('button', { name: 'Follow' })
  await expect(list).toBeVisible({ timeout: 30_000 })
  await expect(follow).toHaveAttribute('aria-pressed', 'true')
  await expect(panel.getByText(/^Line [\d,]+ \/ [\d,]+$/)).toBeVisible()

  // past the start's waits, while the pocket's lines stream
  const scrolled = () => list.evaluate((e) => (e as unknown as { scrollTop: number }).scrollTop)
  let first = 0
  await expect
    .poll(
      async () => {
        if (await waits().isVisible()) await waits().getByRole('button', { name: GO_ON }).click()
        first = await executingLine(list)
        return first
      },
      { timeout: 60_000 },
    )
    .toBeGreaterThan(30)
  // DF667: the checks below at 2×, so the run outlasts them (at 10× its 399 lines, ≈ 40 s, ran
  // out before the scroll check on CI, run 48982269561); 100× again for the rest
  await bridgeCall(page, 'run.timeScale.set', { scale: 2 })
  // the highlighted line advances and the list follows it: it stays in view, scrolled down
  await expect.poll(() => executingLine(list), { timeout: 30_000 }).toBeGreaterThan(first + 20)
  await expect.poll(scrolled).toBeGreaterThan(0)
  // the row and the list measured in one go: the run moves on between two separate reads (a slow
  // window took seconds for them on Linux CI, DF437), and the follow catches up a frame later
  const rowInList = () =>
    list.evaluate((el) => {
      type Box = { top: number; bottom: number }
      type El = { getBoundingClientRect(): Box; querySelector(s: string): El | null }
      const l = (el as unknown as El).getBoundingClientRect()
      const row = (el as unknown as El).querySelector('[aria-current="step"]')
      if (row === null) return false
      const r = row.getBoundingClientRect()
      return r.top >= l.top && r.bottom <= l.bottom + 1
    })
  await expect.poll(rowInList).toBe(true)
  // DF225 U1: each moving line's role after its number; the header names the executing line's
  await expect(list.locator('[data-group]').first()).toBeVisible()
  await expect(list.getByText('cut', { exact: true }).first()).toBeVisible()
  await expect
    .poll(async () => (await panel.locator('[data-role]').count()) > 0, { timeout: 15_000 })
    .toBe(true)
  await expect(panel.locator('[data-role]')).toHaveText(
    /^(Cutting|Plunging|Ramping|Leading|Linking|Approaching|Retracting|Traversing|Drilling)/,
  )
  if (SHOTS !== undefined) await page.screenshot({ path: `${SHOTS}/u1-gcode-panel.png` })
  await render(page, 'df84-gcode-panel')

  // DF228 RL1: the tab hidden (the dock collapsed), the strip's summary follows the run and the
  // run never expands the dock by itself; its click shows the tab again
  await page.keyboard.press('ControlOrMeta+Shift+J')
  const summary = dock.getByRole('status', { name: 'gCode place' }).getByRole('button')
  const summaryLine = async (): Promise<number> =>
    Number(/^Line ([\d,]+) /.exec((await summary.textContent()) ?? '')?.[1]?.replace(/,/g, '') ?? 0)
  await expect(summary).toHaveText(/^Line [\d,]+ \/ [\d,]+ · /)
  const hiddenAt = await summaryLine()
  await expect
    .poll(
      async () => {
        if (await waits().isVisible()) await waits().getByRole('button', { name: GO_ON }).click()
        return summaryLine()
      },
      { timeout: 30_000 },
    )
    .toBeGreaterThan(hiddenAt + 2)
  await expect(disclosure).toHaveAttribute('aria-expanded', 'false')
  // DF717: the line count is whole at every width, and no tab lies over it. Each window size class
  // keeps its own dock (run-layout.md#36-persistence): in one not collapsed yet the active run shows
  // the gCode tab alone in its pane, with the line in its header (DF1674), or the strip's summary
  const size = page.viewportSize() ?? { width: 1280, height: 800 }
  for (const width of [1920, 1600, 1440, 1360, 1320, 1280, 1240, 1080, 1024, 900, 800]) {
    await resizeTo(page, width)
    if (SIZE_CLASS_STARTS.includes(width)) {
      await expect(dock.getByText(/^Line [\d,]+ \/ [\d,]+/).filter({ visible: true })).toHaveCount(
        1,
      )
      if ((await disclosure.getAttribute('aria-expanded')) === 'true')
        await page.keyboard.press('ControlOrMeta+Shift+J')
    }
    await expect(disclosure).toHaveAttribute('aria-expanded', 'false')
    await expect
      .poll(async () => {
        const b = await stripBoxes(dock)
        const tabsEnd = Math.max(...b.tabs.map((t) => t.right), b.more?.right ?? 0)
        if (b.count === undefined) return 'no line'
        if (b.count.left < tabsEnd) return `the tabs (to ${tabsEnd}) lie over it (${b.count.left})`
        if (b.count.right > b.line.right || b.line.right > b.end.left) return 'cut off'
        return 'whole'
      }, `the gCode line at ${width} px`)
      .toBe('whole')
  }
  await page.setViewportSize({ width: 1280, height: 800 })
  if (SHOTS !== undefined)
    for (const theme of ['light', 'dark'] as const) {
      await setTheme(page, theme)
      await page.waitForTimeout(400)
      await page.screenshot({ path: `${SHOTS}/df717-strip-1280-${theme}.png` })
    }
  await page.setViewportSize(size)
  await summary.click()
  await expect(panel).toBeVisible()
  // maximised (its strip button; no key since DF677): the 3D view hides under the dock; restored
  const maximiseButton = dock.getByRole('button', { name: 'Maximise dock' })
  await maximiseButton.click()
  await expect(maximiseButton).toHaveAttribute('aria-pressed', 'true')
  await expect(page.getByRole('region', { name: '3D viewport' })).toBeHidden()
  await maximiseButton.click()
  await expect(page.getByRole('region', { name: '3D viewport' })).toBeVisible()
  if (SHOTS !== undefined) await dockShots(page, dock, SHOTS)

  // the user's wheel turns Follow off: the list no longer moves with the run. The wheel's scroll
  // can land a frame after its event turned Follow off (`mouse.wheel` doesn't wait for it, P8):
  // wait until the list moved up (Follow only moves it down), then for the run to go on (by the
  // header's count: the executing row soon leaves the rendered rows).
  await list.hover()
  const before = await scrolled()
  await page.mouse.wheel(0, -400)
  await expect(follow).toHaveAttribute('aria-pressed', 'false')
  await expect.poll(scrolled).toBeLessThan(before)
  const held = await scrolled()
  const heldLine = await headerLine(panel)
  await expect
    .poll(
      async () => {
        if (await waits().isVisible()) await waits().getByRole('button', { name: GO_ON }).click()
        return headerLine(panel).catch(() => 0)
      },
      { timeout: 30_000 },
    )
    .toBeGreaterThan(heldLine + 2)
  expect(await scrolled()).toBe(held)
  await follow.click()
  await expect(follow).toHaveAttribute('aria-pressed', 'true')
  await expect(list.locator('[aria-current="step"]')).toBeInViewport()
  await bridgeCall(page, 'run.timeScale.set', { scale: 100 })

  const complete = page.getByText(/^Run complete: \d+ lines in/)
  for (;;) {
    await expect(waits().or(complete)).toBeVisible({ timeout: 120_000 })
    if (await complete.isVisible()) break
    const title = (await waits().getByRole('heading').first().textContent()) ?? ''
    await waits().getByRole('button', { name: GO_ON }).click()
    await expect(page.getByRole('dialog', { name: title })).toBeHidden()
  }
  // the program stays readable after the run; every line has run
  await expect(panel.getByText(/^[\d,]+ lines$/)).toBeVisible()
  await expect(list.locator('[aria-current="step"]')).toHaveCount(0)
  await disclosure.click()
  await expect(list).toBeHidden()
  // DF717: with no run it takes only the room the tabs leave
  await page.setViewportSize({ width: 1920, height: 1080 })
  await expect(dock.getByRole('status', { name: 'gCode place' })).toHaveText(/^[\d,]+ lines$/)
  await page.setViewportSize(size)
  await navigator.getByRole('button', { name: 'Stop simulation' }).click()
  expect(dfyom.rendererErrors).toEqual([])
})
